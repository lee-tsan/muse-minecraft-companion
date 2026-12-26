package com.dahye.bridge;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.FarmBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;

/**
 * Climbs out of a small closed place like a player does: over a gravestone and then over the fence, for example. Baritone
 * only walks on full blocks, so for it there is no way out. Changes nothing in the world.
 */
final class Escape {
    static final Escape INSTANCE = new Escape();

    private static final int SMALL = 150; // cells; in anything bigger the reason is a different one
    private static final int RADIUS = 10;
    private static final double JUMP = 1.2;
    private static final double DROP = 3;
    private static final int MAX_TICKS = 300;
    private static final int MAX_PLANS = 6;

    /** A place to stand, with the exact height. */
    private record Spot(Vec3 at, Spot parent) {}

    private List<Vec3> path = List.of();
    private Set<BlockPos> inside = Set.of();
    private int next;
    private int ticks;
    private int plans;

    private Escape() {}

    /** @return true when there is a way out. It starts in the next tick, and the running task waits until it is done. */
    boolean request(LocalPlayer p) {
        if (!p.onGround() || p.isInWater()) {
            return false;
        }
        inside = Set.copyOf(Terrain.walk(p.level(), Terrain.feet(p), 16).keySet());
        ticks = 0;
        plans = 0;
        return inside.size() <= SMALL && plan(p);
    }

    void cancel() {
        path = List.of();
    }

    /** @return true while it controls the body */
    boolean tick(LocalPlayer p, Body body) {
        if (path.isEmpty()) {
            return false;
        }
        Vec3 target = path.get(next);
        double h = target.subtract(p.position()).horizontalDistance();
        if (p.onGround()) {
            if (Math.abs(p.getY() - target.y) < 0.15 && h < 0.3) {
                if (++next == path.size()) {
                    cancel();
                    return false;
                }
                target = path.get(next);
                h = target.subtract(p.position()).horizontalDistance();
            } else if (target.y > p.getY() + JUMP + 0.05 || h > 2) { // it fell down
                if (!plan(p)) {
                    cancel();
                    return false;
                }
                target = path.get(next);
                h = target.subtract(p.position()).horizontalDistance();
            }
        }
        if (++ticks > MAX_TICKS) {
            cancel();
            return false;
        }
        Body.lookAt(p, target.with(Direction.Axis.Y, p.getEyeY()));
        body.hold(h > 0.12, p.onGround() && target.y > p.getY() + 0.55, false);
        return true;
    }

    private boolean plan(LocalPlayer p) {
        path = List.of();
        next = 0;
        if (++plans > MAX_PLANS) {
            return false;
        }
        Level level = p.level();
        Set<BlockPos> seen = new HashSet<>();
        ArrayDeque<Spot> queue = new ArrayDeque<>();
        BlockPos start = BlockPos.containing(p.position());
        queue.add(new Spot(new Vec3(start.getX() + 0.5, p.getY(), start.getZ() + 0.5), null));
        seen.add(start);
        while (!queue.isEmpty() && seen.size() < 800) {
            Spot s = queue.remove();
            if (isOutside(level, s.at)) {
                List<Vec3> out = new ArrayList<>();
                for (Spot at = s; at != null; at = at.parent) {
                    out.addFirst(at.at);
                }
                path = out;
                return true;
            }
            for (Direction d : Direction.Plane.HORIZONTAL) {
                Vec3 to = step(p, s.at, d);
                if (to != null && Math.abs(to.x - p.getX()) < RADIUS && Math.abs(to.z - p.getZ()) < RADIUS && seen.add(BlockPos.containing(to))) {
                    queue.add(new Spot(to, s));
                }
            }
        }
        return false;
    }

    private boolean isOutside(Level level, Vec3 at) {
        BlockPos cell = BlockPos.containing(at.x, at.y + 0.1251, at.z);
        return !inside.contains(cell) && Terrain.dryGround(level, cell) && Terrain.walk(level, cell, 16).size() > inside.size();
    }

    /** The highest place in the next column that a jump or a short fall leads to, or null. */
    private static Vec3 step(LocalPlayer p, Vec3 from, Direction d) {
        Level level = p.level();
        double x = from.x + d.getStepX();
        double z = from.z + d.getStepZ();
        for (int y = (int) Math.floor(from.y + JUMP); y >= from.y - DROP - 2; y--) {
            BlockPos cell = BlockPos.containing(x, y, z);
            BlockState s = level.getBlockState(cell);
            double top = y + s.getCollisionShape(level, cell).max(Direction.Axis.Y, 0.5, 0.5);
            if (Double.isInfinite(top)) {
                if (Terrain.isLiquid(level, cell) || Terrain.hurts(level, cell)) {
                    return null;
                }
                continue;
            }
            double high = Math.max(from.y, top) + 0.02;
            if (top > from.y + JUMP || top < from.y - DROP || s.getBlock() instanceof FarmBlock
                    || !free(p, from.x, from.z, from.y + 0.02, high + 1.8) || !free(p, x, z, top + 0.02, high + 1.8)
                    || !p.level().noCollision(p, new AABB(Math.min(from.x, x) - 0.3, high, Math.min(from.z, z) - 0.3,
                            Math.max(from.x, x) + 0.3, high + 1.8, Math.max(from.z, z) + 0.3))) {
                return null;
            }
            return new Vec3(x, top, z);
        }
        return null;
    }

    private static boolean free(LocalPlayer p, double x, double z, double from, double to) {
        return p.level().noCollision(p, new AABB(x - 0.3, from, z - 0.3, x + 0.3, to, z + 0.3));
    }
}