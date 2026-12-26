package com.dahye.bridge;

import baritone.api.IBaritone;
import baritone.api.cache.IWorldData;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.SectionPos;
import net.minecraft.resources.ResourceKey;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.chunk.LevelChunkSection;
import net.minecraft.world.level.chunk.status.ChunkStatus;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;

/** Nether and End portals: which one leads where, and where the nearest ones are. */
final class Portal {
    private static final int SCAN_CHUNKS = 8;

    private Portal() {}

    static ResourceKey<Level> dim(String name) {
        return switch (name) {
            case "overworld" -> Level.OVERWORLD;
            case "the_nether", "nether" -> Level.NETHER;
            case "the_end", "end" -> Level.END;
            default -> throw BridgeException.badArgs("dim must be overworld, the_nether or the_end");
        };
    }

    static String name(ResourceKey<Level> dim) {
        return SnapshotCollector.shortName(dim.location());
    }

    /** The kind of portal to take from here on the way there. The Nether and the End only connect to the overworld. */
    static Block toward(ResourceKey<Level> from, ResourceKey<Level> to) {
        if (from == Level.OVERWORLD) {
            return to == Level.NETHER ? Blocks.NETHER_PORTAL : Blocks.END_PORTAL;
        }
        return from == Level.NETHER ? Blocks.NETHER_PORTAL : Blocks.END_PORTAL; // the End's exit portal leads home
    }

    /**
     * Portal blocks she knows of in this dimension, nearest first: those in the loaded world, then those Baritone remembers
     * from earlier visits. Of a nether portal only the bottom row counts, which is where one walks in.
     */
    static List<BlockPos> find(IBaritone baritone, LocalPlayer p, Block block, int max) {
        Level level = p.level();
        Set<BlockPos> found = new LinkedHashSet<>();
        int cx = SectionPos.blockToSectionCoord(p.getBlockX()), cz = SectionPos.blockToSectionCoord(p.getBlockZ());
        for (int x = cx - SCAN_CHUNKS; x <= cx + SCAN_CHUNKS; x++) {
            for (int z = cz - SCAN_CHUNKS; z <= cz + SCAN_CHUNKS; z++) {
                if (level.getChunkSource().getChunk(x, z, ChunkStatus.FULL, false) instanceof LevelChunk chunk) {
                    scan(chunk, block, found);
                }
            }
        }
        IWorldData world = baritone.getWorldProvider().getCurrentWorld();
        if (world != null) {
            String id = SnapshotCollector.shortName(net.minecraft.core.registries.BuiltInRegistries.BLOCK.getKey(block));
            for (BlockPos q : world.getCachedWorld().getLocationsOf(id, 64, p.getBlockX(), p.getBlockZ(), 16)) {
                // the cache may be old: only what is still there when it is loaded, and what is not loaded
                if (!level.isLoaded(q) || level.getBlockState(q).is(block)) {
                    found.add(q.immutable());
                }
            }
        }
        List<BlockPos> list = new ArrayList<>();
        for (BlockPos q : found) {
            if (block != Blocks.NETHER_PORTAL || !level.isLoaded(q) || !level.getBlockState(q.below()).is(block)) {
                list.add(q);
            }
        }
        Vec3 at = p.position();
        list.sort(Comparator.comparingDouble(q -> q.getBottomCenter().distanceToSqr(at)));
        return list.size() > max ? list.subList(0, max) : list;
    }

    private static void scan(LevelChunk chunk, Block block, Set<BlockPos> found) {
        LevelChunkSection[] sections = chunk.getSections();
        for (int i = 0; i < sections.length; i++) {
            LevelChunkSection s = sections[i];
            if (s.hasOnlyAir() || !s.maybeHas(st -> st.is(block))) {
                continue;
            }
            int y0 = SectionPos.sectionToBlockCoord(chunk.getSectionYFromSectionIndex(i));
            for (int y = 0; y < 16; y++) {
                for (int z = 0; z < 16; z++) {
                    for (int x = 0; x < 16; x++) {
                        if (s.getBlockState(x, y, z).is(block)) {
                            found.add(new BlockPos(chunk.getPos().getMinBlockX() + x, y0 + y, chunk.getPos().getMinBlockZ() + z));
                        }
                    }
                }
            }
        }
    }

    /** A portal block near that place, or null: where somebody she follows may have gone. */
    static BlockPos near(Level level, Vec3 at, double r, Block block) {
        // an end portal is jumped into: the last place she saw them may be well above it, and other players are shown a
        // few ticks late
        double down = block == Blocks.END_PORTAL ? 12 : 1;
        // in the End the exit fountain is the only way out: a player who vanished near it, still online, went in there
        double side = block != Blocks.END_PORTAL ? r : level.dimension() == Level.END ? Math.max(r, 10) : Math.max(r, 3);
        BlockPos best = null;
        for (BlockPos q : BlockPos.betweenClosed(BlockPos.containing(at.add(-side, -down, -side)), BlockPos.containing(at.add(side, 2, side)))) {
            if (level.getBlockState(q).is(block) && (best == null || q.getBottomCenter().distanceToSqr(at) < best.getBottomCenter().distanceToSqr(at))) {
                best = q.immutable();
            }
        }
        if (best != null && block == Blocks.NETHER_PORTAL) {
            while (level.getBlockState(best.below()).is(block)) {
                best = best.below();
            }
        }
        return best;
    }

    /** Whether her body touches a portal block of that kind. */
    static boolean inside(LocalPlayer p, Block block) {
        AABB box = p.getBoundingBox().deflate(0.05);
        for (BlockPos q : BlockPos.betweenClosed(BlockPos.containing(box.minX, box.minY, box.minZ), BlockPos.containing(box.maxX, box.maxY, box.maxZ))) {
            if (p.level().getBlockState(q).is(block)) {
                return true;
            }
        }
        return false;
    }

    static boolean insideAny(LocalPlayer p) {
        return inside(p, Blocks.NETHER_PORTAL) || inside(p, Blocks.END_PORTAL);
    }
}
