package com.dahye.bridge;

import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.List;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.Vec3;

/**
 * Builds a nether portal two steps in front of her and lights it. The player wants to be asked every time, so it only runs with
 * confirmed: true. The frame is 4 wide and 5 high; the corners are obsidian when she has 14, else other blocks.
 */
final class PortalBuild extends BaritoneAdapter.Task {
    private static final int OBSIDIAN = 10;
    private static final int TRIES = 6;

    private record Step(BlockPos at, BlockPos against, boolean obsidian) {}

    private final Minecraft mc = Minecraft.getInstance();
    private final List<Step> steps = new ArrayList<>();
    private final BlockPos inside; // the lowest of the six inner cells, where the fire goes
    private final Direction.Axis axis;
    private int next;
    private int tries;
    private int wait;
    private int lightTicks;

    private PortalBuild(BlockPos inside, Direction.Axis axis, Direction side, boolean obsidianCorners) {
        this.inside = inside;
        this.axis = axis;
        BlockPos floor = inside.below(); // u 0, v 0 of the frame
        BlockPos left = floor.relative(side, -1), right = floor.relative(side, 2);
        steps.add(new Step(floor, floor.below(), true));
        steps.add(new Step(floor.relative(side), floor.relative(side).below(), true));
        steps.add(new Step(left, left.below(), obsidianCorners));
        steps.add(new Step(right, right.below(), obsidianCorners));
        for (int v = 1; v <= 3; v++) {
            steps.add(new Step(left.above(v), left.above(v - 1), true));
            steps.add(new Step(right.above(v), right.above(v - 1), true));
        }
        steps.add(new Step(left.above(4), left.above(3), obsidianCorners));
        steps.add(new Step(right.above(4), right.above(3), obsidianCorners));
        steps.add(new Step(floor.above(4), left.above(4), true));
        steps.add(new Step(floor.relative(side).above(4), right.above(4), true));
    }

    private static boolean filler(ItemStack s) {
        return s.getItem() instanceof BlockItem b && !s.is(Items.OBSIDIAN) && b.getBlock().defaultBlockState().isSolid()
                && !(b.getBlock() instanceof net.minecraft.world.level.block.FallingBlock) && !(b.getBlock() instanceof net.minecraft.world.level.block.EntityBlock);
    }

    private static boolean igniter(ItemStack s) {
        return s.is(Items.FLINT_AND_STEEL) || s.is(Items.FIRE_CHARGE);
    }

    private static JsonObject need(String item, int count) {
        JsonObject o = new JsonObject();
        o.addProperty("item", item);
        o.addProperty("count", count);
        return o;
    }

    static boolean canBuild(LocalPlayer p) {
        int obsidian = Menus.count(p, s -> s.is(Items.OBSIDIAN));
        return obsidian >= OBSIDIAN && (obsidian >= OBSIDIAN + 4 || Menus.count(p, PortalBuild::filler) >= 4) && Menus.count(p, PortalBuild::igniter) > 0;
    }

    static PortalBuild of(JsonObject args) {
        LocalPlayer p = Minecraft.getInstance().player;
        if (!BaritoneAdapter.Args.flag(args, "confirmed")) {
            throw new BridgeException("NEEDS_CONFIRMATION", "ask_player", "a portal changes the place for good: ask the player, then send confirmed: true");
        }
        if (p.level().dimension() == Level.END) {
            throw BridgeException.badArgs("a nether portal does not light in the End");
        }
        if (!canBuild(p)) {
            int obsidian = Menus.count(p, s -> s.is(Items.OBSIDIAN));
            com.google.gson.JsonArray need = new com.google.gson.JsonArray();
            if (obsidian < OBSIDIAN) {
                need.add(need("obsidian", OBSIDIAN - obsidian));
            }
            if (obsidian < OBSIDIAN + 4 && Menus.count(p, PortalBuild::filler) < 4) {
                need.add(need("cobblestone", 4 - Menus.count(p, PortalBuild::filler))); // or any other plain block, for the corners
            }
            if (Menus.count(p, PortalBuild::igniter) == 0) {
                need.add(need("flint_and_steel", 1));
            }
            JsonObject evidence = new JsonObject();
            evidence.add("need", need);
            throw new BridgeException("MISSING_MATERIAL", "prereq", "needs 10 obsidian, 4 more obsidian or other blocks for the corners, and flint and steel", evidence);
        }
        boolean corners = Menus.count(p, s -> s.is(Items.OBSIDIAN)) >= OBSIDIAN + 4;
        BlockPos feet = Terrain.feet(p);
        Direction ahead = p.getDirection();
        for (Direction d : List.of(ahead, ahead.getClockWise(), ahead.getCounterClockWise(), ahead.getOpposite())) {
            Direction side = d.getClockWise();
            BlockPos floor = feet.relative(d, 2).relative(side, 0); // u 0 sits two steps ahead
            if (fits(p.level(), floor, side)) {
                return new PortalBuild(floor.above(), side.getAxis(), side, corners);
            }
        }
        throw new BridgeException("NO_ROOM", "ask_player", "no flat open place 4 wide and 5 high two steps from her");
    }

    /** Ground under all four columns, and every cell of the frame and inside it free. */
    private static boolean fits(Level level, BlockPos floor, Direction side) {
        for (int u = -1; u <= 2; u++) {
            BlockPos base = floor.relative(side, u);
            if (!level.getBlockState(base.below()).isFaceSturdy(level, base.below(), Direction.UP)) {
                return false;
            }
            for (int v = 0; v <= 4; v++) {
                BlockState s = level.getBlockState(base.above(v));
                if (!s.canBeReplaced() || !s.getFluidState().isEmpty()) {
                    return false;
                }
            }
        }
        return true;
    }

    @Override
    void start() {
        wait = 0;
    }

    @Override
    JsonObject tick() {
        LocalPlayer p = mc.player;
        Level level = p.level();
        if (level.getBlockState(inside).is(Blocks.NETHER_PORTAL)) {
            JsonObject o = new JsonObject();
            o.add("pos", SnapshotCollector.pos(inside));
            o.addProperty("axis", axis.getName());
            return o;
        }
        if (wait-- > 0) {
            return null;
        }
        wait = 2;
        if (p.containerMenu != p.inventoryMenu) {
            p.closeContainer();
        }
        while (next < steps.size() && !level.getBlockState(steps.get(next).at()).canBeReplaced()) {
            next++;
            tries = 0;
        }
        if (next < steps.size()) {
            Step s = steps.get(next);
            if (++tries > TRIES) {
                throw new BridgeException("BLOCKED", "ask_player", "a frame block would not go in at " + s.at().toShortString());
            }
            if (!level.getEntities((Entity) null, new AABB(s.at()), e -> !(e instanceof ItemEntity) && e.isAlive()).isEmpty()) {
                return null; // somebody stands there
            }
            if (!Menus.hold(p, s.obsidian() ? i -> i.is(Items.OBSIDIAN) : PortalBuild::filler)) {
                throw new BridgeException("MISSING_MATERIAL", "prereq", "ran out of blocks for the frame");
            }
            use(p, s.against(), Direction.getNearest(s.at().getX() - s.against().getX(), s.at().getY() - s.against().getY(), s.at().getZ() - s.against().getZ()));
            return null;
        }
        if (++lightTicks > 10 * TRIES) {
            throw new BridgeException("BLOCKED", "ask_player", "the frame is up, but it does not light");
        }
        if (!Menus.hold(p, PortalBuild::igniter)) {
            throw new BridgeException("MISSING_MATERIAL", "prereq", "no flint and steel left");
        }
        use(p, inside.below(), Direction.UP);
        wait = 10;
        return null;
    }

    private void use(LocalPlayer p, BlockPos against, Direction face) {
        Vec3 at = Vec3.atCenterOf(against).add(face.getStepX() * 0.5, face.getStepY() * 0.5, face.getStepZ() * 0.5);
        Body.lookAt(p, at);
        if (mc.gameMode.useItemOn(p, InteractionHand.MAIN_HAND, new BlockHitResult(at, face, against, false)).consumesAction()) {
            p.swing(InteractionHand.MAIN_HAND);
        }
    }

    @Override
    boolean isMovement() {
        return false;
    }

    @Override
    int defaultTimeoutSec() {
        return 60;
    }
}
