// One little bot per provider, drawn for Harnesser: the same chunky body in its own colour, with its own topper.
// "#" body, "o" eye, "+" highlight, "=" shade, "." empty.
type Bot = { colour: string; top: string[]; face?: string[]; floats?: boolean };

const BOTS: Record<string, Bot> = {
  claude: { colour: "#d97757", top: ["..+.+.+..", "...+++...", "....#...."] }, // a spark
  codex: { colour: "#74aa9c", top: ["....+....", "....#....", "....#...."], face: ["#=======#", "#=+===+=#", "#=+===+=#", "#=======#"] }, // screen
  antigravity: { colour: "#4f8df7", top: [".........", "..+++++..", ".+.....+."], floats: true }, // a halo, and no feet
  opencode: { colour: "#f5b942", top: [".##...##.", ".#.....#.", ".##...##."] }, // brackets
  ollama: { colour: "#dcd9d3", top: [".#.....#.", ".#.....#.", ".##...##."] }, // tall ears
  qwen: { colour: "#a970ff", top: [".........", "....#....", "...###..."], face: ["#########", "#++###++#", "#+o###+o#", "#########"] }, // goggles
  lmstudio: { colour: "#8b8fe8", top: [".........", ".+.....+.", ".#.....#."] }, // two knobs
};
BOTS.gemini = BOTS.antigravity;

const FACE = ["#########", "##o###o##", "##o###o##", "#########"];
/** The bot without its feet, 11 wide: arms stick out level with its chin. */
function body(bot: Bot): string[] {
  const face = bot.face ?? FACE;
  return [...bot.top.map((r) => `.${r}.`), ".#########.", ...face.map((r, i) => (i === 2 ? `#${r}#` : `.${r}.`))];
}
const paint = (bot: Bot): Record<string, string> => ({
  "#": bot.colour, "=": `color-mix(in srgb, ${bot.colour} 35%, #16151a)`, "+": `color-mix(in srgb, ${bot.colour} 45%, white)`, o: "#16151a",
});
const rects = (rows: string[], colour: Record<string, string>, shift = 0) => rows
  .flatMap((row, y) => [...row].map((c, x) => (colour[c] ? `<rect x="${x + shift}" y="${y}" width="1.02" height="1.02" style="fill:${colour[c]}"/>` : "")))
  .join("");

const cache: Record<string, string> = {};
export function buddy(provider: string): string {
  const bot = BOTS[provider] ?? BOTS.codex;
  const feet = bot.floats ? ["...=...=..."] : ["..##...##.."];
  return (cache[provider] ??= `<svg class="buddy" viewBox="0 0 11 9" shape-rendering="crispEdges" aria-hidden="true">${rects([...body(bot), ...feet], paint(bot))}</svg>`);
}

/** Whoever visits the composer is the assistant you're talking to: two walking frames, 16 × 11. */
export function walkerFrames(provider: string): string {
  const bot = BOTS[provider] ?? BOTS.claude;
  const steps = bot.floats ? [["...+...+...", ".....+....."], [".....+.....", "...+...+..."]]
    : [["..##...##..", ".##.....##."], ["...##.##...", "...##.##..."]];
  return steps.map((legs) => `<svg viewBox="0 0 16 11" shape-rendering="crispEdges">${rects([...body(bot), ...legs], paint(bot), 2.5)}</svg>`).join("");
}
export const walker = (provider = "") => `<div class="cat" data-who="${provider}" aria-hidden="true"><i>${walkerFrames(provider)}</i></div>`;
