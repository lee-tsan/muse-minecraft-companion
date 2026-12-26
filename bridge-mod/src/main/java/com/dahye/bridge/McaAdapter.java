package com.dahye.bridge;

import baritone.api.pathing.goals.GoalNear;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.StreamSupport;
import net.conczin.mca.Config;
import net.conczin.mca.client.gui.BlueprintScreen;
import net.conczin.mca.client.gui.InteractScreen;
import net.conczin.mca.client.gui.MCAScreens;
import net.conczin.mca.entity.VillagerEntityMCA;
import net.conczin.mca.entity.ai.Chore;
import net.conczin.mca.entity.ai.MoveState;
import net.conczin.mca.item.SpecialCaseGift;
import net.conczin.mca.network.Network;
import net.conczin.mca.network.c2s.InteractionDialogueMessage;
import net.conczin.mca.network.c2s.ReportBuildingMessage;
import net.conczin.mca.registry.TagsMCA;
import net.conczin.mca.resources.data.dialogue.Question;
import net.conczin.mca.server.world.data.Building;
import net.conczin.mca.server.world.data.Village;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.components.Button;
import net.minecraft.client.gui.screens.PauseScreen;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.contents.TranslatableContents;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.ClipContext;
import net.minecraft.world.phys.EntityHitResult;
import net.minecraft.world.phys.HitResult;
import net.minecraft.world.phys.Vec3;

/**
 * Talks to the villagers of MCA Reborn by using that mod's own screen like a player does: click the villager, wait for
 * the screen, press its buttons. So she can only do what the villager offers her. The server itself does not check that.
 *
 * <p>Only touch this class when the mod is installed. It is made for MCA 7.7.36 and reads private fields of its screen.
 */
final class McaAdapter {
    /** Every command she may give, with the buttons that lead to it. */
    private static final Map<String, List<String>> LAYOUTS = new LinkedHashMap<>();

    static {
        for (String c : List.of("follow", "stay", "move", "armor", "ridehorse", "pick_up", "execute", "pardon")) {
            LAYOUTS.put(c, List.of("interact"));
        }
        for (String c : List.of("sethome", "setworkplace", "gohome")) {
            LAYOUTS.put(c, List.of("interact", "locations"));
        }
        for (String c : List.of("profession.none", "profession.guard", "profession.archer")) {
            LAYOUTS.put(c, List.of("interact", "professions"));
        }
        for (String c : List.of("harvesting", "chopping", "hunting", "fishing", "stopworking")) {
            LAYOUTS.put(c, List.of("work"));
        }
    }

    /** These change a family or a life for good, so the player has to agree first. */
    private static final Set<String> SERIOUS_COMMANDS = Set.of("execute");
    private static final Set<String> SERIOUS_ANSWERS = Set.of("procreate.confirm", "divorce.confirm", "adopt.confirm");

    /** What follows the name. A villager at work shows the job too: "Bob (chopping): No problem!" */
    private static final Pattern SAID = Pattern.compile("(?: \\([^)]*\\))?: (.*)", Pattern.DOTALL);
    private static final String SCAN = "blueprint.scan.";
    /** Answers about rooms, with the scan result that means the same. */
    private static final Map<String, String> ROOM_ANSWERS = Map.of("blueprint.buildingAdded", "success", "blueprint.roomAdded", "success",
            "blueprint.roomUpdated", "identical", "blueprint.roomAlreadyAdded", "overlap");
    private static final double REACH = 2.9;
    private static final double LIST_RANGE = 64;
    private static final int SERVER_WAIT = 60;
    private static final int IDLE_TICKS = 60 * 20;

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final EventHub events;
    private final Field villagerField = field(InteractScreen.class, "villager");
    private final Field questionField = field(InteractScreen.class, "dialogQuestionId");
    private final Field answersField = field(InteractScreen.class, "dialogAnswers");
    private final Field fatherField = field(InteractScreen.class, "father");
    private final Field motherField = field(InteractScreen.class, "mother");
    private final Field spouseField = field(InteractScreen.class, "spouse");
    private final Field marriageField = field(InteractScreen.class, "marriageState");
    private final Field villageField = field(BlueprintScreen.class, "village");
    private final Field pageField = field(BlueprintScreen.class, "page");
    private Work current;
    private String scanResult;
    private CompletableFuture<JsonObject> asked;
    private BlueprintScreen askedScreen;
    private int askedTicks;
    private int idle;

    McaAdapter(BaritoneAdapter baritone, EventHub events) {
        this.baritone = baritone;
        this.events = events;
    }

    private static Field field(Class<?> screen, String name) {
        try {
            Field f = screen.getDeclaredField(name);
            f.setAccessible(true);
            return f;
        } catch (NoSuchFieldException e) {
            throw new IllegalStateException("this version of MCA Reborn is not supported", e);
        }
    }

    private static Object read(Field f, Screen s) {
        try {
            return f.get(s);
        } catch (IllegalAccessException e) {
            throw new IllegalStateException(e);
        }
    }

    /** @return null when the command is not about villagers */
    BaritoneAdapter.Task create(String cmd, JsonObject args) {
        return switch (cmd) {
            case "villager_talk" -> new Talk(find(args));
            case "villager_answer" -> new Answer(args);
            case "villager_command" -> new Command(args);
            case "villager_gift" -> new Gift(args);
            case "register_building" -> new Register();
            default -> null;
        };
    }

    // ---- what she sees and hears ----

    private InteractScreen screen() {
        return mc.screen instanceof InteractScreen s ? s : null;
    }

    /** Ends a conversation, so that the villager is free again. */
    void close() {
        InteractScreen s = screen();
        if (s != null) {
            s.onClose();
        }
    }

    /** A conversation stays open between two actions, but not forever and not in danger. */
    void tick(boolean busy, boolean danger) {
        idle = busy || screen() == null ? 0 : idle + 1;
        if (danger || idle > IDLE_TICKS) {
            close();
        }
        if (asked != null) {
            answerVillage();
        }
    }

    /** Looks at the village like through the blueprint. Its window opens for a moment, because only that gets the answer. */
    CompletableFuture<JsonObject> village() {
        if (asked != null) {
            return asked;
        }
        if (mc.screen != null && !(mc.screen instanceof PauseScreen)) {
            throw new BridgeException("BUSY", "retry", "a menu is open");
        }
        askedScreen = new BlueprintScreen();
        askedTicks = 0;
        mc.setScreen(askedScreen);
        asked = new CompletableFuture<>();
        return asked;
    }

    private void answerVillage() {
        CompletableFuture<JsonObject> f = asked;
        if (mc.screen != askedScreen) {
            asked = null;
            f.completeExceptionally(new BridgeException("BUSY", "retry", "another menu came up"));
        } else if (!"waiting".equals(read(pageField, askedScreen))) {
            asked = null;
            JsonObject o = new JsonObject();
            o.addProperty("ok", true);
            o.add("village", describe((Village) read(villageField, askedScreen)));
            askedScreen.onClose();
            f.complete(o);
        } else if (++askedTicks > SERVER_WAIT) {
            asked = null;
            askedScreen.onClose();
            f.completeExceptionally(noAnswer());
        }
    }

    private static JsonObject describe(Village v) {
        if (v == null) {
            return null; // none within 32 blocks
        }
        JsonObject o = new JsonObject();
        o.addProperty("id", v.getId());
        o.addProperty("name", v.getName());
        o.addProperty("isVillage", v.isVillage()); // MCA wants a number of buildings before it counts as one
        o.addProperty("population", v.getPopulation());
        o.addProperty("maxPopulation", v.getMaxPopulation());
        o.addProperty("autoScan", v.isAutoScan());
        JsonArray buildings = new JsonArray();
        v.getBuildings().values().stream().sorted(Comparator.comparingInt(Building::getId)).forEach(b -> buildings.add(describe(b)));
        o.add("buildings", buildings);
        JsonArray residents = new JsonArray();
        v.getResidentNames().forEach((id, name) -> {
            JsonObject r = new JsonObject();
            r.addProperty("id", id.toString());
            r.addProperty("name", name);
            residents.add(r);
        });
        o.add("residents", residents);
        return o;
    }

    private static JsonObject describe(Building b) {
        JsonObject o = new JsonObject();
        o.addProperty("id", b.getId());
        o.addProperty("type", b.getType());
        o.addProperty("text", Component.translatable("buildingType." + b.getType()).getString());
        o.add("from", SnapshotCollector.pos(b.getPos0()));
        o.add("to", SnapshotCollector.pos(b.getPos1()));
        o.addProperty("size", b.getSize());
        return o;
    }

    private List<VillagerEntityMCA> around() {
        LocalPlayer p = mc.player;
        return StreamSupport.stream(mc.level.entitiesForRendering().spliterator(), false)
                .filter(e -> e instanceof VillagerEntityMCA v && v.isAlive() && v.distanceTo(p) <= LIST_RANGE)
                .map(VillagerEntityMCA.class::cast)
                .sorted(Comparator.comparingDouble(p::distanceToSqr)).toList();
    }

    /** What villagers say arrives as plain system text. Returns true when it was a villager. */
    boolean onMessage(String text) {
        for (VillagerEntityMCA v : around()) {
            String name = Config.getInstance().villagerChatPrefix + v.getName().getString();
            Matcher m = text.startsWith(name) ? SAID.matcher(text.substring(name.length())) : null;
            if (m != null && m.matches()) {
                String said = m.group(1);
                JsonObject o = new JsonObject();
                o.addProperty("id", v.getUUID().toString());
                o.addProperty("name", v.getName().getString());
                o.addProperty("text", said);
                events.publish("villager_say", "low", o);
                if (current != null && current.id.equals(v.getUUID())) {
                    current.said.add(said);
                }
                return true;
            }
        }
        return false;
    }

    /** The answer to a building report appears above the hotbar. */
    void onOverlay(Component message) {
        if (message.getContents() instanceof TranslatableContents t) {
            if (t.getKey().startsWith(SCAN)) {
                scanResult = t.getKey().substring(SCAN.length());
            } else if (ROOM_ANSWERS.containsKey(t.getKey())) {
                scanResult = ROOM_ANSWERS.get(t.getKey());
            }
        }
    }

    private static String lower(Enum<?> e) {
        return e.name().toLowerCase(Locale.ROOT);
    }

    private JsonObject describe(VillagerEntityMCA v) {
        var brain = v.getVillagerBrain();
        JsonObject o = new JsonObject();
        o.addProperty("id", v.getUUID().toString());
        o.addProperty("name", v.getName().getString());
        o.add("pos", SnapshotCollector.pos(Terrain.feet(v)));
        o.addProperty("dist", SnapshotCollector.round(v.distanceTo(mc.player)));
        o.addProperty("hearts", brain.getMemoriesForPlayer(mc.player).getHearts());
        o.addProperty("age", lower(v.getAgeState()));
        o.addProperty("gender", lower(v.getGenetics().getGender()));
        o.addProperty("profession", SnapshotCollector.shortName(BuiltInRegistries.VILLAGER_PROFESSION.getKey(v.getProfession())));
        o.addProperty("mood", brain.getMood().getName().toLowerCase(Locale.ROOT));
        o.addProperty("personality", brain.getPersonalityId().getPath());
        o.addProperty("move", lower(brain.getMoveState()));
        o.addProperty("job", lower(brain.getCurrentJob()));
        o.addProperty("hp", SnapshotCollector.round(v.getHealth()));
        o.addProperty("sleeping", v.isSleeping());
        JsonObject text = new JsonObject();
        text.addProperty("profession", v.getProfessionText().getString());
        text.addProperty("mood", brain.getMood().getText().getString());
        text.addProperty("personality", brain.getPersonality().getName().getString());
        JsonArray traits = new JsonArray();
        v.getTraits().getTraits().forEach(t -> traits.add(t.getName().getString()));
        text.add("traits", traits);
        o.add("text", text);
        return o;
    }

    JsonArray list() {
        JsonArray a = new JsonArray();
        around().stream().limit(32).forEach(v -> a.add(describe(v)));
        return a;
    }

    // ---- shared by the actions ----

    private static BridgeException gone(String msg) {
        return new BridgeException("NO_VILLAGER", "ask_player", msg);
    }

    private static BridgeException noAnswer() {
        return new BridgeException("VILLAGER_NO_ANSWER", "retry", "the server did not answer within 3 s");
    }

    private static void confirm(JsonObject args, String what) {
        if (!(args.has("confirmed") && args.get("confirmed").isJsonPrimitive() && args.get("confirmed").getAsBoolean())) {
            throw new BridgeException("NEEDS_CONFIRMATION", "ask_player", what + " changes a life for good: ask the player, then send confirmed: true");
        }
    }

    private VillagerEntityMCA find(JsonObject args) {
        String wanted = BaritoneAdapter.Args.string(args, "villager");
        List<VillagerEntityMCA> hits = around().stream()
                .filter(v -> v.getUUID().toString().equals(wanted) || v.getName().getString().equalsIgnoreCase(wanted)).toList();
        if (hits.isEmpty()) {
            throw gone("cannot see a villager called " + wanted);
        }
        if (hits.size() > 1) {
            JsonArray a = new JsonArray();
            hits.forEach(v -> a.add(describe(v)));
            JsonObject evidence = new JsonObject();
            evidence.add("villagers", a);
            throw new BridgeException("VILLAGER_AMBIGUOUS", "ask_player", "several villagers have that name, so send the id", evidence);
        }
        return hits.getFirst();
    }

    /** The villager of the open conversation. */
    private VillagerEntityMCA partner() {
        InteractScreen s = screen();
        if (s == null || read(answersField, s) == null || !(read(villagerField, s) instanceof VillagerEntityMCA v)) {
            throw new BridgeException("NO_DIALOGUE", "retry", "no conversation is open, so start with villager_talk");
        }
        return v;
    }

    /** Some items do something else to a villager than opening the screen. */
    private static boolean harmless(VillagerEntityMCA v, ItemStack s) {
        return v.canInteractWithItemStackInHand(s) && !s.is(TagsMCA.Items.VILLAGER_EGGS)
                && !Config.getInstance().villagerInteractionItemBlacklist.contains(BuiltInRegistries.ITEM.getKey(s.getItem()).toString());
    }

    private static boolean offers(InteractScreen s, String layout, String button) {
        return MCAScreens.getInstance().getScreen(layout).stream().flatMap(Arrays::stream)
                .anyMatch(b -> b.identifier().equals("gui.button." + button) && b.isValidForConstraint(s.getConstraints()));
    }

    /** True when every button on the way to a command can be pressed. */
    private static boolean offered(InteractScreen s, String command) {
        String layout = "main";
        for (String next : LAYOUTS.get(command)) {
            if (!offers(s, layout, next)) {
                return false;
            }
            layout = next;
        }
        return offers(s, layout, command);
    }

    /** Presses buttons one after another. The screen ignores clicks that follow too fast. */
    private static final class Presses {
        private static final int PAUSE = 4;
        private final List<String> buttons;
        private int next;
        private int wait = PAUSE;

        Presses(List<String> buttons) {
            this.buttons = buttons;
        }

        /** @return true when the last one was pressed */
        boolean tick(InteractScreen s) {
            if (--wait > 0) {
                return false;
            }
            wait = PAUSE;
            String key = "gui.button." + buttons.get(next);
            for (var child : s.children()) {
                if (child instanceof Button b && b.active && b.visible
                        && b.getMessage().getContents() instanceof TranslatableContents t && t.getKey().equals(key)) {
                    b.onPress();
                    return ++next == buttons.size();
                }
            }
            throw new BridgeException("VERIFY_MISMATCH", "retry", "the button " + key + " is not on the screen");
        }
    }

    /** Walks to a villager, who may walk as well. */
    private final class Approach {
        private static final int TRIES = 6;
        private final BaritoneAdapter.Restart restart = new BaritoneAdapter.Restart();
        private BlockPos target;
        private GoalNear goal;
        private int tries;
        private int still;
        private int sinceWalk;

        private void walk(VillagerEntityMCA v) {
            target = Terrain.feet(v);
            goal = new GoalNear(target, tries > 1 ? 1 : 2);
            sinceWalk = 0;
            baritone.walkTo(goal);
        }

        /** @return the point to click, after standing still and looking at it, or null while it is still on its way */
        Vec3 tick(VillagerEntityMCA v) {
            LocalPlayer p = mc.player;
            Vec3 point = visible(p, v);
            if (point != null && !p.isShiftKeyDown()) {
                if (baritone.walking()) {
                    baritone.stop();
                }
                goal = null;
                Body.lookAt(p, point);
                still = p.getDeltaMovement().horizontalDistance() < 0.05 ? still + 1 : 0;
                return still > 2 ? point : null;
            }
            still = 0;
            sinceWalk++;
            if (goal == null || sinceWalk > 10 && Terrain.feet(v).distSqr(target) > 4) {
                walk(v);
                return null;
            }
            if (baritone.walking()) {
                return null;
            }
            BlockPos feet = Terrain.feet(p);
            if (!goal.isInGoal(feet.getX(), feet.getY(), feet.getZ()) && restart.retry(() -> baritone.walkTo(goal))) {
                return null;
            }
            if (++tries >= TRIES) {
                throw baritone.noPath(goal);
            }
            walk(v);
            return null;
        }

        /** A point of the villager that is close enough and not behind a wall, or null. */
        private Vec3 visible(LocalPlayer p, VillagerEntityMCA v) {
            Vec3 eye = p.getEyePosition();
            for (Vec3 point : List.of(v.getEyePosition(), v.getBoundingBox().getCenter())) {
                if (point.distanceTo(eye) <= REACH && p.level().clip(new ClipContext(eye, point, ClipContext.Block.OUTLINE,
                        ClipContext.Fluid.NONE, p)).getType() == HitResult.Type.MISS) {
                    return point;
                }
            }
            return null;
        }
    }

    private abstract class Work extends BaritoneAdapter.Task {
        private static final int TRIES = 3;
        final UUID id;
        final List<String> said = new ArrayList<>();
        boolean keepOpen;
        private final int heartsBefore;
        private Approach approach = new Approach();
        private JsonObject relation;
        private JsonArray commands;
        private int clicks;
        private int wait;

        Work(VillagerEntityMCA v) {
            id = v.getUUID();
            heartsBefore = hearts(v);
        }

        private int hearts(VillagerEntityMCA v) {
            return v.getVillagerBrain().getMemoriesForPlayer(mc.player).getHearts();
        }

        VillagerEntityMCA villager() {
            return around().stream().filter(v -> v.getUUID().equals(id)).findFirst().orElseThrow(() -> gone("the villager is gone"));
        }

        @Override
        void start() {
            current = this;
        }

        @Override
        void end() {
            current = null;
            if (!keepOpen) {
                close();
            }
        }

        @Override
        boolean isMovement() {
            return baritone.walking();
        }

        /** Clicks the villager until the screen is there and the server has filled it in. */
        InteractScreen open(VillagerEntityMCA v) {
            LocalPlayer p = mc.player;
            InteractScreen s = screen();
            if (s != null && read(villagerField, s) == v) {
                if (s.getConstraints().isEmpty()) {
                    if (--wait < -SERVER_WAIT) {
                        throw noAnswer();
                    }
                    return null;
                }
                clicks = 0;
                wait = 0;
                approach = new Approach();
                look(s);
                return s;
            }
            close();
            if (p.containerMenu != p.inventoryMenu) {
                p.closeContainer();
            }
            if (--wait > 0) {
                return null;
            }
            Vec3 point = approach.tick(v);
            if (point == null) {
                return null;
            }
            if (clicks++ == TRIES) {
                throw new BridgeException("VILLAGER_BUSY", "retry", "the villager does not react, maybe out of fear");
            }
            if (!harmless(v, p.getMainHandItem())) {
                Menus.hold(p, i -> !i.isEmpty() && harmless(v, i));
            }
            mc.gameMode.interactAt(p, v, new EntityHitResult(v, point), InteractionHand.MAIN_HAND);
            p.swing(InteractionHand.MAIN_HAND);
            wait = 20;
            return null;
        }

        /** Remembers what only the open screen knows. */
        void look(InteractScreen s) {
            Object state = read(marriageField, s);
            String marriage = state instanceof Enum<?> e ? lower(e) : null;
            relation = new JsonObject();
            relation.addProperty("state", marriage);
            relation.addProperty("spouse", marriage != null && !marriage.equals("single") && read(spouseField, s) instanceof Component c ? c.getString() : null);
            relation.addProperty("father", (String) read(fatherField, s));
            relation.addProperty("mother", (String) read(motherField, s));
            commands = new JsonArray();
            LAYOUTS.keySet().stream().filter(c -> offered(s, c)).forEach(commands::add);
        }

        JsonObject evidence(VillagerEntityMCA v) {
            JsonObject who = describe(v);
            who.add("relation", relation);
            who.add("commands", commands);
            JsonArray words = new JsonArray();
            said.forEach(words::add);
            JsonObject o = new JsonObject();
            o.add("villager", who);
            o.addProperty("heartsDelta", hearts(v) - heartsBefore);
            o.add("said", words);
            return o;
        }

        BridgeException refused(String msg, JsonObject evidence) {
            return new BridgeException("VILLAGER_REFUSED", "ask_player", msg, evidence);
        }
    }

    // ---- talking ----

    /** Waits for the next question or for the end of the conversation. */
    private abstract class Conversation extends Work {
        private static final int SETTLE = 6;
        boolean waiting;
        private Object asked;
        private int waited;
        private int settled;

        Conversation(VillagerEntityMCA v) {
            super(v);
        }

        void expect(InteractScreen s) {
            asked = read(answersField, s);
            waiting = true;
        }

        JsonObject answer(VillagerEntityMCA v) {
            InteractScreen s = screen();
            if (s != null && read(answersField, s) == asked) {
                if (++waited > SERVER_WAIT) {
                    throw noAnswer();
                }
                return null;
            }
            if (++settled < SETTLE) {
                return null; // the words and the hearts come a moment later
            }
            keepOpen = true;
            return result(v, s);
        }

        /** @param s the screen, or null when the villager ended the conversation */
        JsonObject result(VillagerEntityMCA v, InteractScreen s) {
            JsonObject dialogue = null;
            if (s != null) {
                String question = (String) read(questionField, s);
                JsonArray answers = new JsonArray();
                for (Object a : (List<?>) read(answersField, s)) {
                    JsonObject one = new JsonObject();
                    one.addProperty("id", (String) a);
                    one.addProperty("text", Component.translatable(Question.getTranslationKey(question, (String) a)).getString());
                    answers.add(one);
                }
                dialogue = new JsonObject();
                dialogue.addProperty("question", question);
                dialogue.add("answers", answers);
            }
            JsonObject o = evidence(v);
            o.add("dialogue", dialogue);
            return o;
        }
    }

    private final class Talk extends Conversation {
        private Presses presses;

        Talk(VillagerEntityMCA v) {
            super(v);
        }

        @Override
        JsonObject tick() {
            VillagerEntityMCA v = villager();
            if (waiting) {
                return answer(v);
            }
            InteractScreen s = open(v);
            if (s == null) {
                return null;
            }
            if (read(answersField, s) != null) {
                keepOpen = true;
                return result(v, s); // already talking
            }
            if (presses == null) {
                presses = new Presses(List.of("talk"));
            }
            if (presses.tick(s)) {
                expect(s);
            }
            return null;
        }
    }

    private final class Answer extends Conversation {
        private final String question;
        private final String answer;

        Answer(JsonObject args) {
            super(partner());
            InteractScreen s = screen();
            look(s);
            question = (String) read(questionField, s);
            answer = BaritoneAdapter.Args.string(args, "answer");
            if (!((List<?>) read(answersField, s)).contains(answer)) {
                throw new BridgeException("BAD_ARGS", "abort", "that is not one of the answers", result(villager(), s));
            }
            if (SERIOUS_ANSWERS.contains(question + "." + answer)) {
                confirm(args, question);
            }
        }

        @Override
        void start() {
            super.start();
            expect(screen());
            Network.sendToServer(new InteractionDialogueMessage(id, question, answer)); // just what a click on it sends
        }

        @Override
        JsonObject tick() {
            return answer(villager());
        }
    }

    // ---- orders and gifts ----

    private final class Command extends Work {
        private final String command;
        private final Presses presses;
        private final boolean before;
        private boolean pressed;
        private int waited;

        Command(JsonObject args) {
            super(find(args));
            command = BaritoneAdapter.Args.string(args, "command");
            if (!LAYOUTS.containsKey(command)) {
                throw BridgeException.badArgs("command must be one of " + String.join(", ", LAYOUTS.keySet()));
            }
            if (SERIOUS_COMMANDS.contains(command)) {
                confirm(args, command);
            }
            List<String> buttons = new ArrayList<>(LAYOUTS.get(command));
            buttons.add(command);
            presses = new Presses(buttons);
            before = switched(villager());
        }

        /** The state of the commands that turn something on or off. */
        private boolean switched(VillagerEntityMCA v) {
            return command.equals("armor") ? v.getVillagerBrain().getArmorWear() : v.isPassenger();
        }

        /** Whether the villager does it now, or null when that cannot be seen from here. */
        private Boolean done(VillagerEntityMCA v) {
            var brain = v.getVillagerBrain();
            return switch (command) {
                case "follow", "stay", "move" -> brain.getMoveState() == MoveState.byCommand(command).orElseThrow();
                case "harvesting", "chopping", "hunting", "fishing" -> brain.getCurrentJob() == Chore.byCommand(command).orElseThrow();
                case "stopworking" -> brain.getCurrentJob() == Chore.NONE;
                case "armor", "ridehorse", "pick_up" -> switched(v) != before;
                case "profession.none", "profession.guard", "profession.archer" ->
                        BuiltInRegistries.VILLAGER_PROFESSION.getKey(v.getProfession()).getPath().equals(command.substring("profession.".length()));
                default -> null;
            };
        }

        @Override
        JsonObject tick() {
            VillagerEntityMCA v = villager();
            Boolean done = done(v);
            if (!pressed) {
                InteractScreen s = open(v);
                if (s == null) {
                    return null;
                }
                if (Boolean.TRUE.equals(done)) {
                    return result(v, true); // it was like that already
                }
                if (!offered(s, command)) {
                    throw refused("the villager does not offer " + command, evidence(v));
                }
                pressed = presses.tick(s);
                return null;
            }
            if (++waited < 10) {
                return null;
            }
            if (done == null ? screen() == null || waited > SERVER_WAIT : done) {
                return result(v, done != null);
            }
            if (waited > SERVER_WAIT) {
                throw refused("the villager did not do it", evidence(v));
            }
            return null;
        }

        private JsonObject result(VillagerEntityMCA v, boolean checked) {
            JsonObject o = evidence(v);
            o.addProperty("command", command);
            o.addProperty("checked", checked);
            return o;
        }
    }

    /** Hands over one item after another. The villager closes the screen after each of them. */
    private final class Gift extends Work {
        private static final int SETTLE = 8;
        private final Item item;
        private final int count;
        private final int before;
        private Presses presses;
        private boolean ready;
        private boolean handedOver;
        private int tried;
        private int waited;
        private int settled;

        Gift(JsonObject args) {
            super(find(args));
            item = BaritoneAdapter.Args.item(args, "item");
            count = BaritoneAdapter.Args.integer(args, "count", 1, 1, 16);
            before = own();
            if (before < count) {
                throw VanillaActions.missing(item, count - before);
            }
            if (item instanceof SpecialCaseGift || item == Items.CAKE) { // rings and the like; a cake asks for a child
                confirm(args, "giving " + SnapshotCollector.item(new ItemStack(item)));
            }
        }

        private int own() {
            return Menus.count(mc.player, s -> s.is(item));
        }

        @Override
        JsonObject tick() {
            VillagerEntityMCA v = villager();
            if (handedOver) {
                return check(v);
            }
            InteractScreen s = open(v);
            if (s == null) {
                return null;
            }
            if (presses == null) {
                if (!Menus.hold(mc.player, i -> i.is(item))) {
                    throw VanillaActions.missing(item, 1);
                }
                presses = new Presses(List.of("interact", "gift"));
            }
            if (!ready) {
                ready = presses.tick(s);
                return null;
            }
            s.mouseClicked(0, 0, 1); // here the right button hands over what is in the hand
            handedOver = true;
            tried++;
            return null;
        }

        private JsonObject check(VillagerEntityMCA v) {
            if (screen() != null) {
                if (++waited > SERVER_WAIT) {
                    throw noAnswer();
                }
                return null;
            }
            if (++settled < SETTLE) {
                return null; // the inventory and the hearts come a moment later
            }
            int given = before - own();
            if (given >= tried && given < count) {
                presses = null;
                ready = false;
                handedOver = false;
                waited = 0;
                settled = 0;
                return null;
            }
            JsonObject o = evidence(v);
            o.addProperty("given", given);
            if (given < count) {
                throw refused("the villager does not want it", o);
            }
            return o;
        }
    }

    // ---- buildings ----

    /** Adds the building she stands in to the village, like the button of the blueprint, and looks up what became of it. */
    private final class Register extends BaritoneAdapter.Task {
        private BlueprintScreen blueprint;
        private int waited;

        @Override
        void start() {
            LocalPlayer p = mc.player;
            if (p.containerMenu != p.inventoryMenu) {
                p.closeContainer();
            }
            scanResult = null;
            Network.sendToServer(new ReportBuildingMessage(ReportBuildingMessage.Action.ADD_BUILDING));
        }

        @Override
        JsonObject tick() {
            if (++waited > SERVER_WAIT) {
                throw new BridgeException("VILLAGER_NO_ANSWER", "retry", "the server did not answer within 3 s");
            }
            if (scanResult == null) {
                // MCA asks for the type when the room fits several
                if (mc.screen != null && mc.screen.getTitle().getContents() instanceof TranslatableContents t
                        && t.getKey().equals("gui.building_polymorph.title")) {
                    mc.setScreen(null);
                    throw new BridgeException("BUILDING_REFUSED", "ask_player", "the building fits more than one type: the player has to choose in the blueprint");
                }
                return null;
            }
            if (blueprint == null || mc.screen != blueprint) {
                blueprint = new BlueprintScreen(); // asks the server for the village
                mc.setScreen(blueprint);
                return null;
            }
            return "waiting".equals(read(pageField, blueprint)) ? null : result((Village) read(villageField, blueprint));
        }

        private JsonObject result(Village village) {
            JsonObject o = new JsonObject();
            o.addProperty("result", scanResult);
            Building here = null;
            if (village != null) {
                here = village.getBuildings().values().stream()
                        .filter(b -> !b.getBuildingType().grouped() && b.containsPos(mc.player.blockPosition())).findFirst().orElse(null);
                JsonObject v = new JsonObject();
                v.addProperty("name", village.getName());
                v.addProperty("buildings", village.getBuildings().size());
                v.addProperty("population", village.getPopulation());
                o.add("village", v);
            }
            if (here != null) {
                o.add("building", describe(here));
                // MCA says overlap when the same house is reported again. It did look at the house again
                if (Set.of("success", "identical", "overlap").contains(scanResult)) {
                    o.addProperty("already", !scanResult.equals("success"));
                    return o;
                }
            }
            throw new BridgeException("BUILDING_REFUSED", "ask_player", "MCA does not accept this building: " + scanResult, o);
        }

        @Override
        void end() {
            if (blueprint != null && mc.screen == blueprint) {
                blueprint.onClose();
            }
        }

        @Override
        boolean isMovement() {
            return false;
        }

        @Override
        int defaultTimeoutSec() {
            return 10;
        }
    }
}