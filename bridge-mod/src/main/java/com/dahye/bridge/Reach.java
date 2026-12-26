package com.dahye.bridge;

import baritone.api.pathing.goals.Goal;
import baritone.api.pathing.goals.GoalBlock;
import baritone.api.pathing.goals.GoalNear;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;
import java.util.stream.StreamSupport;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.SectionPos;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.level.ClipContext;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.ChestBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;

/** Walks to a place from which something can really be clicked: close enough and not behind a wall. */
final class Reach {
    private static final double EYE = 1.62;
    // Never the exact middle: whether that is the upper or the lower half changes on the way to the server
    private static final double[][] OFFSETS = {{0.45, 0.45}, {0.2, 0.2}, {0.8, 0.8}, {0.2, 0.8}, {0.8, 0.2}};
    private static final int EXPLAINED = 8;

    /** What a click from this eye position would hit, or null when it would not hit the target. */
    interface Aim {
        BlockHitResult from(Vec3 eye);

        /** A reason not to stand there at all, or null. */
        default String why(Vec3 eye) {
            return null;
        }
    }

    /** The places to stand on. Baritone asks this from its own thread, so every change makes a new one. */
    private record Spots(BlockPos near, Set<BlockPos> places) implements Goal {
        @Override
        public boolean isInGoal(int x, int y, int z) {
            return places.contains(new BlockPos(x, y, z));
        }

        @Override
        public double heuristic(int x, int y, int z) {
            return GoalBlock.calculate(x - near.getX(), y - near.getY(), z - near.getZ());
        }

        @Override
        public String toString() {
            return "a place to reach " + near.toShortString();
        }
    }

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final BaritoneAdapter.Restart restart = new BaritoneAdapter.Restart();
    private final BlockPos near;
    private final double range;
    private final Aim aim;
    private final Set<BlockPos> useless = new HashSet<>();
    private Goal goal;
    private int still;
    private boolean mayClimb;
    private boolean climbing;

    /** @param range how far the eye may be from the point that gets clicked */
    Reach(BaritoneAdapter baritone, BlockPos near, double range, Aim aim) {
        this.baritone = baritone;
        this.near = near;
        this.range = range;
        this.aim = aim;
    }

    /** When there is no way on foot, it may stack up blocks to stand on. */
    Reach mayClimb() {
        mayClimb = true;
        return this;
    }

    static boolean loaded(Level level, BlockPos p) {
        return level.getChunkSource().hasChunk(SectionPos.blockToSectionCoord(p.getX()), SectionPos.blockToSectionCoord(p.getZ()));
    }

    /** @return the click to make, after standing still and looking at it, or null while it is still on its way */
    BlockHitResult tick() {
        try {
            return step();
        } catch (BridgeException e) {
            if (!mayClimb || climbing) {
                e.evidence.add("spots", spots());
                throw e;
            }
            climbing = true;
            useless.clear();
            goal = null;
            return null;
        }
    }

    private BlockHitResult step() {
        LocalPlayer p = mc.player;
        if (baritone.walking()) {
            still = 0;
            return null;
        }
        BlockHitResult hit = loaded(p.level(), near) ? aim(p.getEyePosition(), range) : null;
        if (hit != null && !p.isShiftKeyDown()) {
            goal = null;
            Body.lookAt(p, hit.getLocation());
            // the server learns the new direction with the next movement packet
            still = p.getDeltaMovement().horizontalDistance() < 0.05 ? still + 1 : 0;
            return still > 2 ? hit : null;
        }
        still = 0;
        if (goal == null) {
            walk(p);
            return null;
        }
        BlockPos feet = Terrain.feet(p);
        if (!goal.isInGoal(feet.getX(), feet.getY(), feet.getZ())) {
            if (restart.retry(this::go)) {
                return null;
            }
            throw baritone.noPath(goal);
        }
        if (goal instanceof Spots) {
            useless.add(feet); // it does not stand in the middle of the block, and that made the difference
            if (useless.size() > 6) {
                throw baritone.noPath(goal);
            }
        }
        walk(p);
        return null;
    }

    /** Where it could stand and why that is no good: here first, then the places closest to the target. */
    private JsonArray spots() {
        JsonArray out = new JsonArray();
        LocalPlayer p = mc.player;
        BlockPos feet = Terrain.feet(p);
        if (!loaded(p.level(), near)) {
            return out;
        }
        out.add(spot(feet, p.getEyePosition(), range));
        StreamSupport.stream(BlockPos.betweenClosed(near.offset(-4, -5, -4), near.offset(4, 3, 4)).spliterator(), false)
                .filter(q -> !q.equals(feet) && Terrain.dryGround(p.level(), q)).map(BlockPos::immutable)
                .sorted(Comparator.comparingDouble(near::distSqr)).limit(EXPLAINED)
                .forEach(q -> out.add(spot(q, q.getBottomCenter().add(0, EYE, 0), range - 0.4)));
        return out;
    }

    private JsonObject spot(BlockPos q, Vec3 eye, double range) {
        String why = aim.why(eye);
        if (why == null) {
            BlockHitResult hit = aim.from(eye);
            why = hit == null ? "nothing_to_click" : hit.getLocation().distanceTo(eye) > range ? "too_far"
                    : useless.contains(q) ? "tried" : "no_way_there";
        }
        JsonObject o = new JsonObject();
        o.add("pos", SnapshotCollector.pos(q));
        o.addProperty("why", why);
        return o;
    }

    private BlockHitResult aim(Vec3 eye, double range) {
        BlockHitResult hit = aim.from(eye);
        return hit != null && hit.getLocation().distanceTo(eye) <= range ? hit : null;
    }

    private void walk(LocalPlayer p) {
        Level level = p.level();
        if (!loaded(level, near) || Terrain.feet(p).distSqr(near) > 32 * 32) {
            goal = new GoalNear(near, 24);
        } else {
            Set<BlockPos> places = new HashSet<>();
            for (BlockPos q : BlockPos.betweenClosed(near.offset(-4, -5, -4), near.offset(4, 3, 4))) {
                if (!useless.contains(q) && (climbing ? free(level, q) : Terrain.dryGround(level, q)) && aim(q.getBottomCenter().add(0, EYE, 0), range - 0.4) != null) {
                    places.add(q.immutable());
                }
            }
            goal = new Spots(near, places);
            if (places.isEmpty()) {
                throw baritone.noPath(goal);
            }
        }
        go();
    }

    private void go() {
        if (climbing) {
            baritone.climbTo(goal);
        } else {
            baritone.walkTo(goal);
        }
    }

    private static boolean free(Level level, BlockPos p) {
        return Terrain.open(level, p) && Terrain.open(level, p.above()) && !Terrain.isLiquid(level, p);
    }

    private static BlockHitResult clip(Vec3 eye, Vec3 point) {
        LocalPlayer p = Minecraft.getInstance().player;
        Vec3 beyond = point.add(point.subtract(eye).normalize().scale(0.05));
        BlockHitResult hit = p.level().clip(new ClipContext(eye, beyond, ClipContext.Block.OUTLINE, ClipContext.Fluid.NONE, p));
        return hit.getType() == HitResult.Type.BLOCK ? hit : null;
    }

    /** Clicks any visible part of a block. */
    static Aim at(BlockPos pos) {
        return eye -> {
            Level level = Minecraft.getInstance().level;
            BlockState state = level.getBlockState(pos);
            if (state.getShape(level, pos).isEmpty()) {
                return null;
            }
            AABB box = state.getShape(level, pos).bounds().move(pos);
            List<Vec3> points = new ArrayList<>(List.of(box.getCenter()));
            for (Direction d : Direction.values()) {
                points.add(box.getCenter().add(d.getStepX() * box.getXsize() / 2, d.getStepY() * box.getYsize() / 2, d.getStepZ() * box.getZsize() / 2));
            }
            for (Vec3 point : points) {
                BlockHitResult hit = clip(eye, point);
                if (hit != null && hit.getBlockPos().equals(pos)) {
                    return hit;
                }
            }
            return null;
        };
    }

    /** Like at, but clicks the top when the eye is above it: that is where seeds, hoes and flint and steel work. */
    static Aim onTopOf(BlockPos pos) {
        Aim any = at(pos);
        return eye -> {
            Level level = Minecraft.getInstance().level;
            BlockState state = level.getBlockState(pos);
            if (state.getShape(level, pos).isEmpty() || !level.getBlockState(pos.above()).canBeReplaced()) {
                return any.from(eye);
            }
            AABB box = state.getShape(level, pos).bounds().move(pos);
            if (eye.y <= box.maxY) {
                return any.from(eye);
            }
            BlockHitResult hit = clip(eye, box.getCenter().with(Direction.Axis.Y, box.maxY));
            return hit != null && hit.getBlockPos().equals(pos) ? hit : null;
        };
    }

    /** Clicks a block to break it, but not the one it stands on. */
    static Aim toDig(BlockPos pos) {
        Aim any = at(pos);
        return eye -> BlockPos.containing(eye.x, eye.y - EYE - 0.5, eye.z).equals(pos) ? null : any.from(eye);
    }

    /** Clicks the side of a neighbour, so that the block in the hand ends up at pos in the wanted state. */
    static Aim toPlace(BlockPos pos, BlockItem item, Predicate<BlockState> wanted) {
        return new Aim() {
            @Override
            public BlockHitResult from(Vec3 eye) {
                Level level = Minecraft.getInstance().level;
                if (why(eye) != null) {
                    return null;
                }
                for (Direction d : Direction.values()) { // the floor comes first
                    BlockPos next = pos.relative(d);
                    if (!canClick(level, next, item)) {
                        continue;
                    }
                    Direction face = d.getOpposite();
                    for (Vec3 point : pointsOn(level, next, face)) {
                        BlockHitResult hit = clip(eye, point);
                        if (hit != null && hit.getBlockPos().equals(next) && hit.getDirection() == face
                                && Placement.find(item, pos, eye, hit, wanted) != null) {
                            return hit;
                        }
                    }
                }
                return null;
            }

            @Override
            public String why(Vec3 eye) {
                return new AABB(eye.x - 0.3, eye.y - EYE, eye.z - 0.3, eye.x + 0.3, eye.y + 0.18, eye.z + 0.3).intersects(new AABB(pos))
                        ? "in_the_way" : null;
            }
        };
    }

    /** She sneaks while placing, so a click never opens anything. A chest is placed without that, to join another one. */
    static boolean canClick(Level level, BlockPos next, BlockItem item) {
        BlockState state = level.getBlockState(next);
        return !state.canBeReplaced() && (sneaksFor(item) || state.getMenuProvider(level, next) == null);
    }

    static boolean sneaksFor(BlockItem item) {
        return !(item.getBlock() instanceof ChestBlock);
    }

    /** Points on one side of a block. Paths, fences and stairs do not fill their cell, so the middle may be missing. */
    private static List<Vec3> pointsOn(Level level, BlockPos p, Direction face) {
        List<Vec3> points = new ArrayList<>();
        for (AABB box : level.getBlockState(p).getShape(level, p).toAabbs()) {
            AABB b = box.move(p);
            for (double[] o : OFFSETS) {
                double x = b.minX + b.getXsize() * o[0];
                double y = b.minY + b.getYsize() * o[1];
                double z = b.minZ + b.getZsize() * (face.getAxis() == Direction.Axis.Y ? o[1] : o[0]);
                points.add(switch (face) {
                    case UP -> new Vec3(x, b.maxY, z);
                    case DOWN -> new Vec3(x, b.minY, z);
                    case EAST -> new Vec3(b.maxX, y, z);
                    case WEST -> new Vec3(b.minX, y, z);
                    case SOUTH -> new Vec3(x, y, b.maxZ);
                    case NORTH -> new Vec3(x, y, b.minZ);
                });
            }
        }
        return points;
    }
}