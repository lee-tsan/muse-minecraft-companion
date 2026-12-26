package com.dahye.bridge;

import baritone.api.pathing.goals.GoalNear;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.tags.ItemTags;
import net.minecraft.util.Mth;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.vehicle.Boat;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.levelgen.Heightmap;
import net.minecraft.world.phys.Vec3;

/**
 * Crosses a lake or the sea by boat, where Baritone would swim slowly or go a long way round: walks to the shore, puts
 * the boat on the water, rows to the shore nearest the goal, gets out and takes the boat back. Then the walk goes on.
 */
final class BoatTrip {
    /** Below this much water on the straight way it is not worth the boat. */
    static final int MIN_WATER = 12;
    private static final int RADIUS = 160;
    private static final int MAX_NODES = 60000;

    enum Phase { WALK, LAUNCH, BOARD, ROW, STOP, OUT, PICK_UP, DONE }

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final Body body;
    private final BlockPos shore;   // where she stands to put the boat in
    private final BlockPos launch;  // the water next to it
    private final List<BlockPos> route;
    private final BlockPos landing; // the land she gets out on
    private final boolean ownBoat;
    private Phase phase = Phase.WALK;
    private int ticks;
    private int phaseTicks;
    private int next;
    private int stillTicks;
    private Boat boat;
    private int walkTries;
    private net.minecraft.world.entity.Entity chase; // a player rowing about, followed on the water

    private BoatTrip(BaritoneAdapter baritone, Body body, BlockPos shore, BlockPos launch, List<BlockPos> route, BlockPos landing, boolean ownBoat) {
        this.baritone = baritone;
        this.body = body;
        this.shore = shore;
        this.launch = launch;
        this.route = route;
        this.landing = landing;
        this.ownBoat = ownBoat;
    }

    static boolean hasBoat(LocalPlayer p) {
        return Menus.count(p, s -> s.is(ItemTags.BOATS) || s.is(ItemTags.CHEST_BOATS)) > 0;
    }

    /** The surface of water a boat floats on: water with air or nothing solid above it. */
    static boolean surface(Level level, BlockPos q) {
        return Terrain.isWater(level, q) && !Terrain.isLiquid(level, q.above()) && Terrain.open(level, q.above());
    }

    /** Water columns on the straight way there, counted on the surface. */
    static int waterOnTheWay(Level level, Vec3 from, BlockPos to) {
        Vec3 d = Vec3.atBottomCenterOf(to).subtract(from).multiply(1, 0, 1);
        double len = d.length();
        int n = 0;
        for (double t = 0; t < len; t += 1) {
            Vec3 at = from.add(d.scale(t / len));
            int x = Mth.floor(at.x), z = Mth.floor(at.z);
            if (!level.hasChunkAt(new BlockPos(x, 0, z))) {
                break;
            }
            int y = level.getHeight(Heightmap.Types.MOTION_BLOCKING, x, z) - 1;
            if (Terrain.isWater(level, new BlockPos(x, y, z))) {
                n++;
            }
        }
        return n;
    }

    /**
     * A boat trip that brings her nearer to the target than she is, or null when there is no lake in the way, no boat,
     * or no way over the water that helps.
     */
    static BoatTrip plan(BaritoneAdapter baritone, Body body, LocalPlayer p, BlockPos target) {
        Level level = p.level();
        if (p.isPassenger() || waterOnTheWay(level, p.position(), target) < MIN_WATER) {
            return null;
        }
        boolean own = hasBoat(p);
        // The first water on the straight way is where she goes in
        Vec3 from = p.position();
        Vec3 d = Vec3.atBottomCenterOf(target).subtract(from).multiply(1, 0, 1);
        double len = d.length();
        BlockPos start = null;
        for (double t = 0; t < len && start == null; t += 1) {
            Vec3 at = from.add(d.scale(t / len));
            int x = Mth.floor(at.x), z = Mth.floor(at.z);
            BlockPos q = new BlockPos(x, level.getHeight(Heightmap.Types.MOTION_BLOCKING, x, z) - 1, z);
            if (surface(level, q)) {
                start = q;
            }
        }
        if (start == null) {
            return null;
        }
        BlockPos shore = shoreNextTo(level, start, from);
        if (shore == null || !own && freeBoat(level, Vec3.atCenterOf(start), 8) == null) {
            return null;
        }
        // Over the water, to the shore nearest the target
        Map<BlockPos, BlockPos> parent = new HashMap<>();
        ArrayDeque<BlockPos> open = new ArrayDeque<>();
        parent.put(start, start);
        open.add(start);
        BlockPos best = null, bestLand = null;
        double bestDist = Math.sqrt(Terrain.feet(p).distSqr(target)) - 8;
        while (!open.isEmpty() && parent.size() < MAX_NODES) {
            BlockPos q = open.poll();
            for (Direction dir : Direction.Plane.HORIZONTAL) {
                BlockPos n = q.relative(dir);
                if (parent.containsKey(n) || n.distManhattan(start) > RADIUS * 2) {
                    continue;
                }
                if (surface(level, n)) {
                    parent.put(n, q);
                    open.add(n);
                } else {
                    BlockPos land = landAt(level, n);
                    if (land != null) {
                        double dist = Math.sqrt(land.distSqr(target));
                        if (dist < bestDist) {
                            bestDist = dist;
                            best = q;
                            bestLand = land;
                        }
                    }
                }
            }
        }
        if (best == null) {
            return null;
        }
        List<BlockPos> route = new ArrayList<>();
        for (BlockPos q = best; !q.equals(start); q = parent.get(q)) {
            route.add(q);
        }
        route.add(start);
        Collections.reverse(route);
        return new BoatTrip(baritone, body, shore, start, route, bestLand, own);
    }

    /**
     * Puts her own (or a free) boat on the water and rows after a player in a boat, keeping a few blocks off, until
     * the player goes ashore; then she lands near them. Null when there is no boat or no water between them.
     */
    static BoatTrip chase(BaritoneAdapter baritone, Body body, LocalPlayer p, net.minecraft.world.entity.Entity master) {
        Level level = p.level();
        Vec3 from = p.position();
        Vec3 d = master.position().subtract(from).multiply(1, 0, 1);
        double len = d.length();
        for (double t = 0; t < len; t += 1) {
            Vec3 at = from.add(d.scale(t / len));
            int x = Mth.floor(at.x), z = Mth.floor(at.z);
            BlockPos q = new BlockPos(x, level.getHeight(Heightmap.Types.MOTION_BLOCKING, x, z) - 1, z);
            if (surface(level, q)) {
                BlockPos shore = shoreNextTo(level, q, from);
                if (shore == null || !hasBoat(p) && freeBoat(level, Vec3.atCenterOf(q), 8) == null) {
                    return null;
                }
                BoatTrip trip = new BoatTrip(baritone, body, shore, q, List.of(q), null, hasBoat(p));
                trip.chase = master;
                return trip;
            }
        }
        return null;
    }

    /** Dry ground to stand on beside that water, the side nearest to where she comes from. */
    private static BlockPos shoreNextTo(Level level, BlockPos water, Vec3 from) {
        BlockPos best = null;
        for (BlockPos q : BlockPos.betweenClosed(water.offset(-2, 0, -2), water.offset(2, 2, 2))) {
            // right at the bank first, then the side she comes from
            if (Terrain.standable(level, q) && !Terrain.isLiquid(level, q) && (best == null || bank(q, water, from) < bank(best, water, from))) {
                best = q.immutable();
            }
        }
        return best;
    }

    private static double bank(BlockPos q, BlockPos water, Vec3 from) {
        return q.distSqr(water) * 100 + Vec3.atBottomCenterOf(q).distanceToSqr(from);
    }

    /** Ground to step out on at a shore cell beside the water, or null. */
    private static BlockPos landAt(Level level, BlockPos n) {
        for (int dy = 0; dy <= 2; dy++) {
            BlockPos q = n.above(dy);
            if (Terrain.standable(level, q) && !Terrain.isLiquid(level, q)) {
                return q;
            }
        }
        return null;
    }

    /** The nearest water within reach with water on all sides. */
    private BlockPos openWater(Level level, LocalPlayer p) {
        BlockPos best = null;
        Vec3 eye = p.getEyePosition();
        for (BlockPos q : BlockPos.betweenClosed(launch.offset(-3, 0, -3), launch.offset(3, 0, 3))) {
            Vec3 c = new Vec3(q.getX() + 0.5, q.getY() + 0.85, q.getZ() + 0.5);
            if (c.distanceTo(eye) > 4.4 || !surface(level, q)) {
                continue;
            }
            boolean all = true;
            for (BlockPos r : BlockPos.betweenClosed(q.offset(-1, 0, -1), q.offset(1, 0, 1))) {
                all &= surface(level, r);
            }
            if (all && (best == null || c.distanceTo(eye) < Vec3.atCenterOf(best).distanceTo(eye))) {
                best = q.immutable();
            }
        }
        return best;
    }

    private static Boat freeBoat(Level level, Vec3 at, double r) {
        return level.getEntitiesOfClass(Boat.class, new net.minecraft.world.phys.AABB(at, at).inflate(r), b -> b.isAlive() && b.getPassengers().isEmpty())
                .stream().min(java.util.Comparator.comparingDouble(b -> b.distanceToSqr(at))).orElse(null);
    }

    BlockPos landing() {
        return landing;
    }

    Phase phase() {
        return phase;
    }

    private void go(Phase p) {
        phase = p;
        phaseTicks = 0;
    }

    void start() {
        if (phase == Phase.WALK) {
            baritone.walkTo(new GoalNear(shore, 0));
        }
    }

    /** @return true when she is on the far shore with the boat back in her bag, or the trip is over anyway */
    boolean tick() {
        LocalPlayer p = mc.player;
        Level level = p.level();
        ticks++;
        phaseTicks++;
        if (ticks > 20 * 300) {
            throw new BridgeException("NAV_PATH_TIMEOUT", "retry", "the boat trip took too long");
        }
        switch (phase) {
            case WALK -> {
                if (Terrain.feet(p).equals(shore) && p.onGround()) {
                    baritone.stop();
                    go(Phase.LAUNCH);
                } else if (!baritone.isBusy() && phaseTicks > 10) {
                    if (++walkTries > 2) {
                        throw new BridgeException("NAV_NO_PATH", "ask_player", "cannot get to the shore to put the boat in");
                    }
                    start();
                    phaseTicks = 0;
                }
            }
            case LAUNCH -> {
                boat = freeBoat(level, Vec3.atCenterOf(launch), 6);
                if (boat != null) {
                    go(Phase.BOARD);
                } else if (phaseTicks % 10 == 1) {
                    if (phaseTicks > 60 || !Menus.hold(p, s -> s.is(ItemTags.BOATS) || s.is(ItemTags.CHEST_BOATS))) {
                        throw new BridgeException("BLOCKED", "ask_player", "the boat would not go onto the water");
                    }
                    // a boat is wider than a block: right at the bank it would stick in the ground and not be put down
                    BlockPos open = openWater(level, p);
                    if (open == null) {
                        if (phaseTicks > 40) {
                            throw new BridgeException("BLOCKED", "ask_player", "no open water near the shore for the boat");
                        }
                        baritone.walkTo(new GoalNear(launch, 1)); // closer to the edge
                        return false;
                    }
                    Vec3 aim = new Vec3(open.getX() + 0.5, open.getY() + 0.85, open.getZ() + 0.5);
                    Body.lookAt(p, aim);
                    mc.gameMode.useItem(p, InteractionHand.MAIN_HAND);
                }
                body.hold(false, false, false);
            }
            case BOARD -> {
                if (p.getVehicle() instanceof Boat b) {
                    boat = b;
                    next = 0;
                    go(Phase.ROW);
                } else if (boat == null || !boat.isAlive() || phaseTicks > 100) {
                    go(Phase.LAUNCH);
                } else if (phaseTicks % 8 == 1) {
                    if (p.distanceTo(boat) > 3) {
                        baritone.walkTo(new GoalNear(boat.blockPosition(), 1));
                    } else {
                        Body.lookAt(p, boat.position().add(0, 0.3, 0));
                        mc.gameMode.interact(p, boat, InteractionHand.MAIN_HAND);
                    }
                }
            }
            case ROW -> row(p);
            case STOP -> {
                body.hold(false, false, false);
                if (boat.getDeltaMovement().horizontalDistance() < 0.05 || phaseTicks > 30) {
                    go(Phase.OUT);
                }
            }
            case OUT -> {
                if (!p.isPassenger()) {
                    go(Phase.PICK_UP);
                } else {
                    body.sneak(true);
                    if (phaseTicks > 60) {
                        throw new BridgeException("NAV_STUCK", "retry", "could not get out of the boat");
                    }
                }
            }
            case PICK_UP -> {
                if (boat != null && boat.isAlive()) {
                    if (phaseTicks % 5 == 0) {
                        if (p.distanceTo(boat) > 3) {
                            baritone.walkTo(new GoalNear(boat.blockPosition(), 1));
                        } else {
                            Body.lookAt(p, boat.position().add(0, 0.3, 0));
                            mc.gameMode.attack(p, boat);
                            p.swing(InteractionHand.MAIN_HAND);
                        }
                    }
                    if (phaseTicks > 200) {
                        go(Phase.DONE); // left behind: better than staying
                    }
                } else {
                    ItemEntity drop = level.getEntitiesOfClass(ItemEntity.class, p.getBoundingBox().inflate(6), i -> i.isAlive() && (i.getItem().is(ItemTags.BOATS)
                            || i.getItem().is(ItemTags.CHEST_BOATS))).stream().findFirst().orElse(null);
                    if (drop == null || phaseTicks > 200) {
                        go(Phase.DONE);
                    } else if (phaseTicks % 20 == 0) {
                        baritone.walkTo(new GoalNear(drop.blockPosition(), 0));
                    }
                }
            }
            case DONE -> {
                return true;
            }
        }
        return phase == Phase.DONE;
    }

    private void row(LocalPlayer p) {
        if (!(p.getVehicle() instanceof Boat b)) {
            go(Phase.OUT); // knocked out of it
            return;
        }
        Level level = p.level();
        if (chase != null) {
            rowAfter(p, b);
            return;
        }
        Vec3 at = b.position();
        while (next < route.size() - 1 && Vec3.atBottomCenterOf(route.get(next)).subtract(at).horizontalDistance() < 2.0) {
            next++;
        }
        // aim at the furthest place still in a straight line over open water
        for (int i = Math.min(route.size() - 1, next + 16); i > next; i--) {
            if (clear(level, at, route.get(i))) {
                next = i;
                break;
            }
        }
        BlockPos aim = route.get(next);
        Vec3 d = Vec3.atBottomCenterOf(aim).subtract(at);
        double dist = d.horizontalDistance();
        if (next == route.size() - 1 && dist < 1.6) {
            go(Phase.STOP);
            return;
        }
        boolean slow = next == route.size() - 1 && dist < 6;
        steer(b, d, !slow || b.getDeltaMovement().horizontalDistance() < 0.15);
    }

    private void rowAfter(LocalPlayer p, Boat b) {
        Vec3 d = chase.position().subtract(b.position());
        double dist = d.horizontalDistance();
        if (!chase.isAlive() || chase.level() != p.level()) {
            go(Phase.STOP);
            return;
        }
        if (chase.getVehicle() instanceof Boat) {
            // keep a few blocks off: bumping their boat pushes it about
            steer(b, d, dist > 5);
            return;
        }
        // ashore: row to them, and get out at the bank
        steer(b, d, true);
        if (dist < 2.5 || dist < 16 && landBeside(p.level(), b) || stillTicks > 15) {
            go(Phase.STOP);
        }
    }

    private static boolean landBeside(Level level, Boat b) {
        for (BlockPos q : BlockPos.betweenClosed(b.blockPosition().offset(-1, 0, -1), b.blockPosition().offset(1, 1, 1))) {
            if (Terrain.standable(level, q) && !Terrain.isLiquid(level, q)) {
                return true;
            }
        }
        return false;
    }

    private void steer(Boat b, Vec3 d, boolean forward) {
        float want = (float) (Math.toDegrees(Math.atan2(d.z, d.x)) - 90);
        float diff = Mth.wrapDegrees(want - b.getYRot());
        body.hold(forward && Math.abs(diff) < 50, false, false);
        body.turn(diff < -5, diff > 5);
        if (!forward) {
            stillTicks = 0;
            return;
        }
        if (b.getDeltaMovement().horizontalDistance() < 0.02) {
            if (++stillTicks > 60) {
                body.hold(false, false, false);
                body.back(true); // stuck on a bank: back off a little
                if (stillTicks > 75) {
                    stillTicks = 0;
                }
            }
        } else {
            stillTicks = 0;
        }
    }

    /** Open water all along the straight line, a boat's width wide. */
    private static boolean clear(Level level, Vec3 from, BlockPos to) {
        Vec3 d = Vec3.atBottomCenterOf(to).subtract(from).multiply(1, 0, 1);
        double len = d.length();
        if (len < 1) {
            return true;
        }
        Vec3 side = new Vec3(-d.z / len * 0.7, 0, d.x / len * 0.7);
        for (double t = 0; t <= len; t += 0.5) {
            Vec3 c = from.add(d.scale(t / len));
            for (int s = -1; s <= 1; s++) {
                if (!surface(level, BlockPos.containing(c.x + s * side.x, to.getY(), c.z + s * side.z))) {
                    return false;
                }
            }
        }
        return true;
    }

    /** What happened, for the action's evidence. */
    com.google.gson.JsonObject describe() {
        com.google.gson.JsonObject o = new com.google.gson.JsonObject();
        o.add("from", SnapshotCollector.pos(shore));
        if (landing != null) {
            o.add("to", SnapshotCollector.pos(landing));
        }
        o.addProperty("boatBack", !ownBoat || hasBoat(mc.player));
        return o;
    }
}
