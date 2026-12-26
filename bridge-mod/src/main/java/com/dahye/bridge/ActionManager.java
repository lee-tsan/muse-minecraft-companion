package com.dahye.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.network.protocol.game.ServerboundPlayerCommandPacket;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.phys.Vec3;

/** Runs one action at a time, remembers finished ones for resends and reports results as events. */
final class ActionManager {
    private static final int REMEMBER = 64;
    private static final int STUCK_TICKS = 20 * 20;
    /** These can simply start again. */
    private static final Set<String> SIMPLE_WALKS = Set.of("goto", "come", "follow", "guard", "give_item");
    private static final int MAX_BREAK_OUTS = 3;
    private static final int DIG_TICKS = 20 * 900; // from the deepest mine to the surface, also when the pickaxe breaks on the way
    private static final int MAX_WATER_RESCUES = 3;
    private static final int MAX_DIVES = 4;

    private static final class Entry {
        final String id;
        final String cmd;
        final long startedAt = System.nanoTime();
        final Map<String, Integer> inventory;
        String status = "running";
        JsonObject result;

        BaritoneAdapter.Task task;
        int timeoutTicks;
        int activeTicks;
        Vec3 lastPos;
        int stillTicks;
        int waterRescues;
        JsonObject args;
        BaritoneAdapter.Task breakOut; // or a dive
        int dives;
        int breakOuts;
        boolean dug;
        Vec3 dugFrom;
        final JsonArray brokeOut = new JsonArray();

        Entry(String id, String cmd, LocalPlayer p) {
            this.id = id;
            this.cmd = cmd;
            inventory = SnapshotCollector.inventory(p);
            lastPos = p.position();
        }
    }

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final VanillaActions vanilla;
    private final Hunter hunter;
    private final McaAdapter mca; // null without that mod
    private final EventHub events;
    private final Body body;
    private final Map<String, Entry> known = new LinkedHashMap<>();
    private Entry current;
    private String pausedBy;

    ActionManager(BaritoneAdapter baritone, VanillaActions vanilla, McaAdapter mca, EventHub events, Body body) {
        this.body = body;
        this.baritone = baritone;
        this.vanilla = vanilla;
        hunter = new Hunter(baritone);
        this.mca = mca;
        this.events = events;
    }

    String currentId() {
        return current == null ? null : current.id;
    }

    JsonObject submit(JsonObject req) {
        String id = BaritoneAdapter.Args.string(req, "actionId");
        if (known.containsKey(id)) {
            JsonObject o = describe(known.get(id));
            o.addProperty("duplicate", true);
            return o;
        }
        String cmd = BaritoneAdapter.Args.string(req, "cmd");
        JsonObject args = req.get("args") instanceof JsonObject a ? a : new JsonObject();
        boolean preempt = req.has("preempt") && req.get("preempt").getAsBoolean();
        LocalPlayer p = mc.player;
        if (p == null || p.isDeadOrDying()) {
            throw BridgeException.notInWorld("the player is not in a world or is dead");
        }
        if (current != null && !preempt) {
            JsonObject evidence = new JsonObject();
            evidence.addProperty("actionId", current.id);
            evidence.addProperty("cmd", current.cmd);
            throw new BridgeException("BUSY", "retry", "busy with " + current.cmd, evidence);
        }
        int timeout = BaritoneAdapter.Args.integer(args, "timeoutSec", -1, 1, 86400);
        Entry e = new Entry(id, cmd, p);
        e.args = args;
        if (mca == null && (cmd.startsWith("villager_") || cmd.equals("register_building"))) {
            throw new BridgeException("NO_MCA", "abort", "MCA Reborn is not installed");
        }
        e.task = create(cmd, args);
        e.timeoutTicks = 20 * (timeout < 0 ? e.task.defaultTimeoutSec() : timeout);
        if (current != null) {
            fail(new BridgeException("NAV_GOAL_PREEMPTED", "abort", "replaced by " + id), "failed");
        } else if (baritone.isBusy()) {
            baritone.stop(); // something typed into the game window
        }
        if (p.isSleeping() && !cmd.equals("sleep")) {
            p.connection.send(new ServerboundPlayerCommandPacket(p, ServerboundPlayerCommandPacket.Action.STOP_SLEEPING));
        }
        if (mca != null && !cmd.startsWith("villager_")) {
            mca.close();
        }
        baritone.nerve = BaritoneAdapter.PLAIN;
        e.task.start();
        known.put(id, e);
        if (known.size() > REMEMBER) {
            known.remove(known.keySet().iterator().next());
        }
        current = e;
        return describe(e);
    }

    private BaritoneAdapter.Task create(String cmd, JsonObject args) {
        BaritoneAdapter.Task t = mca == null ? null : mca.create(cmd, args);
        t = t == null ? vanilla.create(cmd, args) : t;
        t = t == null ? hunter.create(cmd, args) : t;
        return t == null ? baritone.create(cmd, args) : t;
    }

    private static boolean mayBreak(Entry e) {
        // Only the caller knows the protected places, and for giving it did not have to say so before
        return e.args.get("breakOut") instanceof JsonPrimitive x ? x.getAsBoolean() : !e.cmd.equals("give_item");
    }

    /** There is no simple way: first she risks a fall, then she breaks out and mends it, at last she stacks and digs. */
    private boolean tryHarder(Entry e) {
        if (!SIMPLE_WALKS.contains(e.cmd)) {
            return false;
        }
        boolean stuck = e.task == e.breakOut;
        e.breakOut = null;
        if (!stuck && dive(e)) {
            return true;
        }
        if (!stuck && baritone.nerve == BaritoneAdapter.PLAIN) {
            baritone.nerve = BaritoneAdapter.DARING;
        } else if (!stuck && baritone.nerve == BaritoneAdapter.DARING && breakOut(e)) {
            return true;
        } else if (baritone.nerve < BaritoneAdapter.DIGGING && mayBreak(e)) {
            baritone.nerve = BaritoneAdapter.DIGGING;
            if (e.timeoutTicks > 0) {
                e.timeoutTicks += DIG_TICKS;
            }
            e.dug = true;
            e.dugFrom = mc.player.position();
        } else if (e.dugFrom != null && baritone.nerve == BaritoneAdapter.DIGGING && mc.player.position().distanceTo(e.dugFrom) > 4) {
            e.dugFrom = mc.player.position(); // on a long way up it sometimes gives up halfway
        } else {
            return false;
        }
        e.task.end();
        baritone.stop();
        e.task = create(e.cmd, e.args);
        e.task.start();
        return true;
    }

    /** Baritone does not dive. Before anything worse she tries to swim there under water, if the air lasts. */
    private boolean dive(Entry e) {
        if (e.dives >= MAX_DIVES || mc.player.isInLava() || e.args.has("dim")) {
            return false;
        }
        BlockPos target;
        int range = 2;
        if (e.cmd.equals("goto")) {
            target = BaritoneAdapter.Args.pos(e.args, "pos");
            range = BaritoneAdapter.Args.integer(e.args, "range", 1, 0, 64);
        } else {
            Player p = e.args.has("player") ? baritone.findPlayer(BaritoneAdapter.Args.string(e.args, "player")) : null;
            target = p == null ? null : Terrain.feet(p);
        }
        Dive d = Dive.plan(body, mc.player, target, range);
        if (d == null) {
            return false;
        }
        e.dives++;
        e.task.end();
        baritone.stop();
        e.breakOut = d;
        e.task = d;
        e.task.start();
        return true;
    }

    /** Shut in, and climbing did not help: she breaks a way out like a player, and then the command starts again. */
    private boolean breakOut(Entry e) {
        if (e.breakOuts >= MAX_BREAK_OUTS || !mayBreak(e)) {
            return false;
        }
        e.breakOuts++;
        e.breakOut = BreakOut.plan(baritone, vanilla, mc.player);
        if (e.breakOut == null) {
            return false;
        }
        e.task.end();
        baritone.stop();
        e.task = e.breakOut;
        e.task.start();
        return true;
    }

    JsonObject get(String id) {
        return describe(find(id));
    }

    JsonObject cancel(String id) {
        Entry e = find(id);
        if (e == current) {
            fail(new BridgeException("CANCELLED", "abort", "cancelled by request"), "cancelled");
        }
        return describe(e);
    }

    private Entry find(String id) {
        Entry e = id.equals("current") ? current : known.get(id);
        if (e == null) {
            throw new BridgeException("NOT_FOUND", "abort", "no such action: " + id);
        }
        return e;
    }

    private JsonObject describe(Entry e) {
        JsonObject o = new JsonObject();
        o.addProperty("ok", true);
        o.addProperty("actionId", e.id);
        o.addProperty("cmd", e.cmd);
        o.addProperty("status", e == current && pausedBy != null ? "paused" : e.status);
        o.addProperty("pausedBy", e == current ? pausedBy : null);
        o.add("result", e.result);
        if (e == current && mc.player != null && e.task.progress() != null) {
            o.add("progress", e.task.progress());
        }
        return o;
    }

    /** @param reflex the reflex that controls the body right now, or null */
    void tick(String reflex) {
        boolean waterStarted = "water".equals(reflex) && !"water".equals(pausedBy);
        pausedBy = reflex;
        baritone.tickStop();
        if (current == null) {
            return;
        }
        Entry e = current;
        if (mc.player == null || mc.player.isDeadOrDying()) {
            fail(BridgeException.notInWorld(mc.player == null ? "left the world" : "died"), "failed");
            return;
        }
        if (waterStarted && ++e.waterRescues >= MAX_WATER_RESCUES) {
            fail(new BridgeException("WATER_HAZARD", "ask_player", "had to surface " + MAX_WATER_RESCUES + " times"), "failed");
            return;
        }
        if (reflex != null) {
            e.stillTicks = 0;
            e.task.interrupted();
            return;
        }
        try {
            JsonObject evidence = e.task.tick();
            if (evidence != null && e.task instanceof Dive && evidence.has("pos") && (e.cmd.equals("goto") || e.cmd.equals("come"))) {
                finish(evidence);
                return;
            } else if (evidence != null && e.task == e.breakOut) {
                if (e.task instanceof BreakOut) {
                    e.brokeOut.add(evidence);
                }
                e.task.end();
                e.breakOut = null;
                e.task = create(e.cmd, e.args);
                e.task.start();
            } else if (evidence != null) {
                finish(evidence);
                return;
            } else if (e.task.wantsOut()) {
                tryHarder(e);
            }
        } catch (BridgeException ex) {
            try {
                if ((ex.code.equals("NAV_NO_PATH") || e.task == e.breakOut) && tryHarder(e)) {
                    return;
                }
            } catch (BridgeException gone) {
                ex = gone;
            }
            fail(ex, "failed");
            return;
        }
        if (e.task.isMovement()) {
            if (mc.player.position().distanceTo(e.lastPos) > 1) {
                e.lastPos = mc.player.position();
                e.stillTicks = 0;
            } else if ((!baritone.breaking() || mc.player.tickCount % 5 == 0) && ++e.stillTicks > STUCK_TICKS) { // one step of a stair by hand takes most of a minute
                fail(new BridgeException("NAV_STUCK", "retry", "no progress for 20 s"), "failed");
                return;
            }
        } else {
            e.stillTicks = 0;
        }
        if (e.timeoutTicks > 0 && ++e.activeTicks > e.timeoutTicks) {
            boolean nav = e.cmd.equals("goto") || e.cmd.equals("come");
            fail(new BridgeException(nav ? "NAV_PATH_TIMEOUT" : "CMD_TIMEOUT", "retry", "took too long"), "failed");
        }
    }

    void onLeftWorld() {
        if (current != null) {
            fail(BridgeException.notInWorld("left the world"), "failed");
        }
    }

    private void finish(JsonObject evidence) {
        JsonObject r = resultBase(current);
        r.addProperty("ok", true);
        r.addProperty("verified", true);
        r.add("evidence", evidence);
        close("done", "action_done", r);
    }

    private void fail(BridgeException ex, String status) {
        JsonObject r = resultBase(current);
        r.addProperty("ok", false);
        r.addProperty("verified", false);
        if (mc.player != null && current.task.progress() != null) {
            ex.evidence.add("progress", current.task.progress());
        }
        r.add("err", ex.toJson());
        close(status, "action_fail", r);
    }

    private void close(String status, String event, JsonObject result) {
        Entry e = current;
        current = null;
        e.status = status;
        e.result = result;
        e.task = null;
        baritone.stop();
        events.publish(event, status.equals("failed") ? "high" : "normal", result);
    }

    private JsonObject resultBase(Entry e) {
        if (mc.player != null && mc.player.isAlive()) {
            e.task.end(); // first, so that the inventory below is complete
        }
        JsonObject r = new JsonObject();
        r.addProperty("actionId", e.id);
        r.addProperty("cmd", e.cmd);
        r.addProperty("sec", SnapshotCollector.round((System.nanoTime() - e.startedAt) / 1e9));
        JsonObject delta = new JsonObject();
        if (mc.player != null) {
            delta.add("inv", SnapshotCollector.inventoryDelta(e.inventory, SnapshotCollector.inventory(mc.player)));
            delta.add("pos", SnapshotCollector.pos(Terrain.feet(mc.player)));
        }
        r.add("delta", delta);
        if (e.dug) {
            r.addProperty("dug", true);
        }
        if (e.dives > 0) {
            r.addProperty("dived", e.dives);
        }
        if (!e.brokeOut.isEmpty()) {
            r.add("brokeOut", e.brokeOut);
        }
        return r;
    }
}
