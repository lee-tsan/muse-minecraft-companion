package com.dahye.bridge;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.tags.BlockTags;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.SlabBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.shapes.VoxelShape;

/** Small breadth-first searches around the player. They answer within a tick, where Baritone needs a path calculation. */
final class Terrain {
    private Terrain() {}

    /** The body fits here. Says nothing about fluids or fire. */
    static boolean open(Level level, BlockPos p) {
        BlockState s = level.getBlockState(p);
        if (s.isAir()) {
            return true;
        }
        VoxelShape shape = s.getCollisionShape(level, p);
        return shape.isEmpty() || shape.max(Direction.Axis.Y) <= 0.2; // carpet, thin snow
    }

    /** The cell somebody stands in. On paths, soul sand and slabs blockPosition() gives the block below instead. */
    static BlockPos feet(Entity e) {
        BlockPos p = BlockPos.containing(e.getX(), e.getY() + 0.1251, e.getZ()); // the same rule as in Baritone
        return e.level().getBlockState(p).getBlock() instanceof SlabBlock ? p.above() : p;
    }

    static boolean isLiquid(Level level, BlockPos p) {
        return !level.getFluidState(p).isEmpty();
    }

    static boolean isWater(Level level, BlockPos p) {
        return level.getFluidState(p).is(FluidTags.WATER);
    }

    static boolean isLava(Level level, BlockPos p) {
        return level.getFluidState(p).is(FluidTags.LAVA);
    }

    static boolean hurts(Level level, BlockPos p) {
        BlockState s = level.getBlockState(p);
        return isLava(level, p) || s.is(BlockTags.FIRE) || s.is(Blocks.SWEET_BERRY_BUSH) || s.is(Blocks.WITHER_ROSE)
                || s.is(Blocks.POWDER_SNOW) || s.is(Blocks.COBWEB);
    }

    /** Feet at p: solid ground below, room for the body and nothing harmful. */
    static boolean standable(Level level, BlockPos p) {
        return open(level, p) && open(level, p.above()) && isGround(level, p.below()) && !hurts(level, p) && !hurts(level, p.above());
    }

    /** Something to walk on. Baritone gets onto neither a fence nor the gravestones and other odd shapes of mods. */
    static boolean isGround(Level level, BlockPos p) {
        BlockState s = level.getBlockState(p);
        VoxelShape shape = s.getCollisionShape(level, p);
        return !open(level, p) && !s.is(Blocks.MAGMA_BLOCK) && !s.is(Blocks.CACTUS) && !s.is(BlockTags.CAMPFIRES) && shape.max(Direction.Axis.Y) <= 1
                && (Block.isShapeFullBlock(shape) || BuiltInRegistries.BLOCK.getKey(s.getBlock()).getNamespace().equals("minecraft"));
    }

    static boolean dryGround(Level level, BlockPos p) {
        return standable(level, p) && !isLiquid(level, p);
    }

    record Node(BlockPos pos, Node parent, int steps) {
        List<BlockPos> path() {
            List<BlockPos> out = new ArrayList<>();
            for (Node n = this; n != null; n = n.parent) {
                out.add(n.pos);
            }
            Collections.reverse(out);
            return out;
        }
    }

    /**
     * Shortest way through a fluid, in three dimensions.
     *
     * @param goal tested on every place that can be reached, including the ground next to the fluid
     * @return the path including the start, or null
     */
    static List<BlockPos> swim(Level level, BlockPos start, int radius, Predicate<BlockPos> goal) {
        Map<BlockPos, Node> seen = new HashMap<>();
        ArrayDeque<Node> queue = new ArrayDeque<>();
        Node first = new Node(start, null, 0);
        seen.put(start, first);
        queue.add(first);
        while (!queue.isEmpty() && seen.size() < 20_000) {
            Node n = queue.remove();
            if (goal.test(n.pos)) {
                return n.path();
            }
            if (n != first && !isLiquid(level, n.pos)) {
                continue; // dry places are only destinations
            }
            for (Direction d : Direction.values()) {
                BlockPos to = n.pos.relative(d);
                if (tooFar(start, to, radius) || seen.containsKey(to)) {
                    continue;
                }
                if (open(level, to) && open(level, to.above())) {
                    Node next = new Node(to, n, n.steps + 1);
                    seen.put(to, next);
                    queue.add(next);
                } else if (d.getAxis().isHorizontal() && !isLiquid(level, n.pos.above()) && !seen.containsKey(to.above())
                        && open(level, n.pos.above(2)) && standable(level, to.above())) {
                    // from the surface onto a bank that is one block higher
                    Node next = new Node(to.above(), n, n.steps + 1);
                    seen.put(to.above(), next);
                    queue.add(next);
                }
            }
        }
        return null;
    }

    private record Wet(BlockPos pos, Wet parent, int under, boolean dived) {}

    /**
     * A way through water, for when Baritone finds none: it neither dives nor wades through flowing water. It may begin
     * with a walk to the water. Places with the head under water count as one breath each, and no stretch is longer than
     * {@code maxUnder}.
     *
     * @param there  the destination itself, which may be under water
     * @param beyond a dry place after the dive that is good enough: from there Baritone can go on
     * @return the path including the start, or null
     */
    static List<BlockPos> dive(Level level, BlockPos start, int radius, int maxUnder, Predicate<BlockPos> there, Predicate<BlockPos> beyond) {
        Map<BlockPos, Wet> seen = new HashMap<>();
        ArrayDeque<Wet> queue = new ArrayDeque<>();
        boolean fromWater = isLiquid(level, start); // Baritone often finds nothing from there, also on the surface
        Map<BlockPos, Node> land = fromWater ? Map.of(start, new Node(start, null, 0)) : walk(level, start, 16);
        Map<BlockPos, List<BlockPos>> walks = new HashMap<>();
        for (Node n : land.values()) { // nearest first, as walk() gives them
            Wet w = new Wet(n.pos(), null, 0, false);
            seen.put(n.pos(), w);
            queue.add(w);
            walks.put(n.pos(), n.path());
        }
        while (!queue.isEmpty() && seen.size() < 30_000) {
            Wet w = queue.remove();
            if ((w.dived || fromWater) && (there.test(w.pos) || dryGround(level, w.pos) && beyond.test(w.pos))) {
                List<BlockPos> out = new ArrayList<>();
                Wet first = w;
                for (Wet x = w; x != null; first = x, x = x.parent) {
                    out.add(x.pos);
                }
                out.removeLast();
                Collections.reverse(out);
                List<BlockPos> path = new ArrayList<>(walks.get(first.pos));
                path.addAll(out);
                return path;
            }
            boolean wet = isLiquid(level, w.pos);
            if (w.parent != null && !wet && (w.dived || !isLiquid(level, w.pos.below()))) {
                continue; // dry places after the water are only destinations
            }
            for (Direction d : Direction.values()) {
                BlockPos to = w.pos.relative(d);
                if (tooFar(start, to, radius)) {
                    continue;
                }
                BlockPos at = null;
                if (open(level, to) && open(level, to.above()) && !hurts(level, to) && !hurts(level, to.above())
                        && (wet || isLiquid(level, to) || isLiquid(level, to.below()))) {
                    at = to;
                } else if (d.getAxis().isHorizontal() && isLiquid(level, w.pos) && !isLiquid(level, w.pos.above())
                        && open(level, w.pos.above(2)) && standable(level, to.above())) {
                    at = to.above(); // from the surface onto a bank that is one block higher
                }
                if (at == null || seen.containsKey(at) || land.containsKey(at) && w.parent == null) {
                    continue;
                }
                boolean headUnder = isWater(level, at.above());
                int under = headUnder ? w.under + 1 : 0;
                if (under > maxUnder || isLava(level, at)) {
                    continue;
                }
                Wet next = new Wet(at, w, under, w.dived || isWater(level, at)); // Baritone does not even wade through flowing water
                seen.put(at, next);
                queue.add(next);
            }
        }
        return null;
    }

    /** Every place that can be reached on foot without digging, swimming or long drops, nearest first. */
    static Map<BlockPos, Node> walk(Level level, BlockPos start, int radius) {
        Map<BlockPos, Node> seen = new java.util.LinkedHashMap<>();
        ArrayDeque<Node> queue = new ArrayDeque<>();
        Node first = new Node(start, null, 0);
        seen.put(start, first);
        queue.add(first);
        while (!queue.isEmpty() && seen.size() < 4_000) {
            Node n = queue.remove();
            for (Direction d : Direction.Plane.HORIZONTAL) {
                BlockPos to = step(level, n.pos, n.pos.relative(d));
                if (to != null && !tooFar(start, to, radius) && !seen.containsKey(to)) {
                    Node next = new Node(to, n, n.steps + 1);
                    seen.put(to, next);
                    queue.add(next);
                }
            }
        }
        return seen;
    }

    private static BlockPos step(Level level, BlockPos from, BlockPos to) {
        if (!open(level, to)) {
            BlockPos up = to.above();
            return open(level, from.above(2)) && dryGround(level, up) ? up : null;
        }
        if (!open(level, to.above())) {
            return null;
        }
        for (int drop = 0; drop <= 2; drop++) {
            BlockPos p = to.below(drop);
            if (!open(level, p) || isLiquid(level, p)) {
                return null;
            }
            if (dryGround(level, p)) {
                return p;
            }
        }
        return null;
    }

    private static boolean tooFar(BlockPos a, BlockPos b, int radius) {
        return Math.abs(a.getX() - b.getX()) > radius || Math.abs(a.getY() - b.getY()) > 48 || Math.abs(a.getZ() - b.getZ()) > radius;
    }
}
