package com.dahye.bridge;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.LinkedHashMap;
import java.util.Map;

/** L0 thresholds that the orchestrator can change while the game runs. Only used on the game thread. */
final class ReflexConfig {
    private record Spec(double min, double max, boolean flag) {}

    private final Map<String, Spec> specs = new LinkedHashMap<>();
    private final Map<String, Double> values = new LinkedHashMap<>();

    ReflexConfig() {
        number("oxygenLow", 12, 1, 19);          // 0-20 scale: rescue even while a task is running
        number("idleSubmergeMs", 1000, 0, 5000); // head under water with nothing to do
        number("engageRange", 10, 0, 32);
        number("creeperRange", 8, 3, 16);
        number("retreatDist", 7, 4, 16);         // a lit creeper keeps burning its fuse within 7 blocks
        number("creeperCalmMs", 800, 0, 5000);
        number("fleeHp", 6, 0, 19);
        number("eatFood", 17, 0, 19);
        number("reaperRange", 40, 8, 64);
        flag("reaper", true);
        flag("shelter", true);                   // low on health and chased: wall herself in with blocks she carries
        flag("rescue", true);
        flag("combat", true);
        flag("autoEat", true);
        flag("autoArmor", true);
        flag("autoRespawn", true);
        flag("autoTorch", true);                 // a torch where she walks or mines in the dark, underground
        flag("torchOutside", false);             // also out in the open at night
        flag("autoTotem", true);                 // a totem of undying into the off hand when death is near
        number("totemHp", 8, 1, 19);
        flag("autoPotion", true);                // fire resistance, water breathing, healing when they help
        number("potionHp", 6, 1, 19);
    }

    private void number(String key, double value, double min, double max) {
        specs.put(key, new Spec(min, max, false));
        values.put(key, value);
    }

    private void flag(String key, boolean value) {
        specs.put(key, new Spec(0, 1, true));
        values.put(key, value ? 1.0 : 0.0);
    }

    double get(String key) {
        return values.get(key);
    }

    boolean on(String key) {
        return values.get(key) != 0;
    }

    /** Applies all changes or none. */
    void update(JsonObject changes) {
        Map<String, Double> next = new LinkedHashMap<>();
        for (Map.Entry<String, JsonElement> e : changes.entrySet()) {
            Spec spec = specs.get(e.getKey());
            if (spec == null) {
                throw BridgeException.badArgs("unknown reflex setting: " + e.getKey());
            }
            if (!e.getValue().isJsonPrimitive()) {
                throw BridgeException.badArgs(e.getKey() + " must be a number or a boolean");
            }
            var v = e.getValue().getAsJsonPrimitive();
            if (spec.flag ? !v.isBoolean() : !v.isNumber()) {
                throw BridgeException.badArgs(e.getKey() + " must be a " + (spec.flag ? "boolean" : "number"));
            }
            double d = spec.flag ? (v.getAsBoolean() ? 1 : 0) : v.getAsDouble();
            if (!(d >= spec.min && d <= spec.max)) {
                throw BridgeException.badArgs(e.getKey() + " must be between " + spec.min + " and " + spec.max);
            }
            next.put(e.getKey(), d);
        }
        values.putAll(next);
    }

    JsonObject toJson() {
        JsonObject o = new JsonObject();
        values.forEach((k, v) -> {
            if (specs.get(k).flag) {
                o.addProperty(k, v != 0);
            } else {
                o.addProperty(k, v);
            }
        });
        return o;
    }
}
