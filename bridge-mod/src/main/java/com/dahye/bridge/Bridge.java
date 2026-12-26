package com.dahye.bridge;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.mojang.logging.LogUtils;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.util.StringUtil;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.item.ItemStack;
import net.neoforged.fml.ModList;
import net.neoforged.neoforge.client.event.ClientChatReceivedEvent;
import net.neoforged.neoforge.client.event.ClientPlayerNetworkEvent;
import net.neoforged.neoforge.client.event.ClientTickEvent;
import net.neoforged.neoforge.client.event.MovementInputUpdateEvent;

/** Connects the game events, the reflexes, the actions and the HTTP API. Runs on the game thread only. */
final class Bridge implements HttpServer.Api {
    /** Some servers send player chat as plain system text. */
    private static final Pattern PLAIN_CHAT = Pattern.compile("^<([A-Za-z0-9_]{1,16})> (.+)$", Pattern.DOTALL);
    private static final int MAX_CHAT = 256;
    private static final Pattern BLOCK_QUERY = Pattern.compile("pos=(-?\\d{1,8}),(-?\\d{1,8}),(-?\\d{1,8})");

    private final Minecraft mc = Minecraft.getInstance();
    private final BridgeConfig config;
    private final EventHub events;
    private final BaritoneAdapter baritone = new BaritoneAdapter();
    private final VanillaActions vanilla = new VanillaActions(baritone);
    private final McaAdapter mca; // null without that mod
    private final ActionManager actions;
    private final ReflexController reflexes;
    private final SoundFix sound = SoundFix.create();
    private final Set<String> saidIds = new LinkedHashSet<>();

    private boolean dead;
    private int deadTicks;
    private boolean deathTold;
    private Map<String, Integer> atDeath;
    private BlockPos diedAt;
    private final Map<String, Integer> toolWarned = new java.util.HashMap<>();
    private int ticks;
    private float lastHp;
    private int lastFood;
    private String lastDim;
    private Map<String, Integer> lastInventory;
    private String reflex;

    Bridge(BridgeConfig config, EventHub events) {
        this.config = config;
        this.events = events;
        mca = villagers(baritone, events);
        reflexes = new ReflexController(events);
        actions = new ActionManager(baritone, vanilla, mca, events, reflexes.body);
        baritone.body = reflexes.body;
    }

    private static McaAdapter villagers(BaritoneAdapter baritone, EventHub events) {
        try {
            return ModList.get().isLoaded("mca") ? new McaAdapter(baritone, events) : null;
        } catch (IllegalStateException | LinkageError e) {
            LogUtils.getLogger().error("No villager actions: this version of MCA Reborn is not supported", e);
            return null;
        }
    }

    private net.minecraft.resources.ResourceKey<net.minecraft.world.level.Level> dimNow;

    void onTick(ClientTickEvent.Pre event) {
        if (sound != null) {
            sound.tick();
        }
        LocalPlayer p = mc.player;
        if (p == null || mc.level == null) {
            return;
        }
        if (p.isDeadOrDying()) {
            onDead(p);
            return;
        }
        if (mc.screen instanceof net.minecraft.client.gui.screens.WinScreen win) {
            win.onClose(); // the credits after the End: until they are closed she is nowhere
        }
        if (dead) {
            dead = false;
            respawned(p);
        } else if (dimNow != null && dimNow != p.level().dimension()) {
            JsonObject o = new JsonObject();
            o.addProperty("event", "dimension");
            o.addProperty("from", Portal.name(dimNow));
            o.addProperty("dim", Portal.name(p.level().dimension()));
            o.add("pos", SnapshotCollector.pos(Terrain.feet(p)));
            events.publish("system", "normal", o);
        }
        dimNow = p.level().dimension();
        // An action without a Baritone process is waiting for a way out of the water, so that counts as idle
        reflex = reflexes.tick(p, baritone.isBusy() || Dive.breathsLeft() >= 0, baritone.wantsToWalk(), actions.currentId());
        baritone.setPaused(reflex != null);
        actions.tick(reflex);
        watchBlasts(p);
        Pickup.watch(p, events);
        if (mca != null) {
            mca.tick(actions.currentId() != null, reflex != null);
        }
        if (++ticks % 20 == 0) {
            publishChanges(p);
            checkWear(p);
        }
    }

    private void onDead(LocalPlayer p) {
        if (!dead) {
            dead = true;
            deadTicks = 0;
            reflex = null;
            reflexes.reset();
            baritone.setPaused(false);
            actions.tick(null);
            deathTold = false;
            atDeath = SnapshotCollector.inventory(p);
            diedAt = Terrain.feet(p);
        }
        // The server tells the cause on the death screen; the client itself only knows "died"
        String cause = deathScreenCause();
        if (!deathTold && (cause != null || deadTicks >= 25)) {
            deathTold = true;
            JsonObject o = new JsonObject();
            o.addProperty("event", "death");
            o.add("pos", SnapshotCollector.pos(diedAt));
            o.addProperty("dim", SnapshotCollector.shortName(p.level().dimension().location()));
            o.addProperty("cause", cause != null ? cause : p.getCombatTracker().getDeathMessage().getString());
            events.publish("system", "high", o);
        }
        if (++deadTicks == 30 && reflexes.cfg.on("autoRespawn")) {
            p.respawn();
            mc.setScreen(null);
            deadTicks = 0; // try again if the server ignored it
        }
    }

    void onMovementInput(MovementInputUpdateEvent event) {
        if (event.getEntity() == mc.player) {
            reflexes.body.apply(event.getInput());
        }
    }

    void onLogin(ClientPlayerNetworkEvent.LoggingIn event) {
        dead = false;
        lastInventory = null;
        BaritoneAdapter.warmUpDrops();
        baritone.avoidUnknownBlocks();
        system("joined");
    }

    void onLogout(ClientPlayerNetworkEvent.LoggingOut event) {
        if (event.getPlayer() == null) {
            return; // also fired when no world was open
        }
        reflex = null;
        reflexes.reset();
        baritone.setPaused(false);
        actions.onLeftWorld();
        system("left");
    }

    private String deathScreenCause() {
        if (!(mc.screen instanceof net.minecraft.client.gui.screens.DeathScreen screen)) {
            return null;
        }
        try {
            for (java.lang.reflect.Field f : net.minecraft.client.gui.screens.DeathScreen.class.getDeclaredFields()) {
                if (f.getType() == net.minecraft.network.chat.Component.class) {
                    f.setAccessible(true);
                    net.minecraft.network.chat.Component c = (net.minecraft.network.chat.Component) f.get(screen);
                    return c == null || c.getString().isBlank() ? null : c.getString();
                }
            }
        } catch (ReflectiveOperationException | RuntimeException e) {
            return null;
        }
        return null;
    }

    /** Where she is now and what is gone. With keepInventory nothing is. */
    private void respawned(LocalPlayer p) {
        JsonObject o = new JsonObject();
        o.addProperty("event", "respawn");
        o.add("pos", SnapshotCollector.pos(Terrain.feet(p)));
        o.addProperty("dim", SnapshotCollector.shortName(p.level().dimension().location()));
        if (diedAt != null) {
            o.add("diedAt", SnapshotCollector.pos(diedAt));
        }
        JsonObject lost = new JsonObject();
        if (atDeath != null) {
            SnapshotCollector.inventoryDelta(atDeath, SnapshotCollector.inventory(p)).asMap().forEach((item, n) -> {
                if (n.getAsInt() < 0) {
                    lost.addProperty(item, -n.getAsInt());
                }
            });
        }
        o.add("lost", lost);
        events.publish("system", lost.isEmpty() ? "normal" : "high", o);
    }

    private record Fuse(BlockPos pos, String kind, boolean due) {
    }

    private Map<Integer, Fuse> fuses = new java.util.HashMap<>();

    /**
     * Explosions near her, such as a creeper at a house. The client hears of none (the sound may be off),
     * so it watches lit TNT and swollen creepers, and says so when one vanishes at the end of its fuse.
     */
    private void watchBlasts(LocalPlayer p) {
        Map<Integer, Fuse> now = new java.util.HashMap<>();
        for (net.minecraft.world.entity.Entity e : mc.level.entitiesForRendering()) {
            if (e.distanceToSqr(p) > 64 * 64) {
                continue;
            }
            if (e instanceof net.minecraft.world.entity.item.PrimedTnt t) {
                now.put(e.getId(), new Fuse(Terrain.feet(e), "tnt", t.getFuse() <= 3));
            } else if (e instanceof net.minecraft.world.entity.monster.Creeper c && c.isAlive()) {
                now.put(e.getId(), new Fuse(Terrain.feet(e), "creeper", c.getSwelling(1f) > 0.7f));
            }
        }
        fuses.forEach((id, f) -> {
            if (f.due() && !now.containsKey(id) && mc.level.getEntity(id) == null) {
                JsonObject o = new JsonObject();
                o.addProperty("event", "explosion");
                o.addProperty("by", f.kind());
                o.add("pos", SnapshotCollector.pos(f.pos()));
                o.addProperty("dist", SnapshotCollector.round(Math.sqrt(f.pos().distToCenterSqr(p.position()))));
                events.publish("system", "high", o);
            }
        });
        fuses = now;
    }
    /** Says once when a tool or armour piece is nearly worn out, and again for a new one. */
    private void checkWear(LocalPlayer p) {
        Map<String, Integer> low = new java.util.HashMap<>();
        for (ItemStack s : SnapshotCollector.worn(p)) {
            int left = s.getMaxDamage() - s.getDamageValue();
            if (left * 10 <= s.getMaxDamage()) {
                low.merge(SnapshotCollector.item(s), left, Math::min);
            }
        }
        low.forEach((item, left) -> {
            Integer before = toolWarned.get(item);
            if (before == null || left > before) {
                JsonObject o = new JsonObject();
                o.addProperty("event", "tool_low");
                o.addProperty("item", item);
                o.addProperty("left", left);
                events.publish("system", "normal", o);
            }
        });
        toolWarned.clear();
        toolWarned.putAll(low);
    }

    private void system(String name) {
        JsonObject o = new JsonObject();
        o.addProperty("event", name);
        events.publish("system", "normal", o);
    }

    void onChat(ClientChatReceivedEvent event) {
        if (mc.player == null) {
            return;
        }
        String sender;
        String text;
        if (event instanceof ClientChatReceivedEvent.Player e) {
            sender = e.getBoundChatType().name().getString();
            text = e.getPlayerChatMessage().signedContent();
        } else {
            if (event instanceof ClientChatReceivedEvent.System s && s.isOverlay()) {
                vanilla.onOverlay(event.getMessage());
                if (mca != null) {
                    mca.onOverlay(event.getMessage());
                }
                return;
            }
            if (mca != null && mca.onMessage(event.getMessage().getString())) {
                return;
            }
            Matcher m = PLAIN_CHAT.matcher(event.getMessage().getString());
            if (!m.matches()) {
                return;
            }
            sender = m.group(1);
            text = m.group(2);
        }
        Player speaker = null;
        for (Player p : mc.level.players()) {
            if (event instanceof ClientChatReceivedEvent.Player ? p.getUUID().equals(event.getSender())
                    : p.getGameProfile().getName().equals(sender)) {
                speaker = p;
                sender = p.getGameProfile().getName();
            }
        }
        if (speaker == mc.player) {
            return;
        }
        String lower = text.toLowerCase(Locale.ROOT);
        boolean addressed = config.wakeNames().stream().anyMatch(n -> lower.contains(n.toLowerCase(Locale.ROOT)))
                || lower.contains(mc.player.getGameProfile().getName().toLowerCase(Locale.ROOT));
        JsonObject o = new JsonObject();
        o.addProperty("sender", sender);
        o.addProperty("text", text);
        o.addProperty("addressed", addressed);
        o.add("speaker", speaker == null ? null : SnapshotCollector.speaker(mc.player, speaker));
        events.publish("chat", addressed ? "high" : "normal", o);
    }

    private void publishChanges(LocalPlayer p) {
        Map<String, Integer> inventory = SnapshotCollector.inventory(p);
        String dim = SnapshotCollector.shortName(p.level().dimension().location());
        int food = p.getFoodData().getFoodLevel();
        JsonObject o = new JsonObject();
        if (lastInventory != null) {
            if (p.getHealth() != lastHp) {
                o.addProperty("hp", SnapshotCollector.round(p.getHealth()));
            }
            if (food != lastFood) {
                o.addProperty("food", food);
            }
            if (!dim.equals(lastDim)) {
                o.addProperty("dim", dim);
            }
            JsonObject diff = SnapshotCollector.inventoryDelta(lastInventory, inventory);
            if (!diff.isEmpty()) {
                o.add("inv", diff);
            }
        }
        lastHp = p.getHealth();
        lastFood = food;
        lastDim = dim;
        lastInventory = inventory;
        if (!o.isEmpty()) {
            events.publish("state_delta", "low", o);
        }
    }

    @Override
    public JsonObject submit(JsonObject request) {
        return actions.submit(request);
    }

    @Override
    public JsonObject action(String id) {
        return actions.get(id);
    }

    @Override
    public JsonObject cancel(String id) {
        reflexes.callOff();
        return actions.cancel(id);
    }

    @Override
    public JsonObject say(JsonObject request) {
        String text = StringUtil.filterText(BaritoneAdapter.Args.string(request, "text").replaceAll("\\s+", " ")).strip();
        if (text.isEmpty() || text.length() > MAX_CHAT) {
            throw BridgeException.badArgs("text must be 1 to " + MAX_CHAT + " characters");
        }
        if (text.startsWith("/") || text.startsWith("#")) {
            throw BridgeException.badArgs("text must not start with / or #");
        }
        if (mc.player == null) {
            throw BridgeException.notInWorld("not in a world");
        }
        JsonObject o = new JsonObject();
        o.addProperty("ok", true);
        if (request.has("sayId") && !saidIds.add(BaritoneAdapter.Args.string(request, "sayId"))) {
            o.addProperty("duplicate", true);
            return o;
        }
        if (saidIds.size() > 64) {
            saidIds.remove(saidIds.iterator().next());
        }
        mc.player.connection.sendChat(text);
        return o;
    }

    @Override
    public JsonObject state() {
        JsonObject o = new JsonObject();
        LocalPlayer p = mc.player;
        o.addProperty("ok", true);
        o.addProperty("inWorld", p != null && !p.isDeadOrDying());
        if (p == null) {
            return o;
        }
        o.add("pos", SnapshotCollector.pos(Terrain.feet(p)));
        o.addProperty("dim", SnapshotCollector.shortName(p.level().dimension().location()));
        o.addProperty("hp", SnapshotCollector.round(p.getHealth()));
        o.addProperty("food", p.getFoodData().getFoodLevel());
        o.addProperty("air", SnapshotCollector.air(p));
        o.addProperty("day", p.level().getDayTime() % 24000 < 12542);
        JsonObject inv = new JsonObject();
        SnapshotCollector.inventory(p).forEach(inv::addProperty);
        o.add("inv", inv);
        o.addProperty("held", SnapshotCollector.item(p.getMainHandItem()));
        JsonArray armor = new JsonArray();
        for (ItemStack s : List.copyOf(p.getInventory().armor).reversed()) {
            if (!s.isEmpty()) {
                armor.add(SnapshotCollector.item(s));
            }
        }
        o.add("armor", armor);
        JsonArray wear = new JsonArray();
        for (ItemStack s : SnapshotCollector.worn(p)) {
            JsonObject w = new JsonObject();
            w.addProperty("item", SnapshotCollector.item(s));
            w.addProperty("left", s.getMaxDamage() - s.getDamageValue());
            w.addProperty("of", s.getMaxDamage());
            wear.add(w);
        }
        o.add("durability", wear);
        o.addProperty("inWater", p.isInWater());
        o.addProperty("sleeping", p.isSleeping());
        o.addProperty("screen", mc.screen == null ? null : mc.screen.getClass().getSimpleName());
        JsonArray threats = new JsonArray();
        mc.level.getEntitiesOfClass(LivingEntity.class, p.getBoundingBox().inflate(16), e -> e instanceof Enemy && e.isAlive()).stream()
                .sorted(java.util.Comparator.comparingDouble(p::distanceTo)).limit(8).forEach(e -> {
                    JsonObject t = new JsonObject();
                    t.addProperty("name", e.getType().toShortString());
                    t.addProperty("dist", SnapshotCollector.round(p.distanceTo(e)));
                    t.add("pos", SnapshotCollector.pos(Terrain.feet(e)));
                    threats.add(t);
                });
        o.add("threats", threats);
        o.addProperty("action", actions.currentId());
        o.addProperty("reflex", reflex);
        o.addProperty("reflexDetail", reflexes.detail());
        return o;
    }

    @Override
    public JsonObject block(String query) {
        Matcher m = BLOCK_QUERY.matcher(query == null ? "" : query);
        if (!m.matches()) {
            throw BridgeException.badArgs("use /block?pos=x,y,z with whole numbers");
        }
        if (mc.level == null) {
            throw BridgeException.notInWorld("not in a world");
        }
        BlockPos pos = new BlockPos(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)));
        if (!Reach.loaded(mc.level, pos)) {
            throw new BridgeException("NOT_FOUND", "abort", "that block is not loaded");
        }
        JsonObject o = new JsonObject();
        o.addProperty("ok", true);
        o.addProperty("name", SnapshotCollector.name(mc.level.getBlockState(pos)));
        return o;
    }

    @Override
    public JsonObject blocks(String query) {
        if (mc.level == null) {
            throw BridgeException.notInWorld("not in a world");
        }
        return Survey.blocks(mc.level, query);
    }

    @Override
    public JsonObject entities(String query) {
        if (mc.level == null || mc.player == null) {
            throw BridgeException.notInWorld("not in a world");
        }
        return Targets.list(mc.player, query);
    }

    @Override
    public JsonObject surface(String query) {
        if (mc.level == null) {
            throw BridgeException.notInWorld("not in a world");
        }
        return Survey.surface(mc.level, query);
    }

    @Override
    public CompletableFuture<JsonObject> village() {
        if (mc.level == null || mc.player == null) {
            throw BridgeException.notInWorld("not in a world");
        }
        if (mca == null) {
            throw new BridgeException("NO_MCA", "abort", "MCA Reborn is not installed");
        }
        return mca.village();
    }

    @Override
    public JsonObject villagers() {
        if (mc.level == null || mc.player == null) {
            throw BridgeException.notInWorld("not in a world");
        }
        JsonObject o = new JsonObject();
        o.addProperty("ok", true);
        o.addProperty("mca", mca != null);
        o.add("villagers", mca == null ? new JsonArray() : mca.list());
        return o;
    }

    @Override
    public JsonObject reflexCfg() {
        JsonObject o = new JsonObject();
        o.addProperty("ok", true);
        o.add("cfg", reflexes.cfg.toJson());
        return o;
    }

    @Override
    public JsonObject updateReflexCfg(JsonObject changes) {
        reflexes.cfg.update(changes);
        JsonObject o = new JsonObject();
        o.addProperty("event", "reflex_cfg");
        o.add("cfg", reflexes.cfg.toJson());
        events.publish("system", "low", o);
        return reflexCfg();
    }
}
