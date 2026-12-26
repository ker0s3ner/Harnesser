// Builds the clickable demo on the website: `npm run demo`, written to ../docs/demo.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { artifactRuntime } from "./artifact-runtime";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  base: "./",
  resolve: { alias: { "@tauri-apps/api/core": here("./demo/backend.ts"), "@tauri-apps/api/event": here("./demo/event.ts") } },
  build: { outDir: "../docs/demo", emptyOutDir: true, chunkSizeWarningLimit: 1500, assetsInlineLimit: 0 },
  plugins: [artifactRuntime(), { name: "demo-entry", transformIndexHtml: { order: "pre", handler: (html) => html.replace("/src/main.ts", "/demo/entry.ts") } }],
});
