// The maker's mark beside a model's name (see logos/CREDITS.md). The pixel buddies still do the waiting.
import antigravity from "./logos/antigravity-color.svg?raw";
import claude from "./logos/claude-color.svg?raw";
import gemini from "./logos/gemini-color.svg?raw";
import lmstudio from "./logos/lmstudio.svg?raw";
import ollama from "./logos/ollama.svg?raw";
import openai from "./logos/openai.svg?raw";
import opencode from "./logos/opencode.svg?raw";
import qwen from "./logos/qwen-color.svg?raw";

const LOGOS: Record<string, string> = { claude, codex: openai, gemini, antigravity, opencode, ollama, qwen, lmstudio };

export function logo(provider: string): string {
  const svg = LOGOS[provider];
  // no mark of its own: its first letter
  if (!svg) return `<span class="logo letter">${(provider.replace(/^x-/, "")[0] ?? "?").toUpperCase().replace(/[^A-Z0-9]/, "?")}</span>`;
  // one-colour marks are drawn inline so they follow the text; coloured ones as pictures, so their gradients can't clash
  return svg.includes("currentColor") ? `<span class="logo">${svg}</span>` : `<img class="logo" alt="" src="data:image/svg+xml,${encodeURIComponent(svg)}">`;
}
