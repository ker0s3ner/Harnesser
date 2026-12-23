// The web demo: the real interface, with replies that are written here instead of by a model.
import { Ev, PROVIDERS, Turn } from "../src/providers";
import "./demo.css";

const REPLIES: [RegExp, string][] = [
  [/chart|graph|plot/i, '```chart\n{"type":"line","title":"Visitors this week","xLabel":"Day","yLabel":"Visitors","x":["Mon","Tue","Wed","Thu","Fri","Sat","Sun"],"series":[{"name":"Visitors","data":[120,138,131,170,240,390,310]}],"source":"made-up demo data"}\n```\nSaturday is the busy day.'],
  [/test|bug|fix|broken/i, "I found it: the date was compared as text, so the 10th sorted before the 2nd. I changed the comparison and ran the tests.\n\n```ts\norders.sort((a, b) => a.pickup.getTime() - b.pickup.getTime());\n```\n\nAll 14 tests pass."],
  [/./, "This is the **web demo**, so no model is running and this reply was written in advance.\n\nWhile it types, try sending another message: it waits in a queue. You can also open the model menu, type `@`, `/` or `$`, or look at Tasks and Usage at the bottom left."],
];

function run(t: Turn, emit: (e: Ev) => void) {
  const timers: number[] = [];
  let finish = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
    const later = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms));
    const asked = t.prompt.split("[New message]\nUser: ").pop()!;
    const reply = REPLIES.find(([r]) => r.test(asked))![1];
    const words = reply.split(/(?<=\s)/);
    let at = 700;
    if (t.host && /fix|test|bug|broken/i.test(asked)) {
      const todos = ["Find the cause", "Change it", "Run the tests"];
      const list = (n: number) => emit({ kind: "todos", todos: todos.map((text, i) => ({ text, status: i < n ? "completed" : i === n ? "in_progress" : "pending" })) });
      later(at, () => list(0));
      ["Read: src/orders.ts", "Edit: src/orders.ts", "Bash: npm test"].forEach((text, i) => later((at += 1100), () => { emit({ kind: "tool", text }); list(i + 1); }));
    }
    // a chart arrives whole; prose is typed out
    if (reply.startsWith("```chart")) later(at + 600, () => emit({ kind: "text", text: reply }));
    else words.forEach((w, i) => later(at + i * 70, () => emit({ kind: "text", text: w })));
    later(at + (reply.startsWith("```chart") ? 900 : words.length * 70 + 200), resolve);
  });
  return { done, stop: () => { timers.forEach(clearTimeout); finish(); } };
}

// embedded in the website, the app must not pull the page down to its message box before you touch it
if (window.parent !== window) {
  const focus = HTMLElement.prototype.focus;
  let touched = false;
  addEventListener("pointerdown", () => (touched = true), true);
  HTMLElement.prototype.focus = function (options) { if (touched) focus.call(this, options); };
}

for (const p of Object.values(PROVIDERS)) p.run = run;
void import("../src/main");
