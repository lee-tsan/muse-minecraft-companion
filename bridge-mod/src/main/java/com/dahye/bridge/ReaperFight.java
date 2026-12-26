package com.dahye.bridge;

import java.lang.reflect.Method;
import java.util.Comparator;
import java.util.List;
import java.util.stream.StreamSupport;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.monster.Creeper;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.phys.Vec3;

/**
 * Fights the grim reaper of MCA with a sword, as soon as it is there. Its rounds: it blocks for 50 ticks (nothing hurts
 * it, and it harms nobody), then flies at the feet of its target for up to 100 ticks, then backs off for 20. A blow makes
 * it jump behind the attacker most of the time. Four times it rests high up for 400 ticks and calls armored mobs.
 * She never raises a shield: the reaper answers that with blindness and shuffles the hotbar.
 */
final class ReaperFight {
    private static final int BLOCK_TICKS = 50;
    private static final int EAT_TICKS = 34;
    private static final int OFF_TICKS = 20 * 60;

    private final Minecraft mc = Minecraft.getInstance();
    private final Combat combat;
    private final Upkeep upkeep;
    private Method attackState;
    private String state = "IDLE";
    private int stateTicks;
    private int offTicks;
    private String detail = "";

    ReaperFight(Combat combat, Upkeep upkeep) {
        this.combat = combat;
        this.upkeep = upkeep;
    }

    String detail() {
        return detail;
    }

    /** The player said stop. She leaves the reaper alone for a minute. */
    void callOff() {
        offTicks = OFF_TICKS;
    }

    static boolean isReaper(LivingEntity e) {
        return Targets.type(e).equals("mca:grim_reaper");
    }

    /** @return true while it controls the body */
    boolean tick(LocalPlayer p, Body body, ReflexConfig cfg) {
        offTicks--;
        if (offTicks > 0 || !cfg.on("reaper") || p.isCreative() || p.isSpectator() || p.isPassenger() || p.isSleeping() || !Combat.hasWeapon(p)) {
            return false;
        }
        double range = cfg.get("reaperRange");
        LivingEntity reaper = StreamSupport.stream(mc.level.entitiesForRendering().spliterator(), false)
                .filter(e -> e instanceof LivingEntity l && l.isAlive() && e.distanceTo(p) <= range && isReaper(l))
                .map(LivingEntity.class::cast).min(Comparator.comparingDouble(p::distanceTo)).orElse(null);
        if (reaper == null || Fight.bowOrdered) {
            return false;
        }
        combat.lookAround(p);
        String now = stateOf(reaper);
        stateTicks = now.equals(state) ? stateTicks + 1 : 0;
        state = now;
        if (upkeep.isEating()) {
            // A bite is worth finishing, unless the reaper is about to strike
            if (!(state.equals("PRE") && reaper.distanceTo(p) < 5 && p.getHealth() > 6) && upkeep.eatNow(p, body)) {
                Body.lookAt(p, reaper.getBoundingBox().getCenter());
                return true;
            }
            upkeep.stopEating();
        }
        boolean harmless = state.equals("REST") || state.equals("BLOCK") && stateTicks < BLOCK_TICKS - EAT_TICKS;
        LivingEntity other = nearestOther(p);
        if (harmless && wantsFood(p) && (other == null || other.distanceTo(p) > 5) && upkeep.eatNow(p, body)) {
            detail = "eating while the reaper " + (state.equals("REST") ? "rests" : "blocks");
            return true;
        }
        Combat.equipWeapon(p, s -> true);
        double d = reaper.distanceTo(p);
        if (other != null && (state.equals("REST") || state.equals("BLOCK") && other.distanceTo(p) < 6 || other.distanceTo(p) < 3 && d > 6)) {
            detail = "fighting the helpers of the reaper";
            if (!Combat.hit(p, other) && other.distanceTo(p) > 2.5) {
                combat.approach(p, body, other);
            } else {
                body.hold(false, p.isInWater(), false);
                Body.lookAt(p, other.getBoundingBox().getCenter());
            }
            return true;
        }
        detail = "fighting the reaper: " + state;
        switch (state) {
            case "REST" -> {
                Body.lookAt(p, reaper.getBoundingBox().getCenter());
                if (reaper.position().subtract(p.position()).horizontalDistance() > 10) {
                    goNear(p, body, reaper);
                } else {
                    body.hold(false, p.isInWater(), false);
                }
            }
            case "BLOCK" -> {
                // Closer than 2 blocks it would teleport away. From here the first blow lands when it lowers the scythe.
                boolean jump = stateTicks == BLOCK_TICKS - 5 && d < 4.5;
                keepDistance(p, body, reaper, 2.7, 3.4, jump);
            }
            default -> strike(p, body, reaper);
        }
        return true;
    }

    private void strike(LocalPlayer p, Body body, LivingEntity reaper) {
        Vec3 middle = reaper.getBoundingBox().getCenter();
        double d = reaper.distanceTo(p);
        double h = reaper.position().subtract(p.position()).horizontalDistance();
        boolean charging = state.equals("PRE");
        boolean ready = p.getAttackStrengthScale(0.5f) >= 0.95f;
        boolean reach = p.canInteractWithEntity(reaper, 0);
        boolean falling = !p.onGround() && p.getDeltaMovement().y < 0;
        boolean urgent = charging && d < 2.8;
        if (ready && reach && (falling || urgent || p.isInWater()) && Combat.hit(p, reaper)) { // falling: half as much damage again
            body.hold(false, p.isInWater(), false);
            return;
        }
        if (h > 7 && !charging) {
            goNear(p, body, reaper);
            return;
        }
        boolean jump = p.onGround() && p.getAttackStrengthScale(5.5f) >= 0.95f && h < 4.5 && reaper.getY() - p.getY() < 5.5;
        if (charging && !ready && d < 4) {
            keepDistance(p, body, reaper, 6, 99, false); // it hits at the feet, from less than one block
        } else {
            keepDistance(p, body, reaper, charging ? 1.6 : 0.8, charging ? 3 : 1.6, jump);
        }
        Body.lookAt(p, middle);
    }

    /** Looks at the reaper and steps forward or back, but never off a ledge. */
    private void keepDistance(LocalPlayer p, Body body, LivingEntity reaper, double least, double most, boolean jump) {
        Vec3 to = reaper.position().subtract(p.position());
        double h = to.horizontalDistance();
        Vec3 dir = h < 0.05 ? Vec3.ZERO : new Vec3(to.x / h, 0, to.z / h);
        boolean forward = h > most && combat.canStep(p, dir);
        boolean back = h < least && combat.canStep(p, dir.scale(-1));
        body.hold(forward, jump || p.isInWater(), forward && h > 5);
        body.back(back);
        Body.lookAt(p, reaper.getBoundingBox().getCenter());
    }

    private void goNear(LocalPlayer p, Body body, LivingEntity reaper) {
        combat.approachFlyer(p, body, reaper);
    }

    private static boolean wantsFood(LocalPlayer p) {
        int food = p.getFoodData().getFoodLevel();
        return food < 20 && (p.getHealth() < p.getMaxHealth() - 3 || food < 15);
    }

    private LivingEntity nearestOther(LocalPlayer p) {
        List<LivingEntity> near = mc.level.getEntitiesOfClass(LivingEntity.class, p.getBoundingBox().inflate(16, 6, 16),
                e -> e instanceof Enemy && !(e instanceof Creeper) && e.isAlive() && !isReaper(e) && Targets.refusal(e) == null
                        && (combat.canReach(e) || p.canInteractWithEntity(e, 0)));
        return near.stream().min(Comparator.comparingDouble(p::distanceTo)).orElse(null);
    }

    /** What it does right now. The game tells every client. */
    private String stateOf(LivingEntity reaper) {
        try {
            if (attackState == null) {
                attackState = reaper.getClass().getMethod("getAttackState");
            }
            return String.valueOf(attackState.invoke(reaper));
        } catch (ReflectiveOperationException e) {
            return "IDLE"; // another version of MCA
        }
    }
}
