package com.dahye.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.tags.BlockTags;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.LeavesBlock;
import net.minecraft.world.level.block.RotatedPillarBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.levelgen.structure.BoundingBox;
import net.neoforged.neoforge.common.Tags;

/**
 * Tells what somebody built from what grew. Only registered places are protected by name, so she has to see the rest
 * herself: a log in a wall is no tree, and a stone next to a door is part of a house.
 */
final class Built {
    private Built() {}

    private static final int GROUP = 96;

    /** Made by somebody: nothing like this grows. Blocks of other mods count too, such as gravestones and MCA's. */
    static boolean crafted(BlockState s) {
        Block b = s.getBlock();
        if (s.isAir() || !s.getFluidState().isEmpty()) {
            return false;
        }
        if (!BuiltInRegistries.BLOCK.getKey(b).getNamespace().equals("minecraft")) {
            return true;
        }
        if (b instanceof LeavesBlock) {
            return s.getValue(LeavesBlock.PERSISTENT);
        }
        return s.is(BlockTags.PLANKS) || s.is(BlockTags.STAIRS) || s.is(BlockTags.SLABS) || s.is(BlockTags.DOORS) || s.is(BlockTags.TRAPDOORS)
                || s.is(BlockTags.FENCES) || s.is(BlockTags.FENCE_GATES) || s.is(BlockTags.WALLS) || s.is(BlockTags.BEDS) || s.is(BlockTags.WOOL)
                || s.is(BlockTags.WOOL_CARPETS) || s.is(BlockTags.BUTTONS) || s.is(BlockTags.PRESSURE_PLATES) || s.is(BlockTags.ALL_SIGNS)
                || s.is(BlockTags.BANNERS) || s.is(BlockTags.CANDLES) || s.is(BlockTags.SHULKER_BOXES) || s.is(BlockTags.ANVIL)
                || s.is(BlockTags.CAMPFIRES) || s.is(BlockTags.FLOWER_POTS) || s.is(BlockTags.STONE_BRICKS)
                || s.is(Tags.Blocks.GLASS_BLOCKS) || s.is(Tags.Blocks.GLASS_PANES) || s.is(Tags.Blocks.CHESTS) || s.is(Tags.Blocks.BARRELS)
                || s.is(Tags.Blocks.BOOKSHELVES) || s.is(Tags.Blocks.CONCRETES) || s.is(Tags.Blocks.GLAZED_TERRACOTTAS) || s.is(Tags.Blocks.STORAGE_BLOCKS)
                || b == Blocks.TORCH || b == Blocks.WALL_TORCH || b == Blocks.SOUL_TORCH || b == Blocks.SOUL_WALL_TORCH || b == Blocks.LANTERN
                || b == Blocks.SOUL_LANTERN || b == Blocks.CRAFTING_TABLE || b == Blocks.FURNACE || b == Blocks.SMOKER || b == Blocks.BLAST_FURNACE
                || b == Blocks.LADDER || b == Blocks.BRICKS || b == Blocks.CHISELED_BOOKSHELF || b == Blocks.LECTERN || b == Blocks.COMPOSTER
                || b == Blocks.BREWING_STAND || b == Blocks.CAULDRON || b == Blocks.WATER_CAULDRON || b == Blocks.ENCHANTING_TABLE
                || b == Blocks.SMOOTH_STONE || b == Blocks.POLISHED_ANDESITE || b == Blocks.POLISHED_DIORITE || b == Blocks.POLISHED_GRANITE
                || b == Blocks.POLISHED_DEEPSLATE || b == Blocks.DEEPSLATE_BRICKS || b == Blocks.DEEPSLATE_TILES || b == Blocks.QUARTZ_BLOCK
                || b == Blocks.HAY_BLOCK || b == Blocks.BELL || b == Blocks.LOOM || b == Blocks.STONECUTTER || b == Blocks.GRINDSTONE
                || b == Blocks.CARTOGRAPHY_TABLE || b == Blocks.FLETCHING_TABLE || b == Blocks.SMITHING_TABLE || b == Blocks.JUKEBOX
                || b == Blocks.NOTE_BLOCK || b == Blocks.GLOWSTONE || b == Blocks.SEA_LANTERN || b == Blocks.REDSTONE_LAMP || b == Blocks.IRON_BARS
                || b == Blocks.CHAIN || b == Blocks.RAIL || b == Blocks.POWERED_RAIL || b == Blocks.DIRT_PATH || b == Blocks.FARMLAND
                || b == Blocks.SCAFFOLDING || b == Blocks.TARGET || b == Blocks.BEACON || b == Blocks.RESPAWN_ANCHOR || b == Blocks.LODESTONE;
    }

    static boolean touchesCrafted(Level level, BlockPos p) {
        for (Direction d : Direction.values()) {
            if (crafted(level.getBlockState(p.relative(d)))) {
                return true;
            }
        }
        return false;
    }

    /**
     * Whether breaking this block for material harms nothing somebody made. Logs must belong to a tree: no stripped or
     * crafted block on any log of it, and real leaves next to it (fallen trees have none, but lie flat and are short).
     */
    static boolean free(Level level, BlockPos p) {
        BlockState s = level.getBlockState(p);
        if (!s.is(BlockTags.LOGS)) {
            return !touchesCrafted(level, p);
        }
        Set<BlockPos> seen = new HashSet<>();
        ArrayDeque<BlockPos> queue = new ArrayDeque<>();
        seen.add(p);
        queue.add(p);
        boolean leaves = false;
        boolean flat = true;
        while (!queue.isEmpty()) {
            BlockPos q = queue.remove();
            BlockState here = level.getBlockState(q);
            if (stripped(here) || touchesCrafted(level, q)) {
                return false;
            }
            flat &= here.hasProperty(RotatedPillarBlock.AXIS) && here.getValue(RotatedPillarBlock.AXIS) != Direction.Axis.Y;
            for (int dx = -1; dx <= 1; dx++) {
                for (int dy = -1; dy <= 1; dy++) {
                    for (int dz = -1; dz <= 1; dz++) {
                        BlockPos n = q.offset(dx, dy, dz);
                        BlockState ns = level.getBlockState(n);
                        leaves |= ns.getBlock() instanceof LeavesBlock && !ns.getValue(LeavesBlock.PERSISTENT);
                        if (ns.is(BlockTags.LOGS) && seen.size() < GROUP && seen.add(n)) {
                            queue.add(n);
                        }
                    }
                }
            }
        }
        return leaves || flat && seen.size() <= 6;
    }

    private static boolean stripped(BlockState s) {
        return BuiltInRegistries.BLOCK.getKey(s.getBlock()).getPath().startsWith("stripped_");
    }

    /** Places the caller protects: {@code avoid: [{ min: [x,y,z], max: [x,y,z] }]}, both corners inside. */
    static List<BoundingBox> areas(JsonObject args) {
        List<BoundingBox> out = new ArrayList<>();
        if (!(args.get("avoid") instanceof JsonArray a)) {
            if (args.has("avoid")) {
                throw BridgeException.badArgs("avoid must be a list of { min, max }");
            }
            return out;
        }
        for (JsonElement e : a) {
            if (!(e instanceof JsonObject o)) {
                throw BridgeException.badArgs("avoid must be a list of { min, max }");
            }
            BlockPos min = BaritoneAdapter.Args.pos(o, "min");
            BlockPos max = BaritoneAdapter.Args.pos(o, "max");
            out.add(BoundingBox.fromCorners(min, max));
        }
        return out;
    }

    static boolean inside(List<BoundingBox> areas, BlockPos p) {
        for (BoundingBox b : areas) {
            if (b.isInside(p)) {
                return true;
            }
        }
        return false;
    }
}
