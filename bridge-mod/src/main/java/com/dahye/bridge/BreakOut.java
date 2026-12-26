package com.dahye.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.PriorityQueue;
import java.util.Set;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.DoorBlock;
import net.minecraft.world.level.block.FallingBlock;
import net.minecraft.world.level.block.state.BlockState;

/**
 * Gets out of a closed place by breaking as few blocks as possible, and puts them back from outside. Never touches what
 * could hold something or cannot be put back the same way: chests, beds, doors, gravestones and other blocks of mods.
 */
final class BreakOut extends BaritoneAdapter.Task {
    private static final int RADIUS = 8;
    private static final int SMALL = 150; // cells; a bigger place is not a prison
    private static final int MAX_BROKEN = 6;

    private record Way(BlockPos cell, Way parent, List<BlockPos> digs, double cost) {}

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final VanillaActions hands;
    private final BlockPos exit;
    private final Map<BlockPos, BlockState> broken = new LinkedHashMap<>();
    private final List<BlockPos> toDig = new ArrayList<>();
    private final List<BlockPos> toRestore = new ArrayList<>();
    private final JsonArray notRestored = new JsonArray();
    private BaritoneAdapter.Task now;
    private BlockPos working;
    private boolean outside;

    private BreakOut(BaritoneAdapter baritone, VanillaActions hands, Way way) {
        this.baritone = baritone;
        this.hands = hands;
        exit = way.cell;
        for (Way w = way; w != null; w = w.parent) {
            toDig.addAll(0, w.digs);
        }
    }

    static Set<BlockPos> room(LocalPlayer p) {
        return Terrain.walk(p.level(), Terrain.feet(p), 16).keySet();
    }

    /** Whether she stands in a small place without an open way out. */
    static boolean isShutIn(LocalPlayer p) {
        return p.onGround() && !p.isInWater() && room(p).size() <= SMALL;
    }

    /** @return null when she is not shut in, or cannot get out like this */
    static BreakOut plan(BaritoneAdapter baritone, VanillaActions hands, LocalPlayer p) {
        if (!isShutIn(p)) {
            return null;
        }
        Level level = p.level();
        Set<BlockPos> inside = room(p);
        BlockPos start = Terrain.feet(p);
        Map<BlockPos, Double> best = new HashMap<>();
        PriorityQueue<Way> queue = new PriorityQueue<>(Comparator.comparingDouble(Way::cost));
        queue.add(new Way(start, null, List.of(), 0));
        while (!queue.isEmpty()) {
            Way w = queue.remove();
            if (w.cost >= best.getOrDefault(w.cell, Double.MAX_VALUE)) {
                continue;
            }
            best.put(w.cell, w.cost);
            if (!inside.contains(w.cell) && Terrain.dryGround(level, w.cell) && Terrain.walk(level, w.cell, 16).size() > SMALL) {
                BreakOut b = new BreakOut(baritone, hands, w);
                return b.toDig.isEmpty() || b.toDig.size() > MAX_BROKEN ? null : b;
            }
            for (Direction d : Direction.Plane.HORIZONTAL) {
                for (int dy = 1; dy >= -2; dy--) {
                    Way next = step(p, w, w.cell.relative(d).above(dy), dy);
                    if (next != null && next.cell.distManhattan(start) <= 2 * RADIUS) {
                        queue.add(next);
                    }
                }
            }
        }
        return null;
    }

    private static Way step(LocalPlayer p, Way from, BlockPos to, int dy) {
        Level level = p.level();
        if (!Terrain.isGround(level, to.below()) || Terrain.isLiquid(level, to.below())) {
            return null;
        }
        List<BlockPos> room = new ArrayList<>();
        if (dy > 0) {
            room.add(from.cell.above(2)); // to jump
        }
        for (int y = Math.max(1, 1 - dy); y >= 0; y--) { // and down through the cells above it
            room.add(to.above(y));
        }
        List<BlockPos> digs = new ArrayList<>();
        double cost = from.cost + 1;
        for (BlockPos q : room) {
            if (Terrain.hurts(level, q) || Terrain.isLiquid(level, q)) {
                return null;
            }
            if (Terrain.open(level, q)) {
                continue;
            }
            double c = cost(p, q);
            if (c < 0) {
                return null;
            }
            digs.add(q);
            cost += c;
        }
        return new Way(to, from, digs, cost);
    }

    /** @return less than 0 for what stays */
    private static double cost(LocalPlayer p, BlockPos q) {
        Level level = p.level();
        BlockState s = level.getBlockState(q);
        float hard = s.getDestroySpeed(level, q);
        if (hard < 0 || hard > 10 || s.hasBlockEntity() || s.getBlock() instanceof BedBlock || s.getBlock() instanceof DoorBlock
                || !BuiltInRegistries.BLOCK.getKey(s.getBlock()).getNamespace().equals("minecraft")
                || level.getBlockState(q.above()).getBlock() instanceof FallingBlock) {
            return -1;
        }
        for (Direction d : Direction.values()) {
            if (Terrain.isLiquid(level, q.relative(d))) {
                return -1;
            }
        }
        boolean lost = !BaritoneAdapter.hasToolFor(p, s) || !(s.getBlock().asItem() instanceof BlockItem);
        return 8 + 3 * hard + (lost ? 40 : 0);
    }

    @Override
    void start() {}

    @Override
    JsonObject tick() {
        if (now != null) {
            try {
                if (now.tick() == null) {
                    return null;
                }
                now.end();
            } catch (BridgeException e) {
                now.end();
                if (!outside) {
                    throw e;
                }
                note(working); // the way out matters more than the fence
            }
            now = null;
        }
        LocalPlayer p = mc.player;
        while (!toDig.isEmpty()) {
            working = toDig.removeFirst();
            BlockState s = p.level().getBlockState(working);
            if (!Terrain.open(p.level(), working)) {
                broken.put(working, s);
                begin(hands.digByHand(working));
                return null;
            }
        }
        if (!outside) {
            if (!Terrain.feet(p).equals(exit)) {
                begin(baritone.goTo(exit));
                return null;
            }
            outside = true;
            toRestore.addAll(broken.keySet());
            toRestore.sort(Comparator.comparingInt(BlockPos::getY)); // from below, so that each has something to stand on
        }
        while (!toRestore.isEmpty()) {
            working = toRestore.removeFirst();
            BlockState was = broken.get(working);
            if (was.getBlock().asItem() instanceof BlockItem item && item.getBlock() == was.getBlock() && Menus.count(p, i -> i.is(item)) > 0) {
                begin(hands.putBack(item, working, s -> s.is(was.getBlock()) && was.getProperties().stream()
                        .allMatch(q -> !Placement.isChosen(q) || s.getValue(q).equals(was.getValue(q)))));
                return null;
            }
            note(working);
        }
        JsonObject o = new JsonObject();
        JsonArray a = new JsonArray();
        broken.forEach((pos, s) -> {
            JsonObject b = new JsonObject();
            b.add("pos", SnapshotCollector.pos(pos));
            b.addProperty("block", SnapshotCollector.name(s));
            a.add(b);
        });
        o.add("broken", a);
        o.add("notRestored", notRestored);
        return o;
    }

    private void begin(BaritoneAdapter.Task t) {
        now = t;
        t.start();
    }

    private void note(BlockPos pos) {
        JsonObject b = new JsonObject();
        b.add("pos", SnapshotCollector.pos(pos));
        b.addProperty("block", SnapshotCollector.name(broken.get(pos)));
        notRestored.add(b);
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
        }
    }

    @Override
    boolean isMovement() {
        return now != null && now.isMovement();
    }
}
