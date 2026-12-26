package com.dahye.bridge;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Port, token and wake names. Read from the file given with -Ddahye.env=..., else config/dahye-bridge.env in the game
 * folder. Both use the same KEY=value format as the repo's .env.
 */
record BridgeConfig(int port, String token, List<String> wakeNames) {

    static BridgeConfig load() throws IOException {
        String override = System.getProperty("dahye.env");
        Path file = override != null ? Path.of(override) : Path.of("config", "dahye-bridge.env");
        Map<String, String> env = new HashMap<>();
        if (Files.exists(file)) {
            for (String line : Files.readAllLines(file)) {
                int eq = line.indexOf('=');
                if (eq > 0 && !line.stripLeading().startsWith("#")) {
                    env.put(line.substring(0, eq).strip(), line.substring(eq + 1).replaceFirst("\\s+#.*$", "").strip());
                }
            }
        }
        String token = env.getOrDefault("BRIDGE_TOKEN", "");
        if (token.length() < 16 || token.startsWith("change-me")) {
            throw new IOException("BRIDGE_TOKEN is missing, too short or still the placeholder in " + file.toAbsolutePath());
        }
        List<String> names = Arrays.stream(env.getOrDefault("BOT_WAKE_NAMES", "多慧,dahye").split(","))
                .map(String::strip).filter(s -> !s.isEmpty()).toList();
        return new BridgeConfig(Integer.parseInt(env.getOrDefault("BRIDGE_PORT", "3001")), token, names);
    }
}
