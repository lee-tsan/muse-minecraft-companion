package com.dahye.bridge;

import baritone.api.pathing.goals.GoalRunAway;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Predicate;
import java.util.stream.StreamSupport;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.component.DataComponents;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.contents.TranslatableContents;
import net.minecraft.network.protocol.game.ServerboundPlayerCommandPacket;
import net.minecraft.tags.ItemTags;
import net.minecraft.world.Container;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.AbstractFurnaceMenu;
import net.minecraft.world.inventory.ClickType;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.BlockItem;
import net.minecraft.world.item.Equipable;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.StandingAndWallBlockItem;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.crafting.CraftingRecipe;
import net.minecraft.world.item.crafting.Ingredient;
import net.minecraft.world.item.crafting.RecipeHolder;
import net.minecraft.world.item.crafting.RecipeType;
import net.minecraft.world.item.crafting.ShapedRecipe;
import net.minecraft.world.item.crafting.SingleRecipeInput;
import net.minecraft.world.item.crafting.SmeltingRecipe;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.ChestBlock;
import net.minecraft.world.level.block.entity.BlockEntity;
import net.minecraft.world.level.block.entity.EnderChestBlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.ChestType;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.BlockHitResult;

/**
 * What Baritone cannot do: chests, crafting, smelting, handing over items, sleeping and single clicks.
 *
 * <p>A reflex may close a menu at any moment, so every task looks at the real state in each tick and simply starts the
 * current step again. Amounts are always counted from the inventory, never remembered.
 */
final class VanillaActions {
    private static final double REACH = 4.4;
    private static final int SEARCH = 24;

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private String bedAnswer;

    VanillaActions(BaritoneAdapter baritone) {
        this.baritone = baritone;
    }

    /** The server explains above the hotbar why a bed refused. */
    void onOverlay(Component message) {
        if (message.getContents() instanceof TranslatableContents t) {
            bedAnswer = t.getKey();
        }
    }

    /** @return null when the command belongs to Baritone */
    BaritoneAdapter.Task create(String cmd, JsonObject args) {
        return switch (cmd) {
            case "sort_chests" -> new SortChests(args);
            case "take" -> new Transfer(args, false);
            case "store" -> new Transfer(args, true);
            case "give_item" -> new Give(args);
            case "craft" -> new Craft(BaritoneAdapter.Args.item(args, "item"), BaritoneAdapter.Args.integer(args, "count", 1, 1, 2304));
            case "smelt" -> new Smelt(args);
            case "sleep" -> new Sleep(args);
            case "eat" -> new Eat(args);
            case "equip" -> new Equip(args);
            case "use_item" -> new Use(args);
            case "dig_block" -> new Dig(BaritoneAdapter.Args.pos(args, "pos"), true);
            case "gather" -> Pick.of(baritone, this, args);
            case "harvest" -> new Farm.Harvest(baritone, this, args);
            case "plant" -> new Farm.Plant(baritone, this, args);
            case "bone_meal" -> new Farm.Grow(baritone, this, args);
            case "enchant" -> new Enchant(args);
            case "place_block" -> place(args);
            case "build_portal" -> PortalBuild.of(args);
            case "build_schematic" -> baritone.schematic(args, this);
            default -> null;
        };
    }

    private BaritoneAdapter.Task place(JsonObject args) {
        Item item = BaritoneAdapter.Args.item(args, "item");
        BlockPos pos = BaritoneAdapter.Args.pos(args, "pos");
        if (!(item instanceof BlockItem block)) {
            throw BridgeException.badArgs(name(item) + " is not a block");
        }
        return new Place(block, pos, args.has("state") ? Placement.parse(block, args.get("state")) : null, BaritoneAdapter.Args.flag(args, "climb"));
    }

    /** For a building: puts a block there in the wanted direction, and may stack up blocks to get there. */
    BaritoneAdapter.Task placeDirected(BlockItem item, BlockPos pos, Predicate<BlockState> wanted) {
        return new Place(item, pos, wanted, true);
    }

    /** Breaks a block, and digs a way there when needed. */
    BaritoneAdapter.Task dig(BlockPos pos) {
        return new Dig(pos, true);
    }

    /** Breaks a block reached on foot, and goes on at once: the drops are collected later. */
    BaritoneAdapter.Task digQuick(BlockPos pos) {
        Dig d = new Dig(pos, false);
        d.waitForDrops = false;
        return d;
    }

    /** Breaks a block only if it can be reached from here on foot. */
    BaritoneAdapter.Task digByHand(BlockPos pos) {
        return new Dig(pos, false);
    }

    BaritoneAdapter.Task putBack(BlockItem item, BlockPos pos, Predicate<BlockState> wanted) {
        return new Place(item, pos, wanted, false);
    }

    private LocalPlayer self() {
        return mc.player;
    }

    private static String name(Item item) {
        return SnapshotCollector.item(new ItemStack(item));
    }

    private static JsonArray need(Map<String, Integer> items) {
        JsonArray a = new JsonArray();
        items.forEach((item, count) -> {
            JsonObject o = new JsonObject();
            o.addProperty("item", item);
            o.addProperty("count", count);
            a.add(o);
        });
        return a;
    }

    private static BridgeException missing(String msg, Map<String, Integer> items) {
        JsonObject evidence = new JsonObject();
        evidence.add("need", need(items));
        return new BridgeException("MISSING_MATERIAL", "prereq", msg, evidence);
    }

    static BridgeException missing(Item item, int count) {
        return missing("not enough " + name(item), Map.of(name(item), count));
    }

    private static BridgeException full(JsonObject evidence) {
        return new BridgeException("INV_FULL", "prereq", "no room in the inventory", evidence);
    }

    private static BridgeException mismatch(String msg, JsonObject evidence) {
        return new BridgeException("VERIFY_MISMATCH", "retry", msg, evidence);
    }

    private static BridgeException blocked(String msg) {
        return new BridgeException("CHEST_BLOCKED", "ask_player", msg);
    }

    /** The nearest matching block around the player, or null. */
    private BlockPos nearest(Predicate<BlockPos> wanted) {
        BlockPos c = Terrain.feet(self());
        return StreamSupport.stream(BlockPos.betweenClosed(c.offset(-SEARCH, -8, -SEARCH), c.offset(SEARCH, 8, SEARCH)).spliterator(), false)
                .filter(wanted).map(BlockPos::immutable).min((a, b) -> Double.compare(a.distSqr(c), b.distSqr(c))).orElse(null);
    }

    /** A task that leaves no menu open and walks on its own. */
    private abstract class Work extends BaritoneAdapter.Task {
        @Override
        void end() {
            Menus.leave(self());
        }

        @Override
        boolean isMovement() {
            return baritone.walking();
        }
    }

    /** Walks to a block and opens its menu, as often as needed. */
    private final class Opener {
        private static final int TRIES = 3;
        private final BlockPos pos;
        private final Reach reach;
        private AbstractContainerMenu menu;
        private int tries;
        private int wait;

        Opener(BlockPos pos) {
            this.pos = pos;
            reach = new Reach(baritone, pos, REACH, Reach.at(pos));
        }

        /** @return the menu with its real content, or null while it is still on its way */
        AbstractContainerMenu tick() {
            LocalPlayer p = self();
            AbstractContainerMenu now = p.containerMenu;
            if (now != p.inventoryMenu) {
                if (now == menu) {
                    return menu;
                }
                if (tries == 0) {
                    p.closeContainer(); // not opened by this task
                } else if (now.getStateId() != 0) { // the content came
                    menu = now;
                    tries = 0;
                    return menu;
                } else if (--wait < -60) {
                    throw Menus.Sync.timeout();
                }
                return null;
            }
            menu = null;
            if (--wait > 0) {
                return null;
            }
            BlockHitResult hit = reach.tick();
            if (hit == null) {
                return null;
            }
            if (tries++ == TRIES) {
                throw blocked(SnapshotCollector.name(p.level().getBlockState(pos)) + " does not open");
            }
            mc.gameMode.useItemOn(p, InteractionHand.MAIN_HAND, hit);
            p.swing(InteractionHand.MAIN_HAND);
            wait = 20;
            return null;
        }
    }

    // ---- chests ----

    private static boolean isContainer(Level level, BlockPos pos) {
        BlockEntity be = level.getBlockEntity(pos);
        return be instanceof Container || be instanceof EnderChestBlockEntity;
    }

    /** Both halves of a double chest share one content, so they also share one position: the smaller one. */
    private static BlockPos mainHalf(Level level, BlockPos pos) {
        BlockState s = level.getBlockState(pos);
        if (s.getBlock() instanceof ChestBlock && s.getValue(ChestBlock.TYPE) != ChestType.SINGLE) {
            BlockPos other = pos.relative(ChestBlock.getConnectedDirection(s));
            return other.compareTo(pos) < 0 ? other : pos;
        }
        return pos;
    }

    private JsonObject container(BlockPos pos, AbstractContainerMenu menu) {
        Map<String, Integer> counts = new TreeMap<>();
        boolean full = true;
        for (Slot slot : Menus.other(menu, self())) {
            ItemStack s = slot.getItem();
            if (!s.isEmpty()) {
                counts.merge(SnapshotCollector.item(s), s.getCount(), Integer::sum);
            }
            full &= !s.isEmpty() && s.getCount() >= slot.getMaxStackSize(s);
        }
        JsonObject items = new JsonObject();
        counts.forEach(items::addProperty);
        JsonObject o = new JsonObject();
        o.add("pos", SnapshotCollector.pos(mainHalf(self().level(), pos)));
        o.addProperty("name", SnapshotCollector.name(self().level().getBlockState(pos)));
        o.add("items", items);
        o.addProperty("full", full);
        return o;
    }

    /** take and store. */
    private final class Transfer extends Work {
        private final boolean store;
        private final BlockPos pos;
        private final Set<Item> items = new HashSet<>();
        private final int count;
        private final Opener opener;
        private final Menus.Sync sync = new Menus.Sync();
        private int before;
        private int expected = -1; // nothing clicked yet
        private int mismatches;

        Transfer(JsonObject args, boolean store) {
            this.store = store;
            pos = BaritoneAdapter.Args.pos(args, "pos");
            if (!(args.get("items") instanceof JsonArray a) || a.isEmpty() || a.size() > 256) {
                throw BridgeException.badArgs("items must be a list of 1 to 256 items");
            }
            for (JsonElement e : a) {
                items.add(BaritoneAdapter.Args.item(e instanceof JsonPrimitive p ? p.getAsString() : ""));
            }
            count = BaritoneAdapter.Args.integer(args, "count", 2304, 1, 2304);
            opener = new Opener(pos);
        }

        private boolean wanted(ItemStack s) {
            return items.contains(s.getItem());
        }

        /** How many items went the right way since the start. */
        private int moved() {
            int now = Menus.count(self(), this::wanted);
            return store ? before - now : now - before;
        }

        @Override
        void start() {
            before = Menus.count(self(), this::wanted);
        }

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            if (Reach.loaded(p.level(), pos) && !isContainer(p.level(), pos)) {
                throw new BridgeException("NO_CHEST", "ask_player", "there is no container at " + pos.toShortString());
            }
            if (sync.pending() && !sync.done()) {
                return null;
            }
            AbstractContainerMenu menu = opener.tick();
            if (menu == null) {
                expected = -1; // closed before the check, so do it all again
                return null;
            }
            List<Slot> from = store ? Menus.own(menu, p) : Menus.other(menu, p);
            List<Slot> to = store ? Menus.other(menu, p) : Menus.own(menu, p);
            int moved = moved();
            if (expected < 0) { // the content is real, so click
                int clicked = moved;
                for (Slot slot : from) {
                    if (clicked < count && wanted(slot.getItem())) {
                        clicked += Menus.move(menu, slot, count - clicked, to);
                    }
                }
                expected = Math.max(0, clicked);
                sync.request(menu);
                return null;
            }
            JsonObject evidence = new JsonObject();
            evidence.addProperty(store ? "stored" : "gained", moved);
            evidence.add("container", container(pos, menu));
            if (moved < expected) {
                if (++mismatches > 2) {
                    throw mismatch("the server did not accept the clicks", evidence);
                }
                expected = -1;
                return null;
            }
            if (moved >= count) {
                return evidence;
            }
            if (Menus.count(from, this::wanted) > 0) { // there was more, but no room
                if (store) {
                    throw new BridgeException("CHEST_FULL", "ask_player", "no more room in the container", evidence);
                }
                throw full(evidence);
            }
            if (moved <= 0) {
                evidence.add("need", need(Map.of(name(items.iterator().next()), count)));
                throw new BridgeException("MISSING_MATERIAL", "prereq", "none of these items are " + (store ? "in the inventory" : "in the container"), evidence);
            }
            return evidence;
        }
    }

    /**
     * Sorts the chests and barrels around her so that each kind of item is in one place: every kind goes to the chest that
     * already holds the most of it. She opens each one to see what is in it, then carries the rest over, one kind at a
     * time. Her own things stay in her bag. Ender chests, shulker boxes and anything in a protected area are left alone.
     */
    private final class SortChests extends Work {
        private record Move(BlockPos from, BlockPos to, String item, int count) {}

        private final List<BlockPos> chests = new ArrayList<>();
        private final List<Map<String, Integer>> contents = new ArrayList<>();
        private final java.util.ArrayDeque<Move> moves = new java.util.ArrayDeque<>();
        private final Map<String, Integer> moved = new TreeMap<>();
        private final List<String> skipped = new ArrayList<>();
        private Opener survey;
        private int surveyed;
        private Move move;
        private Transfer step;
        private boolean storing;
        private int carried;

        SortChests(JsonObject args) {
            LocalPlayer p = self();
            BlockPos c = args.has("pos") ? BaritoneAdapter.Args.pos(args, "pos") : Terrain.feet(p);
            int r = BaritoneAdapter.Args.integer(args, "range", 8, 1, 16);
            List<net.minecraft.world.level.levelgen.structure.BoundingBox> keep = Built.areas(args);
            Set<BlockPos> seen = new HashSet<>();
            for (BlockPos q : BlockPos.betweenClosed(c.offset(-r, -4, -r), c.offset(r, 4, r))) {
                BlockEntity be = p.level().getBlockEntity(q);
                if (!(be instanceof net.minecraft.world.level.block.entity.ChestBlockEntity || be instanceof net.minecraft.world.level.block.entity.BarrelBlockEntity)
                        || Built.inside(keep, q)) {
                    continue;
                }
                BlockPos main = mainHalf(p.level(), q.immutable());
                if (seen.add(main)) {
                    chests.add(main);
                }
            }
            chests.sort(Comparator.comparingDouble(q -> q.distSqr(c)));
            if (chests.size() < 2) {
                throw new BridgeException("NO_CHEST", "ask_player", chests.isEmpty() ? "no chest around here" : "only one chest around here: nothing to sort between");
            }
            if (chests.size() > 24) {
                chests.subList(24, chests.size()).clear();
            }
        }

        @Override
        void start() {
            if (survey == null && surveyed < chests.size()) {
                survey = new Opener(chests.get(surveyed));
            }
        }

        @Override
        JsonObject progress() {
            JsonObject o = new JsonObject();
            o.addProperty("chests", chests.size());
            o.addProperty("looked", surveyed);
            o.addProperty("movesLeft", moves.size() + (move == null ? 0 : 1));
            return o;
        }

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            if (surveyed < chests.size()) {
                if (survey == null) {
                    survey = new Opener(chests.get(surveyed));
                }
                AbstractContainerMenu menu = survey.tick();
                if (menu == null) {
                    return null;
                }
                Map<String, Integer> in = new TreeMap<>();
                for (Slot slot : Menus.other(menu, p)) {
                    ItemStack s = slot.getItem();
                    if (!s.isEmpty() && !(s.getItem() instanceof BlockItem bi && bi.getBlock() instanceof net.minecraft.world.level.block.ShulkerBoxBlock)) {
                        in.merge(SnapshotCollector.item(s), s.getCount(), Integer::sum);
                    }
                }
                contents.add(in);
                p.closeContainer();
                survey = null;
                if (++surveyed == chests.size()) {
                    plan();
                }
                return null;
            }
            while (true) {
                if (move == null) {
                    move = moves.poll();
                    if (move == null) {
                        return evidence();
                    }
                    storing = false;
                    step = transfer(move.from(), move.item(), move.count(), false);
                    step.start();
                }
                JsonObject r;
                try {
                    r = step.tick();
                } catch (BridgeException e) {
                    if (!storing) {
                        skipped.add(move.item() + " from " + move.from().toShortString() + ": " + e.code);
                        move = null;
                        continue;
                    }
                    if ("CHEST_FULL".equals(e.code) && !move.to().equals(move.from())) {
                        // no room where it belongs: back where it was
                        skipped.add(move.item() + " to " + move.to().toShortString() + ": full");
                        move = new Move(move.from(), move.from(), move.item(), carried);
                        step = transfer(move.to(), move.item(), carried, true);
                        step.start();
                        return null;
                    }
                    throw e;
                }
                if (r == null) {
                    return null;
                }
                Menus.leave(p);
                if (!storing) {
                    carried = r.get("gained").getAsInt();
                    storing = true;
                    step = transfer(move.to(), move.item(), carried, true);
                    step.start();
                    return null;
                }
                if (!move.to().equals(move.from())) {
                    moved.merge(move.item(), r.get("stored").getAsInt(), Integer::sum);
                }
                move = null;
                return null;
            }
        }

        private Transfer transfer(BlockPos pos, String item, int count, boolean store) {
            JsonObject a = new JsonObject();
            a.add("pos", SnapshotCollector.pos(pos));
            JsonArray items = new JsonArray();
            items.add(item);
            a.add("items", items);
            a.addProperty("count", Math.max(1, Math.min(2304, count)));
            return new Transfer(a, store);
        }

        /** Every kind goes to the chest with the most of it; from the others, the whole of it. */
        private void plan() {
            Map<String, Integer> home = new TreeMap<>();
            for (int i = 0; i < contents.size(); i++) {
                for (Map.Entry<String, Integer> e : contents.get(i).entrySet()) {
                    Integer h = home.get(e.getKey());
                    if (h == null || contents.get(h).get(e.getKey()) < e.getValue()) {
                        home.put(e.getKey(), i);
                    }
                }
            }
            for (int i = 0; i < contents.size(); i++) {
                for (Map.Entry<String, Integer> e : contents.get(i).entrySet()) {
                    int h = home.get(e.getKey());
                    if (h != i) {
                        moves.add(new Move(chests.get(i), chests.get(h), e.getKey(), e.getValue()));
                    }
                }
            }
        }

        private JsonObject evidence() {
            JsonObject o = new JsonObject();
            o.addProperty("chests", chests.size());
            JsonObject m = new JsonObject();
            moved.forEach(m::addProperty);
            o.add("moved", m);
            JsonArray s = new JsonArray();
            skipped.forEach(s::add);
            o.add("skipped", s);
            return o;
        }

        @Override
        int defaultTimeoutSec() {
            return 600;
        }
    }

    // ---- crafting ----

    /** The items that may be used up: nothing damaged, enchanted or named. */
    private static final class Pool {
        private static final class Group {
            final ItemStack kind;
            int left;

            Group(ItemStack kind) {
                this.kind = kind;
            }
        }

        private final List<Group> groups = new ArrayList<>();

        Pool(LocalPlayer p) {
            for (ItemStack s : p.getInventory().items) {
                if (usable(s)) {
                    Group g = groups.stream().filter(x -> ItemStack.isSameItemSameComponents(x.kind, s)).findFirst().orElse(null);
                    if (g == null) {
                        groups.add(g = new Group(s.copyWithCount(1)));
                    }
                    g.left += s.getCount();
                }
            }
        }

        static boolean usable(ItemStack s) {
            return !s.isEmpty() && !s.isDamaged() && !s.isEnchanted() && !s.has(DataComponents.CUSTOM_NAME);
        }

        /** The ingredients with the fewest choices first, as indexes. */
        private List<Integer> order(List<Ingredient> ingredients) {
            List<Integer> order = new ArrayList<>();
            for (int i = 0; i < ingredients.size(); i++) {
                if (!ingredients.get(i).isEmpty()) {
                    order.add(i);
                }
            }
            order.sort(java.util.Comparator.comparingLong(i -> groups.stream().filter(g -> ingredients.get(i).test(g.kind)).count()));
            return order;
        }

        private Group best(Ingredient ingredient) {
            return groups.stream().filter(g -> g.left > 0 && ingredient.test(g.kind)).max(java.util.Comparator.comparingInt(g -> g.left)).orElse(null);
        }

        /** Uses up the ingredients for this many crafts. @return what is missing */
        Map<String, Integer> take(List<Ingredient> ingredients, int crafts) {
            Map<String, Integer> missing = new TreeMap<>();
            for (int i : order(ingredients)) {
                int todo = crafts;
                for (Group g = best(ingredients.get(i)); todo > 0 && g != null; g = best(ingredients.get(i))) {
                    int part = Math.min(todo, g.left);
                    g.left -= part;
                    todo -= part;
                }
                if (todo > 0) {
                    ItemStack[] options = ingredients.get(i).getItems();
                    missing.merge(options.length == 0 ? "unknown" : SnapshotCollector.item(options[0]), todo, Integer::sum);
                }
            }
            return missing;
        }

        /** One kind of item for every ingredient, enough for n crafts at once. Null when that does not work out. */
        ItemStack[] assign(List<Ingredient> ingredients, int n) {
            ItemStack[] out = new ItemStack[ingredients.size()];
            for (int i : order(ingredients)) {
                Group g = best(ingredients.get(i));
                if (g == null || g.left < n || g.kind.getMaxStackSize() < n) {
                    return null;
                }
                g.left -= n;
                out[i] = g.kind;
            }
            return out;
        }
    }

    private static int sum(Map<String, Integer> m) {
        return m.values().stream().mapToInt(Integer::intValue).sum();
    }

    private List<CraftingRecipe> recipes(Item item) {
        var access = mc.level.registryAccess();
        return mc.getConnection().getRecipeManager().getAllRecipesFor(RecipeType.CRAFTING).stream().map(RecipeHolder::value)
                .filter(r -> !r.isSpecial() && !r.isIncomplete() && r.getResultItem(access).is(item)).toList();
    }

    /** A task at a workbench or furnace: uses one nearby, places one from the inventory or makes one. */
    private abstract class StationWork extends Work {
        private static final int MAX_STATIONS = 5;
        private final Block block;
        private final Set<BlockPos> rejected = new HashSet<>();
        BlockPos station;
        private Opener opener;
        private BaritoneAdapter.Task helper;
        private boolean made;

        StationWork(Block block) {
            this.block = block;
        }

        BlockPos findStation() {
            return nearest(q -> self().level().getBlockState(q).is(block) && !rejected.contains(q));
        }

        boolean hasStation() {
            return findStation() != null || self().getInventory().items.stream().anyMatch(s -> s.is(block.asItem()));
        }

        /** This one cannot be used. Look for another. */
        void reject() {
            rejected.add(station);
            station = null;
            if (self().containerMenu != self().inventoryMenu) {
                self().closeContainer();
            }
        }

        AbstractContainerMenu openStation() {
            if (helper != null) {
                if (helper.tick() == null) {
                    return null;
                }
                helper.end();
                helper = null;
            }
            if (station == null) {
                station = rejected.size() >= MAX_STATIONS ? null : findStation();
                if (station == null) {
                    if (self().getInventory().items.stream().anyMatch(s -> s.is(block.asItem()))) {
                        helper = new Place((BlockItem) block.asItem(), freeCell(), null, false);
                    } else if (made) {
                        throw missing(block.asItem(), 1);
                    } else {
                        made = true;
                        try {
                            helper = new Craft(block.asItem(), 1);
                        } catch (BridgeException e) {
                            throw missing(block.asItem(), 1);
                        }
                    }
                    helper.start();
                    return null;
                }
                opener = new Opener(station);
            }
            try {
                return opener.tick();
            } catch (BridgeException e) {
                if (!e.code.equals("NAV_NO_PATH") && !e.code.equals("CHEST_BLOCKED")) {
                    throw e;
                }
                reject();
                return null;
            }
        }

        @Override
        void end() {
            if (helper != null) {
                helper.end();
            }
            super.end();
        }

        /** A free place next to the body where a block can stand, best without walking. */
        private BlockPos freeCell() {
            LocalPlayer p = self();
            Level level = p.level();
            BlockPos feet = Terrain.feet(p);
            return StreamSupport.stream(BlockPos.betweenClosed(feet.offset(-3, -1, -3), feet.offset(3, 1, 3)).spliterator(), false)
                    .filter(q -> level.getBlockState(q).canBeReplaced() && !Terrain.isLiquid(level, q)
                            && !Terrain.open(level, q.below()) && level.getBlockState(q.below()).getMenuProvider(level, q.below()) == null
                            && level.getEntities(null, new AABB(q)).isEmpty()
                            && Reach.toPlace(q, (BlockItem) block.asItem(), s -> true).from(p.getEyePosition()) != null)
                    .map(BlockPos::immutable).min((a, b) -> Double.compare(a.distSqr(feet), b.distSqr(feet)))
                    .orElseThrow(() -> new BridgeException("NAV_NO_PATH", "ask_player", "no room here to place a " + name(block.asItem())));
        }
    }

    private final class Craft extends StationWork {
        private static final int RESULT_WAIT = 40;
        private final Item item;
        private final int count;
        private final CraftingRecipe recipe;
        private final int makes;
        private final boolean small;
        private final Menus.Sync sync = new Menus.Sync();
        private int before;
        private int waiting;
        private int failures;

        Craft(Item item, int count) {
            super(Blocks.CRAFTING_TABLE);
            this.item = item;
            this.count = count;
            CraftingRecipe best = null;
            Map<String, Integer> lacks = null;
            for (CraftingRecipe r : recipes(item)) {
                Map<String, Integer> m = new Pool(self()).take(r.getIngredients(), crafts(r, count));
                boolean better = best == null || sum(m) < sum(lacks)
                        || sum(m) == sum(lacks) && r.canCraftInDimensions(2, 2) && !best.canCraftInDimensions(2, 2);
                if (better) {
                    best = r;
                    lacks = m;
                }
            }
            if (best == null) {
                throw BridgeException.badArgs(name(item) + " cannot be crafted");
            }
            recipe = best;
            makes = makes(recipe);
            small = recipe.canCraftInDimensions(2, 2);
            if (!lacks.isEmpty()) {
                throw missing("not enough material for " + name(item), lacks);
            }
            if (!small && !hasStation()) {
                // The table must not use up what the order itself needs
                Pool pool = new Pool(self());
                pool.take(recipe.getIngredients(), crafts(recipe, count));
                if (recipes(Items.CRAFTING_TABLE).stream().noneMatch(r -> pool.take(r.getIngredients(), 1).isEmpty())) {
                    throw missing(Items.CRAFTING_TABLE, 1);
                }
            }
        }

        private int makes(CraftingRecipe r) {
            return Math.max(1, r.getResultItem(mc.level.registryAccess()).getCount());
        }

        private int crafts(CraftingRecipe r, int n) {
            return (n + makes(r) - 1) / makes(r);
        }

        @Override
        void start() {
            before = Menus.count(self(), s -> s.is(item));
        }

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            if (sync.pending() && !sync.done()) {
                return null;
            }
            AbstractContainerMenu menu;
            if (small) {
                menu = p.inventoryMenu;
                if (p.containerMenu != menu) {
                    p.closeContainer();
                    return null;
                }
            } else {
                menu = openStation();
                if (menu == null) {
                    waiting = 0;
                    return null;
                }
            }
            if (waiting > 0) {
                if (menu.getSlot(0).getItem().is(item)) {
                    waiting = 0;
                    Menus.click(menu, 0, 0, ClickType.QUICK_MOVE); // the server repeats this until the grid is empty
                    sync.request(menu);
                } else if (++waiting > RESULT_WAIT) {
                    waiting = 0;
                    if (++failures > 2) {
                        throw mismatch("the recipe gave no result", evidence());
                    }
                    Menus.emptyGrid(menu);
                    sync.request(menu);
                }
                return null;
            }
            if (menu.getSlot(0).getItem().is(item)) {
                throw full(evidence()); // the server stopped halfway
            }
            Menus.emptyGrid(menu); // such as empty buckets
            int todo = count - gained();
            if (todo <= 0) {
                return evidence();
            }
            fill(menu, crafts(recipe, todo));
            waiting = 1;
            return null;
        }

        private int gained() {
            return Menus.count(self(), s -> s.is(item)) - before;
        }

        private JsonObject evidence() {
            JsonObject o = new JsonObject();
            o.addProperty("item", name(item));
            o.addProperty("gained", gained());
            return o;
        }

        private void fill(AbstractContainerMenu menu, int crafts) {
            List<Ingredient> ingredients = recipe.getIngredients();
            ItemStack[] kinds = null;
            int n = Math.min(crafts, 64) + 1;
            while (kinds == null && --n > 0) {
                kinds = new Pool(self()).assign(ingredients, n);
            }
            if (kinds == null) {
                throw missing("not enough material for " + name(item), new Pool(self()).take(ingredients, crafts));
            }
            int grid = small ? 2 : 3;
            int width = recipe instanceof ShapedRecipe s ? s.getWidth() : grid;
            for (int i = 0; i < kinds.length; i++) {
                if (kinds[i] == null) {
                    continue;
                }
                ItemStack kind = kinds[i];
                Slot target = menu.getSlot(1 + i % width + i / width * grid);
                int todo = n;
                for (Slot slot : Menus.own(menu, self())) {
                    if (todo > 0 && ItemStack.isSameItemSameComponents(slot.getItem(), kind)) {
                        todo -= Menus.move(menu, slot, todo, List.of(target));
                    }
                }
            }
        }

        @Override
        int defaultTimeoutSec() {
            return 180 + count / 16;
        }
    }

    // ---- furnace ----

    /**
     * enchant: one item at the nearest enchanting table, with the dearest offer she can pay in levels and lapis (or the one
     * asked for). The table shows the three offers only after both the item and the lapis lie in it.
     */
    private final class Enchant extends StationWork {
        private final Item item;
        private final int option; // 0 means the best she can pay
        private final Menus.Sync sync = new Menus.Sync();
        private int phase; // 0 put in, 1 wait for the offers, 2 wait for the enchantment, 3 take out
        private int ticks;
        private int levels;
        private int cost;
        private final int[] costs = new int[3];

        Enchant(JsonObject args) {
            super(Blocks.ENCHANTING_TABLE);
            item = BaritoneAdapter.Args.item(args, "item");
            option = BaritoneAdapter.Args.integer(args, "option", 0, 0, 3);
            if (Menus.count(self(), this::fits) == 0) {
                if (Menus.count(self(), s -> s.is(item)) > 0) {
                    throw BridgeException.badArgs(name(item) + " cannot be enchanted, or is enchanted already");
                }
                throw missing(item, 1);
            }
            if (Menus.count(self(), s -> s.is(Items.LAPIS_LAZULI)) == 0) {
                throw missing(Items.LAPIS_LAZULI, option == 0 ? 1 : option);
            }
            if (self().experienceLevel < 1 && !self().isCreative()) {
                throw lowXp(0, 1);
            }
            if (findStation() == null) {
                throw missing(Items.ENCHANTING_TABLE, 1); // she would not make one herself: it takes diamonds and obsidian
            }
        }

        private boolean fits(ItemStack s) {
            return s.is(item) && s.isEnchantable() && s.getCount() == 1;
        }

        private BridgeException lowXp(int need, int option) {
            JsonObject e = new JsonObject();
            e.addProperty("levels", self().experienceLevel);
            e.addProperty("need", need);
            e.addProperty("option", option);
            return new BridgeException("NOT_ENOUGH_XP", "prereq", "she has " + self().experienceLevel + " levels, the offer needs " + need, e);
        }

        @Override
        void start() {
            levels = self().experienceLevel;
        }

        @Override
        JsonObject tick() {
            if (sync.pending() && !sync.done()) {
                return null;
            }
            if (!(openStation() instanceof net.minecraft.world.inventory.EnchantmentMenu menu)) {
                if (phase > 0 && phase < 3) {
                    phase = 0; // closed in between: everything came back to her bag
                }
                return null;
            }
            LocalPlayer p = self();
            Slot in = menu.getSlot(0);
            Slot lapis = menu.getSlot(1);
            List<Slot> own = Menus.own(menu, p);
            switch (phase) {
                case 0 -> {
                    if (in.hasItem() && !fits(in.getItem()) && !in.getItem().isEnchanted()) {
                        Menus.move(menu, in, 64, own); // left over by someone
                    }
                    if (!in.hasItem()) {
                        for (Slot s : own) {
                            if (fits(s.getItem())) {
                                Menus.move(menu, s, 1, List.of(in));
                                break;
                            }
                        }
                    }
                    for (Slot s : own) {
                        if (lapis.getItem().getCount() < 3 && s.getItem().is(Items.LAPIS_LAZULI)) {
                            Menus.move(menu, s, 3 - lapis.getItem().getCount(), List.of(lapis));
                        }
                    }
                    phase = 1;
                    ticks = 0;
                    sync.request(menu);
                }
                case 1 -> {
                    if (!in.hasItem()) {
                        throw missing(item, 1);
                    }
                    System.arraycopy(menu.costs, 0, costs, 0, 3);
                    if (costs[0] <= 0 && ++ticks < 40) {
                        return null; // the offers come a moment after the item
                    }
                    if (costs[0] <= 0) {
                        throw new BridgeException("VERIFY_MISMATCH", "retry", "the table made no offer for " + name(item));
                    }
                    int have = lapis.getItem().getCount();
                    int pick = -1;
                    if (option > 0) {
                        pick = option - 1;
                        if (costs[pick] <= 0) {
                            throw BridgeException.badArgs("the table makes no offer " + option + " (it needs more bookshelves)");
                        }
                        if (have < option) {
                            throw missing(Items.LAPIS_LAZULI, option - have);
                        }
                        if (p.experienceLevel < costs[pick] && !p.isCreative()) {
                            throw lowXp(costs[pick], option);
                        }
                    } else {
                        for (int i = 2; i >= 0 && pick < 0; i--) {
                            if (costs[i] > 0 && (p.experienceLevel >= costs[i] || p.isCreative()) && have >= i + 1) {
                                pick = i;
                            }
                        }
                        if (pick < 0) {
                            throw lowXp(costs[0], 1);
                        }
                    }
                    cost = costs[pick];
                    mc.gameMode.handleInventoryButtonClick(menu.containerId, pick);
                    phase = 2;
                    ticks = 0;
                }
                case 2 -> {
                    if (!in.getItem().isEnchanted()) {
                        if (++ticks > 60) {
                            throw new BridgeException("VERIFY_MISMATCH", "retry", "the table did not enchant it");
                        }
                        return null;
                    }
                    phase = 3;
                }
                default -> {
                    ItemStack done = in.getItem().copy();
                    Menus.move(menu, in, 1, own);
                    if (lapis.hasItem()) {
                        Menus.move(menu, lapis, 64, own);
                    }
                    JsonObject o = new JsonObject();
                    o.addProperty("item", name(item));
                    JsonObject ench = new JsonObject();
                    done.getOrDefault(DataComponents.ENCHANTMENTS, net.minecraft.world.item.enchantment.ItemEnchantments.EMPTY).entrySet()
                            .forEach(e -> ench.addProperty(e.getKey().unwrapKey().map(k -> k.location().getPath()).orElse("?"), e.getIntValue()));
                    o.add("enchantments", ench);
                    o.addProperty("cost", cost);
                    o.addProperty("levelsLeft", p.experienceLevel);
                    JsonArray offers = new JsonArray();
                    for (int c : costs) {
                        offers.add(c);
                    }
                    o.add("offers", offers);
                    o.add("table", SnapshotCollector.pos(station));
                    return o;
                }
            }
            return null;
        }
    }

    private final class Smelt extends StationWork {
        private final Item input;
        private final Item output;
        private final int count;
        private final int cookTicks;
        private final BlockPos fixed;
        private final Menus.Sync sync = new Menus.Sync();
        private int before;
        private int waitTicks;
        private boolean clicked;
        private int coldTicks;

        Smelt(JsonObject args) {
            super(Blocks.FURNACE);
            input = BaritoneAdapter.Args.item(args, "item");
            count = BaritoneAdapter.Args.integer(args, "count", 1, 1, 2304);
            fixed = args.has("pos") ? BaritoneAdapter.Args.pos(args, "pos") : null;
            SmeltingRecipe recipe = mc.getConnection().getRecipeManager()
                    .getRecipeFor(RecipeType.SMELTING, new SingleRecipeInput(new ItemStack(input)), mc.level).map(RecipeHolder::value)
                    .orElseThrow(() -> BridgeException.badArgs(name(input) + " cannot be smelted"));
            output = recipe.getResultItem(mc.level.registryAccess()).getItem();
            cookTicks = recipe.getCookingTime();
            int have = Menus.count(self(), s -> s.is(input));
            if (have < count && findStation() == null) { // a furnace may still hold the rest from an earlier try
                throw missing(input, count - have);
            }
        }

        @Override
        BlockPos findStation() {
            if (fixed == null) {
                return super.findStation();
            }
            if (Reach.loaded(self().level(), fixed) && !self().level().getBlockState(fixed).is(Blocks.FURNACE)) {
                throw BridgeException.badArgs("there is no furnace at " + fixed.toShortString());
            }
            return fixed;
        }

        @Override
        void reject() {
            if (fixed != null) {
                throw blocked("the furnace holds something else or cannot be reached");
            }
            super.reject();
        }

        @Override
        void start() {
            before = Menus.count(self(), s -> s.is(output));
        }

        private JsonObject evidence() {
            JsonObject o = new JsonObject();
            o.addProperty("item", name(output));
            o.addProperty("gained", Menus.count(self(), s -> s.is(output)) - before);
            o.add("furnace", station == null ? null : SnapshotCollector.pos(station));
            return o;
        }

        private static int burnTicks(ItemStack s) {
            return s.isEmpty() ? 0 : s.getBurnTime(RecipeType.SMELTING);
        }

        private int fuelRank(ItemStack s) {
            if (s.is(input) || s.is(output) || burnTicks(s) <= 0) {
                return 0;
            }
            return s.is(Items.COAL) ? 5 : s.is(Items.CHARCOAL) ? 4 : s.is(Items.COAL_BLOCK) || s.is(Items.DRIED_KELP_BLOCK) ? 3
                    : s.is(ItemTags.PLANKS) ? 2 : s.is(ItemTags.LOGS_THAT_BURN) || s.is(Items.STICK) ? 1 : 0;
        }

        @Override
        JsonObject tick() {
            if (waitTicks > 0) { // with the furnace closed, so that it can eat meanwhile
                waitTicks--;
                return null;
            }
            if (sync.pending() && !sync.done()) {
                return null;
            }
            if (!(openStation() instanceof AbstractFurnaceMenu menu)) {
                clicked = false;
                return null;
            }
            LocalPlayer p = self();
            Slot in = menu.getSlot(AbstractFurnaceMenu.INGREDIENT_SLOT);
            Slot fuel = menu.getSlot(AbstractFurnaceMenu.FUEL_SLOT);
            Slot out = menu.getSlot(AbstractFurnaceMenu.RESULT_SLOT);
            if (in.hasItem() && !in.getItem().is(input) || out.hasItem() && !out.getItem().is(output)) {
                reject(); // someone else is using it
                return null;
            }
            List<Slot> own = Menus.own(menu, p);
            if (!clicked) {
                if (out.hasItem() && Menus.move(menu, out, 64, own) == 0) {
                    throw full(evidence());
                }
                int todo = count - (Menus.count(p, s -> s.is(output)) - before) - in.getItem().getCount();
                for (Slot slot : own) {
                    if (todo > 0 && slot.getItem().is(input)) {
                        todo -= Menus.move(menu, slot, todo, List.of(in));
                    }
                }
                addFuel(menu, own, fuel, in.getItem().getCount() * cookTicks);
                clicked = true;
                sync.request(menu);
                return null;
            }
            clicked = false;
            int gained = Menus.count(p, s -> s.is(output)) - before;
            if (gained >= count) {
                return evidence();
            }
            int cooking = in.getItem().getCount();
            if (cooking == 0) {
                if (!out.hasItem()) {
                    throw missing(input, count - gained);
                }
                return null; // the last one was finished in this moment
            }
            int burn = fuel.getItem().getCount() * burnTicks(fuel.getItem());
            if (burn == 0 && !menu.isLit()) {
                if (++coldTicks > 5) { // the news that it burns may come a little later than the items
                    throw missing(Items.COAL, (cooking * cookTicks + 1599) / 1600);
                }
                clicked = true;
                return null;
            }
            coldTicks = 0;
            waitTicks = Math.max(20, Math.min(cooking * cookTicks, burn == 0 ? cookTicks : burn) + 10);
            p.closeContainer();
            return null;
        }

        private void addFuel(AbstractFurnaceMenu menu, List<Slot> own, Slot fuel, int needTicks) {
            int there = fuel.getItem().getCount() * burnTicks(fuel.getItem());
            Slot best = own.stream().filter(s -> fuelRank(s.getItem()) > 0 && Menus.room(fuel, s.getItem()) > 0)
                    .max(java.util.Comparator.comparingInt(s -> fuelRank(s.getItem()))).orElse(null);
            if (best == null) {
                return;
            }
            ItemStack kind = best.getItem().copy();
            int burn = burnTicks(kind);
            int lit = menu.isLit() ? (int) (menu.getLitProgress() * burn) : 0;
            int todo = (Math.max(0, needTicks - there - lit) + burn - 1) / burn;
            for (Slot slot : own) {
                if (todo > 0 && ItemStack.isSameItemSameComponents(slot.getItem(), kind)) {
                    todo -= Menus.move(menu, slot, todo, List.of(fuel));
                }
            }
        }

        @Override
        int defaultTimeoutSec() {
            return 180 + count * (cookTicks / 20 + 2);
        }
    }

    // ---- other people ----

    private final class Give extends Work {
        private static final int PICKUP_WAIT = 100;
        private static final double KEEP_AWAY = 3;
        private final String player;
        private final Item item;
        private final int count;
        private final Menus.Sync sync = new Menus.Sync();
        private BaritoneAdapter.Task walk;
        private int before;
        private int looking;
        private int dropped = -1;
        private int retreats;

        Give(JsonObject args) {
            player = BaritoneAdapter.Args.string(args, "player");
            item = BaritoneAdapter.Args.item(args, "item");
            count = BaritoneAdapter.Args.integer(args, "count", 1, 1, 2304);
            int have = own();
            if (have < count) {
                throw missing(item, count - have);
            }
            walk = come();
        }

        private int own() {
            return self().getInventory().items.stream().filter(s -> s.is(item)).mapToInt(ItemStack::getCount).sum();
        }

        private BaritoneAdapter.Task come() {
            JsonObject args = new JsonObject();
            args.addProperty("player", player);
            return baritone.create("come", args);
        }

        @Override
        void start() {
            before = own();
            walk.start();
        }

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            if (walk != null) {
                if (walk.tick() == null) {
                    return null;
                }
                walk = null;
            }
            Player target = p.level().players().stream().filter(x -> x.getGameProfile().getName().equalsIgnoreCase(player)).findFirst().orElse(null);
            if (dropped < 0) {
                if (target == null || target.distanceTo(p) > 4) {
                    walk = come();
                    walk.start();
                    return null;
                }
                if (p.containerMenu != p.inventoryMenu) {
                    p.closeContainer();
                }
                Body.lookAt(p, target.position()); // at the feet, or it flies over the player's head
                if (++looking < 4) {
                    return null; // the server throws in the direction it knows
                }
                int todo = count - (before - own());
                for (Slot slot : Menus.own(p.inventoryMenu, p)) {
                    if (todo > 0 && slot.getItem().is(item)) {
                        todo -= Menus.drop(p.inventoryMenu, slot, todo);
                    }
                }
                sync.request(p.inventoryMenu);
                dropped = 0;
                return null;
            }
            if (sync.pending() && !sync.done()) {
                return null;
            }
            ItemEntity item = p.level().getEntitiesOfClass(ItemEntity.class, p.getBoundingBox().inflate(8), e -> e.getItem().is(this.item))
                    .stream().min(java.util.Comparator.comparingDouble(p::distanceToSqr)).orElse(null);
            boolean lying = item != null;
            if (++dropped < PICKUP_WAIT && (lying || dropped < 10)) {
                // After 2 s anyone can pick it up, and when both are in reach the server may choose the thrower
                if (lying && dropped > 5 && !baritone.walking() && item.distanceTo(p) < KEEP_AWAY && retreats++ < 3) {
                    baritone.walkTo(new GoalRunAway(KEEP_AWAY + 1, item.blockPosition()));
                }
                return null;
            }
            int given = before - own();
            JsonObject evidence = new JsonObject();
            evidence.addProperty("given", given);
            evidence.addProperty("pickedUp", !lying);
            if (given < count) {
                throw mismatch("some of it came back", evidence);
            }
            return evidence;
        }
    }

    // ---- bed ----

    private final class Sleep extends Work {
        private static final int TRIES = 3;
        private static final int NAP_TICKS = 160; // the server skips the night after 100
        private static final int CLOCK_TICKS = 30; // the new time arrives up to a second after waking up
        private final long day = self().level().getDayTime() / 24000;
        private int nap;
        private int awake;
        private final BlockPos bed;
        private final Reach reach;
        private int tries;
        private int wait;

        Sleep(JsonObject args) {
            Level level = self().level();
            if (!level.dimensionType().bedWorks()) {
                throw noBed("beds explode in this dimension");
            }
            long time = level.getDayTime() % 24000;
            if (!self().isSleeping() && !level.isThundering() && (time < (level.isRaining() ? 12010 : 12542) || time > (level.isRaining() ? 23991 : 23459))) {
                throw notNight("it is day");
            }
            bed = args.has("pos") ? BaritoneAdapter.Args.pos(args, "pos")
                    : nearest(q -> level.getBlockState(q).getBlock() instanceof BedBlock && !level.getBlockState(q).getValue(BedBlock.OCCUPIED));
            if (bed == null) {
                throw noBed("no free bed within " + SEARCH + " blocks");
            }
            reach = new Reach(baritone, bed, 3, Reach.at(bed)); // closer than for a chest, or the server refuses
        }

        private BridgeException noBed(String msg) {
            return new BridgeException("NO_BED", "ask_player", msg);
        }

        private BridgeException notNight(String msg) {
            return new BridgeException("NOT_NIGHT", "ask_player", msg);
        }

        @Override
        void start() {}

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            if (p.isSleeping() || nap > 0) {
                boolean morning = p.level().getDayTime() / 24000 > day;
                if (p.isSleeping() ? ++nap < NAP_TICKS : !morning && ++awake < CLOCK_TICKS) {
                    return null;
                }
                JsonObject o = new JsonObject();
                o.add("pos", SnapshotCollector.pos(bed));
                o.addProperty("nightSkipped", morning);
                o.addProperty("stillInBed", p.isSleeping()); // the night only passes when enough players sleep
                return o;
            }
            if (--wait > 0) {
                String why = bedAnswer == null ? "" : bedAnswer;
                if (why.equals("block.minecraft.bed.no_sleep")) {
                    throw notNight("the server says it is not night");
                } else if (why.equals("block.minecraft.bed.not_safe")) {
                    throw notNight("monsters are too close");
                } else if (why.equals("block.minecraft.bed.occupied") || why.equals("block.minecraft.bed.obstructed")) {
                    throw noBed("the bed is occupied or has no room above it");
                }
                return null;
            }
            if (Reach.loaded(p.level(), bed) && !(p.level().getBlockState(bed).getBlock() instanceof BedBlock)) {
                throw noBed("there is no bed at " + bed.toShortString());
            }
            BlockHitResult hit = reach.tick();
            if (hit == null) {
                return null;
            }
            if (tries++ == TRIES) {
                throw mismatch("the bed did not react", new JsonObject());
            }
            bedAnswer = null;
            mc.gameMode.useItemOn(p, InteractionHand.MAIN_HAND, hit);
            wait = 30;
            return null;
        }
    }

    // ---- single steps for longer plans ----

    /** Uses an item and keeps the button down for as long as that takes. */
    private abstract class HoldUse extends Work {
        private boolean using;
        private int ticks;

        /** @return true when it was used, false while it is still going on */
        boolean use(LocalPlayer p) {
            if (using) {
                ticks++;
                if (p.isUsingItem() && ticks < 80) {
                    mc.options.keyUse.setDown(true);
                    return false;
                }
                release();
                return true;
            }
            InteractionResult r = mc.gameMode.useItem(p, InteractionHand.MAIN_HAND);
            if (!p.isUsingItem()) {
                if (!r.consumesAction()) {
                    throw mismatch("using it had no effect", new JsonObject());
                }
                return true;
            }
            mc.options.keyUse.setDown(true);
            using = true;
            ticks = 0;
            return false;
        }

        private void release() {
            if (using) {
                using = false;
                mc.options.keyUse.setDown(false);
            }
        }

        @Override
        void end() {
            release();
            super.end();
        }
    }

    private final class Eat extends HoldUse {
        private final Item item;
        private int foodBefore;
        private int countBefore;
        private boolean eaten;
        private int settle;

        Eat(JsonObject args) {
            if (args.has("item")) {
                item = BaritoneAdapter.Args.item(args, "item");
                if (!new ItemStack(item).has(DataComponents.FOOD)) {
                    throw BridgeException.badArgs(name(item) + " is not food");
                }
            } else {
                int slot = Upkeep.bestFood(self());
                item = slot < 0 ? null : self().getInventory().items.get(slot).getItem();
            }
            if (item == null || Menus.count(self(), s -> s.is(item)) == 0) {
                throw missing(item == null ? Items.BREAD : item, 1);
            }
        }

        @Override
        void start() {
            foodBefore = self().getFoodData().getFoodLevel();
            countBefore = Menus.count(self(), s -> s.is(item));
        }

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            JsonObject o = new JsonObject();
            o.addProperty("item", name(item));
            o.addProperty("food", p.getFoodData().getFoodLevel());
            if (!eaten) {
                if (!p.canEat(new ItemStack(item).get(DataComponents.FOOD).canAlwaysEat())) {
                    return o; // not hungry
                }
                if (p.containerMenu != p.inventoryMenu) {
                    p.closeContainer();
                }
                if (!Menus.hold(p, s -> s.is(item))) {
                    throw missing(item, 1);
                }
                eaten = use(p);
                return null;
            }
            if (p.getFoodData().getFoodLevel() > foodBefore || Menus.count(p, s -> s.is(item)) < countBefore) {
                return o;
            }
            if (++settle > 20) {
                throw mismatch("it did not get eaten", o);
            }
            return null;
        }
    }

    private final class Equip extends Work {
        private final Item item;
        private final EquipmentSlot slot;
        private int tries;
        private int wait;

        Equip(JsonObject args) {
            item = BaritoneAdapter.Args.item(args, "item");
            Equipable e = Equipable.get(new ItemStack(item));
            slot = e == null ? EquipmentSlot.MAINHAND : e.getEquipmentSlot();
            if (Menus.count(self(), s -> s.is(item)) == 0) {
                throw missing(item, 1);
            }
        }

        @Override
        void start() {}

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            if (--wait > 0) {
                return null; // the server may still object
            }
            if (p.getItemBySlot(slot).is(item)) {
                JsonObject o = new JsonObject();
                o.addProperty("item", name(item));
                o.addProperty("slot", slot.getName());
                return o;
            }
            if (tries++ == 3) {
                throw mismatch("it does not stay in the " + slot.getName() + " slot", new JsonObject());
            }
            if (p.containerMenu != p.inventoryMenu) {
                p.closeContainer();
            }
            if (!Menus.hold(p, s -> s.is(item))) {
                throw missing(item, 1);
            }
            if (slot != EquipmentSlot.MAINHAND) {
                // inventory menu: 5 to 8 are the armor slots from head to feet, 45 is the other hand
                int to = slot == EquipmentSlot.OFFHAND ? 45 : 8 - slot.getIndex();
                Menus.click(p.inventoryMenu, to, p.getInventory().selected, ClickType.SWAP);
            }
            wait = 6;
            return null;
        }
    }

    private final class Use extends HoldUse {
        private final Item item;
        private final Reach reach;
        private boolean used;

        Use(JsonObject args) {
            item = BaritoneAdapter.Args.item(args, "item");
            BlockPos pos = args.has("pos") ? BaritoneAdapter.Args.pos(args, "pos") : null;
            reach = pos == null ? null : new Reach(baritone, pos, REACH, Reach.onTopOf(pos));
            if (Menus.count(self(), s -> s.is(item)) == 0) {
                throw missing(item, 1);
            }
        }

        @Override
        void start() {}

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            JsonObject o = new JsonObject();
            o.addProperty("item", name(item));
            BlockHitResult hit = reach == null ? null : reach.tick();
            if (reach != null && hit == null) {
                return null;
            }
            if (p.containerMenu != p.inventoryMenu) {
                p.closeContainer();
            }
            if (!Menus.hold(p, s -> s.is(item))) {
                throw missing(item, 1);
            }
            if (hit == null) {
                return use(p) ? o : null;
            }
            if (!mc.gameMode.useItemOn(p, InteractionHand.MAIN_HAND, hit).consumesAction()) {
                throw mismatch("using it on that block had no effect", o);
            }
            p.swing(InteractionHand.MAIN_HAND);
            return o;
        }
    }

    /** Breaks one block by hand from where it can be seen. Only when there is no such place, Baritone digs its way there. */
    private final class Dig extends Work {
        private static final int PICK_UP_MIN = 12; // the game keeps new drops on the ground for half a second
        private static final int PICK_UP_MAX = 40;
        private final BlockPos pos;
        private final Reach reach;
        private final Map<String, Integer> before = SnapshotCollector.inventory(self());
        private final BaritoneAdapter.Restart restart = new BaritoneAdapter.Restart();
        private final boolean mayTunnel;
        boolean waitForDrops = true;
        private boolean tunnel;
        private boolean mining;
        private boolean worked;
        private int sinceGone;
        private String was;

        Dig(BlockPos pos, boolean mayTunnel) {
            this.pos = pos;
            this.mayTunnel = mayTunnel;
            reach = new Reach(baritone, pos, REACH, Reach.toDig(pos));
        }

        private boolean gone() {
            BlockState s = self().level().getBlockState(pos);
            return Reach.loaded(self().level(), pos) && (s.isAir() || !s.getFluidState().isEmpty() && s.canBeReplaced());
        }

        @Override
        void start() {
            was = SnapshotCollector.name(self().level().getBlockState(pos));
        }

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            if (gone()) {
                release();
                return pickedUp(p);
            }
            worked = true;
            sinceGone = 0;
            BlockState s = p.level().getBlockState(pos);
            was = SnapshotCollector.name(s);
            if (Reach.loaded(p.level(), pos) && (s.getDestroySpeed(p.level(), pos) < 0 || !BaritoneAdapter.hasToolFor(p, s))) {
                JsonObject o = new JsonObject();
                o.addProperty("block", was);
                throw new BridgeException("MISSING_TOOL", "prereq", "no tool that can harvest " + was, o);
            }
            if (tunnel) {
                if (!baritone.digging() && !restart.retry(() -> baritone.dig(pos))) {
                    throw baritone.noPath(pos.toShortString());
                }
                return null;
            }
            BlockHitResult hit;
            try {
                hit = reach.tick();
            } catch (BridgeException e) {
                release();
                if (!mayTunnel) {
                    throw e;
                }
                tunnel = true;
                baritone.dig(pos);
                return null;
            }
            if (hit == null) {
                release();
                return null;
            }
            if (!mining) {
                if (p.containerMenu != p.inventoryMenu) {
                    p.closeContainer();
                }
                holdBestTool(p, s);
                mining = true;
            }
            baritone.mine(true);
            return null;
        }

        private void holdBestTool(LocalPlayer p, BlockState s) {
            ItemStack best = p.getInventory().items.stream().filter(i -> !s.requiresCorrectToolForDrops() || i.isCorrectToolForDrops(s))
                    .max(Comparator.comparingDouble(i -> i.getDestroySpeed(s))).orElse(ItemStack.EMPTY);
            if (best.getDestroySpeed(s) > p.getMainHandItem().getDestroySpeed(s) || s.requiresCorrectToolForDrops() && !p.hasCorrectToolForDrops(s)) {
                Menus.hold(p, i -> ItemStack.isSameItemSameComponents(i, best));
            }
        }

        private void release() {
            if (mining) {
                mining = false;
                baritone.mine(false);
            }
        }

        /** Waits a moment for the drops, but does not walk after them. */
        private JsonObject pickedUp(LocalPlayer p) {
            List<ItemEntity> drops = p.level().getEntitiesOfClass(ItemEntity.class, new AABB(pos).inflate(2.5), ItemEntity::isAlive);
            sinceGone++;
            if (waitForDrops && worked && (sinceGone < PICK_UP_MIN || !drops.isEmpty() && sinceGone < PICK_UP_MAX)) {
                return null;
            }
            JsonObject o = new JsonObject();
            o.addProperty("block", was);
            o.add("pos", SnapshotCollector.pos(pos));
            JsonObject gained = new JsonObject();
            SnapshotCollector.inventoryDelta(before, SnapshotCollector.inventory(p)).asMap().forEach((item, n) -> {
                if (n.getAsInt() > 0) {
                    gained.add(item, n);
                }
            });
            o.add("gained", gained);
            JsonArray left = new JsonArray();
            drops.forEach(d -> {
                JsonObject e = new JsonObject();
                e.addProperty("item", SnapshotCollector.item(d.getItem()));
                e.addProperty("count", d.getItem().getCount());
                e.add("pos", SnapshotCollector.pos(d.blockPosition()));
                left.add(e);
            });
            o.add("onGround", left);
            return o;
        }

        @Override
        void end() {
            release();
            super.end();
        }

        @Override
        boolean isMovement() {
            return tunnel || super.isMovement();
        }
    }

    private final class Place extends Work {
        private static final int TRIES = 3;
        private static final int TURN_TICKS = 3;
        private final BlockItem item;
        private final BlockPos pos;
        private final Predicate<BlockState> wanted;
        private final Reach reach;
        private int tries;
        private int wait;
        private BlockHitResult click;
        private Placement.Look look;
        private int turned;

        Place(BlockItem item, BlockPos pos, Predicate<BlockState> wanted, boolean climb) {
            this.item = item;
            this.pos = pos;
            this.wanted = wanted == null ? s -> true : wanted;
            if (Menus.count(self(), s -> s.is(item)) == 0) {
                throw missing(item, 1);
            }
            reach = new Reach(baritone, pos, REACH, Reach.toPlace(pos, item, this.wanted));
            if (climb) {
                reach.mayClimb();
            }
        }

        /** Like Reach, and then turns the way that gives the block its direction. */
        private BlockHitResult aim(LocalPlayer p) {
            if (click == null) {
                BlockHitResult hit = reach.tick();
                look = hit == null ? null : Placement.find(item, pos, p.getEyePosition(), hit, wanted);
                if (look == null) {
                    return null;
                }
                click = hit;
                turned = 0;
            }
            look.apply(p); // the server learns it with the next movement packet
            if (++turned < TURN_TICKS) {
                return null;
            }
            BlockHitResult hit = click;
            click = null;
            return hit;
        }

        @Override
        void start() {}

        @Override
        JsonObject tick() {
            LocalPlayer p = self();
            if (--wait > 0) {
                return null; // long enough for the server to take a refused block back
            }
            BlockState there = p.level().getBlockState(pos);
            if (Reach.loaded(p.level(), pos)) {
                if (there.getBlock().asItem() == item && wanted.test(there)) {
                    JsonObject o = new JsonObject();
                    o.addProperty("block", SnapshotCollector.name(there));
                    o.addProperty("state", SnapshotCollector.state(there));
                    o.add("pos", SnapshotCollector.pos(pos));
                    return o;
                }
                if (!there.canBeReplaced()) {
                    if (tries > 0) {
                        throw explain(mismatch("it became something else", new JsonObject()));
                    }
                    throw BridgeException.badArgs(SnapshotCollector.state(there) + " is in the way at " + pos.toShortString());
                }
            }
            BlockHitResult hit;
            try {
                hit = aim(p);
            } catch (BridgeException e) {
                throw explain(e);
            }
            if (hit == null) {
                return null;
            }
            if (tries++ == TRIES) {
                throw explain(mismatch("the block does not stay there", new JsonObject()));
            }
            if (p.containerMenu != p.inventoryMenu) {
                p.closeContainer();
            }
            if (!Menus.hold(p, s -> s.is(item))) {
                throw missing(item, 1);
            }
            click(p, hit);
            wait = 8;
            return null;
        }

        /** Sneaks for the click, or it would open the gate or door next to it instead. */
        private void click(LocalPlayer p, BlockHitResult hit) {
            boolean sneak = Reach.sneaksFor(item) && !p.input.shiftKeyDown;
            if (sneak) {
                p.connection.send(new ServerboundPlayerCommandPacket(p, ServerboundPlayerCommandPacket.Action.PRESS_SHIFT_KEY));
                p.input.shiftKeyDown = true;
            }
            mc.gameMode.useItemOn(p, InteractionHand.MAIN_HAND, hit);
            if (sneak) {
                p.input.shiftKeyDown = false;
                p.connection.send(new ServerboundPlayerCommandPacket(p, ServerboundPlayerCommandPacket.Action.RELEASE_SHIFT_KEY));
            }
            p.swing(InteractionHand.MAIN_HAND);
        }

        /** What is there now, what it could be put against, and for a bed where its head would go. */
        private BridgeException explain(BridgeException e) {
            Level level = self().level();
            JsonObject o = e.evidence;
            o.addProperty("there", SnapshotCollector.state(level.getBlockState(pos)));
            JsonObject sides = new JsonObject();
            for (Direction d : Direction.values()) {
                BlockPos next = pos.relative(d);
                if (Reach.canClick(level, next, item)) {
                    sides.addProperty(d.getName(), SnapshotCollector.name(level.getBlockState(next)));
                }
            }
            o.add("against", sides); // empty means that nothing next to it can hold it
            JsonArray bodies = new JsonArray();
            level.getEntities((net.minecraft.world.entity.Entity) null, new AABB(pos), x -> x.blocksBuilding && !x.isSpectator())
                    .forEach(x -> bodies.add(x == self() ? "self" : x.getName().getString()));
            if (!bodies.isEmpty()) {
                o.add("standingThere", bodies);
            }
            if (item.getBlock() instanceof BedBlock) {
                JsonArray heads = new JsonArray();
                for (Direction d : Direction.Plane.HORIZONTAL) {
                    BlockPos head = pos.relative(d);
                    JsonObject h = new JsonObject();
                    h.addProperty("facing", d.getName());
                    h.add("head", SnapshotCollector.pos(head));
                    h.addProperty("block", SnapshotCollector.name(level.getBlockState(head)));
                    h.addProperty("free", level.getBlockState(head).canBeReplaced());
                    heads.add(h);
                }
                o.add("bed", heads);
            }
            // A gravestone needs a full block below it, and a path is a little lower. Torches have a second block for walls
            if (!(item instanceof StandingAndWallBlockItem)
                    && item.getBlock().getStateDefinition().getPossibleStates().stream().noneMatch(s -> s.canSurvive(level, pos))) {
                String below = SnapshotCollector.name(level.getBlockState(pos.below()));
                o.addProperty("cannotStandOn", below);
                return new BridgeException(e.code, "ask_player", name(item) + " cannot stand on " + below, o);
            }
            return e;
        }
    }
}