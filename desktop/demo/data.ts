// Made-up people, projects and chats for the web demo. Nothing here is real.
import { version } from "../package.json";

const now = Date.now(), minute = 60_000, hour = 60 * minute, day = 24 * hour;
export const HOME = "/Users/you";
const SITE = `${HOME}/code/bakery-site`, APP = `${HOME}/code/trail-app`;

export const workspace = {
  nodes: {
    bakery: { id: "bakery", kind: "project", name: "Bakery site", parent: null, path: SITE, folders: [SITE], instructions: "Keep it fast and plain." },
    trail: { id: "trail", kind: "project", name: "Trail app", parent: null, path: APP, folders: [APP] },
  },
  log: [], deleted: [],
};

const chat = (id: string, title: string, provider: string, model: string, node: string, age: number, messages: any[], more: object = {}) =>
  ({ kind: "code", id, title, provider, model, effort: "", cwd: node === "trail" ? APP : node ? SITE : HOME, node, sessions: {}, messages, updated: now - age, ...more });
const ask = (text: string) => ({ role: "user", text });
const tool = (text: string, more: object = {}) => ({ role: "tool", text, ...more });
const say = (text: string, provider = "claude", model = "claude-sonnet-5-6") => ({ role: "assistant", text, provider, model, at: now - 20 * minute });

export const desktop = {
  chats: [
    chat("c1", "Order form loses the pickup time", "claude", "claude-sonnet-5-6", "bakery", 12 * minute, [
      { role: "user", text: "The order form forgets the pickup time when you go back a step. Can you fix it?", took: 48_000, changes: [{ path: "src/order/form.ts", status: "M", add: 1, del: 1,
        patch: "@@ -1,3 +1,3 @@\n export function form(saved: Saved) {\n-  const order = { items: saved.items };\n+  const order = { items: saved.items, pickup: saved.pickup ?? nextOpening() };\n   return order;" }] },
      tool("Read: src/order/form.ts"), tool("Edit: src/order/form.ts"), tool("Bash: npm test", { detail: "npm test", output: "Tests  14 passed (14)" }),
      say("Fixed. The time was kept on the step's own element, which is thrown away when you leave it. It now lives with the rest of the order:\n\n```ts\nconst order = { items, pickup: saved.pickup ?? nextOpening() };\n```\n\nAll 14 tests pass."),
    ], { todos: [{ text: "Find where the time is kept", status: "completed" }, { text: "Keep it with the order", status: "completed" }, { text: "Run the tests", status: "completed" }] }),
    chat("c2", "Chart of last month's orders", "claude", "claude-opus-5-6", "bakery", 3 * hour, [
      ask("Chart last month's orders by week."),
      say('```chart\n{"type":"bar","title":"Orders by week","xLabel":"Week","yLabel":"Orders","x":["1","2","3","4"],"series":[{"name":"Bread","data":[82,96,104,131]},{"name":"Cake","data":[31,28,45,77]}],"source":"orders.csv"}\n```\nThe last week is the holiday rush: cake orders grew the most.', "claude", "claude-opus-5-6"),
    ]),
    chat("c3", "Offline maps for the trail app", "codex", "gpt-5.2-codex", "trail", day, [
      ask("What would it take to make the maps work offline?"),
      say("Three things:\n\n1. **Store the tiles** for a trail when someone saves it.\n2. **Read them first**, and only go online for what is missing.\n3. **Show the size** before downloading, so nobody fills their phone by accident.\n\nI would start with the first.", "codex", "gpt-5.2-codex"),
    ], { unread: true }),
    chat("c4", "Fix the counter page", "ollama", "gemma4:e4b", "bakery", 6 * day, [
      ask("The counter button does nothing."), tool("read_file: index.html"), tool("edit_file: index.html"), tool("browser_click: 1"),
      say("The script looked for `#count` but the element is `#counter`. I fixed the name, opened the page and clicked the button: it counts now.", "ollama", "gemma4:e4b"),
    ]),
    { kind: "chat", id: "c5", title: "A recipe for rye bread", provider: "gemini", model: "", effort: "", cwd: "", node: "", sessions: {}, updated: now - 2 * day,
      messages: [ask("A simple rye bread for a first try?"), say("Mix 300 g rye flour, 200 g wheat flour, 10 g salt, 7 g yeast and 370 ml warm water. Let it rise for two hours, then bake at 220 °C for 40 minutes.", "gemini", "")] },
  ],
  recent: [["claude", "claude-sonnet-5-6"], ["codex", "gpt-5.2-codex"], ["ollama", "gemma4:e4b"]],
  limits: { five_hour: { utilization: 0.38, resetsAt: Math.round(now / 1000) + 9_000 }, seven_day: { utilization: 0.61, resetsAt: Math.round(now / 1000) + 260_000 } },
  settings: { onboarded: true, seenVersion: version, autoUpdate: false, autoName: false, notify: false, models: { claude: "claude-sonnet-5-6" } },
};

const task = (n: number, title: string, status: string, priority: string, project: string, agent = "", type = "task") =>
  ({ id: "t" + n, key: `${project === "trail" ? "TRA" : "BAK"}-${n}`, title, notes: "", status, priority, type, project, labels: [], due: "", chat: "", url: "", updated: now - n * hour, agent });
export const tasks = {
  next: { BAK: 5, TRA: 8 },
  tasks: [
    task(1, "Pickup time lost on going back", "done", "high", "bakery", "claude", "bug"),
    task(2, "Show opening hours on the order page", "review", "medium", "bakery", "codex"),
    task(3, "Add a gluten-free filter", "todo", "medium", "bakery", "auto", "feature"),
    task(4, "Compress the photos", "todo", "low", "bakery", "ollama", "improvement"),
    task(5, "Holiday closing notice", "doing", "urgent", "bakery", "claude"),
    task(6, "Save map tiles for offline use", "todo", "high", "trail", "auto", "feature"),
    task(7, "Elevation graph is upside down", "backlog", "medium", "trail", "", "bug"),
    task(8, "Dark mode", "backlog", "none", "trail"),
  ],
};

export const memory = `## About you
- Runs a small bakery and builds its website in the evenings
- Likes short answers with the change shown

## How you work
- Uses npm, and runs the tests before calling something done

## Bakery site @bakery
- Orders close at 4 pm the day before pickup
`;

export const files: Record<string, string> = {
  [`${SITE}/README.md`]: "# Bakery site\n\nOrder bread and cake for pickup.\n\n- `npm run dev` starts it\n- `npm test` checks it\n",
  [`${SITE}/package.json`]: '{\n  "name": "bakery-site",\n  "scripts": { "dev": "vite", "test": "vitest run" }\n}\n',
  [`${SITE}/src/order/form.ts`]: "export function form(saved: Saved) {\n  const order = { items: saved.items, pickup: saved.pickup ?? nextOpening() };\n  return order;\n}\n",
  [`${HOME}/.claude/skills/release-notes/SKILL.md`]: "---\nname: release-notes\ndescription: Write release notes from recent commits\n---\nWrite short, plain release notes.\n",
  [`${HOME}/.claude/skills/accessibility-check/SKILL.md`]: "---\nname: accessibility-check\ndescription: Check a page for common accessibility problems\n---\nCheck labels, contrast and keyboard use.\n",
  [`${HOME}/.claude/commands/review.md`]: "---\ndescription: Review what changed\n---\nReview the uncommitted changes. $ARGUMENTS\n",
};
