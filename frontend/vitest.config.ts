import { defineConfig } from "vitest/config";

export default defineConfig({
  define: {
    __BIRDNET_GO_CARDS_VERSION__: JSON.stringify("test"),
  },
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts"],
    restoreMocks: true,
  },
});
