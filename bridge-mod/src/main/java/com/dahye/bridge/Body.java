package com.dahye.bridge;

import java.util.List;
import net.minecraft.client.player.Input;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.util.Mth;
import net.minecraft.world.phys.Vec3;

/**
 * The keys a reflex holds during this tick. They are applied after the keyboard and after Baritone, so they always win,
 * and they vanish by themselves in the next tick: no key can stay stuck.
 */
final class Body {
    private boolean controlled;
    private boolean forward;
    private boolean back;
    private boolean jump;
    private boolean sneak;
    private boolean sprint;
    private boolean left;
    private boolean right;

    private List<BlockPos> path = List.of();
    private int next;

    void beginTick() {
        controlled = forward = back = jump = sneak = sprint = left = right = false;
    }

    void hold(boolean forward, boolean jump, boolean sprint) {
        controlled = true;
        this.forward = forward;
        this.jump = jump;
        this.sprint = sprint;
    }

    void back(boolean back) {
        this.back = back;
    }

    /** In a boat these turn it; on foot they step sideways. */
    void turn(boolean left, boolean right) {
        controlled = true;
        this.left = left;
        this.right = right;
    }

    void sneak(boolean sneak) {
        controlled = true;
        this.sneak = sneak;
    }

    void endTick(LocalPlayer p) {
        if (controlled && sprint && forward && !p.isSprinting() && p.getFoodData().getFoodLevel() > 6) {
            p.setSprinting(true);
        } else if (controlled && !sprint && p.isSprinting()) {
            p.setSprinting(false);
        }
    }

    void apply(Input in) {
        if (!controlled) {
            return;
        }
        in.up = forward;
        in.down = back;
        in.left = left;
        in.right = right;
        in.forwardImpulse = forward ? 1 : back ? -1 : 0;
        in.leftImpulse = left == right ? 0 : left ? 1 : -1;
        in.jumping = jump;
        in.shiftKeyDown = sneak;
    }

    static void lookAt(LocalPlayer p, Vec3 target) {
        Vec3 d = target.subtract(p.getEyePosition());
        p.setYRot((float) Mth.wrapDegrees(Math.toDegrees(Math.atan2(d.z, d.x)) - 90));
        p.setXRot((float) Mth.clamp(-Math.toDegrees(Math.atan2(d.y, d.horizontalDistance())), -90, 90));
    }

    void setPath(List<BlockPos> path) {
        this.path = path == null ? List.of() : path;
        next = 0;
    }

    boolean hasPath() {
        return next < path.size();
    }

    BlockPos destination() {
        return path.isEmpty() ? null : path.getLast();
    }

    /** Walks or swims one tick along the path. Does nothing at its end. */
    void followPath(LocalPlayer p, boolean swimming) {
        while (hasPath() && reached(p, path.get(next), swimming)) {
            next++;
        }
        controlled = true;
        if (!hasPath()) {
            jump = swimming;
            return;
        }
        for (int i = Math.min(next + 8, path.size() - 1); i > next; i--) {
            if (straight(p, path.get(i), swimming)) {
                next = i; // never go back to a skipped place, or it swings between the two
                break;
            }
        }
        Vec3 target = path.get(next).getBottomCenter();
        double h = target.subtract(p.position()).horizontalDistance();
        boolean diving = swimming && p.isUnderWater();
        lookAt(p, diving ? target.add(0, p.getEyeHeight(), 0) : target.with(net.minecraft.core.Direction.Axis.Y, p.getEyeY()));
        forward = h > 0.2;
        sprint = swimming ? diving && h > 1.5 : true;
        if (swimming) {
            sneak = target.y < p.getY() - 0.6;
            jump = !sneak;
        } else {
            jump = p.isInWater() || p.onGround() && (target.y > p.getY() + 0.5 && h < 1.8 || p.horizontalCollision);
        }
    }

    private static boolean reached(LocalPlayer p, BlockPos node, boolean swimming) {
        Vec3 c = node.getBottomCenter();
        double dy = p.getY() - c.y;
        return c.subtract(p.position()).horizontalDistance() < 0.45 && dy > (swimming ? -0.5 : -0.55) && dy < 1.0;
    }

    /** Whether the body can go there in a straight line at the same height. */
    private static boolean straight(LocalPlayer p, BlockPos to, boolean swimming) {
        Vec3 from = p.position();
        Vec3 d = to.getBottomCenter().subtract(from);
        double len = d.horizontalDistance();
        if (Math.abs(d.y) > (swimming ? 0.8 : 0.3)) {
            return false;
        }
        if (len < 0.5) {
            return true;
        }
        Vec3 side = new Vec3(-d.z / len * 0.35, 0, d.x / len * 0.35);
        for (double t = 0.5; t < len; t += 0.3) {
            Vec3 at = from.add(d.scale(t / len));
            for (int s = -1; s <= 1; s += 2) {
                BlockPos cell = BlockPos.containing(at.x + s * side.x, to.getY(), at.z + s * side.z);
                if (swimming ? !Terrain.isLiquid(p.level(), cell) || !Terrain.open(p.level(), cell) || !Terrain.open(p.level(), cell.above())
                        : !Terrain.dryGround(p.level(), cell)) {
                    return false;
                }
            }
        }
        return true;
    }
}
