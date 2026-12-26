package com.dahye.bridge;

import com.mojang.blaze3d.audio.Library;
import com.mojang.logging.LogUtils;
import java.lang.reflect.Field;
import net.minecraft.client.Minecraft;
import net.minecraft.client.sounds.SoundEngine;
import net.minecraft.client.sounds.SoundManager;

/**
 * When the headphones are unplugged and there is no other device, the game tries to open one in every single tick. That
 * slows it down and fills the disk with hundreds of megabytes of log. This makes it forget the lost device.
 */
final class SoundFix {
    private final Field engine;
    private final Field library;
    private final Field loaded;
    private final Field device;

    private SoundFix() throws NoSuchFieldException {
        engine = open(SoundManager.class, "soundEngine");
        library = open(SoundEngine.class, "library");
        loaded = open(SoundEngine.class, "loaded");
        device = open(Library.class, "currentDevice");
    }

    /** @return null when this version of the game looks different */
    static SoundFix create() {
        try {
            return new SoundFix();
        } catch (NoSuchFieldException e) {
            LogUtils.getLogger().warn("No sound fix for this version", e);
            return null;
        }
    }

    private static Field open(Class<?> c, String name) throws NoSuchFieldException {
        Field f = c.getDeclaredField(name);
        f.setAccessible(true);
        return f;
    }

    void tick() {
        try {
            Object e = engine.get(Minecraft.getInstance().getSoundManager());
            Object l = library.get(e);
            if (!loaded.getBoolean(e) && device.getLong(l) != 0) {
                device.setLong(l, 0);
            }
        } catch (IllegalAccessException e) {
            throw new IllegalStateException(e);
        }
    }
}