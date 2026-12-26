package com.dahye.bridge;

import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.Holder;
import net.minecraft.core.component.DataComponents;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.effect.MobEffect;
import net.minecraft.world.effect.MobEffectInstance;
import net.minecraft.world.effect.MobEffects;
import net.minecraft.world.inventory.ClickType;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.alchemy.PotionContents;

/**
 * L0: a totem of undying goes into the off hand when death is near, and potions are used when they help: fire
 * resistance in fire or lava, water breathing when the air runs out, healing (a splash potion at her feet first, as
 * it works at once) when health is low.
 */
final class Remedies {
    private static final int DRINK_TICKS = 45;

    private final Minecraft mc = Minecraft.getInstance();
    private boolean drinking;
    private int drinkTicks;
    private int cooldown;
    private String why = "";
    int totems; // how often a totem was put in the off hand
    int used; // potions used

    String detail() {
        return why;
    }

    /** @return true while she drinks or throws, and nothing else should use her hands */
    boolean tick(LocalPlayer p, Body body, ReflexConfig cfg) {
        if (cfg.on("autoTotem")) {
            totem(p, cfg);
        }
        if (drinking) {
            drinkTicks++;
            if (!p.isUsingItem() || drinkTicks > DRINK_TICKS) {
                stop();
                return false;
            }
            mc.options.keyUse.setDown(true); // the client stops drinking when the key is up
            return true;
        }
        if (--cooldown > 0 || !cfg.on("autoPotion") || p.isCreative() || p.isSpectator() || p.containerMenu != p.inventoryMenu
                || !p.inventoryMenu.getCarried().isEmpty() || p.isSleeping()) {
            return false;
        }
        Holder<MobEffect> need = null;
        if ((p.isOnFire() || p.isInLava()) && !p.hasEffect(MobEffects.FIRE_RESISTANCE)) {
            need = MobEffects.FIRE_RESISTANCE;
            why = "fire resistance";
        } else if (p.isUnderWater() && p.getAirSupply() <= 80 && !p.hasEffect(MobEffects.WATER_BREATHING)) {
            need = MobEffects.WATER_BREATHING;
            why = "water breathing";
        } else if (p.getHealth() <= cfg.get("potionHp") && !p.hasEffect(MobEffects.REGENERATION)) {
            need = MobEffects.HEAL;
            why = "healing";
        }
        if (need == null) {
            return false;
        }
        int slot = find(p, need, true);
        boolean splash = slot >= 0;
        if (!splash) {
            slot = find(p, need, false);
        }
        if (slot < 0 && need == MobEffects.HEAL) {
            slot = find(p, MobEffects.REGENERATION, true);
            splash = slot >= 0;
            if (!splash) {
                slot = find(p, MobEffects.REGENERATION, false);
            }
        }
        if (slot < 0) {
            cooldown = 20;
            return false;
        }
        if (p.isUsingItem()) {
            p.releaseUsingItem(); // a drawn bow or a raised shield waits
        }
        cooldown = 10;
        if (slot >= 9) {
            mc.gameMode.handlePickItem(slot); // in the hand at the next attempt
            cooldown = 2;
            return true;
        }
        p.getInventory().selected = slot;
        if (splash) {
            float pitch = p.getXRot();
            p.setXRot(90); // at her feet
            mc.gameMode.useItem(p, InteractionHand.MAIN_HAND);
            p.setXRot(pitch);
            used++;
            cooldown = 30;
            return true;
        }
        mc.gameMode.useItem(p, InteractionHand.MAIN_HAND);
        if (!p.isUsingItem()) {
            return false;
        }
        mc.options.keyUse.setDown(true);
        drinking = true;
        drinkTicks = 0;
        used++;
        return true;
    }

    void stop() {
        if (drinking) {
            drinking = false;
            mc.options.keyUse.setDown(false);
        }
    }

    /** The inventory slot of a potion with this effect, drunk or thrown, or -1. The hotbar comes first. */
    static int find(LocalPlayer p, Holder<MobEffect> effect, boolean splash) {
        int best = -1;
        for (int i = 0; i < 36; i++) {
            ItemStack s = p.getInventory().items.get(i);
            if (!(splash ? s.is(Items.SPLASH_POTION) : s.is(Items.POTION))) {
                continue;
            }
            PotionContents c = s.get(DataComponents.POTION_CONTENTS);
            if (c == null) {
                continue;
            }
            for (MobEffectInstance e : c.getAllEffects()) {
                if (e.getEffect().equals(effect)) {
                    if (i < 9) {
                        return i;
                    }
                    if (best < 0) {
                        best = i;
                    }
                }
            }
        }
        return best;
    }

    /** Death is near: low health, a long fall, lava, or the void under her. */
    private void totem(LocalPlayer p, ReflexConfig cfg) {
        if (p.getOffhandItem().is(Items.TOTEM_OF_UNDYING) || p.isCreative() || p.containerMenu != p.inventoryMenu
                || !p.inventoryMenu.getCarried().isEmpty()) {
            return;
        }
        boolean near = p.getHealth() <= cfg.get("totemHp") || p.fallDistance > 12 || p.isInLava()
                || p.getY() < p.level().getMinBuildHeight() + 2;
        if (!near || p.isUsingItem() && p.getUsedItemHand() == InteractionHand.OFF_HAND) {
            return; // a raised shield is doing its job right now
        }
        for (int i = 0; i < 36; i++) {
            if (p.getInventory().items.get(i).is(Items.TOTEM_OF_UNDYING)) {
                Menus.click(p.inventoryMenu, i < 9 ? 36 + i : i, 40, ClickType.SWAP); // 40: the off hand
                totems++;
                return;
            }
        }
    }
}
