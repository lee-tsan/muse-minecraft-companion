package com.dahye.bridge;

import baritone.api.pathing.goals.GoalXZ;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.LevelChunkSection;
import net.minecraft.world.level.chunk.status.ChunkStatus;

/**
 * {@code explore}: walks out in a square spiral until she sees a kind of structure. The client is not told where
 * structures are, so she knows one by blocks only it has (a bell, nether bricks, a trial spawner) or by who lives there.
 */
final class Explorer extends BaritoneAdapter.Task {
    /** Blocks that give a structure away, and how many of them are needed; optionally the entity type that does. */
    private record Sign(Set<Block> blocks, int need, int maxY, String entity, int entities) {}

    static final Map<String, Sign> SIGNS = new TreeMap<>(Map.ofEntries(
            Map.entry("village", new Sign(Set.of(Blocks.BELL), 1, 999, "villager", 2)),
            Map.entry("mineshaft", new Sign(Set.of(Blocks.RAIL), 8, 60, null, 0)),
            Map.entry("fortress", new Sign(Set.of(Blocks.NETHER_BRICKS, Blocks.NETHER_BRICK_FENCE), 30, 999, null, 0)),
            Map.entry("bastion", new Sign(Set.of(Blocks.GILDED_BLACKSTONE, Blocks.POLISHED_BLACKSTONE_BRICKS, Blocks.CRACKED_POLISHED_BLACKSTONE_BRICKS), 30, 999, null, 0)),
            Map.entry("stronghold", new Sign(Set.of(Blocks.END_PORTAL_FRAME, Blocks.INFESTED_STONE_BRICKS), 1, 999, null, 0)),
            Map.entry("monument", new Sign(Set.of(Blocks.PRISMARINE_BRICKS, Blocks.DARK_PRISMARINE, Blocks.SEA_LANTERN), 20, 999, null, 0)),
            Map.entry("desert_pyramid", new Sign(Set.of(Blocks.ORANGE_TERRACOTTA, Blocks.BLUE_TERRACOTTA), 6, 999, null, 0)),
            Map.entry("jungle_temple", new Sign(Set.of(Blocks.TRIPWIRE_HOOK, Blocks.CHISELED_STONE_BRICKS), 4, 999, null, 0)),
            Map.entry("ruined_portal", new Sign(Set.of(Blocks.CRYING_OBSIDIAN), 1, 999, null, 0)),
            Map.entry("ancient_city", new Sign(Set.of(Blocks.REINFORCED_DEEPSLATE, Blocks.SCULK_SHRIEKER), 3, 999, null, 0)),
            Map.entry("trial_chambers", new Sign(Set.of(Blocks.TRIAL_SPAWNER, Blocks.VAULT), 1, 999, null, 0)),
            Map.entry("outpost", new Sign(Set.of(), 0, 999, "pillager", 2))));

    private static final int LEG = 64; // between the turns of the spiral
    private static final int SCAN_TICKS = 40;
    private static final int LEG_TICKS = 20 * 90; // a waypoint she cannot reach is skipped

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final String find;
    private final Sign sign;
    private final int radius;
    private final List<BlockPos> exclude = new ArrayList<>();
    private final BlockPos origin;
    private int leg; // which leg of the spiral
    private int step; // waypoints done on this leg
    private int[] at;
    private int legTicks;
    private int ticks;
    private int waypoints;
    private int skipped;
    private double farthest;

    Explorer(BaritoneAdapter baritone, JsonObject args) {
        this.baritone = baritone;
        find = BaritoneAdapter.Args.string(args, "find");
        sign = SIGNS.get(find);
        if (sign == null) {
            throw BridgeException.badArgs("find must be one of " + String.join(", ", SIGNS.keySet()));
        }
        radius = BaritoneAdapter.Args.integer(args, "radius", 256, 32, 2048);
        if (args.get("exclude") instanceof JsonArray a) {
            for (JsonElement e : a) {
                JsonObject o = new JsonObject();
                o.add("p", e);
                exclude.add(BaritoneAdapter.Args.pos(o, "p"));
            }
        }
        origin = mc.player.blockPosition();
        at = new int[] {origin.getX(), origin.getZ()};
    }

    @Override
    void start() {
        legTicks = 0;
        walk();
    }

    private void walk() {
        baritone.walkTo(new GoalXZ(at[0], at[1]));
    }

    /** The next corner of the square spiral: legs of 1, 1, 2, 2, 3, 3... steps, turning right each time. */
    private boolean nextWaypoint() {
        int[][] dirs = {{1, 0}, {0, 1}, {-1, 0}, {0, -1}};
        int len = leg / 2 + 1;
        if (++step > len) {
            step = 1;
            leg++;
        }
        int[] d = dirs[leg % 4];
        at = new int[] {at[0] + d[0] * LEG, at[1] + d[1] * LEG};
        waypoints++;
        return Math.max(Math.abs(at[0] - origin.getX()), Math.abs(at[1] - origin.getZ())) <= radius;
    }

    @Override
    JsonObject progress() {
        JsonObject o = new JsonObject();
        o.addProperty("find", find);
        o.addProperty("waypoints", waypoints);
        o.addProperty("farthest", (int) farthest);
        return o;
    }

    @Override
    JsonObject tick() {
        LocalPlayer p = mc.player;
        farthest = Math.max(farthest, Math.sqrt(p.blockPosition().distSqr(origin)));
        if (ticks++ % SCAN_TICKS == 0) {
            JsonObject found = scan(p);
            if (found != null) {
                baritone.stop();
                return found;
            }
        }
        legTicks++;
        boolean there = Math.hypot(p.getX() - at[0], p.getZ() - at[1]) < 6;
        if (there || !baritone.walking() && legTicks > 40 || legTicks > LEG_TICKS) {
            if (!there) {
                skipped++;
            }
            if (!nextWaypoint()) {
                baritone.stop();
                JsonObject o = progress();
                o.addProperty("skipped", skipped);
                throw new BridgeException("NO_TARGET", "ask_player", "no " + find + " within " + radius + " blocks", o);
            }
            legTicks = 0;
            walk();
        }
        return null;
    }

    /** Looks through the loaded chunks around her for the signs. */
    private JsonObject scan(LocalPlayer p) {
        Level level = p.level();
        Map<String, Integer> counted = new TreeMap<>();
        long sx = 0, sy = 0, sz = 0;
        int n = 0;
        if (!sign.blocks().isEmpty()) {
            ChunkPos c = new ChunkPos(p.blockPosition());
            int r = Math.max(2, mc.options.getEffectiveRenderDistance());
            for (int cx = c.x - r; cx <= c.x + r; cx++) {
                for (int cz = c.z - r; cz <= c.z + r; cz++) {
                    if (!(level.getChunk(cx, cz, ChunkStatus.FULL, false) instanceof LevelChunk chunk)) {
                        continue;
                    }
                    LevelChunkSection[] sections = chunk.getSections();
                    for (int i = 0; i < sections.length; i++) {
                        int baseY = chunk.getSectionYFromSectionIndex(i) << 4;
                        if (baseY > sign.maxY() || sections[i].hasOnlyAir() || !sections[i].maybeHas(s -> sign.blocks().contains(s.getBlock()))) {
                            continue;
                        }
                        for (int y = 0; y < 16 && baseY + y <= sign.maxY(); y++) {
                            for (int x = 0; x < 16; x++) {
                                for (int z = 0; z < 16; z++) {
                                    Block b = sections[i].getBlockState(x, y, z).getBlock();
                                    if (sign.blocks().contains(b)) {
                                        BlockPos q = new BlockPos((cx << 4) + x, baseY + y, (cz << 4) + z);
                                        if (excluded(q)) {
                                            continue;
                                        }
                                        counted.merge(SnapshotCollector.shortName(BuiltInRegistries.BLOCK.getKey(b)), 1, Integer::sum);
                                        sx += q.getX();
                                        sy += q.getY();
                                        sz += q.getZ();
                                        n++;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        int people = 0;
        if (sign.entity() != null) {
            for (Entity e : mc.level.entitiesForRendering()) {
                if (BuiltInRegistries.ENTITY_TYPE.getKey(e.getType()).getPath().contains(sign.entity()) && !excluded(e.blockPosition())) {
                    people++;
                    if (n == 0 || sign.blocks().isEmpty()) {
                        sx += e.getBlockX();
                        sy += e.getBlockY();
                        sz += e.getBlockZ();
                        n++;
                    }
                }
            }
        }
        boolean byBlocks = !sign.blocks().isEmpty() && counted.values().stream().mapToInt(Integer::intValue).sum() >= sign.need();
        boolean byPeople = sign.entity() != null && people >= sign.entities();
        if (!byBlocks && !byPeople || n == 0) {
            return null;
        }
        BlockPos centre = new BlockPos((int) (sx / n), (int) (sy / n), (int) (sz / n));
        JsonObject o = new JsonObject();
        o.addProperty("found", find);
        o.add("pos", SnapshotCollector.pos(centre));
        o.addProperty("distance", (int) Math.sqrt(centre.distSqr(p.blockPosition())));
        o.addProperty("fromStart", (int) Math.sqrt(centre.distSqr(origin)));
        JsonObject m = new JsonObject();
        counted.forEach(m::addProperty);
        if (sign.entity() != null) {
            m.addProperty(sign.entity(), people);
        }
        o.add("signs", m);
        o.addProperty("waypoints", waypoints);
        return o;
    }

    private boolean excluded(BlockPos q) {
        for (BlockPos e : exclude) {
            if (Math.abs(e.getX() - q.getX()) <= 96 && Math.abs(e.getZ() - q.getZ()) <= 96) {
                return true;
            }
        }
        return false;
    }

    @Override
    void end() {
        baritone.stop();
    }

    @Override
    int defaultTimeoutSec() {
        return Math.min(3600, 120 + radius * 3);
    }
}
