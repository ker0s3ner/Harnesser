// The web demo: the real interface, with replies that are written here instead of by a model.
import { Ev, PROVIDERS, Turn } from "../src/providers";
import "./demo.css";

const REPLIES: [RegExp, string][] = [
  [/chart|graph|plot/i, '```chart\n{"type":"line","title":"Visitors this week","xLabel":"Day","yLabel":"Visitors","x":["Mon","Tue","Wed","Thu","Fri","Sat","Sun"],"series":[{"name":"Visitors","data":[120,138,131,170,240,390,310]}],"source":"made-up demo data"}\n```\nSaturday is the busy day.'],
  [/widget|calculator|interactive/i, 'Here is a small calculator for the flour:\n\n```widget\n<label>Loaves <input id="n" type="range" min="1" max="12" value="2"></label><p id="o" style="font-size:20px"></p>\n<script>const n=document.getElementById("n"),o=document.getElementById("o");const f=()=>o.textContent=n.value+" loaves need "+n.value*500+" g of flour";n.oninput=f;f()</script>\n```\n\nDrag the slider to change the batch.'],
  [/diagram|flow|mermaid/i, "How an order moves:\n\n```mermaid\nflowchart LR\n  A[Order] --> B{Paid?}\n  B -- yes --> C[Bake]\n  B -- no --> D[Remind]\n  C --> E[Collect]\n```\n\n> [!TIP]\n> Baking starts only once an order is paid.\n\n| Step | Who | Minutes |\n| --- | --- | --- |\n| Bake | Oven | 40 |\n| Collect | Customer | 5 |\n\n- [x] Take the order\n- [ ] Send the reminder"],
  [/test|bug|fix|broken/i, "I found it: the date was compared as text, so the 10th sorted before the 2nd. I changed the comparison and ran the tests.\n\n```ts\norders.sort((a, b) => a.pickup.getTime() - b.pickup.getTime());\n```\n\nAll 14 tests pass."],
  [/install/i, "Installed. The package is in `package.json` now."],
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
    let words = reply.split(/(?<=\s)/);
    let at = 700;
    // what it may not do on its own, it asks about
    if (t.ask && /install/i.test(asked)) {
      t.ask({ tool: "Bash", detail: "npm install date-fns", why: "Add a date library", rules: ["Bash(npm install *)"] }).then((ok) => {
        if (!ok) words = ["All right, ", "I left ", "the packages ", "as they were."];
        words.forEach((w, i) => later(300 + i * 70, () => emit({ kind: "text", text: w })));
        later(500 + words.length * 70, resolve);
      });
      return;
    }
    if (t.host && /fix|test|bug|broken/i.test(asked)) {
      const todos = ["Find the cause", "Change it", "Run the tests"];
      const list = (n: number) => emit({ kind: "todos", todos: todos.map((text, i) => ({ text, status: i < n ? "completed" : i === n ? "in_progress" : "pending" })) });
      later(at, () => list(0));
      later(at + 100, () => emit({ kind: "thought", text: "Dates sorting out of order usually means they are compared as text." }));
      const steps: [string, object, string][] = [
        ["Read: src/orders.ts", {}, "open.sort((a, b) => a.pickup.toString().localeCompare(b.pickup.toString()))"],
        ["Edit: src/orders.ts", { detail: "-  return open.sort((a, b) => a.pickup.toString().localeCompare(b.pickup.toString()));\n+  return open.sort((a, b) => a.pickup.getTime() - b.pickup.getTime());", diff: true }, ""],
        ["Bash: npm test", { detail: "npm test" }, "Tests  14 passed (14)"],
      ];
      steps.forEach(([text, more, output], i) => {
        later((at += 500), () => emit({ kind: "tool", text, id: `demo${i}`, ...more }));
        later((at += 600), () => { emit({ kind: "result", id: `demo${i}`, output, failed: false }); list(i + 1); });
      });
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
