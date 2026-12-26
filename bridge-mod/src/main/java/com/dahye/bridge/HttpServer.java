package com.dahye.bridge;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParseException;
import com.google.gson.JsonParser;
import com.mojang.logging.LogUtils;
import com.sun.net.httpserver.HttpExchange;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Supplier;
import net.minecraft.client.Minecraft;
import org.slf4j.Logger;

/** The loopback-only control API described in PROTOCOL.md. Every handler hops to the game thread. */
final class HttpServer {
    private static final Logger LOGGER = LogUtils.getLogger();
    private static final int MAX_BODY = 64 * 1024;

    /** What the API can do. All methods are called on the game thread. */
    interface Api {
        JsonObject submit(JsonObject request);

        JsonObject action(String id);

        JsonObject cancel(String id);

        JsonObject say(JsonObject request);

        JsonObject state();

        JsonObject block(String query);

        JsonObject blocks(String query);

        JsonObject surface(String query);

        JsonObject entities(String query);

        JsonObject villagers();

        /** The answer comes later, because the server has to be asked. */
        CompletableFuture<JsonObject> village();

        JsonObject reflexCfg();

        JsonObject updateReflexCfg(JsonObject changes);
    }

    private record Reply(int status, JsonObject body) {}

    private final byte[] authorization;
    private final EventHub events;
    private final Api api;

    private HttpServer(String token, EventHub events, Api api) {
        this.authorization = ("Bearer " + token).getBytes(StandardCharsets.UTF_8);
        this.events = events;
        this.api = api;
    }

    static void start(BridgeConfig config, EventHub events, Api api) throws IOException {
        // Without this, small replies wait up to 40 ms for the client's delayed ACK
        System.setProperty("sun.net.httpserver.nodelay", "true");
        HttpServer self = new HttpServer(config.token(), events, api);
        var server = com.sun.net.httpserver.HttpServer.create(
                new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), config.port()), 16);
        server.setExecutor(Executors.newCachedThreadPool(r -> {
            Thread t = new Thread(r, "dahye-http");
            t.setDaemon(true);
            return t;
        }));
        server.createContext("/", self::handle);
        server.start();
        LOGGER.info("Dahye bridge listening on 127.0.0.1:{}", config.port());
    }

    private void handle(HttpExchange ex) throws IOException {
        try (ex) {
            String given = ex.getRequestHeaders().getFirst("Authorization");
            if (given == null || !MessageDigest.isEqual(given.getBytes(StandardCharsets.UTF_8), authorization)) {
                send(ex, error(401, "UNAUTHORIZED", "bad or missing bearer token"));
                return;
            }
            String path = ex.getRequestURI().getPath();
            if (path.equals("/events/stream") && ex.getRequestMethod().equals("GET")) {
                stream(ex);
                return;
            }
            Reply reply;
            try {
                reply = route(ex.getRequestMethod(), path, ex);
            } catch (BridgeException e) {
                JsonObject body = new JsonObject();
                body.addProperty("ok", false);
                body.add("err", e.toJson());
                reply = new Reply(switch (e.code) {
                    case "BUSY" -> 409;
                    case "NOT_FOUND" -> 404;
                    case "NOT_IN_WORLD", "CMD_TIMEOUT" -> 503;
                    default -> 400;
                }, body);
            } catch (RuntimeException e) {
                LOGGER.error("Request {} failed", path, e);
                reply = error(500, "INTERNAL", e.toString());
            }
            send(ex, reply);
        }
    }

    private Reply route(String method, String path, HttpExchange ex) throws IOException {
        String[] p = path.substring(1).split("/");
        String key = method + " " + p[0] + (p.length > 1 ? "/" + (p[0].equals("actions") ? "*" : p[1]) : "")
                + (p.length > 2 ? "/" + p[2] : "") + (p.length > 3 ? "/?" : "");
        return switch (key) {
            case "POST actions" -> {
                JsonObject body = body(ex);
                yield onGameThread(() -> api.submit(body));
            }
            case "GET actions/*" -> onGameThread(() -> api.action(p[1]));
            case "POST actions/*/cancel" -> onGameThread(() -> api.cancel(p[1]));
            case "POST say" -> {
                JsonObject body = body(ex);
                yield onGameThread(() -> api.say(body));
            }
            case "GET state" -> onGameThread(api::state);
            case "GET block" -> onGameThread(() -> api.block(ex.getRequestURI().getQuery()));
            case "GET blocks" -> onGameThread(() -> api.blocks(ex.getRequestURI().getQuery()));
            case "GET entities" -> onGameThread(() -> api.entities(ex.getRequestURI().getQuery()));
            case "GET surface" -> onGameThread(() -> api.surface(ex.getRequestURI().getQuery()));
            case "GET villagers" -> onGameThread(api::villagers);
            case "GET village" -> waitFor(Minecraft.getInstance().submit(api::village).thenCompose(f -> f), 5);
            case "GET reflex/cfg" -> onGameThread(api::reflexCfg);
            case "POST reflex/cfg" -> {
                JsonObject body = body(ex);
                yield onGameThread(() -> api.updateReflexCfg(body));
            }
            default -> throw new BridgeException("NOT_FOUND", "abort", "no such endpoint: " + method + " " + path);
        };
    }

    private static Reply onGameThread(Supplier<JsonObject> work) {
        return waitFor(Minecraft.getInstance().submit(work), 2);
    }

    private static Reply waitFor(CompletableFuture<JsonObject> f, int seconds) {
        try {
            return new Reply(200, f.get(seconds, TimeUnit.SECONDS));
        } catch (ExecutionException e) {
            if (e.getCause() instanceof RuntimeException r) {
                throw r;
            }
            throw new IllegalStateException(e.getCause());
        } catch (TimeoutException e) {
            // The work may still run later. Callers resend with the same actionId, so that is harmless.
            throw new BridgeException("CMD_TIMEOUT", "retry", "the game did not answer within " + seconds + " s");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new BridgeException("CMD_TIMEOUT", "retry", "interrupted");
        }
    }

    private static JsonObject body(HttpExchange ex) throws IOException {
        byte[] raw = ex.getRequestBody().readNBytes(MAX_BODY + 1);
        if (raw.length > MAX_BODY) {
            throw BridgeException.badArgs("body over 64 KB");
        }
        try {
            JsonElement e = JsonParser.parseString(new String(raw, StandardCharsets.UTF_8));
            if (e.isJsonObject()) {
                return e.getAsJsonObject();
            }
        } catch (JsonParseException ignored) {
            // reported below
        }
        throw BridgeException.badArgs("body must be a JSON object");
    }

    private static Reply error(int status, String code, String msg) {
        JsonObject body = new JsonObject();
        body.addProperty("ok", false);
        body.add("err", new BridgeException(code, "abort", msg).toJson());
        return new Reply(status, body);
    }

    private static void send(HttpExchange ex, Reply reply) throws IOException {
        byte[] out = reply.body.toString().getBytes(StandardCharsets.UTF_8);
        ex.getResponseHeaders().set("Content-Type", "application/json; charset=utf-8");
        ex.sendResponseHeaders(reply.status, out.length);
        ex.getResponseBody().write(out);
    }

    private void stream(HttpExchange ex) throws IOException {
        EventHub.Subscriber sub = events.subscribe(ex.getRequestHeaders().getFirst("Last-Event-ID"));
        try {
            ex.getResponseHeaders().set("Content-Type", "text/event-stream; charset=utf-8");
            ex.getResponseHeaders().set("Cache-Control", "no-store");
            ex.sendResponseHeaders(200, 0);
            OutputStream out = ex.getResponseBody();
            JsonObject hello = new JsonObject();
            hello.addProperty("event", "hello");
            hello.addProperty("boot", events.boot);
            hello.addProperty("protocol", 7); // 2: gather, harvest and plant take avoid; 3: goto takes dim, build_portal; 4: fly, goto by boat; 5: tunnel, clear_area, sort_chests, torches; 6: animals, fish, stand_guard, pickup, explore, replanting; 7: bone_meal, enchant, totem and potions
            write(out, "event: system\ndata: " + EventHub.envelope(0, "system", "low", hello) + "\n\n");
            while (!sub.overflowed) {
                EventHub.Event e = sub.queue.poll(10, TimeUnit.SECONDS);
                write(out, e == null ? ": ping\n\n"
                        : "id: " + events.boot + "." + e.seq() + "\nevent: " + e.type() + "\ndata: " + e.json() + "\n\n");
            }
        } catch (IOException e) {
            LOGGER.debug("Event stream closed by the client");
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            events.unsubscribe(sub);
        }
    }

    private static void write(OutputStream out, String s) throws IOException {
        out.write(s.getBytes(StandardCharsets.UTF_8));
        out.flush();
    }
}
