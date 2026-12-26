package com.dahye.bridge;

import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.NeutralMob;
import net.minecraft.world.entity.ai.attributes.Attributes;
import net.minecraft.world.entity.monster.Creeper;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.entity.monster.RangedAttackMob;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.Level;
import net.minecraft.world.phys.Vec3;

/** Fights what attacks, runs when health is low, and hits creepers only between retreats. */
final class Combat {
    private static final int FIELD_RADIUS = 20;
    private static final double TRACK_RANGE = 18;

    private final Minecraft mc = Minecraft.getInstance();
    private Map<BlockPos, Terrain.Node> field = Map.of();
    private int fieldAge;
    private int ticksSinceHurt = 1000;
    private int lastHurtTime;

    private String kind;
    private String detail = "";
    private int quietTicks;
    private boolean fleeing;
    private boolean safe;
    private boolean hiddenNow;
    private int fledAt = -100000;
    private int chasedBy; // how many were after her when she last ran
    private final Shelter shelter = new Shelter(); // behind cover from every archer, with nothing else close
    private static final double SAFE_TO_EAT = 6;
    private int replanIn;

    /** A mob she cannot hurt, in leaves above her for example, must not hold up the task for good. */
    private static final int GIVE_UP_TICKS = 20 * 15;
    private static final int IGNORE_TICKS = 20 * 60;
    private final Map<Integer, Integer> ignored = new HashMap<>();
    private int targetId = -1;
    private float targetHealth;
    private int uselessTicks;

    private int creeperId = -1;
    private boolean shielding;
    private boolean fetching; // walking back for the blocks of a shelter
    private boolean lastRetreatFound = true;
    private boolean retreating;
    private int retreatTicks;
    private int farTicks;

    String detail() {
        return detail;
    }

    String tick(LocalPlayer p, Body body, ReflexConfig cfg) {
        ticksSinceHurt = p.hurtTime > lastHurtTime ? 0 : ticksSinceHurt + 1;
        lastHurtTime = p.hurtTime;
        if (p.isCreative() || p.isSpectator() || p.isPassenger() || p.isSleeping()) {
            return end();
        }
        List<LivingEntity> near = mc.level.getEntitiesOfClass(LivingEntity.class, p.getBoundingBox().inflate(TRACK_RANGE),
                e -> e instanceof Enemy && e.isAlive());
        ignored.values().removeIf(until -> until < p.tickCount - IGNORE_TICKS); // she may have left the world in between
        if (shelter.active()) {
            boolean healed = p.getHealth() >= Math.min(p.getMaxHealth(), cfg.get("fleeHp") + 12);
            if (shelter.tick(p, body, healed, near)) {
                kind = "low_hp";
                detail = shelter.detail();
                fleeing = true;
                safe = shelter.enclosed();
                return kind;
            }
            fleeing = false; // out again: fight or run as usual
        }
        if (near.isEmpty() && (kind == null || fetching)) {
            fieldAge = 0; // too old by the time the next mob shows up
            if (shelter.tidy(p)) {
                kind = "low_hp";
                detail = shelter.detail();
                return kind;
            }
            BlockPos left = shelter.leftover(p);
            fetching = left != null;
            if (left != null) { // walk back for the blocks of a shelter she was knocked out of
                if (replanIn-- <= 0 || !body.hasPath()) {
                    replanIn = 20;
                    field = Terrain.walk(p.level(), Terrain.feet(p), FIELD_RADIUS);
                    Terrain.Node n = nodeToReach(left);
                    body.setPath(n == null ? null : n.path());
                    if (n == null) {
                        shelter.drop(left);
                        return kind == null ? null : end();
                    }
                }
                body.followPath(p, false);
                kind = "low_hp";
                detail = "going back for the shelter blocks";
                return kind;
            }
            return kind == null ? null : end();
        }
        fetching = false;
        if (--fieldAge <= 0) {
            fieldAge = 10;
            field = Terrain.walk(p.level(), Terrain.feet(p), FIELD_RADIUS);
        }
        List<LivingEntity> threats = near.stream().filter(e -> isThreat(p, e, cfg))
                .sorted(Comparator.comparingDouble(p::distanceTo)).toList();
        if (threats.isEmpty()) {
            if (kind == null || ++quietTicks > (fleeing ? 100 : 24)) {
                return end();
            }
            body.hold(false, false, false);
            return kind;
        }
        quietTicks = 0;
        LivingEntity target = threats.getFirst();
        // a creeper at arm's length comes before the zombie in front of her: it is the one that kills
        LivingEntity close = threats.stream().filter(e -> e instanceof Creeper && p.distanceTo(e) < 3.5).findFirst().orElse(null);
        if (close != null) {
            target = close;
        }
        fleeing = outmatched(p, threats, cfg);
        if (fleeing) {
            int now = (int) threats.stream().filter(e -> !(e instanceof Creeper)).count();
            chasedBy = p.tickCount - fledAt < 20 * 30 ? Math.max(chasedBy, now) : now;
            fledAt = p.tickCount;
        }
        safe = fleeing && (clearance(p.position(), threats) >= SAFE_TO_EAT || hiddenNow && !body.hasPath());
        String name = target.getType().toShortString();
        replanIn--;
        // The player's rule: the shield is the last resort, since it lets the creeper blow up the ground around. Only when running
        // can no longer get her out of the blast in the fuse that is left, or there is nowhere to run.
        LivingEntity blast = threats.stream().filter(e -> e instanceof Creeper c && cannotOutrun(p, c)).findFirst().orElse(null);
        if (blast != null && raiseShield(p, blast)) {
            kind = "creeper";
            detail = "shield up against creeper";
            body.hold(false, false, false);
            return kind;
        }
        if (!(target instanceof Creeper)) {
            lowerShield(p);
        }
        if (fleeing && cfg.on("shelter") && shelter.worth(p, threats)) {
            shelter.start(p);
            kind = "low_hp";
            safe = false;
            shelter.tick(p, body, false, near);
            detail = shelter.detail();
        } else if (fleeing) {
            detail = (safe ? "eating away from " : hiddenNow ? "taking cover from " : "running from ") + name;
            kind = "low_hp";
            retreat(p, body, threats, TRACK_RANGE);
            if (p.distanceTo(target) < 2.8 && !(target instanceof Creeper) && hit(p, target)) {
                replanIn = 0; // knocked it back: a few steps more of a lead
            }
        } else if (target instanceof Creeper c) {
            kind = "creeper";
            creeper(p, body, cfg, c, threats);
        } else {
            detail = "fighting " + name;
            kind = "hostile";
            if (useless(p, target)) {
                ignored.put(target.getId(), p.tickCount + IGNORE_TICKS);
                body.hold(false, false, false);
                return kind; // the next tick looks at the others
            }
            equipWeapon(p);
            if (!hit(p, target) && p.distanceTo(target) > 2.5) {
                approach(p, body, target);
            } else {
                body.hold(false, p.isInWater(), false);
                Body.lookAt(p, target.getBoundingBox().getCenter());
            }
        }
        return kind;
    }

    /** True when she has not hurt it for a while, and it has not hurt her either. */
    private boolean useless(LocalPlayer p, LivingEntity target) {
        if (target.getId() != targetId || target.getHealth() < targetHealth || hurtBy(p, target)) {
            targetId = target.getId();
            uselessTicks = 0;
        }
        targetHealth = target.getHealth();
        return ++uselessTicks > GIVE_UP_TICKS;
    }

    private boolean hurtBy(LocalPlayer p, LivingEntity e) {
        return ticksSinceHurt < 40 && p.getLastDamageSource() != null && p.getLastDamageSource().getEntity() == e;
    }

    /**
     * Runs before it is too late: at fleeHp, and earlier against a crowd. Once running she keeps running until
     * she has healed a little, or she turns round at every half heart and is hit again (12/22: three deaths so).
     */
    private boolean outmatched(LocalPlayer p, List<LivingEntity> threats, ReflexConfig cfg) {
        double hp = p.getHealth();
        double flee = cfg.get("fleeHp");
        long close = threats.stream().filter(e -> p.distanceTo(e) < 8 && !(e instanceof Creeper)).count();
        if (hp <= flee || hp <= flee + 4 && close >= 2 || hp <= flee + 8 && close >= 4) {
            return true;
        }
        // Running, she has left them behind by now: count all that still follow, or she turns back at 10 among three zombies
        long chasing = threats.stream().filter(e -> !(e instanceof Creeper)).count();
        // also when they were out of sight for a moment and the running ended: they are still about
        boolean ranLately = fleeing || p.tickCount - fledAt < 20 * 30;
        return ranLately && hp <= flee + 4 + (Math.max(chasing, chasedBy) >= 2 ? 4 : 0) + (Math.max(chasing, chasedBy) >= 4 ? 4 : 0);
    }

    /** True while she runs and nothing is near: time to eat, even a golden apple. */
    boolean safeToEat() {
        return safe;
    }

    /** After a death or leaving the world. */
    void reset() {
        shelter.forget();
        fledAt = -100000;
        chasedBy = 0;
        end();
    }

    private String end() {
        if (mc.player != null) {
            lowerShield(mc.player);
        }
        fleeing = false;
        safe = false;
        hiddenNow = false;
        creeperId = -1;
        quietTicks = 0;
        return kind = null;
    }

    private boolean isThreat(LocalPlayer p, LivingEntity e, ReflexConfig cfg) {
        Integer until = ignored.get(e.getId());
        if (until != null) {
            if (until > p.tickCount && !hurtBy(p, e)) {
                return false;
            }
            ignored.remove(e.getId());
        }
        double d = p.distanceTo(e);
        double dy = Math.abs(e.getY() - p.getY());
        boolean sees = p.hasLineOfSight(e);
        boolean justHurt = ticksSinceHurt < 80;
        if (Fight.targetId >= 0 && p.getHealth() > cfg.get("fleeHp") && !(e instanceof Creeper)
                && (e.getId() == Fight.targetId || !(justHurt && d < 4))) {
            return false; // she is told to attack something, so she only minds what hits her
        }
        if (e instanceof NeutralMob && !(justHurt && d < 4)) {
            return false;
        }
        if (d <= 3.2 && sees) {
            return true;
        }
        double range = e instanceof Creeper ? (e.getId() == creeperId ? 13 : cfg.get("creeperRange"))
                : fleeing ? 16 : e instanceof RangedAttackMob ? (justHurt ? 16 : cfg.get("engageRange") + 2) : cfg.get("engageRange");
        if (d > range || dy > 7) {
            return false;
        }
        // Mobs in the next cave or behind a wall must not interrupt a task
        return justHurt && sees || nodeNextTo(Terrain.feet(e)) != null;
    }

    /** The nearest place to stand from which she can reach that block with her hand, roofs included. */
    private Terrain.Node nodeToReach(BlockPos b) {
        Terrain.Node best = null;
        for (BlockPos q : BlockPos.betweenClosed(b.offset(-2, -3, -2), b.offset(2, 1, 2))) {
            Terrain.Node n = field.get(q);
            if (n != null && b.distToCenterSqr(q.getX() + 0.5, q.getY() + 1.6, q.getZ() + 0.5) < 16 && (best == null || n.steps() < best.steps())) {
                best = n;
            }
        }
        return best;
    }

    private Terrain.Node nodeNextTo(BlockPos p) {
        Terrain.Node best = null;
        for (BlockPos q : BlockPos.betweenClosed(p.offset(-1, -1, -1), p.offset(1, 1, 1))) {
            Terrain.Node n = field.get(q); // the map compares by value, so the mutable cursor is fine
            if (n != null && (best == null || n.steps() < best.steps())) {
                best = n;
            }
        }
        return best;
    }

    private void creeper(LocalPlayer p, Body body, ReflexConfig cfg, Creeper c, List<LivingEntity> threats) {
        double d = p.distanceTo(c);
        boolean lit = c.getSwellDir() > 0 || c.isIgnited();
        boolean ready = p.getAttackStrengthScale(0.5f) >= 0.95f;
        if (cannotOutrun(p, c) && raiseShield(p, c)) {
            detail = "shield up against creeper";
            body.hold(false, false, false);
            return;
        }
        lowerShield(p);
        if (creeperId != c.getId()) {
            creeperId = c.getId();
            startRetreat();
            retreating = d < 4.5 || lit || !p.hasLineOfSight(c); // its fuse may already burn, and she cannot hit what she cannot see
        }
        equipWeapon(p);
        if (!retreating) {
            detail = "closing in on creeper";
            if (hit(p, c) || d < 3.2) {
                startRetreat();
            } else {
                approach(p, body, c);
                return;
            }
        }
        retreatTicks++;
        detail = "keeping away from creeper";
        if (d < 2.5 && hit(p, c)) {
            startRetreat();
        }
        farTicks = d >= cfg.get("retreatDist") ? farTicks + 1 : 0;
        boolean calm = farTicks * 50 >= cfg.get("creeperCalmMs") || !lit && d >= 4 && retreatTicks > 12 || retreatTicks > 60 && d >= 4.5;
        if (calm && ready) {
            retreating = false;
            replanIn = 0;
            approach(p, body, c);
        } else {
            retreat(p, body, threats, cfg.get("retreatDist") + 2);
        }
    }

    /**
     * Whether the fuse burns down before she is out of reach. A creeper blast hurts up to about 6 blocks away, and she
     * runs about a quarter of a block in a tick; a full fuse is 30 ticks. Being cornered counts too.
     */
    private boolean cannotOutrun(LocalPlayer p, Creeper c) {
        if (!(c.getSwellDir() > 0 || c.isIgnited())) {
            return false;
        }
        double d = p.distanceTo(c);
        if (d >= 6) {
            return false;
        }
        double fuseLeft = (1 - c.getSwelling(1f)) * 30;
        double toRun = (6.5 - d) / 0.25;
        boolean cornered = retreatTicks > 4 && !lastRetreatFound;
        return fuseLeft < toRun + 4 || cornered;
    }

    /** @return false without a shield */
    private boolean raiseShield(LocalPlayer p, LivingEntity at) {
        var inv = p.getInventory();
        if (!p.getOffhandItem().is(net.minecraft.world.item.Items.SHIELD)) {
            int i = 0;
            while (i < inv.items.size() && !inv.items.get(i).is(net.minecraft.world.item.Items.SHIELD)) {
                i++;
            }
            if (i == inv.items.size() || p.containerMenu != p.inventoryMenu) {
                return false;
            }
            Menus.click(p.inventoryMenu, i < 9 ? 36 + i : i, 40, net.minecraft.world.inventory.ClickType.SWAP); // 40: the off hand
            return true; // in the hand by the next tick
        }
        Body.lookAt(p, at.getBoundingBox().getCenter()); // a shield only stops what comes from the front
        if (!p.isUsingItem()) {
            mc.gameMode.useItem(p, InteractionHand.OFF_HAND);
        }
        mc.options.keyUse.setDown(true); // the client lowers it when the key is up
        shielding = true;
        return true;
    }

    private void lowerShield(LocalPlayer p) {
        if (shielding) {
            shielding = false;
            mc.options.keyUse.setDown(false);
            if (p.isUsingItem() && p.getUseItem().is(net.minecraft.world.item.Items.SHIELD)) {
                mc.gameMode.releaseUsingItem(p);
            }
        }
    }

    private void startRetreat() {
        retreating = true;
        retreatTicks = 0;
        farTicks = 0;
        replanIn = 0;
    }

    /** @return true when the blow landed in this tick */
    static boolean hit(LocalPlayer p, Entity target) {
        if (p.getAttackStrengthScale(0.5f) < 0.95f || !p.canInteractWithEntity(target, 0) || !p.hasLineOfSight(target)) {
            return false;
        }
        Body.lookAt(p, target.getBoundingBox().getCenter());
        Minecraft.getInstance().gameMode.attack(p, target);
        p.swing(InteractionHand.MAIN_HAND);
        return true;
    }

    /** For a caller that fights by itself: keeps the map of places that can be reached up to date. */
    void lookAround(LocalPlayer p) {
        replanIn--;
        if (--fieldAge <= 0) {
            fieldAge = 10;
            field = Terrain.walk(p.level(), Terrain.feet(p), FIELD_RADIUS);
        }
    }

    boolean creeperNear(LocalPlayer p) {
        // one round a corner is heard hissing, and one right behind her is felt: both blew her up on the way to the player
        return !mc.level.getEntitiesOfClass(Creeper.class, p.getBoundingBox().inflate(7, 4, 7),
                e -> e.isAlive() && (p.hasLineOfSight(e) || e.getSwellDir() > 0 || p.distanceTo(e) < 4)).isEmpty();
    }

    /** Whether she carries something better than her fists and tools like a hoe. */
    static boolean hasWeapon(LocalPlayer p) {
        return p.getInventory().items.stream().anyMatch(s -> damagePerSecond(s) > 6);
    }

    boolean canReach(LivingEntity e) {
        return nodeNextTo(Terrain.feet(e)) != null;
    }

    /** Whether there is ground a step further in this direction. */
    boolean canStep(LocalPlayer p, Vec3 direction) {
        BlockPos to = BlockPos.containing(p.position().add(direction).add(0, 0.13, 0));
        for (int dy = 1; dy >= -3; dy--) { // she may be in the middle of a jump
            if (field.containsKey(to.above(dy))) {
                return true;
            }
        }
        return false;
    }

    /** Goes below something that flies, or as near as the known places allow. */
    void approachFlyer(LocalPlayer p, Body body, LivingEntity target) {
        if (replanIn <= 0 || !body.hasPath()) {
            replanIn = 10;
            Terrain.Node best = null;
            double nearest = Double.MAX_VALUE;
            for (Terrain.Node n : field.values()) {
                double d = n.pos().getBottomCenter().subtract(target.position()).horizontalDistance() + 0.02 * n.steps();
                if (d < nearest) {
                    nearest = d;
                    best = n;
                }
            }
            body.setPath(best == null ? null : best.path());
        }
        if (body.hasPath()) {
            body.followPath(p, false);
        } else {
            body.hold(false, p.isInWater(), false);
            Body.lookAt(p, target.getBoundingBox().getCenter());
        }
    }

    void approach(LocalPlayer p, Body body, LivingEntity target) {
        if (replanIn <= 0 || !body.hasPath()) {
            replanIn = 10;
            Terrain.Node n = nodeNextTo(Terrain.feet(target));
            body.setPath(n == null ? null : n.path());
        }
        if (body.hasPath()) {
            body.followPath(p, false);
        } else {
            body.hold(false, p.isInWater(), false); // let it come
            Body.lookAt(p, target.getBoundingBox().getCenter());
        }
    }

    /** Runs to a place that is at least the given distance from every threat, if there is one. */
    private void retreat(LocalPlayer p, Body body, List<LivingEntity> threats, double distance) {
        // Archers shoot her in the back while she runs in the open: when running for her life, behind a wall is worth more than far
        List<LivingEntity> archers = fleeing ? threats.stream().filter(Combat::archer).toList() : List.of();
        if (replanIn <= 0 || !body.hasPath()) {
            replanIn = 10;
            double now = clearance(p.position(), threats);
            List<LivingEntity> melee = threats.stream().filter(e -> !archer(e)).toList();
            Terrain.Node best = null;
            double bestScore = Math.min(now, distance) + (archers.isEmpty() ? 0 : cover(p.level(), p.position(), archers));
            hiddenNow = !archers.isEmpty() && cover(p.level(), p.position(), archers) > 0 && clearance(p.position(), melee) >= 4;
            for (Terrain.Node n : field.values()) {
                if (!archers.isEmpty() && n.steps() > 40) {
                    continue;
                }
                double score = Math.min(clearance(n.pos().getBottomCenter(), threats), distance) - 0.15 * n.steps()
                        + (archers.isEmpty() ? 0 : cover(p.level(), n.pos().getBottomCenter(), archers));
                if (score > bestScore && startsAway(n, threats, now)) {
                    best = n;
                    bestScore = score;
                }
            }
            body.setPath(best == null ? null : best.path());
            lastRetreatFound = best != null || now >= distance;
        }
        if (body.hasPath()) {
            body.followPath(p, false);
            return;
        }
        LivingEntity nearest = threats.getFirst();
        body.hold(false, p.isInWater(), false);
        if (!(nearest instanceof Creeper) || p.distanceTo(nearest) < 3) {
            hit(p, nearest); // cornered
        }
    }

    /** Shoots from afar: skeletons, pillagers, witches, and anything holding a bow or crossbow. */
    static boolean archer(LivingEntity e) {
        return e instanceof RangedAttackMob || e.getMainHandItem().getItem() instanceof net.minecraft.world.item.ProjectileWeaponItem;
    }

    /** 6 when no archer can see her head or chest standing there, else 0. */
    private static double cover(Level level, Vec3 feet, List<LivingEntity> archers) {
        for (LivingEntity a : archers) {
            if (sees(level, a, feet.add(0, 1.6, 0)) || sees(level, a, feet.add(0, 0.9, 0))) {
                return 0;
            }
        }
        return 6;
    }

    private static boolean sees(Level level, LivingEntity from, Vec3 to) {
        return level.clip(new net.minecraft.world.level.ClipContext(from.getEyePosition(), to, net.minecraft.world.level.ClipContext.Block.COLLIDER,
                net.minecraft.world.level.ClipContext.Fluid.NONE, from)).getType() == net.minecraft.world.phys.HitResult.Type.MISS;
    }

    private static double clearance(Vec3 at, List<LivingEntity> threats) {
        return threats.stream().mapToDouble(t -> t.position().distanceTo(at)).min().orElse(99);
    }

    /** False when the way there leads past a threat. */
    private static boolean startsAway(Terrain.Node n, List<LivingEntity> threats, double now) {
        double limit = Math.min(now, 3.5) - 0.8;
        for (Terrain.Node at = n; at.parent() != null; at = at.parent()) {
            if (clearance(at.pos().getBottomCenter(), threats) < limit) {
                return false;
            }
        }
        return true;
    }

    private static void equipWeapon(LocalPlayer p) {
        equipWeapon(p, s -> true);
    }

    static void equipWeapon(LocalPlayer p, Predicate<ItemStack> allowed) {
        var inv = p.getInventory();
        int best = inv.selected;
        if (!allowed.test(inv.getSelected())) {
            best = 0;
            while (best < inv.items.size() - 1 && !allowed.test(inv.items.get(best))) {
                best++;
            }
        }
        for (int i = 0; i < inv.items.size(); i++) {
            // a little worse is fine when it saves a trip to the main inventory
            if (allowed.test(inv.items.get(i)) && damagePerSecond(inv.items.get(i)) > damagePerSecond(inv.items.get(best)) + (i < 9 ? 0.01 : 1.5)) {
                best = i;
            }
        }
        if (best < 9) {
            inv.selected = best;
        } else if (p.tickCount % 20 == 0) {
            Minecraft.getInstance().gameMode.handlePickItem(best);
        }
    }

    private static double damagePerSecond(ItemStack s) {
        double[] v = {1, 4}; // bare hand
        s.getAttributeModifiers().forEach(EquipmentSlot.MAINHAND, (attribute, modifier) -> {
            if (attribute.is(Attributes.ATTACK_DAMAGE.unwrapKey().orElseThrow())) {
                v[0] += modifier.amount();
            } else if (attribute.is(Attributes.ATTACK_SPEED.unwrapKey().orElseThrow())) {
                v[1] += modifier.amount();
            }
        });
        return v[0] * v[1];
    }
}
