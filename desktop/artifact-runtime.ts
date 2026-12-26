// Builds the libraries a React artifact may import into one script, kept as a string: see src/artifact.ts.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const ID = "virtual:artifact-runtime";

export function artifactRuntime(): Plugin {
  return {
    name: "artifact-runtime",
    resolveId: (id) => (id === ID ? "\0" + ID : undefined),
    async load(id) {
      if (id !== "\0" + ID) return;
      const names = ["react", "react-dom", "react-dom/client", "recharts", "lucide-react"];
      const out = await build({
        stdin: { contents: `window.__modules = {${names.map((n) => `${JSON.stringify(n)}: require(${JSON.stringify(n)})`).join(",")}};`, resolveDir: fileURLToPath(new URL(".", import.meta.url)) },
        bundle: true, minify: true, write: false, format: "iife", target: "safari15", define: { "process.env.NODE_ENV": '"production"' },
      });
      return `export default ${JSON.stringify(out.outputFiles[0].text)};`;
    },
  };
}
