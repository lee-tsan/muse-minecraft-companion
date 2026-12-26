package com.dahye.bridge;

import com.google.gson.JsonObject;
import net.minecraft.client.player.LocalPlayer;

/** L0: decides every tick which reflex, if any, takes the body away from the running task. */
final class ReflexController {
    final ReflexConfig cfg = new ReflexConfig();
    final Body body = new Body();
    private final LiquidRescue rescue = new LiquidRescue();
    private final Combat combat = new Combat();
    private final Upkeep upkeep = new Upkeep();
    private final Torches torches = new Torches();
    final Remedies remedies = new Remedies();
    private final EventHub events;
    private final Unstick unstick = new Unstick();
    private final ReaperFight reaper = new ReaperFight(combat, upkeep);
    private String danger;

    ReflexController(EventHub events) {
        this.events = events;
    }

    /** @return what controls the body during this tick (a danger kind, "eat" or "unstick"), or null for the running task */
    String tick(LocalPlayer p, boolean taskRunning, boolean wantsToWalk, String actionId) {
        body.beginTick();
        if (actionId == null) {
            Escape.INSTANCE.cancel();
        }
        if (p.isFallFlying() || Flight.flying) {
            // in the air with an elytra no reflex can do any good: fighting or eating would bring her down
            if (danger != null) {
                publish(p, danger, "end", null, "");
                danger = null;
            }
            lastDetail = null;
            return null;
        }
        String now = cfg.on("rescue") ? rescue.tick(p, body, cfg, taskRunning) : null;
        String detail = rescue.detail();
        int totemsBefore = remedies.totems, usedBefore = remedies.used;
        boolean remedy = remedies.tick(p, body, cfg);
        if (remedies.totems != totemsBefore || remedies.used != usedBefore) {
            JsonObject o = new JsonObject();
            o.addProperty("event", "remedy");
            o.addProperty("used", remedies.totems != totemsBefore ? "totem" : remedies.detail());
            o.addProperty("hp", p.getHealth());
            events.publish("system", "normal", o);
        }
        if (remedy) {
            // her hands are busy with a potion: swimming or running goes on, fighting and eating wait
            if (now == null) {
                now = "potion";
            }
            detail = "drinking " + remedies.detail();
            upkeep.stopEating();
        }
        boolean fighting = now == null && cfg.on("combat");
        boolean creeper = fighting && combat.creeperNear(p);
        if (creeper) { // worse than the reaper
            now = combat.tick(p, body, cfg);
            detail = combat.detail();
        }
        boolean reaping = now == null && reaper.tick(p, body, cfg);
        if (reaping) {
            now = "reaper";
            detail = reaper.detail();
        } else if (now == null && fighting && !creeper) {
            now = combat.tick(p, body, cfg);
            detail = combat.detail();
        }
        if (now != null && !now.equals(danger)) {
            if (danger != null) {
                publish(p, danger, "end", null, "");
            }
            publish(p, now, "start", actionId, detail);
        } else if (now == null && danger != null) {
            publish(p, danger, "end", null, danger.equals("water") ? rescue.detail() : "");
        }
        danger = now;
        lastDetail = now == null ? null : detail;
        if (now != null) {
            if ("low_hp".equals(now) && (combat.safeToEat() || upkeep.isEating()) && upkeep.eatNow(p, body, true)) {
                detail = combat.detail(); // standing still for a second and a half to eat, while they are far enough
            } else if (!reaping) {
                upkeep.stopEating();
            }
            if (p.containerMenu != p.inventoryMenu) {
                p.closeContainer();
            }
        } else if (upkeep.tick(p, body, cfg)) {
            now = "eat";
        } else if (Escape.INSTANCE.tick(p, body)) {
            now = "unstick";
        } else if (unstick.tick(p, body, wantsToWalk)) {
            now = "unstick";
        } else {
            torches.tick(p, cfg);
        }
        body.endTick(p);
        return now;
    }

    /** What the reflex in charge is doing right now, such as "walled in, healing". */
    String detail() {
        return lastDetail;
    }

    private String lastDetail;

    /** She fights the reaper without being told to, so a stop must also reach this. */
    void callOff() {
        if ("reaper".equals(danger)) {
            reaper.callOff();
        }
    }

    /** Forget everything after death or leaving the world. */
    void reset() {
        body.beginTick();
        body.setPath(null);
        upkeep.stopEating();
        Escape.INSTANCE.cancel();
        combat.reset();
        danger = null;
    }

    private void publish(LocalPlayer p, String kind, String phase, String pausedActionId, String detail) {
        JsonObject o = new JsonObject();
        o.addProperty("kind", kind);
        o.addProperty("phase", phase);
        o.addProperty("hp", SnapshotCollector.round(p.getHealth()));
        o.addProperty("air", SnapshotCollector.air(p));
        o.add("pos", SnapshotCollector.pos(Terrain.feet(p)));
        o.addProperty("pausedActionId", pausedActionId);
        o.addProperty("detail", detail);
        events.publish("danger", phase.equals("start") ? "high" : "normal", o);
    }
}
