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
      // blocked by rounding but untested new code is. Vitest 4's AST-aware
      // V8 remapping counts more statements than Vitest 3 did (91.5% for the
      // same suite that measured over 92%), hence statements at 90.
      thresholds: { lines: 92, statements: 90, functions: 90, branches: 83 },
    },
  },
});
