package com.dahye.bridge;

import com.mojang.logging.LogUtils;
import java.io.IOException;
import net.neoforged.api.distmarker.Dist;
import net.neoforged.bus.api.IEventBus;
import net.neoforged.fml.common.Mod;
import net.neoforged.fml.event.lifecycle.FMLClientSetupEvent;
import net.neoforged.neoforge.common.NeoForge;
import org.slf4j.Logger;

/** Client-only entry point. Without a valid token the bridge stays off and the game runs as usual. */
@Mod(value = BridgeMod.MOD_ID, dist = Dist.CLIENT)
public final class BridgeMod {
    public static final String MOD_ID = "dahyebridge";
    private static final Logger LOGGER = LogUtils.getLogger();

    public BridgeMod(IEventBus modBus) {
        modBus.addListener((FMLClientSetupEvent event) -> event.enqueueWork(BridgeMod::start));
    }

    private static void start() {
        try {
            EventHub events = new EventHub();
            BridgeConfig config = BridgeConfig.load();
            Bridge bridge = new Bridge(config, events);
            HttpServer.start(config, events, bridge);
            NeoForge.EVENT_BUS.addListener(bridge::onTick);
            NeoForge.EVENT_BUS.addListener(bridge::onMovementInput);
            NeoForge.EVENT_BUS.addListener(bridge::onLogin);
            NeoForge.EVENT_BUS.addListener(bridge::onLogout);
            NeoForge.EVENT_BUS.addListener(bridge::onChat);
        } catch (IOException e) {
            LOGGER.error("Dahye bridge is off: {}", e.getMessage());
        }
    }
}
