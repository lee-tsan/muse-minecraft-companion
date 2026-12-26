package com.dahye.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.levelgen.structure.BoundingBox;

/**
 * Empties a box of blocks with Baritone's builder: {@code clear_area} for a box given by two corners, {@code tunnel} for
 * a passage straight ahead. Torches go up by themselves where it is dark. Containers and anything somebody built inside
 * the box need {@code confirmed: true}, and a box that reaches into a protected area is refused.
 */
final class Clearing extends BaritoneAdapter.Task {
    static final int MAX_VOLUME = 32 * 32 * 16;
    private static final int STALL_TICKS = 20 * 20;

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final BlockPos min;
    private final BlockPos max;
    private final int volume;
    private final int before;
    private int ticks;
    private int best;
    private int stalled;
    private int restarts;
    private final Map<String, Integer> invBefore;
    /** Baritone's builder stops reaching for blocks some way off, so the box goes in slices of 4, nearest first. */
    private final List<BlockPos[]> slices = new ArrayList<>();
    private int slice;
    private int sliceTries;
    private boolean approaching;
    private boolean sweeping;
    private net.minecraft.world.entity.item.ItemEntity drop;
    private int dropTicks;
    private int sweepTicks;
    private final java.util.Set<Integer> missed = new java.util.HashSet<>();

    private Clearing(BaritoneAdapter baritone, BlockPos a, BlockPos b) {
        this.baritone = baritone;
        min = new BlockPos(Math.min(a.getX(), b.getX()), Math.min(a.getY(), b.getY()), Math.min(a.getZ(), b.getZ()));
        max = new BlockPos(Math.max(a.getX(), b.getX()), Math.max(a.getY(), b.getY()), Math.max(a.getZ(), b.getZ()));
        volume = (max.getX() - min.getX() + 1) * (max.getY() - min.getY() + 1) * (max.getZ() - min.getZ() + 1);
        before = left(mc.player.level(), min, max);
        best = before;
        invBefore = SnapshotCollector.inventory(mc.player);
        boolean alongX = max.getX() - min.getX() >= max.getZ() - min.getZ();
        int from = alongX ? min.getX() : min.getZ(), to = alongX ? max.getX() : max.getZ();
        BlockPos feet = Terrain.feet(mc.player);
        boolean backwards = Math.abs((alongX ? feet.getX() : feet.getZ()) - to) < Math.abs((alongX ? feet.getX() : feet.getZ()) - from);
        for (int i = from; i <= to; i += 4) {
            int j = Math.min(to, i + 3);
            slices.add(alongX ? new BlockPos[] {new BlockPos(i, min.getY(), min.getZ()), new BlockPos(j, max.getY(), max.getZ())}
                    : new BlockPos[] {new BlockPos(min.getX(), min.getY(), i), new BlockPos(max.getX(), max.getY(), j)});
        }
        if (backwards) {
            java.util.Collections.reverse(slices);
        }
    }

    static Clearing area(BaritoneAdapter baritone, JsonObject args) {
        BlockPos a = BaritoneAdapter.Args.pos(args, "from"), b = BaritoneAdapter.Args.pos(args, "to");
        return checked(baritone, a, b, args);
    }

    /** A passage from the block in front of her: length along dir, width across it with her in the middle, height up from her feet. */
    static Clearing tunnel(BaritoneAdapter baritone, JsonObject args) {
        LocalPlayer p = Minecraft.getInstance().player;
        Direction dir = args.has("dir") ? direction(BaritoneAdapter.Args.string(args, "dir")) : p.getDirection();
        int length = BaritoneAdapter.Args.integer(args, "length", 16, 1, 128);
        int width = BaritoneAdapter.Args.integer(args, "width", 1, 1, 5);
        int height = BaritoneAdapter.Args.integer(args, "height", 2, 2, 5);
        BlockPos feet = Terrain.feet(p);
        Direction side = dir.getClockWise();
        int left = (width - 1) / 2;
        BlockPos a = feet.relative(dir).relative(side, -left);
        BlockPos b = feet.relative(dir, length).relative(side, width - 1 - left).above(height - 1);
        return checked(baritone, a, b, args);
    }

    private static Direction direction(String name) {
        Direction d = Direction.byName(name.toLowerCase());
        if (d == null || d.getAxis().isVertical()) {
            throw BridgeException.badArgs("dir must be north, south, east or west");
        }
        return d;
    }

    private static Clearing checked(BaritoneAdapter baritone, BlockPos a, BlockPos b, JsonObject args) {
        Clearing c = new Clearing(baritone, a, b);
        if (c.volume > MAX_VOLUME) {
            throw BridgeException.badArgs("the box is " + c.volume + " blocks; at most " + MAX_VOLUME);
        }
        Level level = Minecraft.getInstance().player.level();
        BoundingBox box = new BoundingBox(c.min.getX(), c.min.getY(), c.min.getZ(), c.max.getX(), c.max.getY(), c.max.getZ());
        for (BoundingBox keep : Built.areas(args)) {
            if (keep.intersects(box)) {
                JsonObject evidence = new JsonObject();
                evidence.add("from", SnapshotCollector.pos(new BlockPos(keep.minX(), keep.minY(), keep.minZ())));
                evidence.add("to", SnapshotCollector.pos(new BlockPos(keep.maxX(), keep.maxY(), keep.maxZ())));
                throw new BridgeException("PROTECTED", "ask_player", "the box reaches into a protected area", evidence);
            }
        }
        if (!BaritoneAdapter.Args.flag(args, "confirmed")) {
            Map<String, Integer> built = new TreeMap<>();
            JsonArray containers = new JsonArray();
            boolean unloaded = false;
            for (BlockPos q : BlockPos.betweenClosed(c.min, c.max)) {
                if (!level.hasChunkAt(q)) {
                    unloaded = true;
                    continue;
                }
                BlockState s = level.getBlockState(q);
                if (level.getBlockEntity(q) != null && containers.size() < 16) {
                    containers.add(SnapshotCollector.pos(q));
                }
                if (Built.crafted(s)) {
                    built.merge(SnapshotCollector.shortName(BuiltInRegistries.BLOCK.getKey(s.getBlock())), 1, Integer::sum);
                }
            }
            if (!built.isEmpty() || !containers.isEmpty()) {
                JsonObject evidence = new JsonObject();
                JsonObject b2 = new JsonObject();
                built.forEach(b2::addProperty);
                evidence.add("built", b2);
                evidence.add("containers", containers);
                throw new BridgeException("NEEDS_CONFIRMATION", "ask_player",
                        "the box holds things somebody built or a container: ask the player, then send confirmed: true", evidence);
            }
            if (unloaded) {
                throw BridgeException.badArgs("part of the box is not loaded: go closer first");
            }
        }
        return c;
    }

    /** Blocks still in the box that can be broken: not air, not fluid, not bedrock and the like. */
    private static int left(Level level, BlockPos min, BlockPos max) {
        int n = 0;
        for (BlockPos q : BlockPos.betweenClosed(min, max)) {
            BlockState s = level.getBlockState(q);
            if (!s.isAir() && s.getFluidState().isEmpty() && s.getDestroySpeed(level, q) >= 0 && !s.is(Blocks.BEDROCK)
                    && !s.is(Blocks.TORCH) && !s.is(Blocks.WALL_TORCH)) {
                n++;
            }
        }
        return n;
    }

    @Override
    void start() {
        approaching = false;
        if (slice < slices.size()) {
            baritone.clearArea(slices.get(slice)[0], slices.get(slice)[1]);
        }
    }

    @Override
    JsonObject progress() {
        JsonObject o = new JsonObject();
        o.addProperty("left", best);
        o.addProperty("of", before);
        return o;
    }

    @Override
    JsonObject tick() {
        Level level = mc.player.level();
        ticks++;
        if (ticks % 10 == 0) {
            int all = left(level, min, max);
            if (all < best) {
                best = all;
                stalled = 0;
            }
        }
        stalled++;
        while (slice < slices.size() && left(level, slices.get(slice)[0], slices.get(slice)[1]) == 0) {
            slice++;
            sliceTries = 0;
            stalled = 0;
            start();
        }
        if (slice >= slices.size()) {
            int all = left(level, min, max);
            if (all == 0) {
                return sweep(); // what fell out of reach as she dug
            }
            slice = 0; // something fell in where it was cleared: go over it again
            start();
            return null;
        }
        if (approaching) {
            if (!baritone.walking()) {
                start();
            }
            return null;
        }
        if (!baritone.building() || baritone.buildPaused() || stalled > STALL_TICKS) {
            stalled = 0;
            if (sliceTries++ < 3) {
                // closer first: from the end of what is already open
                BlockPos[] s = slices.get(slice);
                BlockPos centre = new BlockPos((s[0].getX() + s[1].getX()) / 2, s[0].getY(), (s[0].getZ() + s[1].getZ()) / 2);
                approaching = true;
                baritone.digTo(new baritone.api.pathing.goals.GoalNear(centre, 3));
                return null;
            }
            int now = left(level, min, max);
            JsonObject evidence = evidence(now);
            JsonArray a = new JsonArray();
            for (BlockPos q : BlockPos.betweenClosed(min, max)) {
                BlockState s = level.getBlockState(q);
                if (!s.isAir() && s.getFluidState().isEmpty() && a.size() < 8) {
                    a.add(q.toShortString() + " " + SnapshotCollector.shortName(BuiltInRegistries.BLOCK.getKey(s.getBlock())));
                }
            }
            evidence.add("stuckOn", a);
            if (mc.player.getInventory().getFreeSlot() < 0) {
                throw new BridgeException("INV_FULL", "prereq", "her bag is full", evidence);
            }
            throw new BridgeException("BLOCKED", "ask_player", now + " blocks would not come out", evidence);
        }
        return null;
    }
    /** Walks over the drops lying in the box, so that what she dug ends up in her bag. */
    private JsonObject sweep() {
        LocalPlayer p = mc.player;
        if (!sweeping) {
            sweeping = true;
            baritone.stop();
        }
        if (drop != null && (!drop.isAlive() || ++dropTicks > 20 * 8)) {
            if (drop.isAlive()) {
                missed.add(drop.getId());
            }
            drop = null;
        }
        if (drop == null) {
            net.minecraft.world.phys.AABB box = new net.minecraft.world.phys.AABB(min.getX(), min.getY(), min.getZ(), max.getX() + 1, max.getY() + 1, max.getZ() + 1).inflate(2);
            drop = p.level().getEntitiesOfClass(net.minecraft.world.entity.item.ItemEntity.class, box, i -> i.isAlive() && !missed.contains(i.getId())).stream()
                    .min(java.util.Comparator.comparingDouble(i -> i.distanceToSqr(p))).orElse(null);
            if (drop == null || ++sweepTicks > 20 * 60 || p.getInventory().getFreeSlot() < 0) {
                baritone.stop();
                return evidence(0);
            }
            dropTicks = 0;
            baritone.walkTo(new baritone.api.pathing.goals.GoalBlock(drop.blockPosition()));
        } else if (dropTicks % 20 == 0) {
            baritone.walkTo(new baritone.api.pathing.goals.GoalBlock(drop.blockPosition()));
        }
        return null;
    }

    private JsonObject evidence(int left) {
        JsonObject o = new JsonObject();
        o.add("from", SnapshotCollector.pos(min));
        o.add("to", SnapshotCollector.pos(max));
        o.addProperty("removed", before - left);
        o.addProperty("left", left);
        JsonObject gained = new JsonObject();
        Map<String, Integer> now = SnapshotCollector.inventory(mc.player);
        now.forEach((k, v) -> {
            int d = v - invBefore.getOrDefault(k, 0);
            if (d > 0) {
                gained.addProperty(k, d);
            }
        });
        o.add("gained", gained);
        return o;
    }

    @Override
    void end() {
        baritone.stop();
    }

    @Override
    boolean isMovement() {
        return false; // between blocks the builder stands still to think; tick() watches for progress itself
    }

    @Override
    int defaultTimeoutSec() {
        return Math.min(1800, 60 + volume);
    }
}
