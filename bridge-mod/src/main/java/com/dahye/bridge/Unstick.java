package com.dahye.bridge;

import java.util.Comparator;
import java.util.HashSet;
import java.util.Set;
import java.util.stream.StreamSupport;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.phys.Vec3;

/** Steps aside when Baritone wants to walk but stays where it is. On top of a gravestone, for example, it sways to and fro for ever. */
final class Unstick {
    private static final int STILL_TICKS = 60;
    private static final int STEP_TICKS = 30;
    private static final int MAX_STEPS = 6;

    private final Set<BlockPos> tried = new HashSet<>();
    private Vec3 from = Vec3.ZERO;
    private int still;
    private BlockPos target;
    private int stepping;

    /** @return true while it controls the body */
    boolean tick(LocalPlayer p, Body body, boolean wantsToWalk) {
        if (p.position().distanceTo(from) > 1) {
            from = p.position();
            still = 0;
            tried.clear();
        }
        if (target != null) {
            Vec3 to = target.getBottomCenter();
            if (++stepping > STEP_TICKS || to.subtract(p.position()).horizontalDistance() < 0.3) {
                target = null;
                still = 0;
                return false;
            }
            Body.lookAt(p, to.with(Direction.Axis.Y, p.getEyeY()));
            body.hold(true, true, false);
            return true;
        }
        // Not the speed: swaying counts as standing still
        still = wantsToWalk && p.onGround() && !p.isInWater() ? still + 1 : 0;
        if (still < STILL_TICKS || tried.size() >= MAX_STEPS) {
            return false;
        }
        BlockPos feet = Terrain.feet(p);
        target = StreamSupport.stream(BlockPos.betweenClosed(feet.offset(-1, -1, -1), feet.offset(1, 1, 1)).spliterator(), false)
                .map(BlockPos::immutable)
                .filter(q -> (q.getX() != feet.getX() || q.getZ() != feet.getZ()) && !tried.contains(q) && Terrain.dryGround(p.level(), q))
                .min(Comparator.comparingDouble(q -> q.getBottomCenter().distanceToSqr(p.position()))).orElse(null);
        if (target != null) {
            tried.add(target);
            stepping = 0;
        }
        return target != null;
    }
}