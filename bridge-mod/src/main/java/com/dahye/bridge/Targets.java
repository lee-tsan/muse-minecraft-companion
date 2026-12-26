package com.dahye.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import java.util.Collection;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.function.Predicate;
import java.util.stream.StreamSupport;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.OwnableEntity;
import net.minecraft.world.entity.Saddleable;
import net.minecraft.world.entity.TamableAnimal;
import net.minecraft.world.entity.animal.horse.AbstractHorse;
import net.minecraft.world.entity.boss.enderdragon.EndCrystal;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.entity.npc.AbstractVillager;
import net.minecraft.world.entity.npc.Villager;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.ClipContext;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;

/** Which creatures are around, and which of them she does not attack. */
final class Targets {
    private static final double RANGE = 160;
    private static final double LOOK = 48;

    private Targets() {}

    /** @return why this must not be attacked: player, villager, pet or named, or null */
    static String refusal(Entity e) {
        if (e instanceof Player) {
            return "player";
        }
        if (e instanceof AbstractVillager) {
            return "villager";
        }
        if (e instanceof TamableAnimal t && t.isTame() || e instanceof AbstractHorse h && h.isTamed()
                || e instanceof OwnableEntity o && o.getOwnerUUID() != null || e instanceof Mob m && m.isLeashed()
                || e instanceof Saddleable s && s.isSaddled()) {
            return "pet";
        }
        return e.hasCustomName() && !type(e).startsWith("mca:") ? "named" : null; // MCA names its zombies itself
    }

    static String type(Entity e) {
        return SnapshotCollector.shortName(BuiltInRegistries.ENTITY_TYPE.getKey(e.getType()));
    }

    private static boolean canFight(Entity e) {
        return (e instanceof Mob m && !m.isDeadOrDying() || e instanceof Player || e instanceof EndCrystal) && !e.isRemoved();
    }

    private static List<Entity> around(LocalPlayer p, double range) {
        return StreamSupport.stream(Minecraft.getInstance().level.entitiesForRendering().spliterator(), false)
                .filter(e -> e != p && canFight(e) && e.distanceTo(p) <= range).sorted(Comparator.comparingDouble(p::distanceTo)).toList();
    }

    static JsonObject describe(Entity e, Entity from) {
        JsonObject o = new JsonObject();
        o.addProperty("id", e.getId());
        o.addProperty("uuid", e.getStringUUID());
        o.addProperty("type", type(e));
        o.addProperty("name", e.getName().getString());
        o.add("pos", SnapshotCollector.pos(e.blockPosition()));
        o.addProperty("dist", SnapshotCollector.round(e.distanceTo(from)));
        if (e instanceof LivingEntity l) {
            o.addProperty("hp", SnapshotCollector.round(l.getHealth()));
            o.addProperty("baby", l.isBaby());
        }
        o.addProperty("refuse", refusal(e));
        return o;
    }

    static JsonObject list(LocalPlayer p, String query) {
        int range = 48;
        if (query != null) {
            if (!query.matches("range=\\d{1,3}") || Integer.parseInt(query.substring(6)) > RANGE) {
                throw BridgeException.badArgs("use /entities?range=1 to 160");
            }
            range = Integer.parseInt(query.substring(6));
        }
        JsonArray a = new JsonArray();
        around(p, range).stream().limit(64).forEach(e -> a.add(describe(e, p)));
        JsonObject o = new JsonObject();
        o.addProperty("ok", true);
        o.add("entities", a);
        return o;
    }

    /** The creature that a player looks at, or null. A little beside it is fine. */
    static Entity lookedAt(Player who) {
        Vec3 eye = who.getEyePosition();
        Vec3 end = eye.add(who.getViewVector(1).scale(LOOK));
        HitResult wall = who.level().clip(new ClipContext(eye, end, ClipContext.Block.COLLIDER, ClipContext.Fluid.NONE, who));
        Entity best = null;
        double nearest = Double.MAX_VALUE;
        for (Entity e : Minecraft.getInstance().level.entitiesForRendering()) {
            if (e == who || !canFight(e)) {
                continue;
            }
            double d = e.getBoundingBox().inflate(0.2 + 0.02 * e.distanceTo(who)).clip(eye, wall.getLocation())
                    .map(eye::distanceTo).orElse(Double.MAX_VALUE);
            if (d < nearest) {
                nearest = d;
                best = e;
            }
        }
        return best;
    }

    /**
     * What the caller asked for.
     *
     * @param fits   null for "that one": what the speaker looks at
     * @param single whether only one creature can be meant
     */
    record Wish(Predicate<Entity> fits, boolean single, String text) {
        static Wish of(JsonObject args) {
            JsonElement t = args.get("target");
            if (t == null && args.has("player")) {
                return new Wish(null, true, "that one");
            }
            if (t instanceof JsonPrimitive n && n.isNumber()) {
                int id = BaritoneAdapter.Args.integer(args, "target", 0, 0, Integer.MAX_VALUE);
                return new Wish(e -> e.getId() == id, true, t.getAsString());
            }
            String s = BaritoneAdapter.Args.string(args, "target");
            if (s.matches("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")) {
                return new Wish(e -> e.getStringUUID().equalsIgnoreCase(s), true, s);
            }
            if (s.equals("hostile")) {
                return new Wish(e -> e instanceof Enemy, false, s);
            }
            ResourceLocation key = ResourceLocation.tryParse(s);
            EntityType<?> type = key == null ? null : BuiltInRegistries.ENTITY_TYPE.getOptional(key).orElse(null);
            if (type == null) {
                throw BridgeException.badArgs("unknown kind of creature: " + s);
            }
            return new Wish(type == EntityType.VILLAGER ? e -> e instanceof Villager : e -> e.getType() == type, false, s);
        }
    }

    /**
     * @param speaker   whose "that one" it is, or null
     * @param villagers whether the player really wants a villager attacked
     * @param skip      ids that turned out to be out of reach
     */
    static Entity find(LocalPlayer p, Wish wish, Player speaker, boolean villagers, Collection<Integer> skip) {
        List<Entity> all = around(p, RANGE);
        Entity looked = speaker == null ? null : lookedAt(speaker);
        Entity from = speaker == null ? p : speaker;
        List<Entity> fitting = all.stream()
                .filter(e -> !skip.contains(e.getId()) && (wish.fits == null ? e == looked : wish.fits.test(e)))
                .sorted(Comparator.comparing((Entity e) -> e != looked).thenComparingDouble(e -> e.distanceTo(from))).toList();
        String refused = null;
        for (Entity e : fitting) {
            String why = refusal(e);
            if (villagers && "villager".equals(why)) {
                why = null;
            }
            boolean meant = wish.single || e == looked;
            if (why == null && (meant || !(e instanceof LivingEntity l) || !l.isBaby())) { // babies drop nothing
                return e;
            }
            refused = refused == null ? why : refused;
            if (why != null && meant) {
                break; // exactly this one was meant, so do not take another
            }
        }
        JsonObject o = new JsonObject();
        o.addProperty("target", wish.text);
        if (refused != null) {
            o.addProperty("reason", refused);
            throw new BridgeException("TARGET_REFUSED", "ask_player", "she does not attack this one: " + refused, o);
        }
        Map<String, Integer> counts = new TreeMap<>();
        all.stream().filter(e -> !(e instanceof Player) && e.distanceTo(p) <= 64).forEach(e -> counts.merge(type(e), 1, Integer::sum));
        JsonArray nearby = new JsonArray();
        counts.forEach((type, n) -> {
            JsonObject c = new JsonObject();
            c.addProperty("type", type);
            c.addProperty("count", n);
            nearby.add(c);
        });
        o.add("nearby", nearby);
        throw new BridgeException("NO_TARGET", "ask_player", "no " + wish.text + " that she can reach", o);
    }
}
