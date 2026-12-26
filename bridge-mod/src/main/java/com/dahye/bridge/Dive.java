package com.dahye.bridge;

import com.google.gson.JsonObject;
import java.util.List;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.world.effect.MobEffectUtil;
import net.minecraft.world.phys.Vec3;

/**
 * Swims under water like a player, where Baritone has no way: it stays on the surface. Used for flooded passages and for
 * places at the bottom. A dive is only planned when the air lasts for it, with some to spare.
 */
final class Dive extends BaritoneAdapter.Task {
    /** Blocks per second, swimming without sprint; sprinting is twice as fast. */
    static final double SPEED = 2.0;
    private static final double SPARE_SEC = 4;
    private static final int RADIUS = 32;

    private static int left = -1;

    private final Minecraft mc = Minecraft.getInstance();
    private final Body body;
    private final List<BlockPos> path;
    private final BlockPos target;
    private final long r2;
    private boolean broken;

    private Dive(Body body, List<BlockPos> path, BlockPos target, long r2) {
        this.body = body;
        this.path = path;
        this.target = target;
        this.r2 = r2;
    }

    /** Breaths still needed on the planned way, for the rescue reflex; -1 when she is not diving. */
    static int breathsLeft() {
        return left;
    }

    /** @return null when there is no way under water, or the air would not last */
    static Dive plan(Body body, LocalPlayer p, BlockPos target, int range) {
        if (target == null || p.isPassenger()) {
            return null;
        }
        int maxUnder = MobEffectUtil.hasWaterBreathing(p) ? RADIUS * 4 : (int) ((p.getMaxAirSupply() / 20.0 - SPARE_SEC) * SPEED);
        BlockPos start = Terrain.feet(p);
        double before = start.distSqr(target);
        long r2 = (long) range * range;
        List<BlockPos> path = Terrain.dive(p.level(), start, RADIUS, maxUnder,
                q -> q.distSqr(target) <= r2 + 1, q -> q.distSqr(target) + 9 <= before);
        return path == null ? null : new Dive(body, path, target, r2);
    }

    @Override
    void start() {
        body.setPath(path);
        left = under();
    }

    @Override
    JsonObject tick() {
        LocalPlayer p = mc.player;
        if (broken || !body.hasPath()) {
            left = -1;
            JsonObject o = new JsonObject();
            BlockPos at = Terrain.feet(p);
            if (!broken && at.distSqr(target) <= r2 + 1) {
                o.add("pos", SnapshotCollector.pos(at)); // there: at the bottom Baritone would not even notice
                o.addProperty("dist", SnapshotCollector.round(Math.sqrt(at.distSqr(target))));
            }
            return o;
        }
        body.followPath(p, p.isInWater());
        body.endTick(p);
        left = under();
        return null;
    }

    /** A reflex took over: the rest of the way may no longer suit, so the walk starts again from where she is. */
    @Override
    void interrupted() {
        broken = true;
        left = -1;
    }

    @Override
    void end() {
        left = -1;
        body.setPath(null);
    }

    @Override
    int defaultTimeoutSec() {
        return 120;
    }

    /** Places with the head under water from the nearest one on, to the next breath. */
    private int under() {
        LocalPlayer p = mc.player;
        Vec3 at = p.position();
        int from = 0;
        for (int i = 1; i < path.size(); i++) {
            if (path.get(i).getBottomCenter().distanceToSqr(at) < path.get(from).getBottomCenter().distanceToSqr(at)) {
                from = i;
            }
        }
        int n = 0;
        for (int i = from; i < path.size(); i++) {
            if (Terrain.isWater(p.level(), path.get(i).above())) {
                n++;
            } else if (n > 0) {
                break;
            }
        }
        return n;
    }
}
