// Runs a Claude React artifact: one component in JSX or TSX, using the libraries claude.ai offers it.
// The page has no network, so the libraries travel inside it, and it runs in the widgets' sandbox.

/** What an artifact may import. Anything else is named in the error. */
export const LIBRARIES = ["react", "react-dom", "react-dom/client", "recharts", "lucide-react"];

/** Source that is a component to run, rather than a module of some project. */
export const looksLikeArtifact = (code: string) => /export\s+default\b/.test(code) && /<[A-Za-z>]/.test(code);

export async function artifact(code: string): Promise<string> {
  const [{ transform }, { default: runtime }, { default: tailwind }] = await Promise.all([
    import("sucrase"), import("virtual:artifact-runtime"), import("@tailwindcss/browser?raw"),
  ]);
  const js = transform(code, { transforms: ["typescript", "jsx", "imports"], production: true }).code;
  const missing = [...js.matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]).filter((m) => !LIBRARIES.includes(m));
  if (missing.length) throw new Error(`This component imports ${[...new Set(missing)].join(", ")}, which Harnesser doesn't carry. It has ${LIBRARIES.join(", ")} and Tailwind.`);
  // a closing tag inside a string would end the script early
  const inline = (s: string) => `<script>${s.replace(/<\/script/gi, "<\\/script")}</script>`;
  const run = `(()=>{const show=(e)=>{const p=document.createElement("pre");p.style.cssText="white-space:pre-wrap;color:#c0392b";p.textContent=String(e&&e.stack||e);document.body.append(p)};
addEventListener("error",(e)=>show(e.error||e.message));
const exports={},module={exports},require=(n)=>window.__modules[n];
try{
${js}
const C=exports.default||module.exports.default;
if(!C)throw new Error("There is no default export to show.");
const React=window.__modules.react;
window.__modules["react-dom/client"].createRoot(document.getElementById("root")).render(React.createElement(C));
}catch(e){show(e)}})()`;
  // artifacts are written for a white page
  return `<style>html,body{background:#fff!important;color:#111!important;color-scheme:light}#root{min-height:100px}</style>
<div id="root"></div>${inline(tailwind)}${inline(runtime)}${inline(run)}`;
}
