package com.dahye.bridge;

import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.LightLayer;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.Vec3;

/**
 * Puts a torch down where she walks or mines in the dark, as a player does in a cave: underground (little sky light),
 * when the block light at her feet has fallen to {@link #DARK}. Monsters spawn only at block light 0, so this keeps a
 * mine or a tunnel safe behind her. A torch goes on the floor where she stands, or on the wall beside her.
 */
final class Torches {
    /** At this block light or darker she puts one down: about every 9 blocks along a tunnel. */
    static final int DARK = 5;
    private static final int EVERY = 10; // ticks between looks
    private final Minecraft mc = Minecraft.getInstance();
    private int wait;
    private int placed;

    /** How many she has put down since the bridge started. */
    int placed() {
        return placed;
    }

    void tick(LocalPlayer p, ReflexConfig cfg) {
        if (!cfg.on("autoTorch") || ++wait < EVERY) {
            return;
        }
        wait = 0;
        Level level = p.level();
        BlockPos feet = Terrain.feet(p);
        if (!p.onGround() || p.isInWater() || p.isPassenger() || p.isFallFlying() || p.containerMenu != p.inventoryMenu
                || !p.inventoryMenu.getCarried().isEmpty() || p.isUsingItem()) {
            return;
        }
        if (level.getBrightness(LightLayer.SKY, feet) >= 8 && !cfg.on("torchOutside")) {
            return; // out in the open: daylight and the moon are left alone
        }
        if (level.getBrightness(LightLayer.BLOCK, feet) > DARK || Menus.count(p, s -> s.is(Items.TORCH)) == 0) {
            return;
        }
        BlockHitResult at = spot(level, feet);
        if (at == null) {
            return;
        }
        int slot = p.getInventory().selected;
        if (!Menus.hold(p, s -> s.is(Items.TORCH))) {
            return;
        }
        Vec3 look = at.getLocation();
        float yaw = p.getYRot(), pitch = p.getXRot();
        Body.lookAt(p, look);
        if (mc.gameMode.useItemOn(p, InteractionHand.MAIN_HAND, at).consumesAction()) {
            p.swing(InteractionHand.MAIN_HAND);
            placed++;
        }
        p.setYRot(yaw);
        p.setXRot(pitch);
        if (slot != p.getInventory().selected && slot >= 0 && slot < 9) {
            p.getInventory().selected = slot; // back to the tool she was using
        }
    }

    /** On the floor she stands on, else on a wall next to her feet. */
    private static BlockHitResult spot(Level level, BlockPos feet) {
        BlockState here = level.getBlockState(feet);
        if (fits(level, feet) && level.getBlockState(feet.below()).isFaceSturdy(level, feet.below(), Direction.UP)) {
            BlockPos below = feet.below();
            return new BlockHitResult(Vec3.atCenterOf(below).add(0, 0.5, 0), Direction.UP, below, false);
        }
        if (!fits(level, feet)) {
            return null;
        }
        for (Direction d : Direction.Plane.HORIZONTAL) {
            BlockPos wall = feet.relative(d);
            if (level.getBlockState(wall).isFaceSturdy(level, wall, d.getOpposite())) {
                Vec3 hit = Vec3.atCenterOf(wall).add(-d.getStepX() * 0.5, 0, -d.getStepZ() * 0.5);
                return new BlockHitResult(hit, d.getOpposite(), wall, false);
            }
        }
        return null;
    }

    private static boolean fits(Level level, BlockPos q) {
        BlockState s = level.getBlockState(q);
        return s.isAir() && s.getFluidState().isEmpty() && !level.getBlockState(q.below()).is(Blocks.FARMLAND);
    }
}
