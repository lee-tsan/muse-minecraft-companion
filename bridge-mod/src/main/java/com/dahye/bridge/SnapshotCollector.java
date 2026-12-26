package com.dahye.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import net.minecraft.client.multiplayer.ClientLevel;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.SectionPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.ClipContext;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.entity.EnderChestBlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.Property;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;
import net.minecraft.world.Container;

/** Reads facts about the world and turns them into the JSON shapes of PROTOCOL.md. */
final class SnapshotCollector {
    private static final double LOOK_RANGE = 16;
    private static final int CONTAINER_RANGE = 8;

    private SnapshotCollector() {}

    static JsonObject speaker(LocalPlayer self, Player speaker) {
        ClientLevel level = self.clientLevel;
        JsonObject o = new JsonObject();
        o.add("pos", pos(Terrain.feet(speaker)));
        o.addProperty("dist", round(speaker.distanceTo(self)));
        o.addProperty("held", item(speaker.getMainHandItem()));

        // getViewVector uses the head rotation. getLookAngle would use the body, which lags behind on other players.
        Vec3 eye = speaker.getEyePosition();
        BlockHitResult hit = level.clip(new ClipContext(eye, eye.add(speaker.getViewVector(1).scale(LOOK_RANGE)),
                ClipContext.Block.OUTLINE, ClipContext.Fluid.NONE, speaker));
        o.add("lookBlock", hit.getType() == HitResult.Type.BLOCK ? block(level, hit.getBlockPos()) : null);
        Entity seen = Targets.lookedAt(speaker);
        o.add("lookEntity", seen == null ? null : Targets.describe(seen, speaker));
        o.add("nearContainers", containers(level, speaker.position()));
        return o;
    }

    private static JsonArray containers(ClientLevel level, Vec3 center) {
        BlockPos c = BlockPos.containing(center);
        int r = CONTAINER_RANGE;
        JsonArray out = new JsonArray();
        Stream.iterate(SectionPos.blockToSectionCoord(c.getX() - r), x -> x <= SectionPos.blockToSectionCoord(c.getX() + r), x -> x + 1)
                .flatMap(x -> Stream.iterate(SectionPos.blockToSectionCoord(c.getZ() - r),
                        z -> z <= SectionPos.blockToSectionCoord(c.getZ() + r), z -> z + 1).map(z -> level.getChunk(x, z)))
                .flatMap(chunk -> List.copyOf(chunk.getBlockEntities().values()).stream())
                .filter(be -> be instanceof Container || be instanceof EnderChestBlockEntity)
                .map(BlockEntity::getBlockPos)
                .filter(p -> center.distanceTo(p.getCenter()) <= r)
                .sorted(Comparator.comparingDouble(p -> center.distanceTo(p.getCenter())))
                .limit(8)
                .forEach(p -> {
                    JsonObject o = block(level, p);
                    o.addProperty("dist", round(center.distanceTo(p.getCenter())));
                    out.add(o);
                });
        return out;
    }

    private static JsonObject block(ClientLevel level, BlockPos p) {
        JsonObject o = new JsonObject();
        o.addProperty("name", name(level.getBlockState(p)));
        o.add("pos", pos(p));
        return o;
    }

    static JsonArray pos(BlockPos p) {
        JsonArray a = new JsonArray();
        a.add(p.getX());
        a.add(p.getY());
        a.add(p.getZ());
        return a;
    }

    static String name(BlockState state) {
        return shortName(BuiltInRegistries.BLOCK.getKey(state.getBlock()));
    }

    /** Written like in /setblock, for example oak_stairs[facing=north,half=top]. */
    static String state(BlockState state) {
        return name(state) + (state.getValues().isEmpty() ? "" : state.getValues().entrySet().stream()
                .map(e -> e.getKey().getName() + "=" + value(e.getKey(), e.getValue())).sorted().collect(Collectors.joining(",", "[", "]")));
    }

    @SuppressWarnings("unchecked")
    private static <T extends Comparable<T>> String value(Property<T> p, Comparable<?> v) {
        return p.getName((T) v);
    }

    static String item(ItemStack stack) {
        return stack.isEmpty() ? null : shortName(BuiltInRegistries.ITEM.getKey(stack.getItem()));
    }

    static String shortName(ResourceLocation id) {
        return id.getNamespace().equals("minecraft") ? id.getPath() : id.toString();
    }

    static Map<String, Integer> inventory(Player p) {
        Map<String, Integer> counts = new TreeMap<>();
        for (int i = 0; i < p.getInventory().getContainerSize(); i++) {
            ItemStack s = p.getInventory().getItem(i);
            if (!s.isEmpty()) {
                counts.merge(item(s), s.getCount(), Integer::sum);
            }
        }
        return counts;
    }

    static JsonObject inventoryDelta(Map<String, Integer> before, Map<String, Integer> after) {
        JsonObject o = new JsonObject();
        Map<String, Integer> diff = new TreeMap<>(after);
        before.forEach((k, v) -> diff.merge(k, -v, Integer::sum));
        diff.forEach((k, v) -> {
            if (v != 0) {
                o.addProperty(k, v);
            }
        });
        return o;
    }

    static double round(double v) {
        return Math.round(v * 10) / 10.0;
    }

    /** Remaining air on a 0 to 20 scale, like health and food. */
    static double air(Player p) {
        return round(Math.max(0, p.getAirSupply()) * 20.0 / p.getMaxAirSupply());
    }

    /** Tools, weapons and armour that wear out, used or not, in the inventory and worn. */
    static List<ItemStack> worn(Player p) {
        List<ItemStack> out = new java.util.ArrayList<>();
        for (ItemStack s : p.getInventory().items) {
            if (s.isDamageableItem()) {
                out.add(s);
            }
        }
        for (ItemStack s : p.getInventory().armor) {
            if (s.isDamageableItem()) {
                out.add(s);
            }
        }
        for (ItemStack s : p.getInventory().offhand) {
            if (s.isDamageableItem()) {
                out.add(s);
            }
        }
        return out;
    }
}