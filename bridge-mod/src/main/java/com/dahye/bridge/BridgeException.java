package com.dahye.bridge;

import com.google.gson.JsonObject;

/** A failure with one of the codes listed in PROTOCOL.md. */
final class BridgeException extends RuntimeException {
    final String code;
    final String action;
    final JsonObject evidence;

    BridgeException(String code, String action, String msg, JsonObject evidence) {
        super(msg);
        this.code = code;
        this.action = action;
        this.evidence = evidence;
    }

    BridgeException(String code, String action, String msg) {
        this(code, action, msg, new JsonObject());
    }

    static BridgeException badArgs(String msg) {
        return new BridgeException("BAD_ARGS", "abort", msg);
    }

    static BridgeException notInWorld(String msg) {
        return new BridgeException("NOT_IN_WORLD", "retry", msg);
    }

    JsonObject toJson() {
        JsonObject o = new JsonObject();
        o.addProperty("code", code);
        o.addProperty("action", action);
        o.addProperty("retryable", action.equals("retry"));
        o.addProperty("msg", getMessage());
        o.add("evidence", evidence);
        return o;
    }
}
