package com.dahye.bridge;

import com.google.gson.JsonObject;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;

/** Numbers events, keeps the latest ones for reconnecting clients and fans them out to SSE subscribers. */
final class EventHub {
    private static final int KEEP = 512;

    record Event(long seq, String type, String json) {}

    static final class Subscriber {
        final BlockingQueue<Event> queue = new LinkedBlockingQueue<>(2 * KEEP);
        /** Set when the client reads too slowly. It must reconnect with Last-Event-ID. */
        volatile boolean overflowed;

        private void offer(Event e) {
            if (!queue.offer(e)) {
                overflowed = true;
            }
        }
    }

    final String boot = Long.toString(System.currentTimeMillis(), 36);
    private final ArrayDeque<Event> recent = new ArrayDeque<>();
    private final List<Subscriber> subscribers = new ArrayList<>();
    private long seq;

    synchronized void publish(String type, String sev, JsonObject data) {
        Event e = new Event(++seq, type, envelope(seq, type, sev, data).toString());
        recent.addLast(e);
        if (recent.size() > KEEP) {
            recent.removeFirst();
        }
        subscribers.forEach(s -> s.offer(e));
    }

    static JsonObject envelope(long seq, String type, String sev, JsonObject data) {
        JsonObject o = new JsonObject();
        o.addProperty("seq", seq);
        o.addProperty("ts", System.currentTimeMillis());
        o.addProperty("type", type);
        o.addProperty("sev", sev);
        o.add("data", data);
        return o;
    }

    /** @param lastEventId "boot.seq" from a previous connection, or null to get new events only */
    synchronized Subscriber subscribe(String lastEventId) {
        Subscriber s = new Subscriber();
        if (lastEventId != null) {
            long after = 0;
            int dot = lastEventId.indexOf('.');
            if (dot > 0 && lastEventId.substring(0, dot).equals(boot)) {
                try {
                    after = Long.parseLong(lastEventId.substring(dot + 1));
                } catch (NumberFormatException ignored) {
                    // unknown position: replay everything that is kept
                }
            }
            for (Event e : recent) {
                if (e.seq > after) {
                    s.offer(e);
                }
            }
        }
        subscribers.add(s);
        return s;
    }

    synchronized void unsubscribe(Subscriber s) {
        subscribers.remove(s);
    }
}
