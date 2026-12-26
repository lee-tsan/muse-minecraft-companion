package com.dahye.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.tags.ItemTags;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.AttachedStemBlock;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.CocoaBlock;
import net.minecraft.world.level.block.CropBlock;
import net.minecraft.world.level.block.HorizontalDirectionalBlock;
import net.minecraft.world.level.block.NetherWartBlock;
import net.minecraft.world.level.block.SweetBerryBushBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.levelgen.structure.BoundingBox;
import net.minecraft.world.phys.BlockHitResult;

/** Harvesting ripe crops and planting, like a careful farmer: nothing unripe, nothing protected, and seeds go back. */
final class Farm {
    private Farm() {}

    private static final double REACH = 4.4;
    private static final int MAX_LISTED = 24;

    /** The crop's name in requests, and what grows it again. */
    private static final Map<String, Block> CROPS = new LinkedHashMap<>();
    private static final Map<Block, Item> SEEDS = new LinkedHashMap<>();

    static {
        CROPS.put("wheat", Blocks.WHEAT);
        CROPS.put("carrots", Blocks.CARROTS);
        CROPS.put("potatoes", Blocks.POTATOES);
        CROPS.put("beetroots", Blocks.BEETROOTS);
        CROPS.put("nether_wart", Blocks.NETHER_WART);
        CROPS.put("sugar_cane", Blocks.SUGAR_CANE);
        CROPS.put("melon", Blocks.MELON);
        CROPS.put("pumpkin", Blocks.PUMPKIN);
        CROPS.put("cocoa", Blocks.COCOA);
        CROPS.put("sweet_berry_bush", Blocks.SWEET_BERRY_BUSH);
        SEEDS.put(Blocks.WHEAT, Items.WHEAT_SEEDS);
        SEEDS.put(Blocks.CARROTS, Items.CARROT);
        SEEDS.put(Blocks.POTATOES, Items.POTATO);
        SEEDS.put(Blocks.BEETROOTS, Items.BEETROOT_SEEDS);
        SEEDS.put(Blocks.NETHER_WART, Items.NETHER_WART);
        SEEDS.put(Blocks.COCOA, Items.COCOA_BEANS);
    }

    /** What plant puts where: farmland crops, and the ones that go straight on the ground. */
    private static final Map<Item, Block> PLANTS = Map.of(Items.WHEAT_SEEDS, Blocks.WHEAT, Items.CARROT, Blocks.CARROTS, Items.POTATO, Blocks.POTATOES,
            Items.BEETROOT_SEEDS, Blocks.BEETROOTS, Items.NETHER_WART, Blocks.NETHER_WART, Items.SUGAR_CANE, Blocks.SUGAR_CANE,
            Items.SWEET_BERRIES, Blocks.SWEET_BERRY_BUSH);

    private static BoundingBox area(JsonObject args, LocalPlayer p, boolean required) {
        if (args.has("from") || args.has("to") || required) {
            BoundingBox b = BoundingBox.fromCorners(BaritoneAdapter.Args.pos(args, "from"), BaritoneAdapter.Args.pos(args, "to"));
            if (b.getXSpan() > 97 || b.getZSpan() > 97 || b.getYSpan() > 32) {
                throw BridgeException.badArgs("from and to may be at most 97 apart, and 32 in height");
            }
            return b;
        }
        int r = BaritoneAdapter.Args.integer(args, "range", 24, 1, 48);
        BlockPos at = p.blockPosition();
        return new BoundingBox(at.getX() - r, at.getY() - 6, at.getZ() - r, at.getX() + r, at.getY() + 6, at.getZ() + r);
    }

    private static void list(JsonArray out, BlockPos pos, String why) {
        if (out.size() < MAX_LISTED) {
            JsonObject o = new JsonObject();
            o.add("pos", SnapshotCollector.pos(pos));
            o.addProperty("why", why);
            out.add(o);
        }
    }

    /** A right click on a block with something in the hand, from where it can be reached. */
    private static final class Click extends BaritoneAdapter.Task {
        private final Reach reach;
        private final Predicate<ItemStack> hold;
        private int tries;

        Click(BaritoneAdapter baritone, BlockPos pos, Predicate<ItemStack> hold, boolean top) {
            reach = new Reach(baritone, pos, REACH, top ? Reach.onTopOf(pos) : Reach.at(pos));
            this.hold = hold;
        }

        @Override
        void start() {}

        @Override
        JsonObject tick() {
            LocalPlayer p = Minecraft.getInstance().player;
            BlockHitResult hit = reach.tick();
            if (hit == null) {
                return null;
            }
            if (hold != null && !Menus.hold(p, hold)) {
                throw new BridgeException("MISSING_MATERIAL", "prereq", "nothing to hold for it");
            }
            if (Minecraft.getInstance().gameMode.useItemOn(p, InteractionHand.MAIN_HAND, hit).consumesAction()) {
                p.swing(InteractionHand.MAIN_HAND);
                return new JsonObject();
            }
            if (++tries > 3) {
                throw new BridgeException("VERIFY_MISMATCH", "retry", "the click had no effect");
            }
            return null;
        }
    }

    /** Runs one small step after the other, and keeps Baritone off the crops while walking. */
    private abstract static class Steps extends BaritoneAdapter.Task {
        final Minecraft mc = Minecraft.getInstance();
        final BaritoneAdapter baritone;
        final VanillaActions hands;
        final List<BoundingBox> avoid;
        final Map<String, Integer> before;
        BaritoneAdapter.Task now;
        private boolean keptOff;
        private boolean spared;

        Steps(BaritoneAdapter baritone, VanillaActions hands, JsonObject args) {
            this.baritone = baritone;
            this.hands = hands;
            avoid = Built.areas(args);
            before = SnapshotCollector.inventory(mc.player);
        }

        /** Starts a step; on paths first, and only when that fails among the crops, where a jump would trample the farmland. */
        void begin(BaritoneAdapter.Task step, boolean amongCrops) {
            if (!spared) {
                spared = true;
                baritone.sparesField(true);
            }
            keep(!amongCrops);
            now = step;
            now.start();
        }

        void keep(boolean off) {
            if (off != keptOff) {
                keptOff = off;
                baritone.keepOffCrops(off);
            }
        }

        /** @return the step's evidence, or null while it runs; a failed step comes as an exception */
        JsonObject step() {
            JsonObject done = now.tick();
            if (done != null) {
                now.end();
                now = null;
            }
            return done;
        }

        void drop() {
            if (now != null) {
                now.end();
                now = null;
            }
            baritone.stop();
        }

        JsonObject gained() {
            JsonObject gained = new JsonObject();
            SnapshotCollector.inventoryDelta(before, SnapshotCollector.inventory(mc.player)).asMap().forEach((item, n) -> {
                if (n.getAsInt() > 0) {
                    gained.add(item, n);
                }
            });
            return gained;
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
            keep(false);
            if (spared) {
                spared = false;
                baritone.sparesField(false);
            }
        }

        @Override
        boolean isMovement() {
            return now != null && now.isMovement();
        }

        @Override
        int defaultTimeoutSec() {
            return 900;
        }
    }

    static final class Harvest extends Steps {
        private static final int COLLECT_TICKS = 100; // for one walk to drops
        private final Set<Block> crops = new HashSet<>();
        private final BoundingBox box;
        private final boolean replant;
        private final Map<String, Integer> harvested = new LinkedHashMap<>();
        private final JsonArray notReplanted = new JsonArray();
        private final JsonArray skipped = new JsonArray();
        private final Set<BlockPos> done = new HashSet<>();
        /** Cut cells and what grew there, to sow again after the drops are collected. */
        private final Map<BlockPos, BlockState> toSow = new LinkedHashMap<>();
        private final Set<BlockPos> missed = new HashSet<>(); // drops she could not get to
        private int replanted;
        private int young;
        private BlockPos target;
        private BlockState wasState;
        private boolean amongCrops;
        private int pieces;
        private int phase; // 0 cutting, 1 collecting, 2 sowing
        private int stepTicks;

        Harvest(BaritoneAdapter baritone, VanillaActions hands, JsonObject args) {
            super(baritone, hands, args);
            if (args.has("crop")) {
                for (JsonElement e : args.get("crop").isJsonArray() ? args.getAsJsonArray("crop") : List.of(args.get("crop"))) {
                    Block b = CROPS.get(e.getAsString().replace("minecraft:", ""));
                    if (b == null) {
                        throw BridgeException.badArgs("crop must be one of " + String.join(", ", CROPS.keySet()));
                    }
                    crops.add(b);
                }
            } else {
                crops.addAll(CROPS.values());
            }
            box = area(args, mc.player, false);
            replant = !args.has("replant") || args.get("replant").getAsBoolean();
            if (scan(true).isEmpty()) {
                JsonObject o = new JsonObject();
                o.addProperty("young", young);
                BlockPos nearest = scan(false).stream().findFirst().orElse(null);
                if (nearest != null) {
                    o.add("nearest", SnapshotCollector.pos(nearest));
                }
                throw new BridgeException("NO_TARGET", "ask_player", "nothing is ripe here", o);
            }
        }

        @Override
        void start() {}

        /** Ripe crops nearest first; with ripe false, any crop. Counts the young ones on the way. */
        private List<BlockPos> scan(boolean ripe) {
            Level level = mc.player.level();
            BlockPos at = mc.player.blockPosition();
            List<BlockPos> out = new ArrayList<>();
            young = 0;
            for (BlockPos q : BlockPos.betweenClosed(box.minX(), box.minY(), box.minZ(), box.maxX(), box.maxY(), box.maxZ())) {
                BlockState s = level.getBlockState(q);
                if (!crops.contains(s.getBlock()) || Built.inside(avoid, q) || done.contains(q)) {
                    continue;
                }
                Boolean r = ripe(level, q, s);
                if (r == null) {
                    continue;
                }
                if (!r) {
                    young++;
                }
                if (r || !ripe) {
                    out.add(q.immutable());
                }
            }
            out.sort(java.util.Comparator.comparingDouble(q -> q.distSqr(at)));
            return out;
        }

        /** @return null for what is not a crop to take at all, such as the bottom of sugar cane or a lone pumpkin */
        private static Boolean ripe(Level level, BlockPos q, BlockState s) {
            Block b = s.getBlock();
            if (b instanceof CropBlock crop) {
                return crop.isMaxAge(s);
            }
            if (b instanceof NetherWartBlock) {
                return s.getValue(NetherWartBlock.AGE) >= 3;
            }
            if (b instanceof CocoaBlock) {
                return s.getValue(CocoaBlock.AGE) >= 2;
            }
            if (b instanceof SweetBerryBushBlock) {
                return s.getValue(SweetBerryBushBlock.AGE) >= 2;
            }
            if (b == Blocks.SUGAR_CANE) {
                boolean onCane = level.getBlockState(q.below()).is(Blocks.SUGAR_CANE);
                if (onCane && level.getBlockState(q.below(2)).is(Blocks.SUGAR_CANE)) {
                    return null; // it comes off with the one below
                }
                return onCane ? Boolean.TRUE : level.getBlockState(q.above()).is(Blocks.SUGAR_CANE) ? null : Boolean.FALSE;
            }
            if (b == Blocks.MELON || b == Blocks.PUMPKIN) {
                for (Direction d : Direction.Plane.HORIZONTAL) {
                    BlockState stem = level.getBlockState(q.relative(d));
                    if (stem.getBlock() instanceof AttachedStemBlock && stem.getValue(HorizontalDirectionalBlock.FACING) == d.getOpposite()) {
                        return true;
                    }
                }
                return null; // not grown on a stem: somebody put it there
            }
            return null;
        }

        private BaritoneAdapter.Task cut(BlockPos q, Block b) {
            return b == Blocks.SWEET_BERRY_BUSH ? new Click(baritone, q, null, false) : hands.digQuick(q);
        }

        @Override
        JsonObject tick() {
            if (now == null && !next()) {
                return evidence();
            }
            JsonObject r;
            try {
                r = step();
                if (r == null && phase == 1 && ++stepTicks > COLLECT_TICKS) {
                    drop();
                    missed.add(target);
                    return null;
                }
            } catch (BridgeException e) {
                if (e.code.equals("NOT_IN_WORLD")) {
                    throw e;
                }
                drop();
                if (!amongCrops && phase != 1) {
                    amongCrops = true; // once more, walking among the crops
                    begin(phase == 0 ? cut(target, wasState.getBlock()) : sow(target, wasState), true);
                    return null;
                }
                if (phase == 0) {
                    list(skipped, target, e.code);
                    done.add(target);
                } else if (phase == 1) {
                    missed.add(target);
                } else {
                    list(notReplanted, target, e.code.equals("MISSING_MATERIAL") ? "no_seed" : e.code.equals("NAV_NO_PATH") ? "unreachable" : "blocked");
                }
                return null;
            }
            if (r != null && phase == 0) {
                Block b = wasState.getBlock();
                harvested.merge(SnapshotCollector.shortName(BuiltInRegistries.BLOCK.getKey(b)), Math.max(1, pieces), Integer::sum);
                done.add(target);
                if (replant && SEEDS.containsKey(b)) {
                    toSow.put(target, wasState);
                }
            } else if (r != null && phase == 2) {
                replanted++;
            }
            return null;
        }

        /** Starts the next step. @return false when all is done */
        private boolean next() {
            LocalPlayer p = mc.player;
            amongCrops = false;
            stepTicks = 0;
            if (phase == 0) {
                List<BlockPos> ripe = scan(true);
                if (!ripe.isEmpty()) {
                    target = ripe.getFirst();
                    wasState = p.level().getBlockState(target);
                    pieces = 0;
                    while (wasState.is(Blocks.SUGAR_CANE) && p.level().getBlockState(target.above(pieces)).is(Blocks.SUGAR_CANE)) {
                        pieces++;
                    }
                    begin(cut(target, wasState.getBlock()), false);
                    return true;
                }
                phase = 1;
            }
            if (phase == 1) {
                net.minecraft.world.phys.AABB area = new net.minecraft.world.phys.AABB(box.minX(), box.minY(), box.minZ(), box.maxX() + 1, box.maxY() + 1, box.maxZ() + 1).inflate(3);
                var drop = p.level().getEntitiesOfClass(net.minecraft.world.entity.item.ItemEntity.class, area, i -> i.isAlive() && !missed.contains(i.blockPosition()))
                        .stream().min(java.util.Comparator.comparingDouble(i -> i.distanceToSqr(p))).orElse(null);
                if (drop != null) {
                    target = drop.blockPosition();
                    JsonObject args = new JsonObject();
                    args.add("pos", SnapshotCollector.pos(target));
                    args.addProperty("range", 0);
                    begin(baritone.create("goto", args), false);
                    return true;
                }
                phase = 2;
            }
            while (!toSow.isEmpty()) {
                BlockPos at = p.blockPosition();
                target = toSow.keySet().stream().min(java.util.Comparator.comparingDouble(q -> q.distSqr(at))).orElseThrow();
                wasState = toSow.remove(target);
                Item seed = SEEDS.get(wasState.getBlock());
                if (!p.level().getBlockState(target).isAir()) {
                    continue; // something grows there already
                }
                if (Menus.count(p, s -> s.is(seed)) == 0) {
                    list(notReplanted, target, "no_seed");
                    continue;
                }
                try {
                    begin(sow(target, wasState), false);
                    return true;
                } catch (BridgeException e) {
                    list(notReplanted, target, "no_seed");
                }
            }
            return false;
        }

        private BaritoneAdapter.Task sow(BlockPos q, BlockState old) {
            Predicate<BlockState> same = old.is(Blocks.COCOA)
                    ? s -> s.is(Blocks.COCOA) && s.getValue(HorizontalDirectionalBlock.FACING) == old.getValue(HorizontalDirectionalBlock.FACING)
                    : s -> s.is(old.getBlock());
            return hands.putBack((BlockItem) SEEDS.get(old.getBlock()), q, same);
        }

        private JsonObject evidence() {
            JsonObject o = new JsonObject();
            JsonObject h = new JsonObject();
            harvested.forEach(h::addProperty);
            o.add("harvested", h);
            o.add("gained", gained());
            o.addProperty("replanted", replanted);
            scan(false);
            o.addProperty("young", young);
            o.add("notReplanted", notReplanted);
            if (!skipped.isEmpty()) {
                o.add("skipped", skipped);
            }
            return o;
        }
    }

    /** {@code bone_meal}: bone meal on the crops and saplings in a box (or around her) until they are grown or it runs out. */
    static final class Grow extends Steps {
        private static final int PER_TARGET = 12;
        private final BoundingBox box;
        private final int count;
        private final int had;
        private final Set<BlockPos> touched = new HashSet<>();
        private final Set<BlockPos> done = new HashSet<>();
        private final Map<BlockPos, Integer> clicks = new java.util.HashMap<>();
        private final JsonArray notGrown = new JsonArray();
        private BlockPos target;

        Grow(BaritoneAdapter baritone, VanillaActions hands, JsonObject args) {
            super(baritone, hands, args);
            JsonObject a = args;
            if (!args.has("from") && !args.has("range")) {
                a = args.deepCopy();
                a.addProperty("range", 8);
            }
            box = area(a, mc.player, false);
            count = BaritoneAdapter.Args.integer(args, "count", 64, 1, 256);
            had = meal();
            if (had == 0) {
                throw VanillaActions.missing(Items.BONE_MEAL, 1);
            }
            if (next() == null) {
                throw new BridgeException("NO_TARGET", "ask_player", "nothing here that bone meal would grow");
            }
        }

        private int meal() {
            return Menus.count(mc.player, s -> s.is(Items.BONE_MEAL));
        }

        static boolean grows(Level level, BlockPos q, BlockState s) {
            Block b = s.getBlock();
            boolean kind = b instanceof CropBlock || b instanceof net.minecraft.world.level.block.StemBlock || b instanceof net.minecraft.world.level.block.SaplingBlock
                    || b instanceof net.minecraft.world.level.block.CocoaBlock || b instanceof net.minecraft.world.level.block.SweetBerryBushBlock;
            return kind && b instanceof net.minecraft.world.level.block.BonemealableBlock m && m.isValidBonemealTarget(level, q, s);
        }

        private BlockPos next() {
            Level level = mc.player.level();
            BlockPos at = mc.player.blockPosition();
            BlockPos best = null;
            for (BlockPos q : BlockPos.betweenClosed(box.minX(), box.minY(), box.minZ(), box.maxX(), box.maxY(), box.maxZ())) {
                if (done.contains(q) || Built.inside(avoid, q) || !grows(level, q, level.getBlockState(q))) {
                    continue;
                }
                if (best == null || q.distSqr(at) < best.distSqr(at)) {
                    best = q.immutable();
                }
            }
            return best;
        }

        @Override
        void start() {}

        @Override
        JsonObject progress() {
            JsonObject o = new JsonObject();
            o.addProperty("used", had - meal());
            return o;
        }

        @Override
        JsonObject tick() {
            if (now == null) {
                if (meal() == 0 || had - meal() >= count) {
                    return evidence();
                }
                target = next();
                if (target == null) {
                    return evidence();
                }
                touched.add(target);
                if (clicks.merge(target, 1, Integer::sum) > PER_TARGET) {
                    done.add(target);
                    list(notGrown, target, "still_growing");
                    return null;
                }
                begin(new Click(baritone, target, s -> s.is(Items.BONE_MEAL), false), false);
            }
            try {
                step();
            } catch (BridgeException e) {
                if (e.code.equals("NOT_IN_WORLD")) {
                    throw e;
                }
                drop();
                done.add(target);
                list(notGrown, target, e.code.equals("NAV_NO_PATH") ? "unreachable" : "blocked");
            }
            return null;
        }

        private JsonObject evidence() {
            Level level = mc.player.level();
            JsonObject o = new JsonObject();
            o.addProperty("used", had - meal());
            o.addProperty("grown", (int) touched.stream().filter(q -> !grows(level, q, level.getBlockState(q))).count());
            o.addProperty("left", meal());
            o.add("notGrown", notGrown);
            return o;
        }
    }

    static final class Plant extends Steps {
        private final Item item;
        private final Block crop;
        private final BoundingBox box;
        private final Set<BlockPos> done = new HashSet<>();
        private final JsonArray notPlanted = new JsonArray();
        private final Set<BlockPos> later = new HashSet<>(); // she stood in the way, or a drop did: once more at the end
        private boolean secondPass;
        private int planted;
        private int tilled;
        private BlockPos target;
        private boolean tilling;

        Plant(BaritoneAdapter baritone, VanillaActions hands, JsonObject args) {
            super(baritone, hands, args);
            item = BaritoneAdapter.Args.item(args, "item");
            crop = PLANTS.get(item);
            if (crop == null) {
                throw BridgeException.badArgs("item must be one of wheat_seeds, carrot, potato, beetroot_seeds, nether_wart, sugar_cane, sweet_berries");
            }
            box = area(args, mc.player, true);
            if (Menus.count(mc.player, s -> s.is(item)) == 0) {
                JsonObject o = new JsonObject();
                JsonArray need = new JsonArray();
                JsonObject n = new JsonObject();
                n.addProperty("item", SnapshotCollector.shortName(BuiltInRegistries.ITEM.getKey(item)));
                n.addProperty("count", 1);
                need.add(n);
                o.add("need", need);
                throw new BridgeException("MISSING_MATERIAL", "prereq", "nothing to plant", o);
            }
            if (needsFarmland() && next() != null && !hasHoe() && cells().stream().anyMatch(q -> tillable(mc.player.level().getBlockState(q)))) {
                JsonObject o = new JsonObject();
                o.addProperty("tool", "hoe");
                throw new BridgeException("MISSING_TOOL", "prereq", "a hoe is needed to make farmland", o);
            }
        }

        @Override
        void start() {}

        private boolean needsFarmland() {
            return crop instanceof CropBlock;
        }

        private boolean hasHoe() {
            return Menus.count(mc.player, s -> s.is(ItemTags.HOES)) > 0;
        }

        private static boolean tillable(BlockState s) {
            return s.is(Blocks.DIRT) || s.is(Blocks.GRASS_BLOCK) || s.is(Blocks.DIRT_PATH);
        }

        /** The ground cells of the box where it could grow: soil with room above. */
        private List<BlockPos> cells() {
            Level level = mc.player.level();
            List<BlockPos> out = new ArrayList<>();
            for (BlockPos q : BlockPos.betweenClosed(box.minX(), box.minY(), box.minZ(), box.maxX(), box.maxY(), box.maxZ())) {
                if (done.contains(q) || !secondPass && later.contains(q) || Built.inside(avoid, q) || Built.inside(avoid, q.above()) || !level.getBlockState(q.above()).isAir()) {
                    continue;
                }
                BlockState s = level.getBlockState(q);
                boolean soil = needsFarmland() ? s.is(Blocks.FARMLAND) || tillable(s)
                        : crop == Blocks.NETHER_WART ? s.is(Blocks.SOUL_SAND)
                        : crop == Blocks.SUGAR_CANE ? s.is(net.minecraft.tags.BlockTags.DIRT) || s.is(net.minecraft.tags.BlockTags.SAND)
                        : s.is(net.minecraft.tags.BlockTags.DIRT) || s.is(Blocks.FARMLAND);
                if (soil) {
                    out.add(q.immutable());
                }
            }
            return out;
        }

        private BlockPos next() {
            BlockPos at = mc.player.blockPosition();
            return cells().stream().min(java.util.Comparator.comparingDouble(q -> q.distSqr(at))).orElse(null);
        }

        @Override
        JsonObject tick() {
            if (now == null) {
                if (Menus.count(mc.player, s -> s.is(item)) == 0) {
                    return evidence(); // all planted that she had
                }
                target = next();
                if (target == null && !secondPass && !later.isEmpty()) {
                    secondPass = true;
                    target = next();
                }
                if (target == null) {
                    return evidence();
                }
                BlockState s = mc.player.level().getBlockState(target);
                tilling = needsFarmland() && !s.is(Blocks.FARMLAND);
                if (tilling && !hasHoe()) {
                    list(notPlanted, target, "no_hoe");
                    done.add(target);
                    return null;
                }
                try {
                    begin(tilling ? new Click(baritone, target, i -> i.is(ItemTags.HOES), true) : hands.putBack((BlockItem) item, target.above(), x -> x.is(crop)), false);
                } catch (BridgeException e) {
                    list(notPlanted, target, e.code);
                    done.add(target);
                    return null;
                }
            }
            JsonObject r;
            try {
                r = step();
            } catch (BridgeException e) {
                if (e.code.equals("NOT_IN_WORLD")) {
                    throw e;
                }
                drop();
                if (!secondPass && later.add(target)) {
                    return null;
                }
                list(notPlanted, target, e.code.equals("NAV_NO_PATH") ? "unreachable" : "blocked");
                done.add(target);
                return null;
            }
            if (r != null) {
                if (tilling) {
                    tilled++; // the seed goes in next time round, as the cell is farmland now
                } else {
                    planted++;
                    done.add(target);
                }
            }
            return null;
        }

        private JsonObject evidence() {
            JsonObject o = new JsonObject();
            o.addProperty("planted", planted);
            o.addProperty("tilled", tilled);
            o.add("notPlanted", notPlanted);
            o.addProperty("left", Menus.count(mc.player, s -> s.is(item)));
            return o;
        }
    }
}
