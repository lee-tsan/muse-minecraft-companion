package com.dahye.bridge;

import it.unimi.dsi.fastutil.ints.Int2ObjectMaps;
import java.util.Comparator;
import java.util.List;
import java.util.function.Predicate;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.network.protocol.game.ServerboundContainerClickPacket;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.ClickType;
import net.minecraft.world.inventory.CraftingMenu;
import net.minecraft.world.inventory.InventoryMenu;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;

/**
 * Clicks in menus. The client shows the result of a click before the server agrees, so a result only counts after a
 * Sync. Every method leaves the cursor empty, so no item can get stuck on it between two ticks.
 */
final class Menus {
    private static final int OUTSIDE = -999;

    private Menus() {}

    /** The 36 normal slots of the player in any menu. */
    static List<Slot> own(AbstractContainerMenu menu, LocalPlayer p) {
        return menu.slots.stream().filter(s -> s.container == p.getInventory() && s.getContainerSlot() < 36).toList();
    }

    /** The slots of the chest or machine. */
    static List<Slot> other(AbstractContainerMenu menu, LocalPlayer p) {
        return menu.slots.stream().filter(s -> s.container != p.getInventory()).toList();
    }

    static int count(LocalPlayer p, Predicate<ItemStack> wanted) {
        int n = 0;
        for (int i = 0; i < p.getInventory().getContainerSize(); i++) {
            ItemStack s = p.getInventory().getItem(i);
            n += wanted.test(s) ? s.getCount() : 0;
        }
        return n;
    }

    static int count(List<Slot> slots, Predicate<ItemStack> wanted) {
        return slots.stream().map(Slot::getItem).filter(wanted).mapToInt(ItemStack::getCount).sum();
    }

    static int room(Slot slot, ItemStack stack) {
        if (!slot.mayPlace(stack)) {
            return 0;
        }
        int max = slot.getMaxStackSize(stack);
        ItemStack there = slot.getItem();
        return there.isEmpty() ? max : ItemStack.isSameItemSameComponents(there, stack) ? Math.max(0, max - there.getCount()) : 0;
    }

    static void click(AbstractContainerMenu menu, int slot, int button, ClickType type) {
        Minecraft mc = Minecraft.getInstance();
        mc.gameMode.handleInventoryMouseClick(menu.containerId, slot, button, type, mc.player);
    }

    private static void left(AbstractContainerMenu menu, Slot slot) {
        click(menu, slot.index, 0, ClickType.PICKUP);
    }

    private static void right(AbstractContainerMenu menu, Slot slot, int times) {
        for (int i = 0; i < times; i++) {
            click(menu, slot.index, 1, ClickType.PICKUP);
        }
    }

    /**
     * Moves exactly n items, or as many as there is room for. Only a slot that takes nothing back, such as the output of
     * a furnace, is always emptied completely.
     *
     * @return how many were moved
     */
    static int move(AbstractContainerMenu menu, Slot from, int n, List<Slot> to) {
        LocalPlayer p = Minecraft.getInstance().player;
        ItemStack stack = from.getItem().copy();
        int room = to.stream().mapToInt(s -> room(s, stack)).sum();
        int amount = Math.min(Math.min(n, room), stack.getCount());
        if (amount <= 0 || !from.mayPickup(p)) {
            return 0;
        }
        if (!from.mayPlace(stack)) {
            if (room < stack.getCount()) {
                return 0;
            }
            amount = stack.getCount();
        }
        List<Slot> order = to.stream().sorted(Comparator.comparing((Slot s) -> !s.hasItem())).toList();
        left(menu, from);
        int back = stack.getCount() - amount;
        if (back <= amount) {
            right(menu, from, back);
            for (Slot s : order) {
                if (!menu.getCarried().isEmpty() && room(s, stack) > 0) {
                    left(menu, s);
                }
            }
        } else {
            int todo = amount;
            for (Slot s : order) {
                int part = Math.min(todo, room(s, stack));
                right(menu, s, part);
                todo -= part;
            }
        }
        if (!menu.getCarried().isEmpty()) {
            left(menu, from);
        }
        return stack.getCount() - from.getItem().getCount();
    }

    /** Throws exactly n items from a slot of the inventory, as one stack. */
    static int drop(AbstractContainerMenu menu, Slot from, int n) {
        int count = from.getItem().getCount();
        int amount = Math.min(n, count);
        if (amount > 0) {
            left(menu, from);
            right(menu, from, count - amount);
            click(menu, OUTSIDE, 0, ClickType.PICKUP);
        }
        return amount;
    }

    /** Puts something that matches into the main hand. Only works while no other menu is open. */
    static boolean hold(LocalPlayer p, Predicate<ItemStack> wanted) {
        if (wanted.test(p.getMainHandItem())) {
            return true;
        }
        for (int i = 0; i < 36; i++) {
            if (wanted.test(p.getInventory().items.get(i))) {
                if (i < 9) {
                    p.getInventory().selected = i;
                } else {
                    click(p.inventoryMenu, i, p.getInventory().selected, ClickType.SWAP); // 9 to 35 have the same number there
                }
                return true;
            }
        }
        return false;
    }

    /** How many slots the crafting grid has. They start at slot 1, and the result is slot 0. Zero in other menus. */
    static int gridSize(AbstractContainerMenu menu) {
        return menu instanceof InventoryMenu ? 4 : menu instanceof CraftingMenu ? 9 : 0;
    }

    static void emptyGrid(AbstractContainerMenu menu) {
        for (int i = 1; i <= gridSize(menu); i++) {
            if (menu.getSlot(i).hasItem()) {
                click(menu, i, 0, ClickType.QUICK_MOVE);
            }
        }
    }

    /** Takes items back out of a crafting grid and closes whatever is open. */
    static void leave(LocalPlayer p) {
        emptyGrid(p.containerMenu);
        if (p.containerMenu != p.inventoryMenu) {
            p.closeContainer();
        }
    }

    /**
     * Asks the server for the true content of a menu. It answers a click that does nothing but has an outdated state id
     * with a complete copy, which also replaces the item on the cursor. A special empty stack there shows when that
     * happened, because packets arrive in order and no other one touches an empty cursor. The id has to be far off: the
     * server counts it up with every change, so the next number may already be the right one.
     */
    static final class Sync {
        private static final int TIMEOUT = 60;
        private AbstractContainerMenu menu;
        private ItemStack marker;
        private int ticks;

        void request(AbstractContainerMenu menu) {
            this.menu = menu;
            marker = new ItemStack(Items.AIR);
            ticks = 0;
            Minecraft.getInstance().player.connection.send(new ServerboundContainerClickPacket(menu.containerId, menu.getStateId() + 16384 & 32767,
                    OUTSIDE, 0, ClickType.THROW, ItemStack.EMPTY, Int2ObjectMaps.emptyMap()));
            menu.setCarried(marker);
        }

        boolean pending() {
            return marker != null;
        }

        /** @return true once, when the answer is here. Also true when the menu was closed: the caller opens it again. */
        boolean done() {
            if (menu.getCarried() != marker || Minecraft.getInstance().player.containerMenu != menu) {
                marker = null;
                return true;
            }
            if (++ticks > TIMEOUT) {
                throw timeout();
            }
            return false;
        }

        static BridgeException timeout() {
            return new BridgeException("INV_SYNC_TIMEOUT", "retry", "the server did not send the content of the menu within 3 s");
        }
    }
}
