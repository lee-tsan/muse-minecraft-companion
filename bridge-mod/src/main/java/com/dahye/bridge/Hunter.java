package com.dahye.bridge;

import baritone.api.pathing.goals.GoalBlock;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import java.util.Comparator;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.Entity;
import net.minecraft.core.BlockPos;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.boss.enderdragon.EnderDragon;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;

/** The commands attack, guard and follow. */
final class Hunter {
    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;

    Hunter(BaritoneAdapter baritone) {
        this.baritone = baritone;
    }

    /** @return null when it is another command */
    BaritoneAdapter.Task create(String cmd, JsonObject args) {
        return switch (cmd) {
            case "attack" -> new Attack(args);
            case "guard" -> new Guard(args);
            case "stand_guard" -> new Post(args);
            case "follow" -> args.get("guard") instanceof JsonPrimitive g && !g.getAsBoolean() ? null : new Guard(args);
            default -> null;
        };
    }

    private LocalPlayer self() {
        return mc.player;
    }

    private final class Attack extends BaritoneAdapter.Task {
        private static final int LOOT_TICKS = 120;
        private static final int AWAY_TICKS = 600;
        private static final int DROP_TICKS = 25; // the body falls first, and the drops need a moment
        private final Targets.Wish wish;
        private final Fight.Weapon weapon;
        private final int count;
        private final boolean villagers;
        private final Player speaker;
        private final Map<String, Integer> before = SnapshotCollector.inventory(self());
        private final Fight.Tally tally = new Fight.Tally();
        private final Set<Integer> outOfReach = new HashSet<>();
        private final boolean boss;
        private Fight fight;
        private int killed;
        private String type;
        private Vec3 body; // where the last one died, while the drops are collected
        private int lootTicks;
        private int awayTicks;

        Attack(JsonObject args) {
            wish = Targets.Wish.of(args);
            weapon = Fight.Weapon.of(args);
            count = wish.single() ? 1 : BaritoneAdapter.Args.integer(args, "count", 1, 1, 64);
            villagers = BaritoneAdapter.Args.flag(args, "confirmed");
            speaker = args.has("player") ? baritone.findPlayer(BaritoneAdapter.Args.string(args, "player")) : null;
            if (weapon == Fight.Weapon.BOW) {
                Fight.requireBow(self());
            }
            begin(Targets.find(self(), wish, speaker, villagers, outOfReach)); // fails before it starts
            boss = fight.target() instanceof LivingEntity l && l.getMaxHealth() >= 100;
        }

        private void begin(Entity e) {
            type = Targets.type(e);
            fight = new Fight(baritone, e, weapon, tally);
        }

        @Override
        void start() {
            Fight.bowOrdered = weapon == Fight.Weapon.BOW;
        }

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            if (body != null) {
                if (isLooting(p)) {
                    return null;
                }
                body = null;
                if (killed < count) {
                    next();
                    return null;
                }
                JsonObject o = new JsonObject();
                tell(o);
                return o;
            }
            if (awayTicks > 0) {
                Entity back = awayTicks % 10 == 0 ? mc.level.getEntity(fight.target().getId()) : null;
                if (back != null && back.getUUID().equals(fight.target().getUUID())) {
                    begin(back);
                    awayTicks = 0;
                } else if (++awayTicks < AWAY_TICKS) {
                    return null;
                }
            }
            Fight.Result r;
            try {
                r = fight.tick(p);
            } catch (BridgeException e) {
                tell(e.evidence);
                throw e;
            }
            if (r == Fight.Result.GOING) {
                return null;
            }
            fight.stop(p);
            if (r == Fight.Result.GONE && awayTicks == 0 && fight.flies()) {
                awayTicks = 1; // far away, but it comes back
                return null;
            }
            awayTicks = 0;
            if (r == Fight.Result.DEAD) {
                killed++;
                baritone.stop();
                body = fight.target().position();
                lootTicks = 0;
                return null;
            }
            outOfReach.add(fight.target().getId());
            if (r == Fight.Result.UNREACHABLE && wish.single()) {
                BridgeException e = baritone.noPath(type);
                tell(e.evidence);
                throw e;
            }
            try {
                next();
            } catch (BridgeException e) {
                if (r == Fight.Result.UNREACHABLE && e.code.equals("NO_TARGET")) {
                    BridgeException no = baritone.noPath(type);
                    tell(no.evidence);
                    throw no;
                }
                throw e;
            }
            return null;
        }

        private void next() {
            try {
                // After the first one it is no longer "that one"
                begin(Targets.find(self(), wish, killed == 0 ? speaker : null, villagers, outOfReach));
            } catch (BridgeException e) {
                tell(e.evidence);
                throw e;
            }
        }

        private boolean isLooting(LocalPlayer p) {
            if (++lootTicks < DROP_TICKS) {
                return true;
            }
            List<ItemEntity> drops = drops(p);
            if (drops.isEmpty() || lootTicks > LOOT_TICKS) {
                return false;
            }
            if (!baritone.walking() && lootTicks % 10 == 0) {
                baritone.walkTo(new GoalBlock(Terrain.feet(drops.getFirst())));
            }
            return true;
        }

        private List<ItemEntity> drops(LocalPlayer p) {
            return p.level().getEntitiesOfClass(ItemEntity.class, new AABB(body, body).inflate(5, 8, 5).expandTowards(0, -30, 0),
                    e -> e.isAlive() && e.tickCount <= lootTicks + 5).stream().sorted(Comparator.comparingDouble(p::distanceTo)).toList();
        }

        private void tell(JsonObject o) {
            o.addProperty("type", type);
            o.addProperty("killed", killed);
            JsonObject gained = new JsonObject();
            SnapshotCollector.inventoryDelta(before, SnapshotCollector.inventory(self())).asMap().forEach((item, n) -> {
                if (n.getAsInt() > 0) {
                    gained.add(item, n);
                }
            });
            o.add("gained", gained);
            tally.addTo(o);
        }

        @Override
        JsonObject progress() {
            JsonObject o = new JsonObject();
            tell(o);
            if (fight.target() instanceof LivingEntity l) {
                o.addProperty("targetHp", SnapshotCollector.round(l.getHealth()));
            }
            return o;
        }

        @Override
        void interrupted() {
            fight.interrupted(self());
        }

        @Override
        void end() {
            Fight.bowOrdered = false;
            fight.stop(self());
        }

        @Override
        boolean isMovement() {
            return false;
        }

        @Override
        int defaultTimeoutSec() {
            return boss ? 1800 : 240 + 60 * count;
        }
    }

    /** Follows a player and attacks what that player hits, and what hurts that player. */
    private final class Guard extends BaritoneAdapter.Task {
        private static final double LEASH = 40;
        private static final double CLOSING = 6;
        private static final int GONE_TICKS = 600;
        private final String name;
        private final boolean dig;
        private final Fight.Weapon weapon;
        private final Fight.Tally tally = new Fight.Tally();
        private final Map<Entity, DamageSource> seen = new IdentityHashMap<>();
        private Fight fight;
        private int missing;
        private int killed;
        private BaritoneAdapter.Crossing crossing;
        private boolean endExit;
        private final BaritoneAdapter.Afloat afloat;
        private final BaritoneAdapter.Aloft aloft;

        Guard(JsonObject args) {
            name = BaritoneAdapter.Args.string(args, "player");
            dig = BaritoneAdapter.Args.flag(args, "dig");
            weapon = Fight.Weapon.of(args);
            afloat = baritone.new Afloat();
            aloft = baritone.new Aloft();
            if (baritone.findPlayer(name) == null) {
                throw BaritoneAdapter.playerGone(name);
            }
            if (weapon == Fight.Weapon.BOW) {
                Fight.requireBow(self());
            }
        }

        @Override
        void start() {
            baritone.followPlayer(name, dig);
        }

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            if (crossing != null) { // after the player, through a portal
                if (crossing.tick()) {
                    endExit = crossing.leftEnd();
                    crossing = null;
                    missing = 0;
                    baritone.followPlayer(name, dig);
                }
                return null;
            }
            Player master = baritone.findPlayer(name);
            if (master != null) {
                baritone.saw(master);
                endExit = false;
            }
            if (fight == null && aloft.tick(master)) {
                return null;
            }
            if (master == null) {
                if (fight != null) {
                    drop(p);
                }
                crossing = baritone.crossAfter(name);
                if (crossing != null) {
                    crossing.start();
                    return null;
                }
                if (endExit && missing > BaritoneAdapter.AFTER_END_TICKS) {
                    throw BaritoneAdapter.lostAfterEnd(name, p);
                }
                if (++missing > GONE_TICKS) {
                    throw BaritoneAdapter.playerGone(name);
                }
                return null;
            }
            missing = 0;
            LivingEntity hit = newTarget(master);
            if (hit != null && (fight == null || fight.target() != hit)) {
                if (fight != null) {
                    fight.stop(p);
                }
                baritone.stopFollowing();
                fight = new Fight(baritone, hit, weapon, tally).guarding();
            }
            if (fight == null) {
                if (!afloat.tick(master)) {
                    baritone.keepFollowing(name, dig);
                }
                return null;
            }
            Fight.Result r;
            try {
                r = fight.tick(p);
            } catch (BridgeException e) { // no arrows left
                r = Fight.Result.UNREACHABLE;
            }
            if (r == Fight.Result.DEAD) {
                killed++;
            }
            boolean tooFar = fight.target().distanceTo(master) > LEASH && !(fight.target() instanceof EnderDragon);
            if (r != Fight.Result.GOING || tooFar) {
                drop(p);
            }
            return null;
        }

        private void drop(LocalPlayer p) {
            fight.stop(p);
            fight = null;
            baritone.stop();
        }

        /** What the player hit since the last tick, else what hurt the player. The server tells every client who did it. */
        private LivingEntity newTarget(Player master) {
            LivingEntity attacker = null;
            for (Entity e : mc.level.entitiesForRendering()) {
                if (!(e instanceof LivingEntity l) || l == self()) {
                    continue;
                }
                DamageSource s = l.getLastDamageSource();
                if (s == null) {
                    seen.remove(e);
                } else if (seen.put(e, s) != s) { // not the same blow as before
                    if (s.getEntity() == master && allowed(l)) {
                        return l;
                    }
                    if (l == master && fight == null && s.getEntity() instanceof LivingEntity by && allowed(by)) {
                        attacker = by;
                    }
                }
            }
            seen.keySet().removeIf(Entity::isRemoved);
            if (attacker == null && fight == null) {
                attacker = closingIn(master);
            }
            return attacker;
        }

        /**
         * A monster with its arms up near the player, before it lands a blow: a bodyguard does not wait for one.
         * The server tells every client whether a mob is aggressive. Creepers are left to the creeper reflex.
         */
        private LivingEntity closingIn(Player master) {
            LivingEntity best = null;
            double bestD = CLOSING;
            for (Mob m : mc.level.getEntitiesOfClass(Mob.class, master.getBoundingBox().inflate(CLOSING),
                    m -> m instanceof net.minecraft.world.entity.monster.Enemy && m.isAggressive()
                            && !(m instanceof net.minecraft.world.entity.monster.Creeper) && allowed(m))) {
                double d = m.distanceTo(master);
                if (d < bestD && master.hasLineOfSight(m)) {
                    best = m;
                    bestD = d;
                }
            }
            return best;
        }

        private boolean allowed(LivingEntity e) {
            return e instanceof Mob && !e.isDeadOrDying() && Targets.refusal(e) == null;
        }

        @Override
        JsonObject progress() {
            JsonObject o = new JsonObject();
            o.addProperty("target", fight == null ? null : Targets.type(fight.target()));
            o.addProperty("killed", killed);
            tally.addTo(o);
            return o;
        }

        @Override
        boolean wantsOut() {
            return fight == null && baritone.isLost(name);
        }

        @Override
        void interrupted() {
            if (fight != null) {
                fight.interrupted(self());
            }
            if (crossing != null) {
                crossing.interrupted();
            }
            afloat.interrupted();
        }

        @Override
        void end() {
            if (fight != null) {
                fight.stop(self());
            }
            aloft.end();
        }

        @Override
        boolean isMovement() {
            return false;
        }

        @Override
        int defaultTimeoutSec() {
            return 0;
        }
    }

    /**
     * {@code stand_guard}: stays at one spot and fights the monsters that come within {@code range} of it, then goes
     * back. Creepers are left to the creeper reflex, as when guarding a player. Runs until cancelled, or {@code sec}.
     */
    private final class Post extends BaritoneAdapter.Task {
        private static final double CHASE = 8; // past the edge of the watched ground before she lets one go
        private final BlockPos post;
        private final int range;
        private final int sec;
        private final Fight.Weapon weapon;
        private final Fight.Tally tally = new Fight.Tally();
        private final java.util.Set<Integer> given = new java.util.HashSet<>();
        private final java.util.Map<Integer, LivingEntity> inside = new java.util.HashMap<>(); // to count the ones that die, whoever ends them
        private Fight fight;
        private int killed;
        private int ticks;

        Post(JsonObject args) {
            post = args.has("pos") ? BaritoneAdapter.Args.pos(args, "pos") : Terrain.feet(self());
            range = BaritoneAdapter.Args.integer(args, "range", 12, 4, 32);
            sec = BaritoneAdapter.Args.integer(args, "sec", 0, 0, 86400);
            weapon = Fight.Weapon.of(args);
            if (weapon == Fight.Weapon.BOW) {
                Fight.requireBow(self());
            }
        }

        @Override
        void start() {}

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            ticks++;
            if (sec > 0 && ticks >= sec * 20 && fight == null) {
                baritone.stop();
                return evidence();
            }
            watch(p);
            if (fight == null) {
                LivingEntity next = intruder(p);
                if (next != null) {
                    fight = new Fight(baritone, next, weapon, tally).guarding();
                }
            }
            if (fight != null) {
                Fight.Result r;
                try {
                    r = fight.tick(p);
                } catch (BridgeException e) {
                    r = Fight.Result.UNREACHABLE;
                }
                boolean away = Math.sqrt(fight.target().blockPosition().distSqr(post)) > range + CHASE;
                if (r != Fight.Result.GOING || away) {
                    if (r != Fight.Result.DEAD) {
                        given.add(fight.target().getId()); // out of reach or ran off: not again
                    }
                    fight.stop(p);
                    fight = null;
                    baritone.stop();
                }
                return null;
            }
            if (Math.sqrt(Terrain.feet(p).distSqr(post)) > 1.5) {
                if (!baritone.walking()) {
                    baritone.walkTo(new baritone.api.pathing.goals.GoalNear(post, 0));
                }
            } else if (baritone.walking()) {
                baritone.stop();
            }
            return null;
        }

        /** Notes the monsters inside, and counts those that died: the hostile reflex often ends them before this task does. */
        private void watch(LocalPlayer p) {
            inside.values().removeIf(e -> {
                if (e.isDeadOrDying()) {
                    killed++;
                    return true;
                }
                return e.isRemoved();
            });
            net.minecraft.world.phys.AABB box = new net.minecraft.world.phys.AABB(post).inflate(range, 8, range);
            for (Mob m : mc.level.getEntitiesOfClass(Mob.class, box, m -> m instanceof net.minecraft.world.entity.monster.Enemy && m.isAlive())) {
                if (Math.sqrt(m.blockPosition().distSqr(post)) <= range) {
                    inside.put(m.getId(), m);
                }
            }
        }

        /** The nearest monster inside the watched ground that she can see. */
        private LivingEntity intruder(LocalPlayer p) {
            net.minecraft.world.phys.AABB box = new net.minecraft.world.phys.AABB(post).inflate(range, 8, range);
            LivingEntity best = null;
            double bestD = Double.MAX_VALUE;
            for (Mob m : mc.level.getEntitiesOfClass(Mob.class, box, m -> m instanceof net.minecraft.world.entity.monster.Enemy && m.isAlive()
                    && !(m instanceof net.minecraft.world.entity.monster.Creeper) && Targets.refusal(m) == null && !given.contains(m.getId()))) {
                if (Math.sqrt(m.blockPosition().distSqr(post)) > range || !p.hasLineOfSight(m)) {
                    continue;
                }
                double d = m.distanceToSqr(p);
                if (d < bestD) {
                    best = m;
                    bestD = d;
                }
            }
            return best;
        }

        private JsonObject evidence() {
            JsonObject o = new JsonObject();
            o.add("pos", SnapshotCollector.pos(post));
            o.addProperty("killed", killed);
            tally.addTo(o);
            return o;
        }

        @Override
        JsonObject progress() {
            JsonObject o = evidence();
            o.addProperty("target", fight == null ? null : Targets.type(fight.target()));
            o.addProperty("inside", inside.size());
            return o;
        }

        @Override
        void interrupted() {
            watch(self());
            if (fight != null) {
                fight.interrupted(self());
            }
        }

        @Override
        void end() {
            if (fight != null) {
                fight.stop(self());
            }
            baritone.stop();
        }

        @Override
        boolean isMovement() {
            return false;
        }

        @Override
        int defaultTimeoutSec() {
            return 0;
        }
    }
}