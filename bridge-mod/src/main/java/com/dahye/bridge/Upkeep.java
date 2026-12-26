package com.dahye.bridge;

import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.component.DataComponents;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.ai.attributes.Attributes;
import net.minecraft.world.food.FoodProperties;
import net.minecraft.world.inventory.ClickType;
import net.minecraft.world.item.Equipable;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;

/** Eats when hungry and puts on better armor while nothing dangerous is going on. */
final class Upkeep {
    private final Minecraft mc = Minecraft.getInstance();
    private boolean eating;
    private int eatTicks;
    private int eatCooldown;
    /** It would eat now if she were not drawing a bow. */
    static boolean waiting;

    /** @return true while it is eating and the body should stand still */
    boolean tick(LocalPlayer p, Body body, ReflexConfig cfg) {
        if (cfg.on("autoArmor") && !eating && p.tickCount % 40 == 0) {
            wearBestArmor(p);
        }
        waiting = false;
        if (eating) {
            eatTicks++;
            if (!p.isUsingItem() || eatTicks > 60 || Fight.dodging) {
                stopEating();
                return false;
            }
            mc.options.keyUse.setDown(true); // the client stops eating when the key is up
            body.hold(false, false, false);
            return true;
        }
        if (--eatCooldown > 0 || !cfg.on("autoEat") || p.containerMenu != p.inventoryMenu || p.isSleeping() || p.isCreative() || p.isInWater() || Fight.dodging) {
            return false;
        }
        // Wounds only heal with 18 food or more
        double enough = p.getHealth() <= p.getMaxHealth() - 4 ? Math.max(17, cfg.get("eatFood")) : cfg.get("eatFood");
        return p.getFoodData().getFoodLevel() <= enough && startEating(p, body);
    }

    boolean isEating() {
        return eating;
    }

    /** Eats even when not very hungry. Call it in every tick until it returns false. */
    boolean eatNow(LocalPlayer p, Body body) {
        return eatNow(p, body, false);
    }

    /** @param dire golden apples too, and any food at all: she runs for her life */
    boolean eatNow(LocalPlayer p, Body body, boolean dire) {
        if (!eating) {
            if (dire && p.getFoodData().getFoodLevel() >= 20 && (p.getHealth() > 8 || bestGolden(p) < 0)) {
                return false; // a full stomach eats nothing but golden apples
            }
            return p.containerMenu == p.inventoryMenu && startEating(p, body, dire);
        }
        eatTicks++;
        if (!p.isUsingItem() || eatTicks > 60) {
            stopEating();
            return false;
        }
        mc.options.keyUse.setDown(true);
        body.hold(false, false, false);
        return true;
    }

    private boolean startEating(LocalPlayer p, Body body) {
        return startEating(p, body, false);
    }

    private boolean startEating(LocalPlayer p, Body body, boolean dire) {
        int slot = dire && p.getHealth() <= 8 && bestGolden(p) >= 0 ? bestGolden(p) : bestFood(p);
        if (slot < 0) {
            return false;
        }
        if (p.isUsingItem()) {
            waiting = true;
            return false;
        }
        eatCooldown = 20;
        if (slot >= 9) {
            mc.gameMode.handlePickItem(slot); // it is in the hand at the next attempt
            return false;
        }
        p.getInventory().selected = slot;
        mc.gameMode.useItem(p, InteractionHand.MAIN_HAND);
        if (!p.isUsingItem()) {
            return false;
        }
        mc.options.keyUse.setDown(true);
        eating = true;
        eatTicks = 0;
        body.hold(false, false, false);
        return true;
    }

    void stopEating() {
        if (eating) {
            eating = false;
            mc.options.keyUse.setDown(false);
        }
    }

    /** A golden apple heals at once, and is the one food that can be eaten with a full stomach. */
    static int bestGolden(LocalPlayer p) {
        if (p.hasEffect(net.minecraft.world.effect.MobEffects.REGENERATION)) {
            return -1; // the last one still works
        }
        int best = -1;
        int bestScore = 0;
        for (int i = 0; i < p.getInventory().items.size(); i++) {
            ItemStack s = p.getInventory().items.get(i);
            int score = (s.is(Items.ENCHANTED_GOLDEN_APPLE) ? 4 : s.is(Items.GOLDEN_APPLE) ? 2 : 0) + (i < 9 ? 1 : 0);
            if (score >= 2 && score > bestScore) {
                best = i;
                bestScore = score;
            }
        }
        return best;
    }

    static int bestFood(LocalPlayer p) {
        int best = -1;
        double bestScore = 0;
        int missing = 20 - p.getFoodData().getFoodLevel();
        boolean desperate = p.getHealth() <= p.getMaxHealth() - 4 || missing >= 14; // too hungry to run
        for (int i = 0; i < p.getInventory().items.size(); i++) {
            ItemStack s = p.getInventory().items.get(i);
            FoodProperties food = s.get(DataComponents.FOOD);
            boolean poor = s.is(Items.ROTTEN_FLESH) || s.is(Items.CHICKEN); // they make hungry for a while, but feed more than that
            if (food == null || !food.effects().isEmpty() && !(poor && desperate) || s.is(Items.CHORUS_FRUIT) || s.is(Items.SUSPICIOUS_STEW)) {
                continue; // harmful, or too valuable (golden apples)
            }
            double score = (poor ? -100 : 0) + food.saturation() + food.nutrition() - 2.0 * Math.max(0, food.nutrition() - missing) + (i < 9 ? 0.5 : 0);
            if (best < 0 || score > bestScore) {
                best = i;
                bestScore = score;
            }
        }
        return best;
    }

    private void wearBestArmor(LocalPlayer p) {
        if (p.containerMenu != p.inventoryMenu || !p.inventoryMenu.getCarried().isEmpty()) {
            return;
        }
        for (EquipmentSlot slot : new EquipmentSlot[] {EquipmentSlot.HEAD, EquipmentSlot.CHEST, EquipmentSlot.LEGS, EquipmentSlot.FEET}) {
            ItemStack worn = p.getItemBySlot(slot);
            if (worn.is(Items.ELYTRA)) {
                continue;
            }
            int best = -1;
            double bestValue = protection(worn, slot);
            for (int i = 0; i < p.getInventory().items.size(); i++) {
                ItemStack s = p.getInventory().items.get(i);
                Equipable e = Equipable.get(s);
                if (e != null && e.getEquipmentSlot() == slot && protection(s, slot) > bestValue) {
                    best = i;
                    bestValue = protection(s, slot);
                }
            }
            if (best < 0) {
                continue;
            }
            int id = p.inventoryMenu.containerId;
            if (!worn.isEmpty()) {
                if (p.getInventory().getFreeSlot() < 0) {
                    continue;
                }
                mc.gameMode.handleInventoryMouseClick(id, 8 - slot.getIndex(), 0, ClickType.QUICK_MOVE, p);
            }
            // inventory menu: 5-8 armor from head to feet, 9-35 main inventory, 36-44 hotbar
            mc.gameMode.handleInventoryMouseClick(id, best < 9 ? 36 + best : best, 0, ClickType.QUICK_MOVE, p);
            return; // one piece at a time
        }
    }

    private static double protection(ItemStack s, EquipmentSlot slot) {
        double[] v = {0};
        s.getAttributeModifiers().forEach(slot, (attribute, modifier) -> {
            if (attribute.is(Attributes.ARMOR.unwrapKey().orElseThrow()) || attribute.is(Attributes.ARMOR_TOUGHNESS.unwrapKey().orElseThrow())) {
                v[0] += modifier.amount();
            }
        });
        return v[0];
    }
}
