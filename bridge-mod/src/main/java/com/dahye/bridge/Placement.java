package com.dahye.bridge;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import java.lang.reflect.Method;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Predicate;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.util.Mth;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.context.BlockPlaceContext;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.BlockStateProperties;
import net.minecraft.world.level.block.state.properties.Property;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.Vec3;

/** Finds out which way to look so that a block ends up in the wanted direction, by asking the block itself. */
final class Placement {
    private static final Set<String> CHOSEN = Set.of("facing", "axis", "half", "face");
    private static final float[] PITCHES = {0, 90, -90};

    /** The direction to look in, in degrees. */
    record Look(float yaw, float pitch) {
        void apply(LocalPlayer p) {
            p.setYRot(yaw);
            p.setXRot(pitch);
        }
    }

    private static final Method STATE = method("getPlacementState", BlockPlaceContext.class);
    private static final Method CAN_PLACE = method("canPlace", BlockPlaceContext.class, BlockState.class);

    private Placement() {}

    private static Method method(String name, Class<?>... args) {
        try {
            Method m = BlockItem.class.getDeclaredMethod(name, args);
            m.setAccessible(true);
            return m;
        } catch (NoSuchMethodException e) {
            throw new IllegalStateException(e);
        }
    }

    /** Other properties, such as the corner shape of stairs, follow from the neighbours. */
    static boolean isChosen(Property<?> p) {
        return CHOSEN.contains(p.getName()) || p == BlockStateProperties.SLAB_TYPE;
    }

    /** @return the test for a request such as {"facing": "north", "half": "top"} */
    static Predicate<BlockState> parse(BlockItem item, JsonElement state) {
        if (!(state instanceof JsonObject o) || o.isEmpty()) {
            throw BridgeException.badArgs("state must be an object such as {\"facing\": \"north\"}");
        }
        Map<Property<?>, Object> want = new HashMap<>();
        for (Map.Entry<String, JsonElement> e : o.entrySet()) {
            Property<?> p = item.getBlock().getStateDefinition().getProperty(e.getKey());
            Optional<?> value = p != null && isChosen(p) && e.getValue() instanceof JsonPrimitive v ? p.getValue(v.getAsString()) : Optional.empty();
            if (value.isEmpty() || e.getValue().getAsString().equals("double")) {
                throw BridgeException.badArgs("this block cannot be placed with " + e.getKey() + " = " + e.getValue());
            }
            want.put(p, value.get());
        }
        return s -> s.is(item.getBlock()) && want.entrySet().stream().allMatch(e -> s.getValue(e.getKey()).equals(e.getValue()));
    }

    /** @return how to look while clicking there, or null when that click cannot give the wanted block at pos */
    static Look find(BlockItem item, BlockPos pos, Vec3 eye, BlockHitResult hit, Predicate<BlockState> wanted) {
        LocalPlayer p = Minecraft.getInstance().player;
        Vec3 d = hit.getLocation().subtract(eye);
        Look before = new Look(p.getYRot(), p.getXRot());
        try {
            Look natural = new Look((float) Mth.wrapDegrees(Math.toDegrees(Math.atan2(d.z, d.x)) - 90),
                    (float) Mth.clamp(-Math.toDegrees(Math.atan2(d.y, d.horizontalDistance())), -90, 90));
            if (gives(p, natural, item, pos, hit, wanted)) {
                return natural;
            }
            for (float pitch : PITCHES) {
                for (int yaw = -180; yaw < 180; yaw += 90) {
                    Look look = new Look(yaw, pitch);
                    if (gives(p, look, item, pos, hit, wanted)) {
                        return look;
                    }
                }
            }
            return null;
        } finally {
            before.apply(p);
        }
    }

    private static boolean gives(LocalPlayer p, Look look, BlockItem item, BlockPos pos, BlockHitResult hit, Predicate<BlockState> wanted) {
        look.apply(p);
        BlockPlaceContext c = new BlockPlaceContext(p, InteractionHand.MAIN_HAND, new ItemStack(item), hit);
        if (!c.getClickedPos().equals(pos) || !c.canPlace()) {
            return false;
        }
        try {
            BlockState s = (BlockState) STATE.invoke(item, c);
            return s != null && wanted.test(s) && (boolean) CAN_PLACE.invoke(item, c, s);
        } catch (ReflectiveOperationException e) {
            throw new IllegalStateException(e);
        }
    }
}