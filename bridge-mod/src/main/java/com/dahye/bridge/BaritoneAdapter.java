package com.dahye.bridge;

import baritone.api.BaritoneAPI;
import baritone.api.IBaritone;
import baritone.api.Settings;
import baritone.api.pathing.goals.Goal;
import baritone.api.pathing.goals.GoalBlock;
import baritone.api.pathing.goals.GoalNear;
import baritone.api.pathing.goals.GoalRunAway;
import baritone.api.process.IBaritoneProcess;
import baritone.api.process.PathingCommand;
import baritone.api.process.PathingCommandType;
import baritone.api.schematic.ISchematic;
import baritone.api.schematic.format.ISchematicFormat;
import baritone.api.utils.BlockOptionalMetaLookup;
import baritone.api.utils.input.Input;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import com.mojang.logging.LogUtils;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceKey;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.tags.BlockTags;
import net.minecraft.tags.ItemTags;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.inventory.ClickType;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.EmptyBlockGetter;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.CarpetBlock;
import net.minecraft.world.level.block.DoorBlock;
import net.minecraft.world.level.block.FenceGateBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.Vec3;

/** Turns protocol commands into Baritone processes and checks the result against the world. */
final class BaritoneAdapter {
    /** A running command. tick returns null while it is still working and throws BridgeException when it failed. */
    abstract static class Task {
        /** The constructor only checks the arguments, so a bad request never interrupts the action that is running. */
        abstract void start();

        /** Evidence of a verified success, or null to keep going. */
        abstract JsonObject tick();

        /** How far it got, or null when there is nothing to tell. */
        JsonObject progress() {
            return null;
        }

        /** Called in every tick in which a reflex controls the body instead. */
        void interrupted() {}

        /** True when it cannot go on because she is shut in somewhere. */
        boolean wantsOut() {
            return false;
        }

        /** Leaves nothing behind: open menus, items in a crafting grid. Called once, before the result is written. */
        void end() {}

        boolean isMovement() {
            return true;
        }

        int defaultTimeoutSec() {
            return 180;
        }
    }

    /** Makes Baritone stand still while a reflex controls the body. Being temporary, it keeps the paused task alive. */
    private static final class ReflexPause implements IBaritoneProcess {
        boolean active;

        @Override
        public boolean isActive() {
            return active;
        }

        @Override
        public PathingCommand onTick(boolean calcFailed, boolean isSafeToCancel) {
            return new PathingCommand(null, PathingCommandType.REQUEST_PAUSE);
        }

        @Override
        public boolean isTemporary() {
            return true;
        }

        @Override
        public void onLostControl() {}

        @Override
        public double priority() {
            return 1000;
        }

        @Override
        public String displayName0() {
            return "Dahye reflex";
        }
    }

    private final Minecraft mc = Minecraft.getInstance();
    private final IBaritone baritone = BaritoneAPI.getProvider().getPrimaryBaritone();
    private final Settings settings = BaritoneAPI.getSettings();
    private final ReflexPause pause = new ReflexPause();
    /** How far a walk may go to get there. It starts plain, and ActionManager raises it when there is no way. */
    static final int PLAIN = 0;
    static final int DARING = 1; // hurts herself a little in a fall
    static final int DIGGING = 2; // stacks up blocks and digs through natural ground
    private static final int MOST_DAMAGE = 10;
    private static final int SAFE_HEALTH = 8;
    int nerve;
    private boolean daring;
    private BlockPos digTarget; // where she digs to while following
    private List<Block> naturalGround = List.of();
    private int stoppingTicks;
    private boolean mining;
    private int lostTicks;

    BaritoneAdapter() {
        baritone.getPathingControlManager().registerProcess(pause);
        settings.allowInventory.value = true; // otherwise it ignores tools outside the hotbar
        // The player, 12/24: off by default, so a gap she could jump was crossed by digging a trench down and up, or by a bridge
        settings.allowParkour.value = true;
        settings.allowParkourAscend.value = true;
        List<Item> stack = new ArrayList<>(settings.acceptableThrowawayItems.value);
        // Deep down there is no other stone
        stack.addAll(List.of(Items.COBBLED_DEEPSLATE, Items.DEEPSLATE, Items.TUFF, Items.ANDESITE, Items.DIORITE, Items.GRANITE, Items.BLACKSTONE, Items.BASALT, Items.END_STONE));
        settings.acceptableThrowawayItems.value = stack;
    }

    /**
     * Baritone loads all loot tables at the first drop lookup, which would freeze the game for seconds during the first
     * gather. Call this after joining a world: during startup the load never finishes.
     */
    static void warmUpDrops() {
        Thread t = new Thread(() -> {
            long start = System.nanoTime();
            new BlockOptionalMetaLookup(Blocks.OAK_LOG);
            LogUtils.getLogger().info("Loot tables ready after {} ms", (System.nanoTime() - start) / 1_000_000);
        }, "dahye-warmup");
        t.setDaemon(true);
        t.start();
    }

    /**
     * Baritone believes that it can walk through every block that does not fill its cell, unless it knows the block. So it
     * tried to walk through the gravestones of MCA and never got out again. Call this before the first walk.
     */
    void avoidUnknownBlocks() {
        Set<Block> avoid = new LinkedHashSet<>(settings.blocksToAvoid.value);
        for (Block b : BuiltInRegistries.BLOCK) {
            if (!BuiltInRegistries.BLOCK.getKey(b).getNamespace().equals("minecraft") && !(b instanceof DoorBlock)
                    && !(b instanceof FenceGateBlock) && !(b instanceof CarpetBlock) && isObstacle(b)) {
                avoid.add(b);
            }
        }
        settings.blocksToAvoid.value = new ArrayList<>(avoid);
    }

    private static final List<Block> CROPS = List.of(Blocks.WHEAT, Blocks.CARROTS, Blocks.POTATOES, Blocks.BEETROOTS, Blocks.NETHER_WART,
            Blocks.MELON_STEM, Blocks.PUMPKIN_STEM, Blocks.ATTACHED_MELON_STEM, Blocks.ATTACHED_PUMPKIN_STEM, Blocks.TORCHFLOWER_CROP, Blocks.PITCHER_CROP);

    /** Walking on the paths between crops: a jump onto farmland turns it back into dirt. */
    void keepOffCrops(boolean off) {
        Set<Block> avoid = new LinkedHashSet<>(settings.blocksToAvoid.value);
        if (off) {
            avoid.addAll(CROPS);
        } else {
            CROPS.forEach(avoid::remove);
        }
        settings.blocksToAvoid.value = new ArrayList<>(avoid);
    }

    private static final List<Block> FIELD = List.of(Blocks.FARMLAND, Blocks.MELON, Blocks.PUMPKIN, Blocks.SUGAR_CANE, Blocks.COCOA,
            Blocks.SWEET_BERRY_BUSH, Blocks.CACTUS);

    /** While farming, a walk never digs through the field: a melon in the way is a melon nobody grew. */
    void sparesField(boolean on) {
        Set<Block> keep = new LinkedHashSet<>(settings.blocksToDisallowBreaking.value);
        if (on) {
            keep.addAll(CROPS);
            keep.addAll(FIELD);
        } else {
            CROPS.forEach(keep::remove);
            FIELD.forEach(keep::remove);
        }
        settings.blocksToDisallowBreaking.value = new ArrayList<>(keep);
        // a jump lands hard enough to trample farmland: in a field she walks
        settings.allowParkour.value = !on;
        settings.allowParkourAscend.value = !on;
    }

    private static boolean isObstacle(Block b) {
        try {
            return b.getStateDefinition().getPossibleStates().stream()
                    .map(s -> s.getCollisionShape(EmptyBlockGetter.INSTANCE, BlockPos.ZERO))
                    .anyMatch(s -> !s.isEmpty() && s.max(Direction.Axis.Y) > 0.2);
        } catch (RuntimeException e) {
            return false; // its shape depends on the world around it
        }
    }

    void setPaused(boolean paused) {
        pause.active = paused;
        if (paused) {
            mine(false);
        }
    }

    /** Holds the attack button on whatever she looks at. */
    void mine(boolean on) {
        if (on || mining) {
            baritone.getInputOverrideHandler().setInputForceState(Input.CLICK_LEFT, on);
        }
        mining = on;
    }

    /** True while any Baritone process runs, also one that was typed into the game window with #. */
    boolean isBusy() {
        return baritone.getMineProcess().isActive() || baritone.getFollowProcess().isActive()
                || baritone.getCustomGoalProcess().isActive() || baritone.getBuilderProcess().isActive()
                || baritone.getGetToBlockProcess().isActive() || baritone.getExploreProcess().isActive()
                || baritone.getFarmProcess().isActive();
    }

    void stop() {
        digTarget = null;
        baritone.getPathingBehavior().cancelEverything();
        stoppingTicks = 60;
    }

    /** Baritone refuses to cancel in mid-jump, so repeat a stop until it took effect. */
    void tickStop() {
        if (self() != null) {
            limitFalls();
            if (isBusy() && self().tickCount % 40 == 0) {
                readyBucket();
            }
        }
        if (stoppingTicks > 0) {
            stoppingTicks--;
            if (isBusy() || !baritone.getPathingBehavior().isPathing()) {
                stoppingTicks = 0;
            } else {
                baritone.getPathingBehavior().cancelEverything();
            }
        }
    }

    Task create(String cmd, JsonObject args) {
        return switch (cmd) {
            case "clear_area" -> Clearing.area(this, args);
            case "fish" -> new Fishing(this, args);
            case "pickup" -> new Pickup(this, args);
            case "explore" -> new Explorer(this, args);
            case "breed" -> new Ranch(this, Ranch.Job.BREED, args);
            case "shear" -> new Ranch(this, Ranch.Job.SHEAR, args);
            case "milk" -> new Ranch(this, Ranch.Job.MILK, args);
            case "tunnel" -> Clearing.tunnel(this, args);
            case "fly" -> new Fly(Args.pos(args, "pos"), Args.integer(args, "range", 3, 1, 64));
            case "goto" -> args.has("dim") ? new Travel(args) : new GoTo(Args.pos(args, "pos"), Args.integer(args, "range", 1, 0, 64), digging(args), boating(args));
            case "come" -> new Come(Args.string(args, "player"), Args.integer(args, "range", 2, 1, 64), digging(args));
            case "follow" -> new Follow(Args.string(args, "player"), digging(args));
            case "gather" -> new Gather(args);
            default -> throw new BridgeException("UNKNOWN_CMD", "abort", "unknown cmd: " + cmd);
        };
    }

    /** Walks without changing the terrain. */
    void walkTo(Goal goal) {
        prepareWalk(false);
        baritone.getCustomGoalProcess().setGoalAndPath(goal);
    }

    /** Never breaks anything, but may stack up blocks. */
    void climbTo(Goal goal) {
        prepareWalk(false);
        settings.allowPlace.value = true;
        baritone.getCustomGoalProcess().setGoalAndPath(goal);
    }

    Task schematic(JsonObject args, VanillaActions hands) {
        String name = Args.string(args, "file");
        if (!name.matches("[^/\\\\:]+\\.(litematic|schem|schematic)")) {
            throw BridgeException.badArgs("file must be a schematic file name without a folder");
        }
        File file = new File(new File(mc.gameDirectory, "schematics"), name);
        BlockPos origin = args.has("origin") ? Args.pos(args, "origin") : Terrain.feet(self());
        ISchematicFormat format = BaritoneAPI.getProvider().getSchematicSystem().getByFile(file).orElse(null);
        if (!file.isFile() || format == null) {
            throw BridgeException.badArgs("no such schematic: " + name);
        }
        try (InputStream in = Files.newInputStream(file.toPath())) {
            return new SchematicBuild(this, hands, name, format.parse(in), origin);
        } catch (IOException e) {
            throw BridgeException.badArgs("cannot read schematic " + name + ": " + e.getMessage());
        }
    }

    void build(String name, ISchematic schematic, BlockPos origin) {
        prepareWalk(true);
        settings.buildIgnoreBlocks.value = new ArrayList<>();
        baritone.getBuilderProcess().build(name, schematic, origin);
    }

    boolean building() {
        return baritone.getBuilderProcess().isActive();
    }

    /** It pauses when it cannot go on, mostly because material is missing. */
    boolean buildPaused() {
        return baritone.getBuilderProcess().isPaused();
    }

    boolean walking() {
        return baritone.getCustomGoalProcess().isActive();
    }

    /** True while it should be moving: it has a way to go and is not breaking a block. */
    boolean wantsToWalk() {
        return (walking() || baritone.getPathingBehavior().isPathing())
                && !baritone.getInputOverrideHandler().isInputForcedDown(Input.CLICK_LEFT)
                && !baritone.getInputOverrideHandler().isInputForcedDown(Input.CLICK_RIGHT);
    }

    /** Baritone hides this from the game, so asking the game does not help. */
    boolean breaking() {
        return baritone.getInputOverrideHandler().isInputForcedDown(Input.CLICK_LEFT);
    }

    /** A walk that may dig its way, as into a tunnel being made. */
    void digTo(Goal goal) {
        prepareWalk(true);
        baritone.getCustomGoalProcess().setGoalAndPath(goal);
    }

    void clearArea(BlockPos a, BlockPos b) {
        prepareWalk(true);
        // the torches she puts up on the way stay
        settings.buildIgnoreBlocks.value = new ArrayList<>(List.of(Blocks.TORCH, Blocks.WALL_TORCH));
        baritone.getBuilderProcess().clearArea(a, b);
    }

    void dig(BlockPos pos) {
        prepareWalk(true);
        baritone.getBuilderProcess().clearArea(pos, pos);
    }

    boolean digging() {
        return baritone.getBuilderProcess().isActive() && !baritone.getBuilderProcess().isPaused();
    }

    /** A boat is used where it helps, unless boat: false. */
    private static boolean boating(JsonObject args) {
        return !(args.get("boat") instanceof JsonPrimitive b && !b.getAsBoolean());
    }

    private static boolean digging(JsonObject args) {
        return Args.flag(args, "dig");
    }

    private void prepareWalk(boolean changeTerrain) {
        settings.allowBreak.value = changeTerrain;
        settings.allowPlace.value = changeTerrain;
        settings.allowBreakAnyway.value = new ArrayList<>();
        settings.allowDownward.value = true;
        settings.failureTimeoutMS.value = settings.failureTimeoutMS.defaultValue;
        daring = false;
        limitFalls();
        readyBucket();
    }

    /** For a walk to a place or a player, which may try harder when there is no simple way. */
    private void prepareTrip(boolean dig) {
        prepareWalk(dig);
        daring = nerve >= DARING;
        limitFalls();
        if (nerve >= DIGGING && !dig) {
            settings.allowPlace.value = true;
            settings.allowBreakAnyway.value = new ArrayList<>(naturalGround());
            settings.failureTimeoutMS.value = 8000L; // next to a large cave there is much to look through
        }
        if (nerve >= DIGGING || dig) {
            settings.allowDownward.value = false; // the same as in gather
        }
    }

    /**
     * Baritone expects one block up to cost no more than a jump. Digging a stair costs 20 times that, so inside rock every
     * step looked like a loss and it found no way up.
     */
    private record Steep(Goal goal, double factor) implements Goal {
        @Override
        public boolean isInGoal(int x, int y, int z) {
            return goal.isInGoal(x, y, z);
        }

        @Override
        public double heuristic(int x, int y, int z) {
            return goal.heuristic(x, y, z) * factor;
        }

        @Override
        public String toString() {
            return goal.toString();
        }
    }

    private void head(Goal goal, boolean dig) {
        boolean digs = dig || nerve >= DIGGING;
        boolean pickaxe = self().getInventory().items.stream().anyMatch(s -> s.is(ItemTags.PICKAXES));
        baritone.getCustomGoalProcess().setGoalAndPath(digs ? new Steep(goal, pickaxe ? 10 : 40) : goal);
    }

    private static BlockPos ground(Player p) {
        BlockPos ground = Terrain.feet(p);
        for (int i = 0; i < 16 && Terrain.open(p.level(), ground.below()) && !Terrain.isLiquid(p.level(), ground); i++) {
            ground = ground.below();
        }
        return ground;
    }

    /** What nobody builds with, so digging through it does no harm. */
    private List<Block> naturalGround() {
        if (naturalGround.isEmpty()) {
            Set<Block> special = Set.of(Blocks.GRAVEL, Blocks.CLAY, Blocks.CALCITE, Blocks.SNOW, Blocks.SNOW_BLOCK, Blocks.MOSS_BLOCK, Blocks.DRIPSTONE_BLOCK, Blocks.SOUL_SAND,
                    Blocks.SOUL_SOIL, Blocks.END_STONE, Blocks.NETHER_QUARTZ_ORE, Blocks.NETHER_GOLD_ORE);
            naturalGround = BuiltInRegistries.BLOCK.stream().filter(b -> {
                BlockState s = b.defaultBlockState();
                return special.contains(b) || s.is(BlockTags.BASE_STONE_OVERWORLD) || s.is(BlockTags.BASE_STONE_NETHER) || s.is(BlockTags.DIRT)
                        || s.is(BlockTags.SAND) || s.is(BlockTags.LEAVES) || s.is(BlockTags.COAL_ORES) || s.is(BlockTags.COPPER_ORES) || s.is(BlockTags.IRON_ORES)
                        || s.is(BlockTags.GOLD_ORES) || s.is(BlockTags.REDSTONE_ORES) || s.is(BlockTags.LAPIS_ORES) || s.is(BlockTags.DIAMOND_ORES) || s.is(BlockTags.EMERALD_ORES);
            }).toList();
        }
        return naturalGround;
    }

    /** Every block of a fall after the third costs half a heart. With a water bucket in the hotbar Baritone lands in water. */
    private void limitFalls() {
        LocalPlayer p = self();
        int health = (int) p.getHealth();
        boolean bucket = p.level().dimension() != Level.NETHER && p.getInventory().items.subList(0, 9).stream().anyMatch(s -> s.is(Items.WATER_BUCKET));
        // Down from a roof 4 blocks high costs one heart at most. With 3, the default, she stays up there for good
        int damage = bucket ? 0 : daring ? Math.clamp(health - SAFE_HEALTH, 0, MOST_DAMAGE) : health > 10 ? 2 : 0;
        settings.maxFallHeightNoWater.value = 3 + damage;
        settings.maxFallHeightBucket.value = Math.clamp(health, 3, 20); // she lives even when the water comes too late
    }

    /** Baritone only uses a water bucket that is in the hotbar. */
    private void readyBucket() {
        LocalPlayer p = self();
        List<ItemStack> items = p.getInventory().items;
        if (p.containerMenu != p.inventoryMenu || !p.inventoryMenu.getCarried().isEmpty() || p.isUsingItem()
                || items.subList(0, 9).stream().anyMatch(s -> s.is(Items.WATER_BUCKET))) {
            return;
        }
        for (int from = 9; from < items.size(); from++) {
            if (items.get(from).is(Items.WATER_BUCKET)) {
                int to = 7; // Baritone wants 0 for the pickaxe and 8 for blocks
                for (int i = 1; i < 8; i++) {
                    if (items.get(i).isEmpty()) {
                        to = i;
                        break;
                    }
                }
                mc.gameMode.handleInventoryMouseClick(p.inventoryMenu.containerId, from, to, ClickType.SWAP, p);
                return;
            }
        }
    }

    private LocalPlayer self() {
        return mc.player;
    }

    Player findPlayer(String name) {
        return mc.level.players().stream().filter(p -> p != mc.player && p.getGameProfile().getName().equalsIgnoreCase(name))
                .findFirst().orElse(null);
    }

    static BridgeException playerGone(String name) {
        return new BridgeException("PLAYER_OUT_OF_RANGE", "ask_player", "cannot see player " + name);
    }

    /** How long she looks around after leaving the End before saying she has lost them. */
    static final int AFTER_END_TICKS = 20 * 5;

    /**
     * Leaving the End sends everyone to their own spawn point: her bed or the world spawn, the player's bed. When the
     * player is not in sight there, only the player can say where to meet.
     */
    static BridgeException lostAfterEnd(String name, LocalPlayer p) {
        JsonObject evidence = new JsonObject();
        evidence.addProperty("afterEndExit", true);
        evidence.addProperty("dim", Portal.name(p.level().dimension()));
        evidence.add("pos", SnapshotCollector.pos(Terrain.feet(p)));
        return new BridgeException("PLAYER_OUT_OF_RANGE", "ask_player",
                "left the End after " + name + ", but each comes out at their own spawn point and " + name + " is not in sight", evidence);
    }

    BridgeException noPath(Object goal) {
        JsonObject evidence = new JsonObject();
        evidence.add("pos", SnapshotCollector.pos(Terrain.feet(self())));
        evidence.addProperty("goal", goal.toString());
        evidence.addProperty("shutIn", BreakOut.isShutIn(self()));
        return new BridgeException("NAV_NO_PATH", "ask_player", "no path to the goal", evidence);
    }

    private JsonObject arrived(BlockPos target) {
        JsonObject evidence = new JsonObject();
        evidence.add("pos", SnapshotCollector.pos(Terrain.feet(self())));
        evidence.addProperty("dist", SnapshotCollector.round(Math.sqrt(Terrain.feet(self()).distSqr(target))));
        return evidence;
    }

    private static boolean inGoal(Goal goal, BlockPos p) {
        return goal.isInGoal(p.getX(), p.getY(), p.getZ());
    }

    /** Baritone often finds no path from under water or in mid-air. Then a task waits for the reflexes and starts again. */
    static final class Restart {
        private final long createdAt = System.nanoTime();
        private int left = 3;
        private int settleTicks = 10;
        private boolean waiting;
        private boolean climbedOut;

        /** @return false when there really is no path */
        boolean retry(Runnable start) {
            LocalPlayer p = Minecraft.getInstance().player;
            if (p.isUnderWater() || !p.onGround() && !p.isInWater()) {
                waiting = true;
                return true;
            }
            // Right after a teleport the game does not know yet that the body is in water or in the air
            if (!waiting && settleTicks > 0 && System.nanoTime() - createdAt < 1_500_000_000L) {
                if (--settleTicks == 0) {
                    start.run();
                }
                return true;
            }
            if (!waiting && !climbedOut && Escape.INSTANCE.request(p)) {
                climbedOut = true;
                waiting = true; // the next call comes when it is outside
                return true;
            }
            if (!waiting || left-- == 0) {
                return false;
            }
            waiting = false;
            start.run();
            return true;
        }
    }

    private final class GoTo extends Task {
        private final Restart restart = new Restart();
        private final BlockPos target;
        private final Goal goal;
        private final boolean dig;
        private boolean boat;
        private BoatTrip trip;
        private JsonObject byBoat;

        GoTo(BlockPos target, int range, boolean dig) {
            this(target, range, dig, false);
        }

        GoTo(BlockPos target, int range, boolean dig, boolean boat) {
            this.target = target;
            this.dig = dig;
            this.boat = boat;
            goal = range == 0 ? new GoalBlock(target) : new GoalNear(target, range);
        }

        @Override
        void start() {
            if (boat && trip == null) {
                boat = false; // planned once: after a boat trip, or when there is none, she walks
                trip = BoatTrip.plan(BaritoneAdapter.this, body, self(), target);
            }
            if (trip != null) {
                trip.start();
                return;
            }
            prepareTrip(dig);
            head(goal, dig);
        }

        @Override
        JsonObject tick() {
            if (trip != null) {
                if (trip.tick()) {
                    byBoat = trip.describe();
                    trip = null;
                    start();
                }
                return null;
            }
            if (baritone.getCustomGoalProcess().isActive()) {
                return null;
            }
            if (inGoal(goal, Terrain.feet(self()))) {
                JsonObject r = arrived(target);
                if (byBoat != null) {
                    r.add("boat", byBoat);
                }
                return r;
            }
            if (restart.retry(this::start)) {
                return null;
            }
            throw noPath(goal);
        }
    }

    private final class Come extends Task {
        private final Restart restart = new Restart();
        private final String name;
        private final int range;
        private final boolean dig;
        private final Player player;
        private BlockPos target;
        private Goal goal;

        Come(String name, int range, boolean dig) {
            this.name = name;
            this.range = range;
            this.dig = dig;
            player = findPlayer(name);
            if (player == null) {
                throw playerGone(name);
            }
        }

        @Override
        void start() {
            prepareTrip(dig);
            aim(player);
        }

        private void aim(Player p) {
            target = ground(p);
            goal = new GoalNear(target, range);
            head(goal, dig);
        }

        @Override
        JsonObject tick() {
            Player p = findPlayer(name);
            boolean here = inGoal(goal, Terrain.feet(self()));
            if (p != null && p.onGround() && Terrain.feet(p).distSqr(target) > 4) {
                aim(p);
                return null;
            }
            if (baritone.getCustomGoalProcess().isActive()) {
                return null;
            }
            if (!here) {
                if (restart.retry(() -> head(goal, dig))) {
                    return null;
                }
                throw noPath(goal);
            }
            if (p == null) {
                throw playerGone(name);
            }
            return arrived(target);
        }
    }

    private void followNow(String name) {
        lostTicks = 0;
        Player at = findPlayer(name);
        if (nerve >= DIGGING && at != null) { // Baritone's own following cannot use a steep goal
            baritone.getFollowProcess().cancel();
            digTarget = ground(at);
            head(new GoalNear(digTarget, 2), true);
            return;
        }
        digTarget = null;
        baritone.getFollowProcess().follow(e -> e instanceof Player p && p != self()
                && p.getGameProfile().getName().equalsIgnoreCase(name));
    }

    void followPlayer(String name, boolean dig) {
        prepareTrip(dig);
        followNow(name);
    }

    void keepFollowing(String name, boolean dig) {
        if (!isFollowing()) {
            followPlayer(name, dig);
        }
        climbOutToFollow(name, dig);
    }

    private boolean isFollowing() {
        return digTarget != null || baritone.getFollowProcess().isActive();
    }

    void stopFollowing() {
        if (digTarget != null) {
            digTarget = null;
            baritone.getPathingBehavior().cancelEverything();
        }
        baritone.getFollowProcess().cancel();
    }

    /** Baritone keeps quiet when there is no way to the player. */
    private void climbOutToFollow(String name, boolean dig) {
        Player p = findPlayer(name);
        if (nerve != PLAIN && p != null && p.distanceTo(self()) < 5 && Math.abs(p.getY() - self().getY()) < 2 && self().onGround()) {
            nerve = PLAIN;
            stopFollowing();
            prepareTrip(dig);
            followNow(name);
        } else if (digTarget != null && p != null && p.onGround() && (ground(p).distSqr(digTarget) > 16 || lostTicks == 200)) {
            int lostBefore = lostTicks;
            followNow(name);
            lostTicks = lostBefore;
        }
        boolean lost = p != null && !baritone.getPathingBehavior().isPathing() && p.distanceTo(self()) >= 6;
        lostTicks = lost && lostTicks < 400 ? lostTicks + 1 : 0;
        if (lostTicks == 60) {
            Escape.INSTANCE.request(self());
        }
    }

    /** Climbing did not help while following somebody, and that player is not just flying around. */
    boolean isLost(String name) {
        Player p = findPlayer(name);
        return lostTicks == 100 && p != null && (p.onGround() || p.isInWater() || p.onClimbable());
    }

    /** Walks to exactly this place. */
    Task goTo(BlockPos pos) {
        return new GoTo(pos, 0, false);
    }

    private final class Follow extends Task {
        private final String name;
        private final boolean dig;
        private int missingTicks;
        private Crossing crossing;
        private final Afloat afloat = new Afloat();

        private final Aloft aloft = new Aloft();
        private boolean endExit;

        Follow(String name, boolean dig) {
            this.name = name;
            this.dig = dig;
            if (findPlayer(name) == null) {
                throw playerGone(name);
            }
        }

        @Override
        void start() {
            prepareTrip(dig);
            followNow(name);
        }

        @Override
        boolean wantsOut() {
            return crossing == null && isLost(name);
        }

        @Override
        void interrupted() {
            if (crossing != null) {
                crossing.interrupted();
            }
            afloat.interrupted();
        }

        @Override
        void end() {
            aloft.end();
        }

        @Override
        JsonObject tick() {
            if (crossing != null) {
                if (crossing.tick()) {
                    endExit = crossing.leftEnd();
                    crossing = null;
                    missingTicks = 0;
                }
                return null;
            }
            Player at = findPlayer(name);
            if (at != null) {
                endExit = false;
            } else if (endExit && ++missingTicks > AFTER_END_TICKS) {
                throw lostAfterEnd(name, self());
            }
            if (aloft.tick(at)) {
                return null;
            }
            if (at == null) {
                crossing = crossAfter(name);
                if (crossing != null) {
                    crossing.start();
                } else if (++missingTicks > 600) {
                    throw playerGone(name);
                }
            } else {
                saw(at);
                missingTicks = 0;
                if (afloat.tick(at)) {
                    return null;
                }
                if (!isFollowing()) {
                    start();
                }
                climbOutToFollow(name, dig);
            }
            return null;
        }

        @Override
        boolean isMovement() {
            return false; // standing still next to the player is fine
        }

        @Override
        int defaultTimeoutSec() {
            return 0;
        }
    }

    private final class Gather extends Task {
        private final Restart restart = new Restart();
        private final List<Block> blocks = new ArrayList<>();
        private final Predicate<ItemStack> wanted;
        private final String itemName;
        private final int count;
        private final int before;

        Gather(JsonObject args) {
            JsonElement b = args.get("blocks");
            JsonArray names = new JsonArray();
            if (b instanceof JsonArray a) {
                names = a;
            } else if (b != null) {
                names.add(b);
            }
            if (names.isEmpty() || names.size() > 32) {
                throw BridgeException.badArgs("blocks must name 1 to 32 blocks");
            }
            for (JsonElement e : names) {
                ResourceLocation id = e instanceof JsonPrimitive p ? ResourceLocation.tryParse(p.getAsString()) : null;
                blocks.add(id == null ? null : BuiltInRegistries.BLOCK.getOptional(id).orElse(null));
                if (blocks.getLast() == null) {
                    throw BridgeException.badArgs("unknown block: " + e);
                }
            }
            count = Args.integer(args, "count", 1, 1, 2304);
            if (args.has("item")) {
                itemName = Args.string(args, "item");
                Item item = Args.item(args, "item");
                wanted = s -> s.is(item);
            } else {
                BlockOptionalMetaLookup lookup = new BlockOptionalMetaLookup(blocks);
                wanted = lookup::has;
                itemName = SnapshotCollector.shortName(BuiltInRegistries.BLOCK.getKey(blocks.getFirst()));
            }
            if (blocks.stream().noneMatch(this::canHarvest)) {
                JsonObject evidence = new JsonObject();
                evidence.addProperty("block", itemName);
                throw new BridgeException("MISSING_TOOL", "prereq", "no tool that can harvest " + itemName, evidence);
            }
            before = have();
        }

        @Override
        void start() {
            prepareWalk(true);
            settings.allowDownward.value = false; // straight down she falls into whatever is below
            baritone.getMineProcess().mine(new BlockOptionalMetaLookup(blocks));
        }

        private boolean canHarvest(Block block) {
            return hasToolFor(self(), block.defaultBlockState());
        }

        private int have() {
            return self().getInventory().items.stream().filter(wanted).mapToInt(ItemStack::getCount).sum();
        }

        @Override
        JsonObject tick() {
            int have = have();
            JsonObject evidence = new JsonObject();
            evidence.addProperty("item", itemName);
            evidence.addProperty("gained", have - before);
            evidence.addProperty("have", have);
            if (have - before >= count) {
                return evidence;
            }
            if (self().getInventory().getFreeSlot() < 0
                    && self().getInventory().items.stream().noneMatch(s -> wanted.test(s) && s.getCount() < s.getMaxStackSize())) {
                throw new BridgeException("INV_FULL", "prereq", "no room for more " + itemName, evidence);
            }
            if (!baritone.getMineProcess().isActive() && !restart.retry(this::start)) {
                throw new BridgeException("NAV_NO_PATH", "ask_player", "no more reachable " + itemName + " in loaded chunks", evidence);
            }
            return null;
        }

        @Override
        int defaultTimeoutSec() {
            return 600;
        }
    }

    static boolean hasToolFor(LocalPlayer p, BlockState state) {
        return !state.requiresCorrectToolForDrops() || p.getInventory().items.stream().anyMatch(s -> s.isCorrectToolForDrops(state));
    }

    /** Argument parsing that reports BAD_ARGS instead of throwing Gson errors. */
    static final class Args {
        private Args() {}

        static String string(JsonObject args, String key) {
            if (args.get(key) instanceof JsonPrimitive p && p.isString() && !p.getAsString().isBlank()) {
                return p.getAsString();
            }
            throw BridgeException.badArgs(key + " must be a non-empty string");
        }

        static boolean flag(JsonObject args, String key) {
            return args.get(key) instanceof JsonPrimitive p && p.getAsBoolean();
        }

        static Item item(JsonObject args, String key) {
            return item(string(args, key));
        }

        static Item item(String name) {
            ResourceLocation id = ResourceLocation.tryParse(name);
            Item item = id == null ? null : BuiltInRegistries.ITEM.getOptional(id).orElse(null);
            if (item == null || item == Items.AIR) {
                throw BridgeException.badArgs("unknown item: " + name);
            }
            return item;
        }

        static int integer(JsonObject args, String key, int fallback, int min, int max) {
            if (!args.has(key)) {
                return fallback;
            }
            if (args.get(key) instanceof JsonPrimitive p && p.isNumber() && p.getAsDouble() == p.getAsInt()
                    && p.getAsInt() >= min && p.getAsInt() <= max) {
                return p.getAsInt();
            }
            throw BridgeException.badArgs(key + " must be a whole number from " + min + " to " + max);
        }

        static BlockPos pos(JsonObject args, String key) {
            if (args.get(key) instanceof JsonArray a && a.size() == 3) {
                double[] v = new double[3];
                for (int i = 0; i < 3; i++) {
                    if (!(a.get(i) instanceof JsonPrimitive p && p.isNumber()) || !(Math.abs(a.get(i).getAsDouble()) < 3.0e7)) {
                        throw BridgeException.badArgs(key + " must be [x, y, z]");
                    }
                    v[i] = a.get(i).getAsDouble();
                }
                return BlockPos.containing(new Vec3(v[0], v[1], v[2]));
            }
            throw BridgeException.badArgs(key + " must be [x, y, z]");
        }
    }

    // ---- portals ----

    /** The keys of the body, for the last steps into a portal, where Baritone does not go. */
    Body body;

    private record Seen(Vec3 pos, ResourceKey<Level> dim, long ms) {}

    private final Map<String, Seen> seen = new HashMap<>();

    /** A follow calls this in every tick in which the player is in sight. */
    void saw(Player who) {
        seen.put(who.getGameProfile().getName().toLowerCase(), new Seen(who.position(), who.level().dimension(), System.currentTimeMillis()));
    }

    /**
     * A player she follows went out of sight. When that happened in a portal, and the player is still on the server, she
     * goes through after them. @return null otherwise
     */
    Crossing crossAfter(String name) {
        Seen s = seen.get(name.toLowerCase());
        LocalPlayer p = self();
        if (s == null || s.dim() != p.level().dimension() || System.currentTimeMillis() - s.ms() > 5000 || mc.getConnection() == null
                || mc.getConnection().getPlayerInfo(name) == null) {
            return null;
        }
        for (Block b : List.of(Blocks.NETHER_PORTAL, Blocks.END_PORTAL)) {
            BlockPos q = Portal.near(p.level(), s.pos(), 1.5, b);
            if (q != null) {
                seen.remove(name.toLowerCase());
                return new Crossing(q, b);
            }
        }
        return null;
    }

    static BridgeException noPortal(LocalPlayer p, ResourceKey<Level> to, Block kind) {
        JsonObject evidence = new JsonObject();
        evidence.addProperty("dim", Portal.name(p.level().dimension()));
        evidence.addProperty("to", Portal.name(to));
        evidence.addProperty("need", SnapshotCollector.shortName(BuiltInRegistries.BLOCK.getKey(kind)));
        if (kind == Blocks.NETHER_PORTAL) {
            evidence.addProperty("obsidian", Menus.count(p, s -> s.is(Items.OBSIDIAN)));
            evidence.addProperty("canBuild", PortalBuild.canBuild(p));
            return new BridgeException("NO_PORTAL", "ask_player",
                    "she knows no nether portal here; ask the player before build_portal with confirmed: true", evidence);
        }
        return new BridgeException("NO_PORTAL", "ask_player", p.level().dimension() == Level.END
                ? "no exit portal: it opens only after the dragon is dead" : "she knows no end portal in this world", evidence);
    }

    /** Walks into a portal like a player, waits for the other side, and steps out of the portal there. */
    final class Crossing {
        private static final int WAIT_TICKS = 20 * 6; // a nether portal takes 4 s
        private int backOff;
        private int backOffs;
        private final BlockPos portal;
        private final Block block;
        private final ResourceKey<Level> from;
        private final Restart restart = new Restart();

        /** Came out of the End: at her own spawn point, which may be far from the player's. */
        boolean leftEnd() {
            return from == Level.END && self().level().dimension() != Level.END;
        }
        private boolean entering;
        private int ticks;
        private BlockPos arrived;
        private int outTicks;

        Crossing(BlockPos portal, Block block) {
            this.portal = portal;
            this.block = block;
            from = self().level().dimension();
        }

        void start() {
            entering = false;
            ticks = 0;
            if (arrived != null) {
                stepOut(arrived);
                return;
            }
            prepareTrip(false);
            settings.allowBreak.value = false; // the frame is somebody's
            head(new GoalNear(portal, block == Blocks.NETHER_PORTAL ? 1 : 2), false);
        }

        /** @return true once she is on the other side and out of the portal */
        boolean tick() {
            LocalPlayer p = self();
            if (arrived == null && p.level().dimension() != from) {
                arrived = Terrain.feet(p);
                body.setPath(null);
                outTicks = 0;
                stepOut(arrived); // standing in it she would be sent back
            }
            if (backOff > 0) { // the portal does nothing while she is still on cooldown from the last one: out, and in again
                backOff--;
                if (!Portal.inside(p, block) && !baritone.getCustomGoalProcess().isActive() || backOff == 0) {
                    backOff = 0;
                    start();
                }
                return false;
            }
            if (arrived != null) {
                return ++outTicks > 100 || !Portal.insideAny(p) && !baritone.getCustomGoalProcess().isActive() || outTicks > 20 && !Portal.insideAny(p);
            }
            if (++ticks > 20 * 120) {
                throw noPath(portal);
            }
            if (Portal.inside(p, block)) {
                if (!entering) {
                    entering = true;
                    stop();
                }
                body.setPath(null);
                body.hold(false, false, false);
                if (++outTicks > WAIT_TICKS) {
                    if (++backOffs > 3) {
                        throw new BridgeException("NAV_STUCK", "retry", "stood in the portal and nothing happened");
                    }
                    outTicks = 0;
                    entering = false;
                    backOff = 20 * 4;
                    stepOut(Terrain.feet(p));
                }
                return false;
            }
            outTicks = 0;
            double d = portal.getBottomCenter().subtract(p.position()).horizontalDistance();
            if (!entering && (d < 2.8 && Math.abs(portal.getY() - p.getY()) < 1.5 || !baritone.getCustomGoalProcess().isActive())) {
                if (d >= 2.8 || Math.abs(portal.getY() - p.getY()) >= 1.5) {
                    if (restart.retry(this::start)) {
                        return false;
                    }
                    throw noPath(portal);
                }
                entering = true;
                stop();
            }
            if (entering) {
                if (!body.hasPath()) {
                    body.setPath(List.of(portal));
                }
                body.followPath(p, p.isInWater());
                body.endTick(p);
                if (ticks % 60 == 0 && !Portal.inside(p, block)) {
                    body.setPath(null); // went past it: try once more
                }
            }
            return false;
        }

        /** Out of the portal, even when the only way out is to dig or to put a block over lava, as a player would. */
        private void stepOut(BlockPos from) {
            prepareWalk(true);
            settings.allowBreakAnyway.value = new ArrayList<>(naturalGround());
            baritone.getCustomGoalProcess().setGoalAndPath(new GoalRunAway(3, from));
        }

        /** A reflex had the body: walk up to it again. */
        void interrupted() {
            if (arrived == null && entering) {
                entering = false;
                body.setPath(null);
            }
        }
    }

    /** goto with dim: through as many portals as it takes, then to pos there, if one is given. */
    private final class Travel extends Task {
        private final ResourceKey<Level> to;
        private final BlockPos target;
        private final int range;
        private final boolean dig;
        private final List<String> through = new ArrayList<>();
        private Crossing crossing;
        private GoTo after;

        Travel(JsonObject args) {
            to = Portal.dim(Args.string(args, "dim"));
            target = args.has("pos") ? Args.pos(args, "pos") : null;
            range = Args.integer(args, "range", 1, 0, 64);
            dig = digging(args);
        }

        @Override
        void start() {
            if (after != null) {
                after.start();
            } else if (crossing != null) {
                crossing.start();
            } else {
                next();
            }
        }

        private void next() {
            LocalPlayer p = self();
            if (p.level().dimension() == to) {
                if (target != null) {
                    after = new GoTo(target, range, dig);
                    after.start();
                }
                return;
            }
            Block kind = Portal.toward(p.level().dimension(), to);
            List<BlockPos> found = Portal.find(baritone, p, kind, 1);
            if (found.isEmpty()) {
                throw noPortal(p, to, kind);
            }
            crossing = new Crossing(found.getFirst(), kind);
            crossing.start();
        }

        @Override
        JsonObject tick() {
            if (after != null) {
                JsonObject r = after.tick();
                if (r != null) {
                    r.addProperty("dim", Portal.name(to));
                    r.add("through", through());
                }
                return r;
            }
            if (crossing != null) {
                if (!crossing.tick()) {
                    return null;
                }
                through.add(Portal.name(self().level().dimension()));
                crossing = null;
                next();
                return null;
            }
            if (self().level().dimension() != to) {
                next();
                return null;
            }
            JsonObject o = new JsonObject();
            o.add("pos", SnapshotCollector.pos(Terrain.feet(self())));
            o.addProperty("dim", Portal.name(to));
            o.add("through", through());
            return o;
        }

        private JsonArray through() {
            JsonArray a = new JsonArray();
            through.forEach(a::add);
            return a;
        }

        @Override
        void interrupted() {
            if (crossing != null) {
                crossing.interrupted();
            }
        }

        @Override
        void end() {
            body.setPath(null);
        }

        @Override
        int defaultTimeoutSec() {
            return target == null ? 300 : 600;
        }
    }
    /**
     * Following a player on the water: gets into the player's boat when there is a seat, out of it when the player
     * gets out, and takes her own boat (or a free one) after a player who rows away over a lake.
     */
    final class Afloat {
        private BoatTrip trip;
        private int boardTicks;
        private int wait;

        /** @return true while this moves her instead of the follow */
        boolean tick(Player master) {
            LocalPlayer p = self();
            if (trip != null) {
                if (trip.tick()) {
                    trip = null;
                    wait = 100;
                }
                return trip != null;
            }
            if (p.getVehicle() instanceof net.minecraft.world.entity.vehicle.Boat b) {
                if (master.getVehicle() != b) {
                    body.sneak(true); // the player got out: so does she
                }
                boardTicks = 0;
                return true;
            }
            if (wait > 0) {
                wait--;
            }
            if (master.getVehicle() instanceof net.minecraft.world.entity.vehicle.Boat b && b.getPassengers().size() < 2 && p.distanceTo(b) < 4 && boardTicks < 60) {
                if (boardTicks++ == 0) {
                    stop();
                }
                if (boardTicks % 8 == 1) {
                    Body.lookAt(p, b.position().add(0, 0.3, 0));
                    mc.gameMode.interact(p, b, net.minecraft.world.InteractionHand.MAIN_HAND);
                }
                return true;
            }
            if (!(master.getVehicle() instanceof net.minecraft.world.entity.vehicle.Boat)) {
                boardTicks = 0;
            } else if (wait == 0 && p.distanceTo(master) > 12 && !p.isInWater()) {
                wait = 100;
                trip = BoatTrip.chase(BaritoneAdapter.this, body, p, master);
                if (trip != null) {
                    stop();
                    trip.start();
                    return true;
                }
            }
            return false;
        }

        void interrupted() {
            trip = null;
        }
    }
    /** Flies to a place with the elytra and rockets she has, then walks the rest. */
    private final class Fly extends Task {
        private final BlockPos target;
        private final int range;
        private Flight flight;
        private GoTo walk;
        private JsonObject flown;

        Fly(BlockPos target, int range) {
            this.target = target;
            this.range = range;
            Flight.check(self());
        }

        @Override
        void start() {
            if (walk != null) {
                walk.start();
                return;
            }
            stop();
            if (flight == null) {
                Vec3 to = Vec3.atBottomCenterOf(target);
                flight = new Flight(body, () -> to, () -> true);
                flight.start();
            }
        }

        @Override
        JsonObject tick() {
            if (walk != null) {
                JsonObject r = walk.tick();
                if (r != null) {
                    r.add("flight", flown);
                }
                return r;
            }
            if (!flight.tick()) {
                return null;
            }
            flown = flight.describe();
            if (Terrain.feet(self()).distSqr(target) > (range + 1) * (range + 1)) {
                walk = new GoTo(target, range, false, false);
                walk.start();
                return null;
            }
            JsonObject r = arrived(target);
            r.add("flight", flown);
            return r;
        }

        @Override
        void end() {
            if (flight != null) {
                flight.end();
            }
        }

        @Override
        int defaultTimeoutSec() {
            return 600;
        }
    }

    /** Following a player who flies off with an elytra: she flies after them if she can, and lands where they land. */
    final class Aloft {
        private Flight flight;
        private Vec3 last;
        private boolean landed;
        private int wait;

        /** @return true while this moves her instead of the follow */
        boolean tick(Player master) {
            if (master != null) {
                last = master.position();
                landed = !master.isFallFlying();
            }
            if (flight != null) {
                if (flight.tick()) {
                    flight = null;
                    wait = 60;
                    stop();
                }
                return flight != null;
            }
            if (wait > 0) {
                wait--;
                return false;
            }
            LocalPlayer p = self();
            if (master != null && master.isFallFlying() && p.distanceTo(master) > 12 && Flight.canFly(p) && !p.isPassenger()) {
                stop();
                flight = new Flight(body, () -> last, () -> landed);
                flight.start();
                return true;
            }
            return false;
        }

        void end() {
            if (flight != null) {
                flight.end();
                flight = null;
            }
        }
    }
}