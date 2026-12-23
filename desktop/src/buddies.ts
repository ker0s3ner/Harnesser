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

// Whoever visits the composer is the assistant you're talking to: side view, facing right, two walking frames.
type Walker = { fur: Record<string, string>; body: string[]; legs: string[][] };
const EYE = "#1b1a1f";

const CAT: Walker = {
  fur: { "#": "#e4e2dd", "=": "#a9a6a0", "+": "#ffffff", o: EYE },
  body: ["..........#...#.", "#.........##.##.", "#.........#####.", "#.........##o#o.", ".#........####+.", ".##########++++.",
         "..#=##=##=###...", "..##########....", "..#########+...."],
  legs: [["..#.#....#.#....", ".#...#..#...#..."], ["...##.....##....", "...##.....##...."]],
};

const WALKERS: Record<string, Walker> = {
  claude: { // fox
    fur: { "#": "#d97757", "=": "#a9502f", "+": "#f8e9dd", o: EYE },
    body: [".........#....#.", ".........##..##.", ".........######.", "++.......##o#o#.", "+##......####+++", ".###......##+++.",
           "..###########+..", "...##########...", "....########+..."],
    legs: [["....=.=..=.=....", "...=..=.=..=...."], [".....==...==....", ".....==...==...."]],
  },
  codex: { // robot
    fur: { "#": "#74aa9c", "=": "#4d7a70", "+": "#d5ece7", o: EYE },
    body: [".......+........", ".......#........", "....########....", "....#++++++#....", "....#+o++o+#....", "....#++++++#....",
           "....########....", "..##.######.##..", ".....##==##....."],
    legs: [["....==....==....", "...===....===..."], [".....==..==.....", ".....==..==....."]],
  },
  antigravity: { // jellyfish
    fur: { "#": "#4f8df7", "=": "#2f68c9", "+": "#cfe0ff", o: EYE },
    body: [".....######.....", "...##########...", "..##++########..", "..##+#########..", "..#####o####o#..", "..############..",
           "..############..", "...##########...", "...=.=.==.=.=..."],
    legs: [["..=..=.==..=.=..", "..=...=..=...=.."], ["...=.=..=.=.=...", "....=...=...=..."]],
  },
  opencode: { // hamster
    fur: { "#": "#f5b942", "=": "#c48a1d", "+": "#fff0cc", o: EYE },
    body: ["................", ".........#...#..", "........#######.", ".....##########.", "...#########o#o.", "..############++",
           "..##++++++####+.", ".###++++++++##..", ".##++++++++###.."],
    legs: [["...==.....==....", "..==.......==..."], ["....==...==.....", "....==...==....."]],
  },
  ollama: CAT,
  qwen: { // owl
    fur: { "#": "#a970ff", "=": "#f2a93b", "+": "#e6d5ff", o: EYE },
    body: ["....#......#....", "....##....##....", "....########....", "...#++####++#...", "...#+o+##+o+#...", "...#++####++#...",
           "...#####=####...", "..###++++++###..", "..##.++++++.##.."],
    legs: [["......=..=......", ".....==..==....."], [".......==.......", "......====......"]],
  },
  lmstudio: { // frog
    fur: { "#": "#8b8fe8", "=": "#5d61bd", "+": "#dfe0ff", o: EYE },
    body: ["................", ".........##..##.", "........#o##o##.", "........#######.", "....###########.", "..#############.",
           ".######+++++++..", ".#####++++++++..", "######.+++++#..."],
    legs: [["==..=......=..=.", "=...==.....==..."], ["==.==.....==.==.", "................"]],
  },
};
WALKERS.gemini = WALKERS.antigravity;

/** Two walking frames, 16 × 11. */
export const walkerFrames = (provider: string): string => {
  const w = WALKERS[provider] ?? CAT;
  return w.legs.map((legs) => `<svg viewBox="0 0 16 11" shape-rendering="crispEdges">${[...w.body, ...legs].flatMap((row, y) =>
    [...row].map((c, x) => (w.fur[c] ? `<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${w.fur[c]}"/>` : ""))).join("")}</svg>`).join("");
};
export const walker = (provider = "") => `<div class="cat" data-who="${provider}" aria-hidden="true"><i>${walkerFrames(provider)}</i></div>`;
