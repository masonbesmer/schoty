import { resolve } from "node:path";
import { defineConfig } from "vite";

// Builds the self-contained editor for apps/ios (no network, classic script for file:// loading).
export default defineConfig({
  publicDir: resolve(import.meta.dirname, "mobile/public"),
  build: {
    outDir: resolve(import.meta.dirname, "../../apps/ios/Resources/Editor"),
    emptyOutDir: true,
    target: "safari18",
    minify: true,
    sourcemap: false,
    lib: { entry: resolve(import.meta.dirname, "mobile/main.ts"), formats: ["iife"], name: "SchotyEditorBundle", fileName: () => "editor.js" },
  },
});
