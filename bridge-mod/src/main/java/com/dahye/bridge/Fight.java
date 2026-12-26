package com.dahye.bridge;

import baritone.api.pathing.goals.GoalBlock;
import baritone.api.pathing.goals.GoalNear;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;
import java.util.stream.StreamSupport;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.network.protocol.game.ServerboundMovePlayerPacket;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.AreaEffectCloud;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.FlyingMob;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.boss.EnderDragonPart;
import net.minecraft.world.entity.boss.enderdragon.EndCrystal;
import net.minecraft.world.entity.boss.enderdragon.EnderDragon;
import net.minecraft.world.entity.boss.wither.WitherBoss;
import net.minecraft.world.entity.monster.Blaze;
import net.minecraft.world.entity.monster.EnderMan;
import net.minecraft.world.entity.monster.Vex;
import net.minecraft.world.item.BowItem;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.SwordItem;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

/** Attacks one creature until it is dead, with a bow or from close by. */
final class Fight {
    enum Weapon {
        AUTO, MELEE, BOW;

        static Weapon of(JsonObject args) {
            if (!args.has("weapon")) {
                return AUTO;
            }
            return switch (BaritoneAdapter.Args.string(args, "weapon")) {
                case "auto" -> AUTO;
                case "melee" -> MELEE;
                case "bow" -> BOW;
                default -> throw BridgeException.badArgs("weapon must be auto, melee or bow");
            };
        }
    }

    enum Result { GOING, DEAD, GONE, UNREACHABLE }

    /** Shots and hits of a whole task. */
    static final class Tally {
        final Set<String> weapons = new LinkedHashSet<>();
        int shots;
        int hits;

        void addTo(JsonObject o) {
            JsonArray a = new JsonArray();
            weapons.forEach(a::add);
            o.add("weapons", a);
            if (shots > 0) {
                o.addProperty("shots", shots);
                o.addProperty("arrowsHit", hits);
            }
        }
    }

    private static final int DRAW_TICKS = 22; // the server may have counted one or two less
    private static final int PATIENCE = 25;
    private static final int USELESS_SHOTS = 6;
    private static final int FLYER_PATIENCE = 1200;
    private static final int OTHER_WAY_TICKS = 200;

    /** The creature that a command attacks right now, or -1. The combat reflex leaves it to the command. */
    static int targetId = -1;
    /** A command tells her to use the bow, so the reaper reflex keeps its sword away. */
    static boolean bowOrdered;
    /** She runs out of a harmful cloud. */
    static boolean dodging;

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final Entity target;
    private final Weapon weapon;
    private final Tally tally;
    private final Archery archery = new Archery();

    private boolean drawing;
    private int pause;
    private int blocked;
    private int closer = 16;
    private BlockPos vantage;
    private Entity crystal;
    private int crystalAge;
    private int crystalPause;
    private int atSpot;
    private final Set<Integer> unreachable = new HashSet<>();
    private BlockPos spot;
    private Predicate<Vec3> clouded = q -> false;
    private int uselessShots;
    private float lastHealth;
    private int sinceShot = 1000;
    private int otherWay; // while positive, the other weapon than usual
    private boolean otherIsBow;

    private int walkAge;
    private int failures;
    private boolean climbed;
    /** How far down she follows a target, for a bodyguard who must not leave the player for the bottom of a cliff. */
    private int maxDrop = Integer.MAX_VALUE;
    private int waiting;

    Fight(BaritoneAdapter baritone, Entity target, Weapon weapon, Tally tally) {
        this.baritone = baritone;
        this.target = target;
        this.weapon = weapon;
        this.tally = tally;
        lastHealth = health();
    }

    Entity target() {
        return target;
    }

    private float health() {
        return target instanceof LivingEntity l ? l.getHealth() : 1;
    }

    // ---- which weapon ----

    static boolean hasBow(LocalPlayer p) {
        return Menus.count(p, s -> s.getItem() instanceof BowItem) > 0;
    }

    static boolean hasArrow(LocalPlayer p) {
        return !p.getProjectile(new ItemStack(Items.BOW)).isEmpty();
    }

    static void requireBow(LocalPlayer p) {
        if (!hasBow(p)) {
            throw VanillaActions.missing(Items.BOW, 1);
        }
        if (!hasArrow(p)) {
            throw VanillaActions.missing(Items.ARROW, 1);
        }
    }

    /** Arrows do nothing to these right now. */
    private boolean arrowProof() {
        return target instanceof EnderMan || target instanceof WitherBoss w && w.isPowered()
                || target instanceof EnderDragon d && d.getPhaseManager().getCurrentPhase().isSitting();
    }

    boolean flies() {
        return target instanceof FlyingMob || target instanceof WitherBoss || target instanceof EnderDragon
                || target instanceof Blaze || target instanceof Vex || Targets.type(target).equals("mca:grim_reaper");
    }

    private boolean useBow(LocalPlayer p) {
        if (target instanceof EndCrystal) {
            requireBow(p); // it explodes
            return true;
        }
        if (weapon == Weapon.MELEE || arrowProof()) {
            return false;
        }
        if (weapon == Weapon.BOW) {
            requireBow(p);
        }
        if (!hasBow(p) || !hasArrow(p)) {
            return false;
        }
        return otherWay > 0 ? otherIsBow : weapon == Weapon.BOW || flies();
    }

    private void tryOther(boolean bow) {
        otherWay = OTHER_WAY_TICKS;
        otherIsBow = bow;
        uselessShots = 0;
        failures = 0;
        waiting = 0;
    }

    // ---- fighting ----

    Result tick(LocalPlayer p) {
        if (target instanceof LivingEntity l && l.isDeadOrDying()) {
            if (sinceShot < 60 && lastHealth > 0) {
                tally.hits++;
                lastHealth = 0;
            }
            return Result.DEAD;
        }
        if (target.isRemoved()) {
            return target instanceof EndCrystal && target.distanceTo(p) < 100 ? Result.DEAD : Result.GONE;
        }
        targetId = target.getId();
        sinceShot++;
        float now = health();
        if (now < lastHealth && sinceShot < 60) {
            tally.hits++;
            uselessShots = 0;
            sinceShot = 1000;
        }
        lastHealth = now;
        otherWay--;
        pause--;
        walkAge++;
        if (dodge(p)) {
            return Result.GOING;
        }
        if (useBow(p)) {
            return shoot(p);
        }
        layDown(p);
        return strike(p);
    }

    /** The dragon heals at its crystals, so those come first. Arrows do not get into the two cages. */
    private Entity aimedAt(LocalPlayer p) {
        if (!(target instanceof EnderDragon)) {
            return target;
        }
        if (crystal != null && crystal.isRemoved()) {
            if (sinceShot < 60) {
                tally.hits++;
            }
            crystal = null;
            spot = null;
            crystalPause = 0;
        }
        if (crystal != null && ++crystalAge < 600 || --crystalPause > 0) {
            return crystal == null ? target : crystal;
        }
        if (crystal != null) {
            unreachable.add(crystal.getId());
        }
        spot = null;
        crystalAge = 0;
        List<Entity> all = StreamSupport.stream(mc.level.entitiesForRendering().spliterator(), false)
                .filter(e -> e instanceof EndCrystal && !e.isRemoved() && !isCaged(e)).sorted(Comparator.comparingDouble(p::distanceTo)).toList();
        crystal = all.stream().filter(e -> e.distanceTo(p) < range(e) && inSight(p, e)).findFirst()
                .orElse(all.stream().filter(e -> !unreachable.contains(e.getId())).findFirst().orElse(null));
        if (crystal == null) {
            crystalPause = 100;
            unreachable.clear();
            if (!all.isEmpty() && p.position().horizontalDistance() > 12) { // most towers can be hit from the middle
                baritone.walkTo(new GoalNear(new BlockPos(0, Terrain.feet(p).getY(), 0), 8));
            }
            return target;
        }
        return crystal;
    }

    private static boolean isCaged(Entity crystal) {
        BlockPos b = crystal.blockPosition();
        return BlockPos.betweenClosedStream(b.offset(-3, 0, -3), b.offset(3, 2, 3)).anyMatch(q -> crystal.level().getBlockState(q).is(Blocks.IRON_BARS));
    }

    /** Goes to where a crystal on its tower can be hit. From below the tower is in the way. */
    private Result goToSpot(LocalPlayer p) {
        layDown(p);
        if (spot == null) {
            spot = vantage(p, crystal);
            if (spot == null) {
                crystalAge = 600; // try the next one
                return Result.GOING;
            }
        }
        if (spot.equals(Terrain.feet(p))) {
            if (++atSpot > 20) {
                crystalAge = 600;
            }
        } else if (walkAge > 10 && !baritone.walking()) {
            atSpot = 0;
            walkAge = 0;
            baritone.walkTo(new GoalBlock(spot));
        }
        return Result.GOING;
    }
    private static boolean inCloud(List<AreaEffectCloud> clouds, Vec3 at, double margin) {
        return clouds.stream().anyMatch(c -> Math.abs(c.getY() - at.y) < 3 && c.position().subtract(at).horizontalDistance() < c.getRadius() + margin);
    }

    /** Steps out of the breath of the dragon and out of other clouds. */
    private boolean dodge(LocalPlayer p) {
        List<AreaEffectCloud> clouds = p.level().getEntitiesOfClass(AreaEffectCloud.class, p.getBoundingBox().inflate(16, 4, 16));
        clouded = q -> inCloud(clouds, q, 0.5);
        dodging = clouded.test(p.position());
        if (!dodging) {
            return false;
        }
        layDown(p);
        if (walkAge > 10) {
            for (BlockPos q : Terrain.walk(p.level(), Terrain.feet(p), 16).keySet()) {
                if (!inCloud(clouds, q.getBottomCenter(), 4)) { // it grows
                    walkAge = 0;
                    baritone.walkTo(new GoalBlock(q));
                    break;
                }
            }
        }
        return true;
    }

    private static boolean inSight(LocalPlayer p, Entity e) {
        Archery a = new Archery();
        a.watch(e);
        return a.aim(p) != null;
    }

    private static double range(Entity e) {
        return e instanceof EndCrystal ? 72 : e instanceof EnderDragon ? 45 : 24 + 10 * Math.min(e.getBbWidth(), e.getBbHeight());
    }

    private Result shoot(LocalPlayer p) {
        Entity e = aimedAt(p);
        archery.watch(e);
        Archery.Shot shot = e.distanceTo(p) > range(e) ? null : archery.aim(p);
        if (shot == null) {
            if (e != target && e == crystal) {
                return goToSpot(p);
            }
            return getCloser(p, e);
        }
        blocked = 0;
        closer = 16;
        failures = 0;
        if (baritone.walking()) {
            baritone.stop();
            return Result.GOING;
        }
        p.setYRot(shot.yaw());
        p.setXRot(shot.pitch());
        if (!drawing) {
            draw(p);
        } else if (!p.isUsingItem()) { // interrupted
            drawing = false;
            mc.options.keyUse.setDown(false);
        } else if (p.getTicksUsingItem() >= DRAW_TICKS && (flies() || archery.isSteady() || p.getTicksUsingItem() > DRAW_TICKS + PATIENCE)) {
            // The server shoots where it last saw her look
            p.connection.send(new ServerboundMovePlayerPacket.Rot(shot.yaw(), shot.pitch(), p.onGround()));
            mc.options.keyUse.setDown(false);
            mc.gameMode.releaseUsingItem(p);
            drawing = false;
            pause = Upkeep.waiting ? 10 : 3;
            tally.weapons.add("bow");
            tally.shots++;
            sinceShot = 0;
            if (e == target && ++uselessShots >= USELESS_SHOTS && !flies()) {
                tryOther(false);
            }
        }
        return Result.GOING;
    }

    private void draw(LocalPlayer p) {
        if (pause > 0 || Upkeep.waiting || !p.onGround() || p.getDeltaMovement().horizontalDistance() > 0.05) {
            return;
        }
        if (p.containerMenu != p.inventoryMenu) {
            p.closeContainer();
        }
        if (Menus.hold(p, s -> s.getItem() instanceof BowItem) && !p.isUsingItem()) {
            mc.gameMode.useItem(p, InteractionHand.MAIN_HAND);
            drawing = p.isUsingItem();
            mc.options.keyUse.setDown(drawing); // the client lets go when the key is up
            pause = 5;
        }
    }

    private Result getCloser(LocalPlayer p, Entity e) {
        if (++blocked > 60) {
            layDown(p);
        }
        boolean circling = target instanceof EnderDragon;
        if (circling && blocked > 15 && walkAge > 40 && p.position().horizontalDistance() > 20) {
            walkAge = 0;
            baritone.walkTo(new GoalNear(new BlockPos(0, Terrain.feet(p).getY(), 0), 12)); // it circles around the middle
        }
        if (blocked <= 15 || drawing || circling) {
            return Result.GOING;
        }
        if (blocked % 40 == 16) {
            vantage = vantage(p, target);
        }
        if (vantage != null) {
            if (!baritone.walking() && walkAge > 5 && !vantage.equals(Terrain.feet(p))) {
                walkAge = 0;
                baritone.walkTo(new GoalBlock(vantage));
            }
            return Result.GOING;
        }
        if (blocked % 60 == 0) {
            closer = Math.max(3, closer - 4);
        }
        if (walk(p, closer)) {
            return Result.GOING;
        }
        if (flies() && blocked < FLYER_PATIENCE) {
            failures = 0; // it comes back
            return Result.GOING;
        }
        if (weapon == Weapon.AUTO && !flies()) {
            tryOther(false);
            return Result.GOING;
        }
        return Result.UNREACHABLE;
    }

    /** The nearest place with a clear shot, or null. */
    private BlockPos vantage(LocalPlayer p, Entity target) {
        int looked = 0;
        for (BlockPos q : Terrain.walk(p.level(), Terrain.feet(p), 24).keySet()) {
            // Not every cell, and not right below it
            if ((q.getX() + 2 * q.getZ()) % 5 != 0 || q.distSqr(target.blockPosition()) < 25 || looked++ > 200) {
                continue;
            }
            Vec3 eye = q.getBottomCenter().add(0, p.getEyeHeight(), 0);
            if (eye.distanceTo(target.position()) < range(target) && archery.aim(p, eye) != null) {
                return q;
            }
        }
        return null;
    }

    /** Lets go of the bow without shooting: the draw is forgotten when something else is in the hand. */
    private void layDown(LocalPlayer p) {
        if (drawing) {
            drawing = false;
            p.getInventory().selected = (p.getInventory().selected + 1) % 9;
            p.stopUsingItem();
            mc.options.keyUse.setDown(false);
        }
    }

    private Result strike(LocalPlayer p) {
        Entity part = target;
        if (target instanceof EnderDragon dragon) {
            for (EnderDragonPart x : dragon.getSubEntities()) {
                if (part == target || x.distanceTo(p) < part.distanceTo(p)) {
                    part = x;
                }
            }
            Entity head = dragon.getSubEntities()[0]; // four times the damage
            part = p.canInteractWithEntity(head.getBoundingBox(), 0) ? head : part;
        }
        // A sword also hurts whoever stands next to the target
        boolean friend = !p.level().getEntities(p, target.getBoundingBox().inflate(1.5, 0.5, 1.5),
                e -> e != target && e instanceof LivingEntity && Targets.refusal(e) != null).isEmpty();
        Combat.equipWeapon(p, s -> !friend || !(s.getItem() instanceof SwordItem));
        if (p.canInteractWithEntity(part.getBoundingBox(), 0) && p.hasLineOfSight(part)) {
            if (baritone.walking()) {
                baritone.stop();
            }
            failures = 0;
            waiting = 0;
            Body.lookAt(p, part.getBoundingBox().getCenter());
            if (!(friend && p.getMainHandItem().getItem() instanceof SwordItem) && Combat.hit(p, part)) {
                tally.weapons.add("melee");
            }
            return Result.GOING;
        }
        if (target instanceof EnderDragon dragon && part != target) {
            return besideHead(p, dragon.getSubEntities()[0]);
        }
        boolean close = ground().distSqr(Terrain.feet(p)) <= 4;
        waiting = close ? waiting + 1 : 0;
        if (waiting > (flies() ? 600 : 100) || !close && !walk(p, 1)) {
            if (weapon == Weapon.AUTO && hasBow(p) && hasArrow(p) && !arrowProof()) {
                tryOther(true);
                return Result.GOING;
            }
            return Result.UNREACHABLE;
        }
        return Result.GOING;
    }

    /** Only the head takes full damage. The dragon breathes away from it, so there is room next to it and behind it. */
    private Result besideHead(LocalPlayer p, Entity head) {
        if (walkAge < 5) {
            return Result.GOING;
        }
        walkAge = 0;
        BlockPos best = null;
        double nearest = 3.2 * 3.2;
        for (BlockPos q : Terrain.walk(p.level(), Terrain.feet(p), 24).keySet()) {
            Vec3 eye = q.getBottomCenter().add(0, p.getEyeHeight(), 0);
            double d = head.getBoundingBox().distanceToSqr(eye);
            if (d < nearest && !clouded.test(q.getBottomCenter())) {
                nearest = d;
                best = q;
            }
        }
        if (best == null) {
            baritone.stop(); // it still flies, or breathes on everything around
        } else {
            baritone.walkTo(new GoalBlock(best));
        }
        return Result.GOING;
    }

    private BlockPos ground() {
        BlockPos b = Terrain.feet(target);
        for (int i = 0; i < 40 && Terrain.open(target.level(), b.below()) && !Terrain.isLiquid(target.level(), b); i++) {
            b = b.below();
        }
        return b;
    }

    Fight guarding() {
        maxDrop = 5;
        return this;
    }

    /** @return false when there is no way */
    private boolean walk(LocalPlayer p, int distance) {
        if (Terrain.feet(p).getY() - ground().getY() > maxDrop) {
            // knocked off a ledge, or down a hole: not worth jumping after
            baritone.stop();
            return false;
        }
        if (walkAge < (baritone.walking() ? 10 : 5)) {
            return true;
        }
        if (baritone.walking()) {
            failures = 0;
        } else if (p.onGround() && ++failures > 8) {
            if (climbed || !Escape.INSTANCE.request(p)) {
                return false;
            }
            climbed = true;
            failures = 0;
        }
        walkAge = 0;
        baritone.walkTo(new GoalNear(ground(), distance));
        return true;
    }

    /** A reflex controls the body for a moment. */
    void interrupted(LocalPlayer p) {
        layDown(p);
    }

    void stop(LocalPlayer p) {
        layDown(p);
        targetId = -1;
        dodging = false;
    }
}
