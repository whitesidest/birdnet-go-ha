import { defineConfig } from "vitest/config";

export default defineConfig({
  define: {
    __BIRDNET_GO_CARDS_VERSION__: JSON.stringify("test"),
  },
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts"],
    restoreMocks: true,
    coverage: {
      provider: "v8",
      // What ships in the bundle: the demo page and type-only modules do not.
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts", "src/demo/**", "src/types/**", "src/components/test-util.ts"],
      reporter: ["text-summary", "text"],
      // A few points under what the suite measures, so a refactor is not
      // blocked by rounding but untested new code is.
      thresholds: { lines: 92, statements: 92, functions: 90, branches: 83 },
    },
  },
});
