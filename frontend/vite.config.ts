import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

const pkg = JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf8")) as {
  version: string;
};

/**
 * Library build: one ES module that Home Assistant loads on every page
 * (custom_components/birdnet_go/www/birdnet-go-cards.js), no code splitting
 * (architecture.md §15.1). frontend.py adds it with a ?v=<hash> cache-buster.
 *
 * Card editors are written as dynamic `import()`s, but inlined here: a
 * separate chunk would have to import the entry back, and the entry's URL
 * carries the ?v= query, so the browser would load a second copy of it.
 * Splitting therefore needs a facade entry plus a shared chunk, which costs
 * every page an extra request to save a few kB on the rarely opened editors.
 *
 * `npm run dev` serves the demo page (index.html).
 */
export default defineConfig({
  define: {
    __BIRDNET_GO_CARDS_VERSION__: JSON.stringify(pkg.version),
  },
  build: {
    target: "es2022",
    outDir: resolve(__dirname, "../custom_components/birdnet_go/www"),
    emptyOutDir: true,
    sourcemap: false,
    lib: {
      entry: resolve(__dirname, "src/index.ts"),
      formats: ["es"],
      fileName: () => "birdnet-go-cards.js",
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
  },
});
