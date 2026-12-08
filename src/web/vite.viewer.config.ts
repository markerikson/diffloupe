import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import Icons from "unplugin-icons/vite";
import { defineConfig, type Plugin } from "vite";
import { stubUnusedHighlighterAssets } from "./vite.config.ts";

// Builds the single-file viewer: one baked run, no server. `scripts/build-viewer.ts` runs this and
// inlines the output into `dist/viewer.html`.

const STATIC_BASE_QUERY = resolve(import.meta.dirname, "viewer/static-base-query.ts");
const NO_GRAMMAR_ID = "\0diffloupe:viewer-no-grammar";

// The viewer answers API calls from the baked data, and gets its grammars from the filled page
// instead of the bundle.
function viewerModules(): Plugin {
  return {
    name: "diffloupe:viewer-modules",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (/^@shikijs\/langs\/[\w-]+$/.test(source)) return NO_GRAMMAR_ID;
      if (!source.endsWith("/base-query.ts") || !importer) return;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (resolved?.id === resolve(import.meta.dirname, "store/base-query.ts")) return STATIC_BASE_QUERY;
    },
    load(id) {
      if (id === NO_GRAMMAR_ID) return "export default [];";
    },
  };
}

export default defineConfig({
  plugins: [viewerModules(), stubUnusedHighlighterAssets(), react(), Icons({ compiler: "jsx", jsx: "react" })],
  root: resolve(import.meta.dirname, "viewer"),
  base: "./",
  define: { "import.meta.env.VITE_DL_VIEWER": JSON.stringify("1") },
  worker: {
    // Chrome refuses module workers from blob URLs on file:// pages; classic workers load.
    format: "iife",
    plugins: () => [viewerModules(), stubUnusedHighlighterAssets()],
    rolldownOptions: { output: { codeSplitting: false } },
  },
  build: {
    outDir: resolve(import.meta.dirname, "../../dist/viewer-build"),
    emptyOutDir: true,
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    modulePreload: false,
    chunkSizeWarningLimit: 4000,
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
