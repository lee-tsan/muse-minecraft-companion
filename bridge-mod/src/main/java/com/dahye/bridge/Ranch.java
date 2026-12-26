package com.dahye.bridge;

import baritone.api.pathing.goals.GoalNear;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.EntityType;
import net.minecraft.world.entity.animal.Animal;
import net.minecraft.world.entity.animal.Cow;
import net.minecraft.world.entity.animal.Sheep;
import net.minecraft.world.entity.animal.goat.Goat;
import net.minecraft.world.entity.item.ItemEntity;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;

/**
 * Work with farm animals: {@code breed} feeds pairs, {@code shear} shears the sheep around and picks up the wool,
 * {@code milk} fills empty buckets from cows and goats. Named animals and other players' pets are fine to feed, and
 * shearing and milking do them no harm, so there is no refusal list as for attacking.
 */
final class Ranch extends BaritoneAdapter.Task {
    enum Job { BREED, SHEAR, MILK }

    private static final double USE_REACH = 2.6;
    private static final int TRIES = 3;
    private static final int BABY_WAIT = 20 * 8;
    private static final int GIVE_UP_TICKS = 20 * 20; // walking after one animal

    private final Minecraft mc = Minecraft.getInstance();
    private final BaritoneAdapter baritone;
    private final Job job;
    private final EntityType<?> type;
    private final int range;
    private final int wanted;
    private final Map<String, Integer> invBefore;
    private final Set<Integer> done = new HashSet<>();
    private final Set<Integer> refused = new HashSet<>();
    private final JsonArray skipped = new JsonArray();
    private int babiesBefore;
    private Animal target;
    private int targetTicks;
    private int tries;
    private int waitTicks;
    private int countBefore;
    private int finished;
    private int collectTicks;
    private boolean collecting;

    Ranch(BaritoneAdapter baritone, Job job, JsonObject args) {
        this.baritone = baritone;
        this.job = job;
        LocalPlayer p = mc.player;
        range = BaritoneAdapter.Args.integer(args, "range", 16, 4, 32);
        type = switch (job) {
            case SHEAR -> EntityType.SHEEP;
            case MILK -> args.has("animal") ? type(BaritoneAdapter.Args.string(args, "animal")) : null;
            case BREED -> type(BaritoneAdapter.Args.string(args, "animal"));
        };
        switch (job) {
            case BREED -> {
                wanted = 2 * BaritoneAdapter.Args.integer(args, "pairs", 1, 1, 8);
                List<Animal> adults = animals(p, a -> !a.isBaby());
                if (adults.size() < 2) {
                    throw noTarget(adults.size() + " grown " + name() + " around: two are needed");
                }
                if (food(p, adults.getFirst()) < 0) {
                    JsonObject o = new JsonObject();
                    o.addProperty("animal", name());
                    throw new BridgeException("MISSING_MATERIAL", "prereq", "nothing in her bag that a " + name() + " eats", o);
                }
            }
            case SHEAR -> {
                wanted = BaritoneAdapter.Args.integer(args, "count", 64, 1, 64);
                if (Menus.count(p, s -> s.is(Items.SHEARS)) == 0) {
                    JsonObject o = new JsonObject();
                    o.addProperty("tool", "shears");
                    throw new BridgeException("MISSING_TOOL", "prereq", "no shears", o);
                }
                if (animals(p, this::shearable).isEmpty()) {
                    throw noTarget("no sheep with wool around");
                }
            }
            default -> {
                int buckets = Menus.count(p, s -> s.is(Items.BUCKET));
                wanted = BaritoneAdapter.Args.integer(args, "count", 1, 1, 16);
                if (buckets < wanted) {
                    throw VanillaActions.missing(Items.BUCKET, wanted - buckets);
                }
                if (animals(p, this::milkable).isEmpty()) {
                    throw noTarget("no cow or goat around");
                }
            }
        }
        invBefore = SnapshotCollector.inventory(p);
    }

    private static EntityType<?> type(String name) {
        ResourceLocation id = ResourceLocation.tryParse(name.contains(":") ? name : "minecraft:" + name);
        EntityType<?> t = id == null ? null : BuiltInRegistries.ENTITY_TYPE.getOptional(id).orElse(null);
        if (t == null) {
            throw BridgeException.badArgs("unknown animal: " + name);
        }
        return t;
    }

    private String name() {
        return type == null ? "animal" : SnapshotCollector.shortName(BuiltInRegistries.ENTITY_TYPE.getKey(type));
    }

    private BridgeException noTarget(String msg) {
        JsonObject o = new JsonObject();
        o.addProperty("animal", name());
        return new BridgeException("NO_TARGET", "ask_player", msg, o);
    }

    private List<Animal> animals(LocalPlayer p, Predicate<Animal> also) {
        return p.level().getEntitiesOfClass(Animal.class, p.getBoundingBox().inflate(range, 6, range),
                a -> a.isAlive() && (type == null || a.getType() == type) && also.test(a));
    }

    private boolean shearable(Animal a) {
        return a instanceof Sheep s && s.readyForShearing();
    }

    private boolean milkable(Animal a) {
        return !a.isBaby() && (a instanceof Cow || a instanceof Goat);
    }

    /** @return the inventory slot of food this animal takes, or -1 */
    private static int food(LocalPlayer p, Animal a) {
        for (int i = 0; i < 36; i++) {
            ItemStack s = p.getInventory().items.get(i);
            if (!s.isEmpty() && a.isFood(s)) {
                return i;
            }
        }
        return -1;
    }

    private boolean fits(Animal a) {
        if (done.contains(a.getId()) || refused.contains(a.getId())) {
            return false;
        }
        return switch (job) {
            case BREED -> !a.isBaby();
            case SHEAR -> shearable(a);
            case MILK -> milkable(a);
        };
    }

    @Override
    void start() {
        babiesBefore = animals(mc.player, Animal::isBaby).size();
        target = null;
    }

    @Override
    JsonObject progress() {
        JsonObject o = new JsonObject();
        o.addProperty("done", finished);
        o.addProperty("of", wanted);
        return o;
    }

    @Override
    JsonObject tick() {
        LocalPlayer p = mc.player;
        if (collecting) {
            return collect(p);
        }
        if (finished >= wanted) {
            return finish(p);
        }
        if (target != null && (!target.isAlive() || !fits(target) && waitTicks == 0)) {
            target = null;
        }
        if (target == null) {
            target = animals(p, this::fits).stream().min(Comparator.comparingDouble(a -> a.distanceToSqr(p))).orElse(null);
            if (target == null) {
                return finish(p);
            }
            if (job == Job.BREED && food(p, target) < 0) {
                return finish(p); // the food ran out
            }
            targetTicks = 0;
            tries = 0;
            waitTicks = 0;
        }
        if (waitTicks > 0) {
            if (--waitTicks == 0 || worked(p)) {
                if (worked(p)) {
                    if (job != Job.MILK) {
                        done.add(target.getId()); // a cow gives milk as often as asked
                    }
                    finished++;
                    waitTicks = 0;
                    target = null;
                } else if (++tries >= TRIES) {
                    refused.add(target.getId());
                    skip(target, job == Job.BREED ? "not_ready" : "refused");
                    target = null;
                }
            }
            return null;
        }
        if (++targetTicks > GIVE_UP_TICKS) {
            refused.add(target.getId());
            skip(target, "unreachable");
            baritone.stop();
            target = null;
            return null;
        }
        if (p.distanceTo(target) > USE_REACH) {
            if (!baritone.walking() || targetTicks % 20 == 1) {
                baritone.walkTo(new GoalNear(target.blockPosition(), 1));
            }
            return null;
        }
        baritone.stop();
        Predicate<ItemStack> tool = switch (job) {
            case BREED -> s -> target.isFood(s);
            case SHEAR -> s -> s.is(Items.SHEARS);
            case MILK -> s -> s.is(Items.BUCKET);
        };
        if (p.containerMenu != p.inventoryMenu) {
            p.closeContainer();
        }
        if (!Menus.hold(p, tool)) {
            return finish(p);
        }
        Body.lookAt(p, target.getBoundingBox().getCenter());
        countBefore = count(p);
        mc.gameMode.interact(p, target, InteractionHand.MAIN_HAND);
        p.swing(InteractionHand.MAIN_HAND);
        waitTicks = 10;
        return null;
    }

    private int count(LocalPlayer p) {
        return switch (job) {
            case BREED -> target == null ? 0 : Menus.count(p, s -> target.isFood(s));
            case SHEAR -> 0;
            case MILK -> Menus.count(p, s -> s.is(Items.MILK_BUCKET));
        };
    }

    /** Whether the last click on the target took: the food went, the wool came off, the milk came. */
    private boolean worked(LocalPlayer p) {
        return switch (job) {
            case BREED -> count(p) < countBefore;
            case SHEAR -> target instanceof Sheep s && s.isSheared();
            case MILK -> count(p) > countBefore;
        };
    }

    private void skip(Animal a, String why) {
        if (skipped.size() < 16) {
            JsonObject o = new JsonObject();
            o.add("pos", SnapshotCollector.pos(a.blockPosition()));
            o.addProperty("why", why);
            skipped.add(o);
        }
    }

    private JsonObject finish(LocalPlayer p) {
        baritone.stop();
        if (finished == 0) {
            JsonObject o = evidence(p);
            throw new BridgeException(job == Job.BREED ? "NO_TARGET" : "NO_TARGET", "ask_player",
                    job == Job.BREED ? "no " + name() + " would eat" : "none of them could be " + (job == Job.SHEAR ? "sheared" : "milked"), o);
        }
        if (job == Job.MILK) {
            return evidence(p);
        }
        collecting = true;
        collectTicks = 0;
        return null;
    }

    /** Wool on the ground, or for breeding a moment for the young to appear. */
    private JsonObject collect(LocalPlayer p) {
        collectTicks++;
        if (job == Job.BREED) {
            int babies = animals(p, Animal::isBaby).size() - babiesBefore;
            if (babies >= finished / 2 || collectTicks > BABY_WAIT) {
                return evidence(p);
            }
            return null;
        }
        ItemEntity wool = p.level().getEntitiesOfClass(ItemEntity.class, p.getBoundingBox().inflate(range, 4, range),
                i -> i.isAlive() && i.getItem().is(net.minecraft.tags.ItemTags.WOOL)).stream()
                .min(Comparator.comparingDouble(i -> i.distanceToSqr(p))).orElse(null);
        if (wool == null || collectTicks > 20 * 30) {
            baritone.stop();
            return evidence(p);
        }
        if (!baritone.walking() || collectTicks % 20 == 0) {
            baritone.walkTo(new baritone.api.pathing.goals.GoalBlock(wool.blockPosition()));
        }
        return null;
    }

    private JsonObject evidence(LocalPlayer p) {
        JsonObject o = new JsonObject();
        o.addProperty("animal", name());
        o.addProperty(job == Job.BREED ? "fed" : job == Job.SHEAR ? "sheared" : "milked", finished);
        if (job == Job.BREED) {
            o.addProperty("babies", Math.max(0, animals(p, Animal::isBaby).size() - babiesBefore));
        }
        JsonObject gained = new JsonObject();
        SnapshotCollector.inventory(p).forEach((k, v) -> {
            int d = v - invBefore.getOrDefault(k, 0);
            if (d > 0) {
                gained.addProperty(k, d);
            }
        });
        o.add("gained", gained);
        if (!skipped.isEmpty()) {
            o.add("skipped", skipped);
        }
        return o;
    }

    @Override
    void end() {
        baritone.stop();
    }

    @Override
    int defaultTimeoutSec() {
        return 300;
    }
}
