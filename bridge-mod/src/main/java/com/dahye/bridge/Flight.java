package com.dahye.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.function.BooleanSupplier;
import java.util.function.Predicate;
import java.util.function.Supplier;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.component.DataComponents;
import net.minecraft.util.Mth;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.inventory.ClickType;
import net.minecraft.world.item.ElytraItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.component.Fireworks;
import net.minecraft.world.level.ClipContext;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;

/**
 * Flies with an elytra and rockets: puts the elytra on in place of the chestplate, jumps and opens it, climbs with a
 * rocket, keeps some 24 blocks above the ground on the way, glides down onto the place and puts the chestplate back on.
 * Landing is slow enough to take no damage: while she sinks slower than half a block a tick the fall does not count.
 */
final class Flight {
    /** True while a flight has the body, from putting the elytra on to taking it off: reflexes keep out of the way. */
    static volatile boolean flying;

    static final int MIN_ROCKETS = 2;
    private static final int ABOVE_GROUND = 24;
    private static final int CHEST = 6; // the chest slot in the inventory menu

    enum Phase { EQUIP, TAKEOFF, CLIMB, CRUISE, LAND, UNEQUIP, DONE }

    private final Minecraft mc = Minecraft.getInstance();
    private final Body body;
    private final Supplier<Vec3> target;
    private final BooleanSupplier land; // false while following a player still in the air
    private Phase phase = Phase.EQUIP;
    private int ticks;
    private int phaseTicks;
    private int rocketWait;
    private int takeoffs;
    private double startY;
    private Item oldChest;
    private int rocketsAtStart;
    private float lowestHp = Float.MAX_VALUE;

    Flight(Body body, Supplier<Vec3> target, BooleanSupplier land) {
        this.body = body;
        this.target = target;
        this.land = land;
    }

    static boolean plainRocket(ItemStack s) {
        if (!s.is(Items.FIREWORK_ROCKET)) {
            return false;
        }
        Fireworks f = s.get(DataComponents.FIREWORKS);
        return f == null || f.explosions().isEmpty(); // a rocket with stars hurts her when it goes off
    }

    private static boolean usableElytra(ItemStack s) {
        return s.is(Items.ELYTRA) && ElytraItem.isFlyEnabled(s) && s.getMaxDamage() - s.getDamageValue() > 10;
    }

    static boolean canFly(LocalPlayer p) {
        return (usableElytra(p.getItemBySlot(EquipmentSlot.CHEST)) || Menus.count(p, Flight::usableElytra) > 0)
                && Menus.count(p, Flight::plainRocket) >= MIN_ROCKETS;
    }

    /** Throws MISSING_MATERIAL naming what she lacks to fly. */
    static void check(LocalPlayer p) {
        JsonArray need = new JsonArray();
        if (!usableElytra(p.getItemBySlot(EquipmentSlot.CHEST)) && Menus.count(p, Flight::usableElytra) == 0) {
            JsonObject o = new JsonObject();
            o.addProperty("item", "elytra");
            o.addProperty("count", 1);
            need.add(o);
        }
        int rockets = Menus.count(p, Flight::plainRocket);
        if (rockets < MIN_ROCKETS) {
            JsonObject o = new JsonObject();
            o.addProperty("item", "firework_rocket");
            o.addProperty("count", MIN_ROCKETS - rockets);
            need.add(o);
        }
        if (!need.isEmpty()) {
            JsonObject evidence = new JsonObject();
            evidence.add("need", need);
            throw new BridgeException("MISSING_MATERIAL", "prereq", "flying needs an elytra that is not worn out and plain firework rockets", evidence);
        }
    }

    Phase phase() {
        return phase;
    }

    private void go(Phase next) {
        phase = next;
        phaseTicks = 0;
    }

    void start() {
        flying = true;
        rocketsAtStart = Menus.count(mc.player, Flight::plainRocket);
    }

    /** @return true when she is down, with the chestplate back on */
    boolean tick() {
        LocalPlayer p = mc.player;
        Level level = p.level();
        flying = phase != Phase.DONE;
        ticks++;
        phaseTicks++;
        lowestHp = Math.min(lowestHp, p.getHealth());
        if (rocketWait > 0) {
            rocketWait--;
        }
        switch (phase) {
            case EQUIP -> {
                if (usableElytra(p.getItemBySlot(EquipmentSlot.CHEST))) {
                    go(Phase.TAKEOFF);
                } else if (phaseTicks % 5 == 1) {
                    if (phaseTicks > 30) {
                        throw new BridgeException("BLOCKED", "retry", "the elytra would not go on");
                    }
                    if (p.containerMenu != p.inventoryMenu) {
                        p.closeContainer();
                    }
                    ItemStack worn = p.getItemBySlot(EquipmentSlot.CHEST);
                    if (oldChest == null && !worn.isEmpty() && !worn.is(Items.ELYTRA)) {
                        oldChest = worn.getItem();
                    }
                    if (!Menus.hold(p, Flight::usableElytra)) {
                        check(p);
                    }
                    Menus.click(p.inventoryMenu, CHEST, p.getInventory().selected, ClickType.SWAP);
                }
            }
            case TAKEOFF -> takeoff(p, level);
            case CLIMB -> climb(p, level);
            case CRUISE -> cruise(p, level);
            case LAND -> landing(p, level);
            case UNEQUIP -> {
                ItemStack worn = p.getItemBySlot(EquipmentSlot.CHEST);
                if (!worn.is(Items.ELYTRA) || phaseTicks > 30) {
                    go(Phase.DONE);
                } else if (phaseTicks % 5 == 1) {
                    if (p.containerMenu != p.inventoryMenu) {
                        p.closeContainer();
                    }
                    Item old = oldChest;
                    if (old != null && Menus.hold(p, s -> s.is(old))) {
                        Menus.click(p.inventoryMenu, CHEST, p.getInventory().selected, ClickType.SWAP);
                    } else if (p.getInventory().getFreeSlot() >= 0) {
                        Menus.click(p.inventoryMenu, CHEST, 0, ClickType.QUICK_MOVE); // so that she can wear a chestplate later
                    } else {
                        go(Phase.DONE);
                    }
                }
            }
            case DONE -> {}
        }
        if (phase == Phase.DONE) {
            flying = false;
            return true;
        }
        if (ticks > 20 * 600) {
            throw new BridgeException("NAV_PATH_TIMEOUT", "retry", "the flight took too long");
        }
        return false;
    }

    private void takeoff(LocalPlayer p, Level level) {
        Vec3 to = target.get();
        if (p.isFallFlying()) {
            startY = p.getY();
            go(Phase.CLIMB);
            return;
        }
        if (p.onGround() || p.isInWater()) {
            if (++takeoffs > 4 || phaseTicks > 200) {
                throw new BridgeException("BLOCKED", "ask_player", "could not get into the air with the elytra");
            }
            if (!skyAbove(level, p.blockPosition(), 14)) {
                throw new BridgeException("BLOCKED", "ask_player", "no open sky to take off");
            }
            turn(p, yawTo(p, to), -30);
            body.hold(false, true, false); // jump
            return;
        }
        turn(p, yawTo(p, to), -30);
        // open the elytra on the way down: a fresh press of jump in the air
        body.hold(false, p.getDeltaMovement().y < 0 && phaseTicks % 2 == 0, false);
    }

    /** Straight up first, clear of trees and walls around, then off towards the place. */
    private void climb(LocalPlayer p, Level level) {
        if (!p.isFallFlying()) {
            down(p);
            return;
        }
        p.setXRot(-90);
        if (p.getDeltaMovement().y < 0.6) {
            rocket(p);
        }
        if (p.getY() > startY + 12 && clearAround(level, p.blockPosition(), 4) || phaseTicks > 100) {
            go(Phase.CRUISE);
        }
    }

    private static boolean clearAround(Level level, BlockPos at, int r) {
        for (BlockPos q : BlockPos.betweenClosed(at.offset(-r, -2, -r), at.offset(r, 2, r))) {
            if (!level.getBlockState(q).getCollisionShape(level, q).isEmpty()) {
                return false;
            }
        }
        return true;
    }

    private void cruise(LocalPlayer p, Level level) {
        if (!p.isFallFlying()) {
            down(p);
            return;
        }
        Vec3 to = target.get();
        Vec3 at = p.position();
        double d = horizontal(to, at);
        double speed = p.getDeltaMovement().length();
        boolean landing = land.getAsBoolean();
        if (landing && d < Math.max(14, (at.y - to.y) * 2.2)) {
            go(Phase.LAND);
            return;
        }
        double cruiseY = Math.max(to.y + 12, groundAhead(p, level) + ABOVE_GROUND);
        float pitch;
        if (at.y < cruiseY - 3) {
            pitch = -25;
        } else if (at.y > cruiseY + 8) {
            pitch = 12;
        } else {
            pitch = -3;
        }
        boolean wall = wallAhead(p, level);
        if (wall) {
            pitch = -50;
        }
        turn(p, yawTo(p, to), pitch);
        if (!landing && d < 10) {
            return; // close behind a player in the air: glide along
        }
        if (wall && speed < 0.2) {
            return; // caught in something: a rocket would only drive her into it
        }
        if (wall || speed < 1.0 || at.y < cruiseY - 3 && speed < 1.5) {
            rocket(p);
        }
    }

    private void landing(LocalPlayer p, Level level) {
        if (!p.isFallFlying()) {
            down(p);
            return;
        }
        Vec3 to = target.get();
        Vec3 at = p.position();
        Vec3 v = p.getDeltaMovement();
        double d = horizontal(to, at);
        double h = at.y - to.y;
        double hs = v.horizontalDistance();
        float pitch;
        if (h < -0.5 && d > 1.5) {
            pitch = -45; // sank below the place beside it: climb back and try again
            rocket(p);
        } else if (d > 8) {
            // glide in, not steeper than she can sink softly
            pitch = (float) Mth.clamp(Math.toDegrees(Math.atan2(h, d)), -5, 25);
            if (v.y < -0.45) {
                pitch = Math.min(pitch, -8);
            }
            if (h < 3) {
                pitch = -5;
                if (hs < 0.8) {
                    rocket(p);
                }
            }
        } else {
            // over it: brake, then sink slowly with hardly any speed, which an elytra does at a slight downward look
            pitch = hs > 0.45 ? -25 : 6;
            if (v.y < -0.45) {
                pitch = Math.min(pitch, -10);
            }
        }
        int ground = level.getHeight(Heightmap.Types.MOTION_BLOCKING, Mth.floor(at.x), Mth.floor(at.z));
        if (at.y - ground < 2.5 && hs > 0.5) {
            pitch = -15; // flare
        }
        if (wallAhead(p, level) && hs > 0.5) {
            pitch = -45;
            rocket(p);
        }
        turn(p, yawTo(p, to), pitch);
    }
    /** Back on the ground or in the water. */
    private void down(LocalPlayer p) {
        Vec3 to = target.get();
        double d = horizontal(to, p.position());
        if (!land.getAsBoolean() && d > 16 && !p.isInWater() && takeoffs < 4) {
            go(Phase.TAKEOFF); // still following someone in the air
        } else if (land.getAsBoolean() && d > 48 && !p.isInWater() && takeoffs < 4) {
            go(Phase.TAKEOFF); // came down short of the place
        } else if (p.onGround() || p.isInWater() || phaseTicks > 100) {
            go(Phase.UNEQUIP);
        }
    }

    private boolean rocket(LocalPlayer p) {
        if (rocketWait > 0) {
            return false;
        }
        Predicate<ItemStack> r = Flight::plainRocket;
        if (!Menus.hold(p, r)) {
            return false; // out of rockets: glide
        }
        mc.gameMode.useItem(p, InteractionHand.MAIN_HAND);
        rocketWait = 30;
        return true;
    }

    private void turn(LocalPlayer p, float yaw, float pitch) {
        p.setYRot(p.getYRot() + Mth.clamp(Mth.wrapDegrees(yaw - p.getYRot()), -15, 15));
        p.setXRot(p.getXRot() + Mth.clamp(pitch - p.getXRot(), -8, 8));
    }

    private static float yawTo(LocalPlayer p, Vec3 to) {
        Vec3 d = to.subtract(p.position());
        return (float) (Math.toDegrees(Math.atan2(d.z, d.x)) - 90);
    }

    private static double horizontal(Vec3 a, Vec3 b) {
        return a.subtract(b).horizontalDistance();
    }

    /** The highest ground under her and up to 64 blocks ahead, where it is loaded. */
    private static int groundAhead(LocalPlayer p, Level level) {
        Vec3 v = p.getDeltaMovement().multiply(1, 0, 1);
        Vec3 dir = v.lengthSqr() < 1e-4 ? Vec3.directionFromRotation(0, p.getYRot()) : v.normalize();
        int top = level.getMinBuildHeight();
        for (int i = 0; i <= 64; i += 4) {
            Vec3 at = p.position().add(dir.scale(i));
            BlockPos q = BlockPos.containing(at);
            if (level.hasChunkAt(q)) {
                top = Math.max(top, level.getHeight(Heightmap.Types.MOTION_BLOCKING, q.getX(), q.getZ()));
            }
        }
        return top;
    }

    private static boolean wallAhead(LocalPlayer p, Level level) {
        Vec3 v = p.getDeltaMovement();
        if (v.lengthSqr() < 0.01) {
            return false;
        }
        Vec3 from = p.position().add(0, 0.4, 0);
        BlockHitResult hit = level.clip(new ClipContext(from, from.add(v.normalize().scale(Math.max(8, v.length() * 12))),
                ClipContext.Block.COLLIDER, ClipContext.Fluid.NONE, p));
        return hit.getType() == HitResult.Type.BLOCK;
    }

    private static boolean skyAbove(Level level, BlockPos feet, int h) {
        for (int dy = 2; dy <= h; dy++) {
            if (!level.getBlockState(feet.above(dy)).getCollisionShape(level, feet.above(dy)).isEmpty()) {
                return false;
            }
        }
        return true;
    }

    JsonObject describe() {
        JsonObject o = new JsonObject();
        o.addProperty("rockets", rocketsAtStart - Menus.count(mc.player, Flight::plainRocket));
        o.addProperty("sec", Math.round(ticks / 2.0) / 10.0);
        o.addProperty("lowestHp", Math.round(lowestHp * 10) / 10.0);
        o.addProperty("chest", SnapshotCollector.shortName(net.minecraft.core.registries.BuiltInRegistries.ITEM.getKey(mc.player.getItemBySlot(EquipmentSlot.CHEST).getItem())));
        return o;
    }

    void end() {
        flying = false;
    }
}
