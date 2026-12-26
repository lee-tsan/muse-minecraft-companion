package com.dahye.bridge;

import baritone.api.utils.BlockOptionalMetaLookup;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.LevelChunkSection;
import net.minecraft.world.level.chunk.status.ChunkStatus;
import net.minecraft.world.level.levelgen.structure.BoundingBox;
import net.neoforged.neoforge.common.Tags;

/**
 * Gathering one block at a time instead of Baritone's mining, which takes any block of the kind it sees: logs out of a
 * wall, stone out of a floor. She picks only what is {@link Built#free} and outside the protected places, and when one
 * block cannot be reached she goes on with the next one.
 */
final class Pick extends BaritoneAdapter.Task {
    private static final int RADIUS = 48;
    private static final int MAX_SKIPPED = 24;
    private static final int GIVE_UP_AFTER = 8; // failures in a row
    private static final int COLLECT_TICKS = 120;
    private static final int STALL_TICKS = 200; // standing still without breaking anything

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final VanillaActions hands;
    private final Set<Block> blocks = new HashSet<>();
    private final List<BoundingBox> avoid;
    private final Predicate<ItemStack> wanted;
    private final String itemName;
    private final int count;
    private final int before;
    private final Set<BlockPos> tried = new HashSet<>();
    private final JsonArray skipped = new JsonArray();
    private final List<BlockPos> unreachable = new ArrayList<>(); // and what is right next to them, as the rest of a tree
    private int kept; // blocks left alone because somebody built them
    private BaritoneAdapter.Task now;
    private BlockPos target;
    private boolean collecting;
    private int collectTicks;
    private int failures;
    private net.minecraft.world.phys.Vec3 lastPos;
    private int still;
    /** Where a trunk stood on soil, and the sapling of that tree: she plants one there when she is done. */
    private final java.util.Map<BlockPos, Block> stumps = new java.util.LinkedHashMap<>();
    private final boolean replant;
    private boolean planting;
    private boolean pickingUp;
    private int replanted;
    private final JsonArray notReplanted = new JsonArray();

    private Pick(BaritoneAdapter baritone, VanillaActions hands, List<Block> blocks, JsonObject args, List<BoundingBox> avoid) {
        this.baritone = baritone;
        this.hands = hands;
        this.blocks.addAll(blocks);
        this.avoid = avoid;
        count = BaritoneAdapter.Args.integer(args, "count", 1, 1, 2304);
        if (args.has("item")) {
            itemName = BaritoneAdapter.Args.string(args, "item");
            Item item = BaritoneAdapter.Args.item(args, "item");
            wanted = s -> s.is(item);
        } else {
            BlockOptionalMetaLookup lookup = new BlockOptionalMetaLookup(blocks.toArray(Block[]::new));
            wanted = lookup::has;
            itemName = SnapshotCollector.shortName(BuiltInRegistries.BLOCK.getKey(blocks.getFirst()));
        }
        LocalPlayer p = mc.player;
        if (blocks.stream().noneMatch(b -> BaritoneAdapter.hasToolFor(p, b.defaultBlockState()))) {
            JsonObject evidence = new JsonObject();
            evidence.addProperty("block", itemName);
            throw new BridgeException("MISSING_TOOL", "prereq", "no tool that can harvest " + itemName, evidence);
        }
        before = have();
        replant = !(args.get("replant") instanceof JsonPrimitive r && !r.getAsBoolean()) && blocks.stream().anyMatch(b -> sapling(b) != null);
    }

    /** The sapling that grows into a tree with this log, or null (mangroves, nether stems, stripped logs). */
    static Block sapling(Block log) {
        String path = BuiltInRegistries.BLOCK.getKey(log).getPath();
        if (!path.endsWith("_log") || path.startsWith("stripped_")) {
            return null;
        }
        ResourceLocation id = BuiltInRegistries.BLOCK.getKey(log).withPath(path.replace("_log", "_sapling"));
        Block s = BuiltInRegistries.BLOCK.getOptional(id).orElse(null);
        return s instanceof net.minecraft.world.level.block.SaplingBlock ? s : null;
    }

    private final Set<BlockPos> missedDrops = new HashSet<>();
    private int pickups;

    /** Puts a sapling where each trunk was, as long as she has some. @return a step, or null when all are done */
    private BaritoneAdapter.Task nextSapling(LocalPlayer p) {
        Level level = p.level();
        // first the saplings that fell from the leaves near the trunks
        if (pickups < 12 && !stumps.isEmpty()) {
            Set<Item> kinds = new HashSet<>();
            stumps.values().forEach(b -> kinds.add(b.asItem()));
            net.minecraft.world.entity.item.ItemEntity drop = level.getEntitiesOfClass(net.minecraft.world.entity.item.ItemEntity.class, p.getBoundingBox().inflate(12),
                    i -> i.isAlive() && kinds.contains(i.getItem().getItem()) && !missedDrops.contains(i.blockPosition())
                            && stumps.keySet().stream().anyMatch(s -> s.distSqr(i.blockPosition()) <= 64))
                    .stream().min(Comparator.comparingDouble(i -> i.distanceToSqr(p))).orElse(null);
            if (drop != null) {
                pickups++;
                missedDrops.add(drop.blockPosition());
                target = drop.blockPosition();
                JsonObject args = new JsonObject();
                args.add("pos", SnapshotCollector.pos(target));
                args.addProperty("range", 0);
                pickingUp = true;
                return baritone.create("goto", args);
            }
        }
        pickingUp = false;
        while (!stumps.isEmpty()) {
            BlockPos at = p.blockPosition();
            BlockPos q = stumps.keySet().stream().min(Comparator.comparingDouble(s -> s.distSqr(at))).orElseThrow();
            Block sap = stumps.remove(q);
            if (!level.getBlockState(q).isAir() && !level.getBlockState(q).canBeReplaced() || !level.getBlockState(q.below()).is(net.minecraft.tags.BlockTags.DIRT)) {
                continue; // something is there already, or the soil went
            }
            if (sap == Blocks.DARK_OAK_SAPLING) {
                list(q, "needs_four"); // a dark oak grows only from four
                continue;
            }
            Item item = sap.asItem();
            if (Menus.count(p, s -> s.is(item)) == 0) {
                list(q, "no_sapling");
                continue;
            }
            target = q;
            return hands.putBack((net.minecraft.world.item.BlockItem) item, q, s -> s.is(sap));
        }
        return null;
    }

    private void list(BlockPos q, String why) {
        JsonObject o = new JsonObject();
        o.add("pos", SnapshotCollector.pos(q));
        o.addProperty("why", why);
        notReplanted.add(o);
    }

    /** @return null for ores without protected places: Baritone mines those faster and they are never part of a house */
    static Pick of(BaritoneAdapter baritone, VanillaActions hands, JsonObject args) {
        List<Block> blocks = new ArrayList<>();
        JsonElement b = args.get("blocks");
        JsonArray names = new JsonArray();
        if (b instanceof JsonArray a) {
            names = a;
        } else if (b != null) {
            names.add(b);
        }
        if (names.isEmpty() || names.size() > 32) {
            throw BridgeException.badArgs("blocks must name 1 to 32 blocks");
        }
        for (JsonElement e : names) {
            ResourceLocation id = e instanceof JsonPrimitive p ? ResourceLocation.tryParse(p.getAsString()) : null;
            Block block = id == null ? null : BuiltInRegistries.BLOCK.getOptional(id).orElse(null);
            if (block == null) {
                throw BridgeException.badArgs("unknown block: " + e);
            }
            blocks.add(block);
        }
        List<BoundingBox> avoid = Built.areas(args);
        if (avoid.isEmpty() && blocks.stream().allMatch(Pick::ore)) {
            return null;
        }
        return new Pick(baritone, hands, blocks, args, avoid);
    }

    private static boolean ore(Block b) {
        return b.defaultBlockState().is(Tags.Blocks.ORES) || b == Blocks.ANCIENT_DEBRIS || BuiltInRegistries.BLOCK.getKey(b).getPath().endsWith("_ore");
    }

    private int have() {
        return mc.player.getInventory().items.stream().filter(wanted).mapToInt(ItemStack::getCount).sum();
    }

    @Override
    void start() {}

    @Override
    JsonObject tick() {
        LocalPlayer p = mc.player;
        int have = have();
        JsonObject evidence = evidence(have);
        if (planting || have - before >= count && replant && !stumps.isEmpty()) {
            if (!planting) {
                planting = true;
                if (now != null) {
                    now.end();
                    now = null;
                }
                baritone.stop();
            }
            if (now == null) {
                now = nextSapling(p);
                if (now == null) {
                    return evidence(have());
                }
                now.start();
            }
            try {
                if (now.tick() != null) {
                    if (!pickingUp) {
                        replanted++;
                    }
                    now.end();
                    now = null;
                }
            } catch (BridgeException e) {
                if (e.code.equals("NOT_IN_WORLD")) {
                    throw e;
                }
                if (!pickingUp) {
                    list(target, e.code.equals("NAV_NO_PATH") ? "unreachable" : "blocked");
                }
                now.end();
                now = null;
            }
            return null;
        }
        if (have - before >= count) {
            return evidence;
        }
        if (now == null && p.getInventory().getFreeSlot() < 0
                && p.getInventory().items.stream().noneMatch(s -> wanted.test(s) && s.getCount() < s.getMaxStackSize())) {
            throw new BridgeException("INV_FULL", "prereq", "no room for more " + itemName, evidence);
        }
        if (now == null) {
            target = next(p);
            if (target == null) {
                throw new BridgeException("NAV_NO_PATH", "ask_player", "no more " + itemName + " that she may take nearby", evidence);
            }
            tried.add(target);
            collecting = false;
            Block log = p.level().getBlockState(target).getBlock();
            if (replant && sapling(log) != null && p.level().getBlockState(target.below()).is(net.minecraft.tags.BlockTags.DIRT)) {
                stumps.put(target, sapling(log));
            }
            now = hands.dig(target);
            now.start();
            lastPos = p.position();
            still = 0;
        }
        if (p.position().distanceTo(lastPos) > 1) {
            lastPos = p.position();
            still = 0;
        } else if (!baritone.breaking() && !p.swinging && ++still > STALL_TICKS) {
            if (!collecting) {
                skip(target, "STUCK");
                failures++;
            }
            now.end();
            now = null;
            baritone.stop();
            return null;
        }
        JsonObject done;
        try {
            done = now.tick();
            if (collecting && ++collectTicks > COLLECT_TICKS) {
                done = new JsonObject();
            }
        } catch (BridgeException e) {
            if (e.code.equals("MISSING_TOOL") || e.code.equals("NOT_IN_WORLD")) {
                throw e;
            }
            done = null;
            if (!collecting) {
                skip(target, e.code);
                if (++failures >= GIVE_UP_AFTER) {
                    throw new BridgeException("NAV_NO_PATH", "ask_player", "could not reach " + GIVE_UP_AFTER + " places in a row", evidence(have()));
                }
            }
            now.end();
            now = null;
            baritone.stop();
            return null;
        }
        if (done != null) {
            now.end();
            now = null;
            if (!collecting) {
                failures = 0;
                collect(done);
            }
        }
        return null;
    }

    /** Drops that fell out of reach, as from the top of a tree: a short walk to them. */
    private void collect(JsonObject dug) {
        if (!(dug.get("onGround") instanceof JsonArray left) || left.isEmpty()) {
            return;
        }
        JsonObject first = left.get(0).getAsJsonObject();
        JsonObject args = new JsonObject();
        args.add("pos", first.get("pos"));
        args.addProperty("range", 0);
        now = baritone.create("goto", args);
        now.start();
        collecting = true;
        collectTicks = 0;
    }

    private void skip(BlockPos pos, String why) {
        unreachable.add(pos);
        if (skipped.size() < MAX_SKIPPED) {
            JsonObject o = new JsonObject();
            o.add("pos", SnapshotCollector.pos(pos));
            o.addProperty("why", why);
            skipped.add(o);
        }
    }

    private JsonObject evidence(int have) {
        JsonObject o = new JsonObject();
        o.addProperty("item", itemName);
        o.addProperty("gained", have - before);
        o.addProperty("have", have);
        if (!skipped.isEmpty()) {
            o.add("skipped", skipped);
        }
        if (kept > 0) {
            o.addProperty("leftBuilt", kept);
        }
        if (planting) {
            o.addProperty("replanted", replanted);
            o.add("notReplanted", notReplanted);
        }
        return o;
    }

    /** The nearest block she may take; ones in the open first, since tunnelling to them takes long. */
    private BlockPos next(LocalPlayer p) {
        Level level = p.level();
        BlockPos at = p.blockPosition();
        List<BlockPos> found = new ArrayList<>();
        int minY = Math.max(level.getMinBuildHeight(), at.getY() - 24);
        int maxY = Math.min(level.getMaxBuildHeight() - 1, at.getY() + 32);
        ChunkPos c = new ChunkPos(at);
        for (int cx = c.x - RADIUS / 16; cx <= c.x + RADIUS / 16; cx++) {
            for (int cz = c.z - RADIUS / 16; cz <= c.z + RADIUS / 16; cz++) {
                if (!(level.getChunk(cx, cz, ChunkStatus.FULL, false) instanceof LevelChunk chunk)) {
                    continue;
                }
                LevelChunkSection[] sections = chunk.getSections();
                for (int i = 0; i < sections.length; i++) {
                    int baseY = chunk.getSectionYFromSectionIndex(i) << 4;
                    if (baseY + 15 < minY || baseY > maxY || sections[i].hasOnlyAir()
                            || !sections[i].maybeHas(s -> blocks.contains(s.getBlock()))) {
                        continue;
                    }
                    for (int y = Math.max(baseY, minY); y <= Math.min(baseY + 15, maxY); y++) {
                        for (int x = 0; x < 16; x++) {
                            for (int z = 0; z < 16; z++) {
                                if (blocks.contains(sections[i].getBlockState(x, y - baseY, z).getBlock())) {
                                    BlockPos q = new BlockPos((cx << 4) + x, y, (cz << 4) + z);
                                    if (!tried.contains(q) && q.distSqr(at) <= (long) RADIUS * RADIUS) {
                                        found.add(q);
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        found.sort(Comparator.comparingDouble(q -> Math.sqrt(q.distSqr(at)) + (open(level, q) ? 0 : 6)));
        for (BlockPos q : found) {
            if (Built.inside(avoid, q) || unreachable.stream().anyMatch(u -> u.distSqr(q) <= 4)) {
                continue;
            }
            if (!Built.free(level, q)) {
                tried.add(q);
                kept++;
                continue;
            }
            return q;
        }
        return null;
    }

    private static boolean open(Level level, BlockPos q) {
        for (Direction d : Direction.values()) {
            if (Terrain.open(level, q.relative(d))) {
                return true;
            }
        }
        return false;
    }

    @Override
    void interrupted() {
        if (now != null) {
            now.interrupted();
        }
    }

    @Override
    void end() {
        if (now != null) {
            now.end();
            now = null;
        }
    }

    @Override
    boolean isMovement() {
        return now != null && now.isMovement();
    }

    @Override
    int defaultTimeoutSec() {
        return 600;
    }
}
