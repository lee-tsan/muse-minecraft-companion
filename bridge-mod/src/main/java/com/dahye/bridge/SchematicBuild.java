package com.dahye.bridge;

import baritone.api.schematic.AbstractSchematic;
import baritone.api.schematic.ISchematic;
import baritone.api.schematic.IStaticSchematic;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.BedPart;
import net.minecraft.world.level.block.state.properties.BlockStateProperties;
import net.minecraft.world.level.block.state.properties.DoubleBlockHalf;
import net.minecraft.world.level.block.state.properties.Property;
import net.minecraft.world.level.block.state.properties.SlabType;

/**
 * Builds a schematic. Baritone does most of it, but it chooses its place without thinking of the direction a block gets
 * from there, and stalls in front of stairs. So it leaves those cells empty and they are placed by hand in between.
 */
final class SchematicBuild extends BaritoneAdapter.Task {
    private static final int STALL_CHECKS = 10;
    private static final int MAX_ROUNDS = 12;
    private static final int SHOWN = 16;

    private record Cell(BlockPos pos, BlockState want) {}

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final VanillaActions hands;
    private final String name;
    private final BlockPos origin;
    private final ISchematic forBaritone;
    private final List<Cell> cells = new ArrayList<>();
    private final Set<BlockPos> skipped = new HashSet<>();
    private boolean byHand;
    private BaritoneAdapter.Task placing;
    private BlockPos placingAt;
    private int rounds;
    private int placed;
    private int placedInAll;
    private int ticks;
    private int wrongBefore = -1;
    private int unchanged;
    private boolean everything;
    private int triedDirected = -1; // how many were wrong when that did not help
    private int triedEverything = -1;

    SchematicBuild(BaritoneAdapter baritone, VanillaActions hands, String name, IStaticSchematic schematic, BlockPos origin) {
        this.baritone = baritone;
        this.hands = hands;
        this.name = name;
        this.origin = origin;
        for (int y = 0; y < schematic.heightY(); y++) {
            for (int z = 0; z < schematic.lengthZ(); z++) {
                for (int x = 0; x < schematic.widthX(); x++) {
                    BlockState want = schematic.getDirect(x, y, z);
                    if (want != null && !want.isAir()) {
                        cells.add(new Cell(origin.offset(x, y, z), want));
                    }
                }
            }
        }
        forBaritone = new AbstractSchematic(schematic.widthX(), schematic.heightY(), schematic.lengthZ()) {
            @Override
            public BlockState desiredState(int x, int y, int z, BlockState current, List<BlockState> placeable) {
                BlockState want = schematic.desiredState(x, y, z, current, placeable);
                if (want == null || !isDirected(want) && !isSecondHalf(want)) {
                    return want;
                }
                return right(want, current) ? current : Blocks.AIR.defaultBlockState(); // away with scaffolding
            }
        };
    }

    /** The upper half of a door or the head of a bed: it comes with the other one. */
    private static boolean isSecondHalf(BlockState s) {
        return s.getOptionalValue(BlockStateProperties.DOUBLE_BLOCK_HALF).filter(h -> h == DoubleBlockHalf.UPPER).isPresent()
                || s.getOptionalValue(BlockStateProperties.BED_PART).filter(h -> h == BedPart.HEAD).isPresent();
    }

    private static boolean isPlaceable(BlockState s) {
        return !isSecondHalf(s) && s.getBlock().asItem() instanceof BlockItem i && i.getBlock() == s.getBlock();
    }

    /** True when it matters where one stands or clicks. Baritone only gets the default direction right. */
    private static boolean isDirected(BlockState s) {
        if (!isPlaceable(s)) {
            return false;
        }
        return s.getProperties().stream().anyMatch(p -> p.getName().equals("facing"))
                || s.getOptionalValue(BlockStateProperties.AXIS).filter(a -> a != Direction.Axis.Y).isPresent()
                || s.getOptionalValue(BlockStateProperties.SLAB_TYPE).filter(t -> t == SlabType.TOP).isPresent();
    }

    private static boolean right(BlockState want, BlockState have) {
        if (!have.is(want.getBlock())) {
            return false;
        }
        if (!isDirected(want)) {
            return true;
        }
        for (Property<?> p : want.getProperties()) {
            if (Placement.isChosen(p) && !want.getValue(p).equals(have.getValue(p))) {
                return false;
            }
        }
        return true;
    }

    private boolean wrong(Cell c) {
        return !right(c.want, mc.level.getBlockState(c.pos));
    }

    @Override
    void start() {
        baritone.build(name, forBaritone, origin);
    }

    @Override
    JsonObject tick() {
        if (byHand) {
            return placeNext();
        }
        boolean paused = baritone.buildPaused();
        if (baritone.building() && !paused) {
            if (++ticks % 20 == 0 && stalled()) {
                baritone.stop();
                startByHand();
            }
            return null;
        }
        if (handsCanHelp((int) cells.stream().filter(this::wrong).count())) {
            baritone.stop();
            startByHand();
            return null;
        }
        return conclude(paused);
    }

    /** First the blocks with a direction. Everything else only when Baritone cannot do it, maybe because she stands there. */
    private boolean handsCanHelp(int wrong) {
        if (wrong == 0 || rounds >= MAX_ROUNDS) {
            return false;
        }
        everything = false;
        if (wrong != triedDirected && next() != null) {
            return true;
        }
        everything = true;
        return wrong != triedEverything && next() != null;
    }

    /** True when nothing changed for a while and there is something to do by hand that was not tried yet. */
    private boolean stalled() {
        int wrong = (int) cells.stream().filter(this::wrong).count();
        unchanged = wrong == wrongBefore ? unchanged + 1 : 0;
        wrongBefore = wrong;
        return unchanged >= STALL_CHECKS && handsCanHelp(wrong);
    }

    private void startByHand() {
        byHand = true;
        rounds++;
        placed = 0;
        unchanged = 0;
    }

    /** The lowest and then nearest block that can be put against something. */
    private Cell next() {
        BlockPos here = Terrain.feet(mc.player);
        return cells.stream().filter(c -> (everything ? isPlaceable(c.want) : isDirected(c.want)) && !skipped.contains(c.pos) && wrong(c) && hasNeighbour(c.pos))
                .min(Comparator.<Cell>comparingInt(c -> c.pos.getY()).thenComparingDouble(c -> c.pos.distSqr(here))).orElse(null);
    }

    private boolean hasNeighbour(BlockPos pos) {
        for (Direction d : Direction.values()) {
            if (!mc.level.getBlockState(pos.relative(d)).canBeReplaced()) {
                return true;
            }
        }
        return false;
    }

    private JsonObject placeNext() {
        try {
            if (placing == null) {
                Cell c = next();
                if (c == null) {
                    // Baritone goes on: some blocks may have waited for these, and the scaffolding has to go
                    byHand = false;
                    int wrong = placed > 0 ? -1 : (int) cells.stream().filter(this::wrong).count();
                    triedDirected = wrong;
                    triedEverything = everything ? wrong : placed > 0 ? -1 : triedEverything;
                    skipped.clear();
                    start();
                    return null;
                }
                placingAt = c.pos;
                placing = hands.placeDirected((BlockItem) c.want.getBlock().asItem(), c.pos, s -> right(c.want, s));
                placing.start();
            }
            if (placing.tick() != null) {
                placing = null;
                placed++;
                placedInAll++;
            }
        } catch (BridgeException e) {
            placing = null;
            skipped.add(placingAt); // it may work after the others
        }
        return null;
    }

    @Override
    JsonObject progress() {
        JsonArray where = new JsonArray();
        int wrong = 0;
        for (Cell c : cells) {
            if (wrong(c) && ++wrong <= SHOWN) {
                JsonObject o = new JsonObject();
                o.add("pos", SnapshotCollector.pos(c.pos));
                o.addProperty("want", SnapshotCollector.state(c.want));
                o.addProperty("there", SnapshotCollector.state(mc.level.getBlockState(c.pos)));
                where.add(o);
            }
        }
        JsonObject o = new JsonObject();
        o.addProperty("total", cells.size());
        o.addProperty("wrong", wrong);
        o.addProperty("byHand", placedInAll);
        o.add("where", where);
        return o;
    }

    private JsonObject conclude(boolean paused) {
        LocalPlayer p = mc.player;
        Map<String, Integer> missing = new TreeMap<>();
        boolean noItems = paused;
        for (Cell c : cells) {
            if (wrong(c)) {
                missing.merge(SnapshotCollector.name(c.want), 1, Integer::sum);
                noItems |= isDirected(c.want) && Menus.count(p, s -> s.is(c.want.getBlock().asItem())) == 0;
            }
        }
        JsonObject evidence = new JsonObject();
        evidence.addProperty("total", cells.size());
        evidence.addProperty("byHand", placedInAll);
        JsonArray need = new JsonArray();
        missing.forEach((item, count) -> {
            JsonObject o = new JsonObject();
            o.addProperty("item", item);
            o.addProperty("count", count);
            need.add(o);
        });
        evidence.add("need", need);
        if (missing.isEmpty()) {
            return evidence;
        }
        throw noItems ? new BridgeException("MISSING_MATERIAL", "prereq", "out of building material", evidence)
                : new BridgeException("VERIFY_MISMATCH", "retry", "the building does not match the schematic", evidence);
    }

    @Override
    void end() {
        Menus.leave(mc.player);
    }

    @Override
    boolean isMovement() {
        return false;
    }

    @Override
    int defaultTimeoutSec() {
        return 3600;
    }
}