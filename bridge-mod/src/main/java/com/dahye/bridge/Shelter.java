package com.dahye.bridge;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.monster.Creeper;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.Vec3;

/**
 * The player's idea: low on health with mobs after her, she walls herself in with blocks she carries (four sides, two high,
 * and a roof), eats and heals inside, then takes back exactly the blocks she put and comes out. Only common blocks that
 * break fast are used. Not near a creeper she can still get away from, not in water, not without enough blocks.
 */
final class Shelter {
    private static final List<Item> BLOCKS = List.of(Items.DIRT, Items.COARSE_DIRT, Items.COBBLESTONE, Items.COBBLED_DEEPSLATE, Items.NETHERRACK,
            Items.STONE, Items.ANDESITE, Items.DIORITE, Items.GRANITE, Items.TUFF, Items.DEEPSLATE, Items.BLACKSTONE, Items.END_STONE);
    private static final Set<Block> PLACEABLE = Set.copyOf(BLOCKS.stream().map(i -> ((BlockItem) i).getBlock()).toList());
    private static final int MAX_TICKS = 20 * 120;
    private static final int NO_HEAL_TICKS = 20 * 25;
    private static final int TRIES = 8;
    private static final int PER_TICK = 4;

    enum Phase { BUILD, INSIDE, LEAVE }

    private final Minecraft mc = Minecraft.getInstance();
    private Phase phase;
    private BlockPos feet;
    /** Cell to fill, and the block to click with the face pointing at the cell. */
    private final Map<BlockPos, BlockPos> plan = new LinkedHashMap<>();
    private final Map<BlockPos, Block> placed = new LinkedHashMap<>();
    private final Map<BlockPos, Block> leftovers = new LinkedHashMap<>();
    private final Map<BlockPos, Integer> tries = new java.util.HashMap<>();
    private final Map<BlockPos, Block> broken = new java.util.HashMap<>();
    private final Map<BlockPos, Integer> returned = new java.util.HashMap<>();
    /** When each block in broken was seen gone: a break the server turns down can show up again after she is done. */
    private final Map<BlockPos, Integer> brokenAt = new java.util.HashMap<>();
    private static final int WATCH_TICKS = 20 * 10;
    private int ticks;
    private int sinceHeal;
    private float leaveHp;
    private int outFor; // ticks since she healed, while they wait outside
    private static final int CAMPED_TICKS = 20 * 45;
    private float bestHp;
    private BlockPos digging;
    private int notBefore; // game tick before which it does not start again

    private void wait(int ticks) {
        notBefore = mc.player == null ? 0 : mc.player.tickCount + ticks;
    }
    private int leftTicks;
    private String detail = "";

    boolean active() {
        return phase != null;
    }

    boolean enclosed() {
        return phase == Phase.INSIDE;
    }

    String detail() {
        return detail;
    }

    /** Whether it is worth it, and possible, right here. */
    boolean worth(LocalPlayer p, List<LivingEntity> threats) {
        if (phase != null || p.tickCount < notBefore || !p.onGround() || p.isInWater() || p.isInLava() || p.isPassenger() || threats.isEmpty()) {
            return false;
        }
        boolean close = threats.stream().anyMatch(t -> p.distanceTo(t) <= (Combat.archer(t) ? 16 : 10));
        if (!close) {
            return false; // running is enough
        }
        for (LivingEntity t : threats) {
            if (t instanceof Creeper c && (p.distanceTo(c) < 4 || c.getSwellDir() > 0)) {
                return false; // no time to build: it blows the walls up and her with them
            }
            if (!Combat.archer(t) && p.distanceTo(t) < 3.5) {
                return false; // it would knock her out of the gap: first a few steps of a lead
            }
        }
        Map<BlockPos, BlockPos> cells = cells(p.level(), Terrain.feet(p));
        return cells != null && blocks(p) >= cells.size();
    }

    void start(LocalPlayer p) {
        feet = Terrain.feet(p);
        plan.clear();
        plan.putAll(cells(p.level(), feet));
        placed.clear();
        tries.clear();
        phase = Phase.BUILD;
        ticks = 0;
        sinceHeal = 0;
        bestHp = p.getHealth();
        digging = null;
        outFor = 0;
        broken.clear();
        brokenAt.clear();
        returned.clear();
    }

    private void gone(BlockPos q, Block was) {
        broken.put(q, was);
        brokenAt.put(q, mc.player.tickCount);
    }

    /**
     * @param wantOut true once she has healed enough
     * @return false when it gave up, or is done; the caller then fights or runs as usual
     */
    boolean tick(LocalPlayer p, Body body, boolean healed, List<LivingEntity> near) {
        // Healed is not enough: a creeper or a crowd waiting at the wall would kill her as it opens
        if (feet != null && Terrain.feet(p).distSqr(feet) > 64) {
            forget(); // teleported, or respawned somewhere: nothing here to take down
            return false;
        }
        // A creeper further off is met with the usual tactic once she is out, at full health
        boolean creeper = near.stream().anyMatch(e -> e instanceof Creeper && p.distanceTo(e) < 4);
        // a zombie a few steps from the wall is back at it the moment she opens up: count all that are close enough to come
        long waiting = near.stream().filter(e -> !(e instanceof Creeper) && p.distanceTo(e) < (Combat.archer(e) ? 20 : 14)).count();
        if (healed) {
            outFor++;
        }
        // with them waiting outside she comes out at full health only, unless it has stopped coming back
        boolean full = p.getHealth() >= p.getMaxHealth() - 1 || sinceHeal > 20 * 8;
        boolean wantOut = healed && !creeper && (waiting == 0 || waiting == 1 && full || outFor > CAMPED_TICKS && full);
        if (phase == Phase.LEAVE && creeper && !placed.isEmpty()) {
            phase = Phase.INSIDE; // put back what is already down
            detail = "a creeper came: closing up again";
        }
        ticks++;
        body.hold(false, false, false);
        if (!Terrain.feet(p).equals(feet) && phase != Phase.LEAVE) {
            // knocked out before it was closed: standing there to dig with them around would kill her, so she runs
            detail = "knocked out of the shelter";
            noteMine(p.level());
            leftovers.putAll(placed);
            placed.clear();
            cancel();
            return false;
        }
        if (p.getHealth() > bestHp + 0.5f) {
            bestHp = p.getHealth();
            sinceHeal = 0;
        } else {
            sinceHeal++;
        }
        if (phase != Phase.LEAVE && (wantOut || !creeper && (ticks > MAX_TICKS || phase == Phase.INSIDE && sinceHeal > NO_HEAL_TICKS && !healed))) {
            phase = Phase.LEAVE;
            leaveHp = p.getHealth();
        }
        if (phase == Phase.LEAVE && (p.getHealth() < leaveHp - 2 || !Terrain.feet(p).equals(feet))) {
            // hit through the gap: fight it out at full health, and fetch the rest of the blocks afterwards
            detail = "fighting out of the shelter";
            noteMine(p.level());
            leftovers.putAll(placed);
            placed.clear();
            cancel();
            return false;
        }
        return switch (phase) {
            case BUILD, INSIDE -> build(p);
            case LEAVE -> leave(p);
        };
    }

    void cancel() {
        phase = null;
        digging = null;
        wait(30); // a second and a half: the mob in the way may be knocked back by then
    }

    /** The cells were empty or soft when she began, so a building block in one of them now is hers, whatever the client said. */
    private void noteMine(Level level) {
        for (BlockPos q : plan.keySet()) {
            BlockState s = level.getBlockState(q);
            if (PLACEABLE.contains(s.getBlock())) {
                placed.put(q, s.getBlock());
            }
        }
    }

    /** Fills the missing cells, a few in each tick, so it is closed before they knock her out; a blown-up wall is put back too. */
    private boolean build(LocalPlayer p) {
        noteMine(p.level());
        for (int i = 0; i < PER_TICK; i++) {
            BlockPos next = null;
            for (Map.Entry<BlockPos, BlockPos> e : plan.entrySet()) {
                if (!solid(p.level(), e.getKey()) && solid(p.level(), e.getValue())) {
                    next = e.getKey();
                    break;
                }
            }
            if (next == null) {
                if (plan.keySet().stream().allMatch(q -> solid(p.level(), q))) {
                    phase = Phase.INSIDE;
                    detail = "walled in, healing";
                    return true;
                }
                return giveUp("nothing to put a block against");
            }
            phase = Phase.BUILD;
            detail = "walling in";
            if (!place(p, next)) {
                return phase != null;
            }
        }
        return true;
    }

    /** @return false when no more should be tried in this tick */
    private boolean place(LocalPlayer p, BlockPos next) {
        Level level = p.level();
        BlockPos against = plan.get(next);
        if (tries.merge(next, 1, Integer::sum) > TRIES) {
            giveUp("a block would not go in");
            return false;
        }
        List<Entity> inTheWay = level.getEntities(p, new AABB(next), e -> !(e instanceof ItemEntity) && e.isAlive());
        if (!inTheWay.isEmpty()) {
            if (inTheWay.getFirst() instanceof LivingEntity l) {
                Combat.hit(p, l); // knock it back out of the gap
            }
            return false;
        }
        if (p.containerMenu != p.inventoryMenu) {
            p.closeContainer();
        }
        if (!Menus.hold(p, s -> BLOCKS.contains(s.getItem()))) {
            giveUp("out of blocks");
            return false;
        }
        Direction face = Direction.getNearest(next.getX() - against.getX(), next.getY() - against.getY(), next.getZ() - against.getZ());
        Vec3 at = Vec3.atCenterOf(against).add(face.getStepX() * 0.5, face.getStepY() * 0.5, face.getStepZ() * 0.5);
        Block block = ((BlockItem) p.getMainHandItem().getItem()).getBlock();
        if (mc.gameMode.useItemOn(p, InteractionHand.MAIN_HAND, new BlockHitResult(at, face, against, false)).consumesAction()) {
            p.swing(InteractionHand.MAIN_HAND);
            placed.put(next, block);
            return solid(level, next); // the client shows it at once; if not, the next tick looks again
        }
        return false;
    }

    /** The nearest block left behind, or null; she gives up on those more than 32 blocks away. */
    BlockPos leftover(LocalPlayer p) {
        if (phase != Phase.LEAVE) {
            // a block she broke that the server put back after she came out, or after she was knocked away, is still hers
            int now = p.tickCount;
            broken.entrySet().removeIf(e -> {
                if (p.level().getBlockState(e.getKey()).is(e.getValue())) {
                    if (returned.merge(e.getKey(), 1, Integer::sum) <= 3) {
                        leftovers.put(e.getKey(), e.getValue());
                    }
                    return true;
                }
                return now - brokenAt.getOrDefault(e.getKey(), now) > WATCH_TICKS;
            });
        }
        leftovers.entrySet().removeIf(e -> !p.level().getBlockState(e.getKey()).is(e.getValue()) || e.getKey().distToCenterSqr(p.position()) > 32 * 32);
        return leftovers.keySet().stream().min(java.util.Comparator.comparingDouble(q -> q.distToCenterSqr(p.position()))).orElse(null);
    }

    boolean tidy(LocalPlayer p) {
        BlockPos near = leftover(p);
        if (near == null || phase != null || near.distToCenterSqr(p.getEyePosition()) > 20) {
            return false;
        }
        placed.clear();
        placed.putAll(leftovers);
        leftovers.clear();
        phase = Phase.LEAVE;
        feet = Terrain.feet(p);
        leaveHp = p.getHealth();
        detail = "taking the shelter down";
        return true;
    }

    /** One she cannot get to. */
    void drop(BlockPos q) {
        leftovers.remove(q);
    }

    /** After a death: the blocks stay, she is somewhere else. */
    void forget() {
        cancel();
        leftovers.clear();
        placed.clear();
        notBefore = 0;
    }

    /** Breaks exactly the blocks she put that are still there, roof first, and picks them up on the way. */
    private boolean leave(LocalPlayer p) {
        Level level = p.level();
        detail = "taking the shelter down";
        if (digging != null && !(level.getBlockState(digging).is(placed.get(digging)))) {
            Block was = placed.remove(digging);
            if (was != null) {
                gone(digging, was);
            }
            digging = null;
        }
        if (digging == null) {
            placed.entrySet().removeIf(e -> {
                boolean gone = !level.getBlockState(e.getKey()).is(e.getValue());
                if (gone) {
                    gone(e.getKey(), e.getValue());
                }
                return gone;
            });
            // a break the server turned down puts the block back a moment after the client showed it gone
            broken.entrySet().removeIf(e -> {
                if (level.getBlockState(e.getKey()).is(e.getValue()) && returned.merge(e.getKey(), 1, Integer::sum) <= 3) {
                    placed.put(e.getKey(), e.getValue());
                    return true;
                }
                return false;
            });
            List<BlockPos> left = new ArrayList<>(placed.keySet());
            left.removeIf(q -> q.distToCenterSqr(p.getEyePosition()) > 20);
            if (left.isEmpty()) {
                leftovers.putAll(placed); // out of reach from here: fetched when it is calm
                // a moment for the last drops
                if (++leftTicks > 10 || leftTicks >= 6 && level.getEntitiesOfClass(ItemEntity.class, p.getBoundingBox().inflate(2), ItemEntity::isAlive).isEmpty()) {
                    phase = null;
                    leftTicks = 0;
                    wait(60);
                    return false;
                }
                return true;
            }
            left.sort(java.util.Comparator.comparingInt((BlockPos q) -> -q.getY()));
            leftTicks = 0;
            digging = left.getFirst();
            holdBestTool(p, level.getBlockState(digging));
        }
        Direction face = Direction.getNearest(p.getEyePosition().subtract(Vec3.atCenterOf(digging)));
        Body.lookAt(p, Vec3.atCenterOf(digging));
        mc.gameMode.continueDestroyBlock(digging, face);
        p.swing(InteractionHand.MAIN_HAND);
        return true;
    }

    private boolean giveUp(String why) {
        detail = why;
        if (placed.isEmpty()) {
            cancel();
            return false;
        }
        phase = Phase.LEAVE; // take back what is already there
        return true;
    }

    private static void holdBestTool(LocalPlayer p, BlockState s) {
        ItemStack best = p.getInventory().items.stream().max(java.util.Comparator.comparingDouble(i -> i.getDestroySpeed(s))).orElse(ItemStack.EMPTY);
        if (best.getDestroySpeed(s) > p.getMainHandItem().getDestroySpeed(s)) {
            Menus.hold(p, i -> ItemStack.isSameItemSameComponents(i, best));
        }
    }

    private static int blocks(LocalPlayer p) {
        return Menus.count(p, s -> BLOCKS.contains(s.getItem()));
    }

    /**
     * The cells to fill around her, in an order where each has something to be put against.
     * @return null when the place does not allow it (a hole beside her, no room for her head, a door next to her)
     */
    private static Map<BlockPos, BlockPos> cells(Level level, BlockPos feet) {
        if (solid(level, feet.above()) || !level.getBlockState(feet.below()).isFaceSturdy(level, feet.below(), Direction.UP)) {
            return null;
        }
        Map<BlockPos, BlockPos> out = new LinkedHashMap<>();
        Direction roofSide = null;
        for (Direction d : Direction.Plane.HORIZONTAL) {
            BlockPos low = feet.relative(d);
            BlockPos high = low.above();
            if (!solid(level, low)) {
                if (!free(level, low) || !level.getBlockState(low.below()).isFaceSturdy(level, low.below(), Direction.UP)) {
                    return null;
                }
                out.put(low.immutable(), low.below().immutable());
            }
            if (!solid(level, high)) {
                if (!free(level, high)) {
                    return null;
                }
                out.put(high.immutable(), low.immutable());
            }
            if (roofSide == null || solid(level, high.above())) {
                roofSide = d;
            }
        }
        BlockPos roof = feet.above(2);
        if (!solid(level, roof)) {
            if (!free(level, roof)) {
                return null;
            }
            BlockPos corner = feet.relative(roofSide).above(2);
            if (!solid(level, corner)) {
                if (!free(level, corner)) {
                    return null;
                }
                out.put(corner.immutable(), corner.below().immutable());
            }
            out.put(roof.immutable(), corner.immutable());
        }
        return out;
    }

    /** A full block that mobs cannot walk or shoot through. */
    private static boolean solid(Level level, BlockPos q) {
        BlockState s = level.getBlockState(q);
        return s.isCollisionShapeFullBlock(level, q) && !s.getFluidState().isSource() && !(s.getBlock() instanceof net.minecraft.world.level.block.LeavesBlock);
    }

    /** Air, grass, flowers, snow: a block can go in, and nothing with a use is lost. */
    private static boolean free(Level level, BlockPos q) {
        BlockState s = level.getBlockState(q);
        return (s.canBeReplaced() && s.getFluidState().isEmpty()) && !PLACEABLE.contains(s.getBlock());
    }
}
