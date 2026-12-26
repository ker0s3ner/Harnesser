import { defineConfig } from "vite";
import { artifactRuntime } from "./artifact-runtime";
export default defineConfig({
  clearScreen: false,
  plugins: [artifactRuntime()],
  server: { port: 1420, strictPort: true, host: "127.0.0.1" },
  // remote.html is the page Harnesser Web serves to phones and browsers (remote.rs)
  build: { target: "safari15", chunkSizeWarningLimit: 1500, rollupOptions: { input: { main: "index.html", remote: "remote.html" } } },
});
