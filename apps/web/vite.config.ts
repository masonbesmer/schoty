import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Output is embedded into the Go binary (apps/server/internal/web). Dev server proxies the API.
const api = process.env.SCHOTY_DEV_API ?? "http://127.0.0.1:8080";
const remote = api.startsWith("https:");

export default defineConfig({
  plugins: [react()],
  build: { outDir: resolve(import.meta.dirname, "../server/internal/web/dist"), emptyOutDir: true, sourcemap: false,
    // Fonts (KaTeX) stay files: the CSP allows fonts from self only, not data: URLs.
    assetsInlineLimit: (file: string) => /\.(woff2?|ttf)$/u.test(file) ? false : undefined },
  // SCHOTY_DEV_API points the dev proxy at another local stack (its SCHOTY_BASE_URL must be this dev server's URL).
  // A remote https target (a deployed dev instance) routes by Host and accepts only its own Origin, so the proxy sends both.
  server: { proxy: { "/api": { target: api, ws: true, ...(remote && { changeOrigin: true, headers: { origin: new URL(api).origin } }) } } },
});
