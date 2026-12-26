package com.dahye.bridge;

import baritone.api.pathing.goals.GoalNear;
import com.google.gson.JsonObject;
import java.lang.reflect.Field;
import java.util.Map;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.projectile.FishingHook;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

/**
 * {@code fish}: walks to open water, casts and reels in when something bites, until she caught {@code count} things.
 * The client is told when a fish bites (the hook's synced "biting" flag); without it, a sudden dip of the float counts.
 */
final class Fishing extends BaritoneAdapter.Task {
    private static final int CAST_TICKS = 20 * 40; // nothing bit: cast again
    private static final int LAND_TICKS = 50; // the float should be in the water by then
    private static Field biting;

    static {
        try {
            biting = FishingHook.class.getDeclaredField("biting");
            biting.setAccessible(true);
        } catch (ReflectiveOperationException | RuntimeException e) {
            biting = null;
        }
    }

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final int count;
    private final Map<String, Integer> invBefore;
    private BlockPos water;
    private int casts;
    private int caught;
    private int castTicks;
    private int cooldown;
    private int misses;
    private boolean cast;
    private double lastY;
    private BlockPos aim;
    private double lift = 0.6; // how far above the water she aims; less when the float flew over it

    Fishing(BaritoneAdapter baritone, JsonObject args) {
        this.baritone = baritone;
        LocalPlayer p = mc.player;
        count = BaritoneAdapter.Args.integer(args, "count", 1, 1, 64);
        if (Menus.count(p, s -> s.is(Items.FISHING_ROD)) == 0) {
            JsonObject o = new JsonObject();
            o.addProperty("tool", "fishing_rod");
            throw new BridgeException("MISSING_TOOL", "prereq", "no fishing rod", o);
        }
        water = args.has("pos") ? BaritoneAdapter.Args.pos(args, "pos") : findWater(p);
        if (water == null) {
            throw new BridgeException("NO_TARGET", "ask_player", "no open water within 24 blocks");
        }
        invBefore = SnapshotCollector.inventory(p);
    }

    /** The nearest water with open air above and water around it, so the float has room. */
    private static BlockPos findWater(LocalPlayer p) {
        Level level = p.level();
        BlockPos c = p.blockPosition();
        BlockPos best = null;
        double bestD = Double.MAX_VALUE;
        for (BlockPos q : BlockPos.betweenClosed(c.offset(-24, -6, -24), c.offset(24, 4, 24))) {
            if (!level.getBlockState(q).is(Blocks.WATER) || !level.getBlockState(q.above()).isAir()) {
                continue;
            }
            int around = 0;
            for (BlockPos r : BlockPos.betweenClosed(q.offset(-1, 0, -1), q.offset(1, 0, 1))) {
                around += level.getBlockState(r).is(Blocks.WATER) ? 1 : 0;
            }
            double d = q.distSqr(c);
            if (around >= 9 && d < bestD) {
                best = q.immutable();
                bestD = d;
            }
        }
        return best;
    }

    @Override
    void start() {
        cast = false;
        castTicks = 0;
        cooldown = 0;
    }

    @Override
    JsonObject progress() {
        JsonObject o = new JsonObject();
        o.addProperty("caught", caught);
        o.addProperty("casts", casts);
        return o;
    }

    @Override
    JsonObject tick() {
        LocalPlayer p = mc.player;
        caught = gained();
        if (caught >= count && p.fishing == null) {
            return evidence();
        }
        if (cooldown > 0) {
            cooldown--;
            return null;
        }
        double dist = Math.sqrt(p.blockPosition().distSqr(water));
        boolean standing = p.onGround() && !p.isInWater();
        if (!cast && (dist > 7 || !standing)) {
            if (!baritone.walking()) {
                baritone.walkTo(new GoalNear(water, 4));
            }
            aim = null;
            return null;
        }
        if (baritone.walking()) {
            baritone.stop();
            cooldown = 5;
            return null;
        }
        if (p.containerMenu != p.inventoryMenu) {
            p.closeContainer();
        }
        if (!Menus.hold(p, s -> s.is(Items.FISHING_ROD))) {
            JsonObject o = new JsonObject();
            o.addProperty("tool", "fishing_rod");
            throw new BridgeException("MISSING_TOOL", "prereq", "the fishing rod is gone", o);
        }
        FishingHook hook = p.fishing;
        if (!cast) {
            if (hook != null) {
                use(p); // an old line: in first
                cooldown = 10;
                return null;
            }
            if (aim == null) {
                aim = castSpot(p);
            }
            Body.lookAt(p, Vec3.atCenterOf(aim).add(0, 0.5 + lift, 0));
            use(p);
            casts++;
            cast = true;
            castTicks = 0;
            lastY = Double.NaN;
            return null;
        }
        castTicks++;
        if (hook == null) {
            if (castTicks > 20) {
                cast = false; // the line broke or a reflex took the rod away
            }
            return null;
        }
        if (castTicks > LAND_TICKS && !floating(hook)) {
            // on the bank or past the water: aim again, higher when short, lower when long
            Vec3 eye = p.getEyePosition();
            double flew = Math.hypot(hook.getX() - eye.x, hook.getZ() - eye.z);
            double want = Math.hypot(aim.getX() + 0.5 - eye.x, aim.getZ() + 0.5 - eye.z);
            lift += flew > want ? -0.8 : 0.8;
            lift = Math.max(-3, Math.min(4, lift));
            use(p);
            cast = false;
            cooldown = 10;
            if (++misses > 6) {
                throw new BridgeException("BLOCKED", "ask_player", "the float does not land in the water");
            }
            return null;
        }
        if (bites(hook) || castTicks > CAST_TICKS) {
            use(p);
            cast = false;
            cooldown = 12; // the catch flies over
        }
        lastY = hook.getY();
        return null;
    }

    /** Water 4 to 8 blocks from her, nearest to 5, with water all around: a float that falls a little short or long still lands in it. */
    private BlockPos castSpot(LocalPlayer p) {
        Level level = p.level();
        BlockPos c = p.blockPosition();
        BlockPos best = water;
        double bestScore = Double.MAX_VALUE;
        for (BlockPos q : BlockPos.betweenClosed(c.offset(-8, -4, -8), c.offset(8, 1, 8))) {
            double d = Math.hypot(q.getX() - c.getX(), q.getZ() - c.getZ());
            if (d < 4 || d > 8 || !level.getBlockState(q).is(Blocks.WATER) || !level.getBlockState(q.above()).isAir()) {
                continue;
            }
            int around = 0;
            for (BlockPos r : BlockPos.betweenClosed(q.offset(-1, 0, -1), q.offset(1, 0, 1))) {
                around += level.getBlockState(r).is(Blocks.WATER) ? 1 : 0;
            }
            double score = Math.abs(d - 5) + (9 - around);
            if (score < bestScore) {
                best = q.immutable();
                bestScore = score;
            }
        }
        return best;
    }

    /** The client does not keep the float's own water flag up to date: look at the water itself. */
    private static boolean floating(FishingHook hook) {
        Level level = hook.level();
        BlockPos at = hook.blockPosition();
        return level.getFluidState(at).is(net.minecraft.tags.FluidTags.WATER) || level.getFluidState(at.below()).is(net.minecraft.tags.FluidTags.WATER) && hook.getY() - at.getY() < 0.3;
    }

    private boolean bites(FishingHook hook) {
        if (biting != null) {
            try {
                return biting.getBoolean(hook);
            } catch (IllegalAccessException e) {
                biting = null;
            }
        }
        boolean dip = !Double.isNaN(lastY) && castTicks > LAND_TICKS && floating(hook) && lastY - hook.getY() > 0.15;
        return dip;
    }

    private void use(LocalPlayer p) {
        mc.gameMode.useItem(p, InteractionHand.MAIN_HAND);
        p.swing(InteractionHand.MAIN_HAND);
    }

    private int gained() {
        int n = 0;
        for (Map.Entry<String, Integer> e : SnapshotCollector.inventory(mc.player).entrySet()) {
            if (!e.getKey().equals("fishing_rod")) {
                n += Math.max(0, e.getValue() - invBefore.getOrDefault(e.getKey(), 0));
            }
        }
        return n;
    }

    private JsonObject evidence() {
        JsonObject o = new JsonObject();
        JsonObject got = new JsonObject();
        SnapshotCollector.inventory(mc.player).forEach((k, v) -> {
            int d = v - invBefore.getOrDefault(k, 0);
            if (d > 0 && !k.equals("fishing_rod")) {
                got.addProperty(k, d);
            }
        });
        o.add("caught", got);
        o.addProperty("casts", casts);
        o.add("water", SnapshotCollector.pos(water));
        return o;
    }

    @Override
    void end() {
        LocalPlayer p = mc.player;
        if (p != null && p.fishing != null && p.getMainHandItem().is(Items.FISHING_ROD)) {
            use(p);
        }
        baritone.stop();
    }

    @Override
    boolean isMovement() {
        return false; // she stands still for most of it
    }

    @Override
    int defaultTimeoutSec() {
        return 120 + 60 * count;
    }
}
