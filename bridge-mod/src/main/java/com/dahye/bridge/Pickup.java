package com.dahye.bridge;

import baritone.api.pathing.goals.GoalBlock;
import com.google.gson.JsonObject;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.resources.ResourceKey;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.level.Level;
import net.minecraft.world.phys.AABB;

/**
 * {@code pickup}: goes to a place, by default where a player last died in her sight, and picks up everything lying
 * there. Deaths she sees are also told as {@code player_death} events.
 */
final class Pickup extends BaritoneAdapter.Task {
    record Death(BlockPos pos, ResourceKey<Level> dim) {}

    private static final Map<String, Death> deaths = new HashMap<>();
    private static final Set<String> dying = new HashSet<>();
    private static final int PER_ITEM_TICKS = 20 * 10;
    private static final int EMPTY_TICKS = 30; // nothing left for this long: done

    /** Called every tick: one event for each player who dies within sight. */
    static void watch(LocalPlayer self, EventHub events) {
        for (Player other : self.level().players()) {
            if (other == self) {
                continue;
            }
            String name = other.getGameProfile().getName();
            if (!other.isDeadOrDying()) {
                dying.remove(name);
                continue;
            }
            if (dying.add(name)) {
                BlockPos at = other.blockPosition();
                deaths.put(name.toLowerCase(), new Death(at, self.level().dimension()));
                JsonObject o = new JsonObject();
                o.addProperty("event", "player_death");
                o.addProperty("player", name);
                o.add("pos", SnapshotCollector.pos(at));
                o.addProperty("dim", Portal.name(self.level().dimension()));
                events.publish("system", "normal", o);
            }
        }
    }

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final BlockPos pos;
    private final int range;
    private final Map<String, Integer> invBefore;
    private final Set<Integer> missed = new HashSet<>();
    private BaritoneAdapter.Task trip;
    private ItemEntity item;
    private int itemTicks;
    private int empty;
    private boolean arrived;
    private boolean sawAny;

    Pickup(BaritoneAdapter baritone, JsonObject args) {
        this.baritone = baritone;
        LocalPlayer p = mc.player;
        range = BaritoneAdapter.Args.integer(args, "range", 8, 1, 24);
        if (args.has("pos")) {
            pos = BaritoneAdapter.Args.pos(args, "pos");
        } else {
            String player = BaritoneAdapter.Args.string(args, "player");
            Death d = deaths.get(player.toLowerCase());
            if (d == null) {
                JsonObject o = new JsonObject();
                o.addProperty("player", player);
                throw new BridgeException("NO_TARGET", "ask_player", "she did not see " + player + " die: give pos", o);
            }
            if (d.dim() != p.level().dimension()) {
                JsonObject o = new JsonObject();
                o.add("pos", SnapshotCollector.pos(d.pos()));
                o.addProperty("dim", Portal.name(d.dim()));
                throw new BridgeException("NO_TARGET", "ask_player", "that was in another dimension: go there first", o);
            }
            pos = d.pos();
        }
        invBefore = SnapshotCollector.inventory(p);
    }

    @Override
    void start() {
        if (!arrived) {
            JsonObject a = new JsonObject();
            a.add("pos", SnapshotCollector.pos(pos));
            a.addProperty("range", 2);
            trip = baritone.create("goto", a);
            trip.start();
        }
    }

    @Override
    JsonObject tick() {
        LocalPlayer p = mc.player;
        if (!arrived) {
            if (p.blockPosition().distSqr(pos) > 9 && trip != null) {
                JsonObject r;
                try {
                    r = trip.tick();
                } catch (BridgeException e) {
                    if (!near(p)) {
                        throw e;
                    }
                    r = new JsonObject(); // close enough to see what lies there
                }
                if (r == null) {
                    return null;
                }
            }
            arrived = true;
            if (trip != null) {
                trip.end();
                trip = null;
            }
        }
        if (item != null && (!item.isAlive() || ++itemTicks > PER_ITEM_TICKS)) {
            if (item.isAlive()) {
                missed.add(item.getId()); // in lava, under a block, or flowing away
            }
            item = null;
            baritone.stop();
        }
        if (item == null) {
            AABB box = new AABB(pos).inflate(range, 6, range);
            item = p.level().getEntitiesOfClass(ItemEntity.class, box, i -> i.isAlive() && !missed.contains(i.getId())).stream()
                    .min(Comparator.comparingDouble(i -> i.distanceToSqr(p))).orElse(null);
            if (item == null) {
                if (++empty > EMPTY_TICKS) {
                    if (!sawAny) {
                        JsonObject o = evidence();
                        throw new BridgeException("NO_TARGET", "ask_player", "nothing lies there", o);
                    }
                    return evidence();
                }
                return null;
            }
            sawAny = true;
            empty = 0;
            itemTicks = 0;
            baritone.walkTo(new GoalBlock(item.blockPosition()));
            return null;
        }
        if (itemTicks % 20 == 0 && !item.blockPosition().equals(Terrain.feet(p))) {
            baritone.walkTo(new GoalBlock(item.blockPosition())); // it slid or fell
        }
        return null;
    }

    private boolean near(LocalPlayer p) {
        return p.blockPosition().distSqr(pos) <= (long) range * range;
    }

    private JsonObject evidence() {
        LocalPlayer p = mc.player;
        JsonObject o = new JsonObject();
        o.add("pos", SnapshotCollector.pos(pos));
        JsonObject gained = new JsonObject();
        SnapshotCollector.inventory(p).forEach((k, v) -> {
            int d = v - invBefore.getOrDefault(k, 0);
            if (d > 0) {
                gained.addProperty(k, d);
            }
        });
        o.add("gained", gained);
        o.addProperty("left", p.level().getEntitiesOfClass(ItemEntity.class, new AABB(pos).inflate(range, 6, range), ItemEntity::isAlive).size());
        if (p.getInventory().getFreeSlot() < 0) {
            o.addProperty("bagFull", true);
        }
        return o;
    }

    @Override
    void interrupted() {
        if (trip != null) {
            trip.interrupted();
        }
    }

    @Override
    void end() {
        if (trip != null) {
            trip.end();
        }
        baritone.stop();
    }

    @Override
    int defaultTimeoutSec() {
        return 300;
    }
}
