package com.dahye.bridge;

import java.util.List;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.tags.FluidTags;
import net.minecraft.world.effect.MobEffectUtil;
import net.minecraft.world.effect.MobEffects;
import net.minecraft.world.level.Level;

/**
 * Gets out of water before the air runs out, and out of lava or fire at once. Also works with no task running: Baritone
 * stops at its goal even when that is under water, and an idle client then sinks and drowns.
 */
final class LiquidRescue {
    private static final int SEARCH_RADIUS = 32;
    private static final int REPLAN_TICKS = 60;

    private String kind;
    private String detail = "";
    private boolean surfacing;
    private int submergedTicks;
    private int dryTicks;
    private int replanIn;

    String detail() {
        return detail;
    }

    /** @return "water" or "lava" while it controls the body, else null */
    String tick(LocalPlayer p, Body body, ReflexConfig cfg, boolean taskRunning) {
        boolean eyesInWater = p.isEyeInFluid(FluidTags.WATER);
        submergedTicks = eyesInWater ? submergedTicks + 1 : 0;
        if (p.isCreative() || p.isSpectator() || p.isPassenger()) {
            return kind = null;
        }
        boolean fireproof = p.hasEffect(MobEffects.FIRE_RESISTANCE);
        if (!fireproof && (p.isInLava() || p.isOnFire()) && !p.isInWater()) {
            return lava(p, body);
        }
        if ("lava".equals(kind)) {
            kind = null;
        }
        return water(p, body, cfg, taskRunning, eyesInWater);
    }

    private String lava(LocalPlayer p, Body body) {
        Level level = p.level();
        if (!"lava".equals(kind)) {
            kind = "lava";
            replanIn = 0;
        }
        boolean swimming = p.isInLava();
        if (--replanIn <= 0 || !body.hasPath()) {
            replanIn = 10;
            if (swimming) {
                detail = "leaving lava";
                body.setPath(Terrain.swim(level, feet(p), 16, q -> Terrain.dryGround(level, q)));
            } else {
                // Burning lasts 15 s after lava, which is deadly. Run to water if there is some.
                detail = "on fire";
                List<BlockPos> path = Terrain.walk(level, feet(p), 12).values().stream()
                        .filter(n -> waterNextTo(level, n.pos()) != null).findFirst().map(Terrain.Node::path).orElse(null);
                if (path == null) {
                    return kind = null;
                }
                path.add(waterNextTo(level, path.getLast()));
                body.setPath(path);
            }
        }
        body.followPath(p, swimming);
        return kind;
    }

    private static BlockPos waterNextTo(Level level, BlockPos p) {
        for (var d : net.minecraft.core.Direction.Plane.HORIZONTAL) {
            BlockPos side = p.relative(d);
            for (BlockPos q : List.of(side, side.below())) {
                if (Terrain.isWater(level, q) && Terrain.open(level, side) && Terrain.open(level, side.above())) {
                    return q;
                }
            }
        }
        return null;
    }

    private String water(LocalPlayer p, Body body, ReflexConfig cfg, boolean taskRunning, boolean eyesInWater) {
        double air = SnapshotCollector.air(p);
        int diving = Dive.breathsLeft();
        double secondsLeft = Math.max(0, p.getAirSupply()) / 20.0;
        if (kind != null && diving >= 0 && secondsLeft > diving / Dive.SPEED + 2) {
            detail = "diving on purpose";
            return kind = null; // a planned dive that the air lasts for
        }
        if (kind == null) {
            if (!eyesInWater || MobEffectUtil.hasWaterBreathing(p)) {
                return null;
            }
            boolean urgent = diving >= 0 ? secondsLeft <= diving / Dive.SPEED + 2 : air <= cfg.get("oxygenLow") || secondsLeft <= depth(p) / 2.5 + 3;
            boolean idleTooLong = !taskRunning && submergedTicks * 50 >= cfg.get("idleSubmergeMs");
            if (!urgent && !idleTooLong) {
                return null;
            }
            kind = "water";
            surfacing = true;
            replanIn = 0;
            dryTicks = 0;
        }
        if (p.onGround() && !p.isInWater()) {
            detail = "ashore";
            return kind = null;
        }
        // Jumping onto a bank leaves the water for a moment, so only a longer dry spell (a ladder) counts
        dryTicks = p.isInWater() ? 0 : dryTicks + 1;
        if (dryTicks > 30) {
            detail = "out of the water";
            return kind = null;
        }
        if (taskRunning && !eyesInWater && air >= 18) {
            detail = "breathing again, task resumes";
            return kind = null;
        }
        if (eyesInWater != surfacing) {
            surfacing = eyesInWater;
            replanIn = 0;
        }
        if (--replanIn <= 0) {
            replanIn = REPLAN_TICKS;
            plan(p, body, taskRunning);
        }
        body.followPath(p, true);
        return kind;
    }

    private void plan(LocalPlayer p, Body body, boolean taskRunning) {
        Level level = p.level();
        BlockPos start = feet(p);
        if (surfacing) {
            List<BlockPos> up = Terrain.swim(level, start, SEARCH_RADIUS,
                    q -> !Terrain.isLiquid(level, q.above()) && Terrain.open(level, q.above()));
            detail = up == null ? "no air found, swimming straight up" : "swimming to air";
            body.setPath(up);
        } else if (taskRunning) {
            detail = "catching breath";
            body.setPath(null);
        } else {
            List<BlockPos> shore = Terrain.swim(level, start, SEARCH_RADIUS, q -> Terrain.dryGround(level, q));
            detail = shore == null ? "no shore nearby, staying afloat" : "swimming to the shore";
            body.setPath(shore);
        }
    }

    private static BlockPos feet(LocalPlayer p) {
        return BlockPos.containing(p.getX(), p.getY() + 0.2, p.getZ());
    }

    private static int depth(LocalPlayer p) {
        BlockPos eye = BlockPos.containing(p.getEyePosition());
        int d = 0;
        while (d < 40 && Terrain.isWater(p.level(), eye.above(d))) {
            d++;
        }
        return d;
    }
}
