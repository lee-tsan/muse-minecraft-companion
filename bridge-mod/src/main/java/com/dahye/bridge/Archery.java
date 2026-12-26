package com.dahye.bridge;

import java.util.ArrayDeque;
import java.util.List;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.util.Mth;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.FlyingMob;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.boss.enderdragon.EndCrystal;
import net.minecraft.world.entity.boss.enderdragon.EnderDragon;
import net.minecraft.world.entity.boss.wither.WitherBoss;
import net.minecraft.world.entity.vehicle.VehicleEntity;
import net.minecraft.world.level.ClipContext;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;

/** Where to aim with a fully drawn bow: the arrow falls, and the target is somewhere else when it arrives. */
final class Archery {
    private static final double SPEED = 3;
    private static final double DRAG = 0.99;
    private static final double GRAVITY = 0.05;
    private static final int MAX_FLIGHT = 60;
    private static final int TRACK = 6; // even
    /** What is seen here is old: the server sends positions every few ticks, and the game glides to them. Both measured. */
    private static final double DELAY = 3;
    private static final double CART_DELAY = 6;

    record Shot(float yaw, float pitch) {}

    private final ArrayDeque<Vec3> track = new ArrayDeque<>();
    private Entity tracked;
    private long lastTick;

    /** Call this in every tick, to know how fast the target moves. */
    void watch(Entity target) {
        long now = target.level().getGameTime();
        if (target != tracked || now - lastTick > 2) {
            track.clear();
            tracked = target;
        }
        lastTick = now;
        track.addLast(target.position());
        if (track.size() > TRACK + 1) {
            track.removeFirst();
        }
    }

    private Vec3 velocity() {
        if (track.size() < 3) {
            return Vec3.ZERO;
        }
        Vec3 v = track.getLast().subtract(track.getFirst()).scale(1.0 / (track.size() - 1));
        if (v.length() > 3) {
            return Vec3.ZERO; // it was teleported
        }
        boolean flies = tracked instanceof FlyingMob || tracked instanceof EnderDragon || tracked instanceof WitherBoss || tracked.isNoGravity();
        return flies ? v : new Vec3(v.x, 0, v.z); // a jump is over before the arrow arrives
    }

    /** How the way of something that flies bends, per tick. The dragon never flies straight on. */
    private Vec3 turn() {
        if (!(tracked instanceof EnderDragon) || track.size() <= TRACK) {
            return Vec3.ZERO;
        }
        Vec3[] at = track.toArray(new Vec3[0]);
        Vec3 before = at[TRACK / 2].subtract(at[0]);
        Vec3 after = at[TRACK].subtract(at[TRACK / 2]);
        Vec3 a = after.subtract(before).scale(4.0 / (TRACK * TRACK));
        return a.length() > 0.1 ? Vec3.ZERO : a;
    }

    /** False while it speeds up or turns. Then nobody knows where it will be. */
    boolean isSteady() {
        if (track.size() <= TRACK) {
            return false;
        }
        Vec3[] at = track.toArray(new Vec3[0]);
        Vec3 before = at[TRACK / 2].subtract(at[0]).scale(2.0 / TRACK);
        Vec3 after = at[TRACK].subtract(at[TRACK / 2]).scale(2.0 / TRACK);
        return after.subtract(before).horizontalDistance() < 0.02 + 0.06 * after.horizontalDistance();
    }

    static Vec3 center(Entity target) {
        return target instanceof EnderDragon dragon ? dragon.getSubEntities()[dragon.distanceTo(Minecraft.getInstance().player) < 28 ? 0 : 2].getBoundingBox().getCenter() // the head takes four times the damage, the body is easier to hit
                : target instanceof EndCrystal ? target.position().add(0, 1.7, 0) // the edge of the tower hides the rest
                : target.getBoundingBox().getCenter();
    }

    /** @return null when the arrow would not get there, or would hit something else */
    Shot aim(LocalPlayer p) {
        return aim(p, p.getEyePosition());
    }

    /** The same from another place. */
    Shot aim(LocalPlayer p, Vec3 eye) {
        Vec3 from = eye.add(0, -0.1, 0);
        Vec3 v = velocity();
        Vec3 turn = turn();
        Vec3 now = center(tracked);
        double delay = tracked.getVehicle() instanceof VehicleEntity ? CART_DELAY : DELAY;
        double ticks = now.distanceTo(from) / SPEED;
        double up = 0;
        Vec3 dir = Vec3.ZERO;
        Vec3 at = now;
        for (int i = 0; i < 12; i++) {
            double t0 = ticks + delay;
            at = now.add(v.scale(t0)).add(turn.scale(t0 * Math.min(t0, 15) / 2));
            dir = at.add(0, up, 0).subtract(from).normalize();
            double far = at.subtract(from).horizontalDistance();
            Vec3 pos = from;
            Vec3 speed = dir.scale(SPEED);
            int t = 0;
            double part = 0;
            for (; t < MAX_FLIGHT; t++) {
                double before = pos.subtract(from).horizontalDistance();
                double step = speed.horizontalDistance();
                if (before + step >= far) {
                    part = step < 1e-6 ? 0 : (far - before) / step;
                    pos = pos.add(speed.scale(part));
                    break;
                }
                pos = pos.add(speed);
                speed = speed.scale(DRAG).add(0, -GRAVITY, 0);
            }
            if (t == MAX_FLIGHT) {
                return null;
            }
            ticks = t + part;
            double miss = at.y - pos.y;
            if (Math.abs(miss) < 0.05 && i > 2) {
                break;
            }
            up += miss;
        }
        if (!clear(p, from, dir, tracked.getBoundingBox().move(at.subtract(now)))) {
            return null;
        }
        return new Shot((float) Mth.wrapDegrees(Math.toDegrees(Math.atan2(dir.z, dir.x)) - 90),
                (float) Mth.clamp(-Math.toDegrees(Math.atan2(dir.y, dir.horizontalDistance())), -90, 90));
    }

    /** No wall before the target, and nobody who must not be hurt before or behind it. */
    private boolean clear(LocalPlayer p, Vec3 from, Vec3 dir, AABB target) {
        boolean arrived = false;
        target = target.inflate(0.1);
        List<Entity> friends = p.level().getEntities(p, p.getBoundingBox().inflate(48),
                e -> e != tracked && e instanceof LivingEntity && Targets.refusal(e) != null);
        Vec3 pos = from;
        Vec3 speed = dir.scale(SPEED);
        for (int t = 0; t < MAX_FLIGHT; t++) {
            Vec3 next = pos.add(speed);
            AABB way = new AABB(pos, next).inflate(0.7);
            for (Entity e : friends) {
                AABB body = e.getBoundingBox().inflate(0.7);
                if (way.intersects(body) && (body.contains(pos) || body.clip(pos, next).isPresent())) {
                    return false;
                }
            }
            HitResult wall = p.level().clip(new ClipContext(pos, next, ClipContext.Block.COLLIDER, ClipContext.Fluid.NONE, p));
            boolean stopped = wall.getType() != HitResult.Type.MISS;
            arrived |= target.contains(pos) || target.clip(pos, stopped ? wall.getLocation() : next).isPresent();
            if (stopped) {
                return arrived;
            }
            pos = next;
            speed = speed.scale(DRAG).add(0, -GRAVITY, 0);
        }
        return arrived;
    }
}
