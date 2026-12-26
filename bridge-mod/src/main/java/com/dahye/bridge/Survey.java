package com.dahye.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.core.BlockPos;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.levelgen.Heightmap;

/** Answers questions about many blocks at once. Every block is a number that points into a palette. */
final class Survey {
    private static final int MAX_BLOCKS = 32768;
    private static final int MAX_COLUMNS = 4096;
    private static final String N = "(-?\\d{1,8})";
    private static final Pattern BLOCKS = Pattern.compile("from=" + N + "," + N + "," + N + "&to=" + N + "," + N + "," + N + "(&states=1)?");
    private static final Pattern SURFACE = Pattern.compile("from=" + N + "," + N + "&to=" + N + "," + N);

    private static final class Palette {
        final Map<String, Integer> names = new LinkedHashMap<>();

        int of(String name) {
            return names.computeIfAbsent(name, k -> names.size());
        }

        JsonArray toJson() {
            JsonArray a = new JsonArray();
            names.keySet().forEach(a::add);
            return a;
        }
    }

    private Survey() {}

    private static int[] numbers(Matcher m, int n) {
        int[] out = new int[n];
        for (int i = 0; i < n; i++) {
            out[i] = Integer.parseInt(m.group(i + 1));
        }
        return out;
    }

    private static JsonArray list(int... values) {
        JsonArray a = new JsonArray();
        for (int v : values) {
            a.add(v);
        }
        return a;
    }

    static JsonObject blocks(ClientLevel level, String query) {
        Matcher m = BLOCKS.matcher(query == null ? "" : query);
        if (!m.matches()) {
            throw BridgeException.badArgs("use /blocks?from=x,y,z&to=x,y,z with whole numbers, and &states=1 for directions");
        }
        int[] v = numbers(m, 6);
        boolean states = m.group(7) != null;
        BlockPos a = new BlockPos(Math.min(v[0], v[3]), Math.min(v[1], v[4]), Math.min(v[2], v[5]));
        BlockPos b = new BlockPos(Math.max(v[0], v[3]), Math.max(v[1], v[4]), Math.max(v[2], v[5]));
        int w = b.getX() - a.getX() + 1;
        int h = b.getY() - a.getY() + 1;
        int l = b.getZ() - a.getZ() + 1;
        if ((long) w * h * l > MAX_BLOCKS) {
            throw BridgeException.badArgs("at most " + MAX_BLOCKS + " blocks at once");
        }
        Palette palette = new Palette();
        JsonArray data = new JsonArray(w * h * l);
        BlockPos.MutableBlockPos p = new BlockPos.MutableBlockPos();
        for (int y = a.getY(); y <= b.getY(); y++) {
            for (int z = a.getZ(); z <= b.getZ(); z++) {
                for (int x = a.getX(); x <= b.getX(); x++) {
                    p.set(x, y, z);
                    BlockState s = Reach.loaded(level, p) ? level.getBlockState(p) : null;
                    data.add(palette.of(s == null ? "unloaded" : states ? SnapshotCollector.state(s) : SnapshotCollector.name(s)));
                }
            }
        }
        JsonObject o = new JsonObject();
        o.addProperty("ok", true);
        o.add("from", SnapshotCollector.pos(a));
        o.add("size", list(w, h, l));
        o.addProperty("order", "yzx");
        o.add("palette", palette.toJson());
        o.add("data", data);
        return o;
    }

    static JsonObject surface(ClientLevel level, String query) {
        Matcher m = SURFACE.matcher(query == null ? "" : query);
        if (!m.matches()) {
            throw BridgeException.badArgs("use /surface?from=x,z&to=x,z with whole numbers");
        }
        int[] v = numbers(m, 4);
        int x0 = Math.min(v[0], v[2]);
        int z0 = Math.min(v[1], v[3]);
        int w = Math.abs(v[0] - v[2]) + 1;
        int l = Math.abs(v[1] - v[3]) + 1;
        if ((long) w * l > MAX_COLUMNS) {
            throw BridgeException.badArgs("at most " + MAX_COLUMNS + " columns at once");
        }
        Palette palette = new Palette();
        JsonArray top = new JsonArray();
        JsonArray topBlock = new JsonArray();
        JsonArray ground = new JsonArray();
        JsonArray groundBlock = new JsonArray();
        for (int z = z0; z < z0 + l; z++) {
            for (int x = x0; x < x0 + w; x++) {
                BlockPos.MutableBlockPos p = new BlockPos.MutableBlockPos(x, 0, z);
                if (!Reach.loaded(level, p)) {
                    top.add((Integer) null);
                    ground.add((Integer) null);
                    topBlock.add(palette.of("unloaded"));
                    groundBlock.add(palette.of("unloaded"));
                    continue;
                }
                p.setY(level.getHeight(Heightmap.Types.WORLD_SURFACE, x, z) - 1);
                top.add(p.getY());
                topBlock.add(palette.of(SnapshotCollector.name(level.getBlockState(p))));
                // Below grass, snow and trees. Water stays: that is where she would have to swim
                BlockState s = level.getBlockState(p);
                while (p.getY() > level.getMinBuildHeight()
                        && (s.is(BlockTags.LEAVES) || s.is(BlockTags.LOGS) || s.canBeReplaced() && s.getFluidState().isEmpty() || s.getCollisionShape(level, p).isEmpty() && s.getFluidState().isEmpty())) {
                    p.move(0, -1, 0);
                    s = level.getBlockState(p);
                }
                ground.add(p.getY());
                groundBlock.add(palette.of(SnapshotCollector.name(s)));
            }
        }
        JsonObject o = new JsonObject();
        o.addProperty("ok", true);
        o.add("from", list(x0, z0));
        o.add("size", list(w, l));
        o.addProperty("order", "zx");
        o.add("palette", palette.toJson());
        o.add("top", top);
        o.add("topBlock", topBlock);
        o.add("ground", ground);
        o.add("groundBlock", groundBlock);
        return o;
    }
}