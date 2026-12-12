import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Output is embedded into the Go binary (apps/server/internal/web). Dev server proxies the API.
export default defineConfig({
  plugins: [react()],
  build: { outDir: resolve(import.meta.dirname, "../server/internal/web/dist"), emptyOutDir: true, sourcemap: false,
    // Fonts (KaTeX) stay files: the CSP allows fonts from self only, not data: URLs.
    assetsInlineLimit: (file: string) => /\.(woff2?|ttf)$/u.test(file) ? false : undefined },
  server: { proxy: { "/api": "http://127.0.0.1:8080" } },
});
