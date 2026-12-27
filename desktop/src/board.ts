// Our own task and bug tracker: a board and a list, kept in a file on this computer.
import { invoke, uid } from "./api";
import { I } from "./icons";
import { esc } from "./md";
import { confirmBox, contexts, dialog, Item } from "./menu";
import { chatById, folderFor, newChat, nodes, state, ui, usable } from "./state";
import { logo } from "./logo";
import { turn } from "./chat";
import { moveTo, successor } from "./handoff";
import { PROVIDERS } from "./providers";

export type Task = {
  id: string; key: string; title: string; notes: string; status: string; priority: string; type: string;
  project: string; labels: string[]; due: string; chat: string; url: string; updated: number; agent?: string;
};
export type TasksFile = { next: Record<string, number>; tasks: Task[]; tombs: Record<string, number> };
const STATUS = [["backlog", "Backlog"], ["todo", "To do"], ["doing", "In progress"], ["review", "Review"], ["done", "Done"]];
const PRIORITY = [["urgent", "Urgent"], ["high", "High"], ["medium", "Medium"], ["low", "Low"], ["none", "No priority"]];
const TYPE = [["task", "Task"], ["bug", "Bug"], ["feature", "Feature"], ["improvement", "Improvement"]];
const rank = (t: Task) => PRIORITY.findIndex(([k]) => k === t.priority);
const view = { project: "*", list: false };

export const readTasks = async (): Promise<TasksFile> => {
  try { return { next: {}, tasks: [], tombs: {}, ...JSON.parse((await invoke<string>("store_read", { name: "tasks.json" })) || "{}") }; }
  catch { return { next: {}, tasks: [], tombs: {} }; }
};
const read = readTasks;
export const writeTasks = (file: TasksFile) => invoke("store_write", { name: "tasks.json", text: JSON.stringify(file, null, 1) });
/** Reads afresh before every change, so two windows don't overwrite each other's work. */
async function change(fn: (file: TasksFile) => void) {
  const file = await read();
  fn(file);
  await writeTasks(file);
}

const projects = () => Object.values(nodes).filter((n) => n.kind === "project");
const prefix = (project: string) => (nodes[project]?.name ?? "Task").replace(/[^a-z0-9]/gi, "").slice(0, 3).toUpperCase() || "TSK";

export async function addTask(t: Partial<Task>) {
  await change((file) => {
    const p = prefix(t.project ?? "");
    file.next[p] = (file.next[p] ?? 0) + 1;
    file.tasks.push({ notes: "", status: "todo", priority: "none", type: "task", project: "", labels: [], due: "", chat: "", url: "", ...t,
      title: t.title ?? "Untitled", id: uid(), key: `${p}-${file.next[p]}`, updated: Date.now() });
  });
}
const patch = (id: string, values: Partial<Task>) => change((file) => { const t = file.tasks.find((x) => x.id === id); if (t) Object.assign(t, values, { updated: Date.now() }); });
const remove = (id: string) => change((file) => { file.tombs[id] = Date.now(); file.tasks = file.tasks.filter((x) => x.id !== id); });

const options = (list: string[][], current: string) => list.map(([v, l]) => `<option value="${esc(v)}" ${v === current ? "selected" : ""}>${esc(l)}</option>`).join("");

const agents = () => [["", "Me"], ["auto", "Any agent"], ...usable().map((p) => [p.key, p.label])];

/** Tasks being worked on right now, by id. */
const working = new Set<string>();
const busy = new Set<string>(); // folders with an agent in them: one at a time each
let queueing = false;
const redrawBoard = () => dispatchEvent(new Event("tasks-changed"));
const taskFolder = (t: Task) => folderFor(t.project);

/** Gives a task to its agent, in its own session, and files the result for review. */
async function work(t: Task): Promise<void> {
  const cwd = taskFolder(t);
  if (working.has(t.id) || !cwd || busy.has(cwd)) return;
  // claimed before the first await, so nothing else can start it or use its folder meanwhile
  working.add(t.id);
  busy.add(cwd);
  const wanted = t.agent && t.agent !== "auto" ? { key: t.agent, model: state.settings.models[t.agent] ?? "" }
    : await successor(new Set(), state.settings.localFallback || usable().every((p) => p.local))
    .catch(() => null);
  if (!wanted) {
    working.delete(t.id);
    busy.delete(cwd);
    return patch(t.id, { agent: "" });
  }
  const chat = newChat(t.project, undefined, "code");
  moveTo(chat, wanted.key, wanted.model);
  Object.assign(chat, { cwd, title: `${t.key} ${t.title}`.slice(0, 80), named: "user" });
  let ok = false;
  try {
    await patch(t.id, { chat: chat.id, status: "doing" });
    redrawBoard();
    ui.refresh();
    ok = await turn(chat, `Do this task in the project folder, then check your work.\n\n${t.title}${t.notes ? `\n\n${t.notes}` : ""}${t.url ? `\n${t.url}` : ""}`);
  } finally {
    working.delete(t.id);
    busy.delete(cwd);
    // a failure goes back to the queue's own column, unassigned, so it isn't retried forever
    await patch(t.id, ok ? { status: "review" } : { status: "todo", agent: "" });
    redrawBoard();
  }
}

/** Works every assigned "To do" task: in turn within a folder, side by side across up to three. */
async function runQueue() {
  if (queueing) { queueing = false; return redrawBoard(); }
  queueing = true;
  const live = new Set<Promise<void>>();
  while (queueing) {
    const next = (await read()).tasks.filter((t) => t.status === "todo" && t.agent && !working.has(t.id) && taskFolder(t) && !busy.has(taskFolder(t)))
      .sort((a, b) => rank(a) - rank(b) || a.updated - b.updated)[0];
    if (next && live.size < 3) {
      const job: Promise<void> = work(next).catch(() => {}).finally(() => live.delete(job));
      live.add(job);
      await new Promise((r) => setTimeout(r, 200)); // let it mark itself "doing"
      redrawBoard();
    } else if (live.size) await Promise.race(live);
    else break;
  }
  await Promise.all(live);
  queueing = false;
  redrawBoard();
}

export async function boardPage() {
  const d = dialog(`<header class="bar"><span class="crumb">Tasks</span><i>/</i><select data-project></select>
      <div class="seg"><button data-view="">Board</button><button data-view="list">List</button></div>
      <span class="grow"></span><input type="search" placeholder="Search tasks" spellcheck="false"><button data-queue title="Agents work through every assigned To do task"></button><button class="primary" data-new>New task</button>
      <button class="icon" data-close title="Close">${I.close}</button></header><div class="body"></div>`, "full");
  const body = d.el.querySelector<HTMLElement>(".body")!, search = d.el.querySelector<HTMLInputElement>("input[type=search]")!;
  const pick = d.el.querySelector<HTMLSelectElement>("[data-project]")!;
  let tasks: Task[] = [];

  const draw = async () => {
    tasks = (await read()).tasks;
    d.el.querySelector("[data-queue]")!.innerHTML = queueing ? `${I.stop}<span>Stop queue</span>` : `${I.play}<span>Run queue</span>`;
    pick.innerHTML = options([["*", "All projects"], ["", "No project"], ...projects().map((p) => [p.id, p.name])], view.project);
    d.el.querySelectorAll<HTMLElement>("[data-view]").forEach((b) => b.classList.toggle("on", !!b.dataset.view === view.list));
    const q = search.value.trim().toLowerCase();
    const shown = tasks.filter((t) => (view.project === "*" || t.project === view.project) &&
      (!q || `${t.key} ${t.title} ${t.notes} ${t.labels.join(" ")}`.toLowerCase().includes(q)))
      .sort((a, b) => rank(a) - rank(b) || b.updated - a.updated);
    const today = new Date().toLocaleDateString("en-CA");
    const card = (t: Task) => `<div class="task" draggable="true" tabindex="0" data-task="${t.id}">
      <small>${esc(t.key)}${view.project === "*" && nodes[t.project] ? ` · ${esc(nodes[t.project].name)}` : ""}</small><b>${esc(t.title)}</b>
      <span>${t.priority === "none" ? "" : `<i class="pri ${t.priority}">${PRIORITY[rank(t)][1]}</i>`}<i class="kind ${t.type}">${t.type}</i>
        ${t.labels.map((l) => `<i>${esc(l)}</i>`).join("")}${t.due ? `<i class="${t.due < today && t.status !== "done" ? "late" : ""}">${esc(t.due)}</i>` : ""}
        </span>${t.agent ? `<div class="who">${working.has(t.id) ? '<i class="pulse"></i>' : (t.agent === "auto" ? "" : logo(t.agent))}${esc(t.agent === "auto" ? "Any agent" : PROVIDERS[t.agent]?.label ?? t.agent)}</div>` : ""}</div>`;
    const columns = STATUS.map(([k, label]) => {
      const mine = shown.filter((t) => t.status === k);
      return `<section data-status="${k}"><h3>${label} <small>${mine.length}</small><button class="icon" data-add="${k}" title="New task here">${I.plus}</button></h3>${mine.map(card).join("")}</section>`;
    });
    body.className = `body ${view.list ? "tasklist" : "kanban"}`;
    body.innerHTML = view.list ? `<div class="page">${columns.join("")}</div>` : columns.join("");
  };

  const edit = (task: Partial<Task>) => {
    const t = { title: "", notes: "", status: "todo", priority: "none", type: "task", project: view.project === "*" ? "" : view.project, labels: [], due: "", chat: "", url: "", ...task } as Task;
    const e = dialog(`<header><h2>${t.id ? esc(t.key) : "New task"}</h2><button class="icon" data-close title="Close">${I.close}</button></header>
      <input data-f="title" placeholder="Title" value="${esc(t.title)}">
      <textarea data-f="notes" rows="7" placeholder="What needs doing, or how to reproduce the bug">${esc(t.notes)}</textarea>
      <div class="pairs"><label>Assignee<select data-f="agent">${options(agents(), t.agent ?? "")}</select></label><label>Status<select data-f="status">${options(STATUS, t.status)}</select></label>
        <label>Priority<select data-f="priority">${options(PRIORITY, t.priority)}</select></label>
        <label>Type<select data-f="type">${options(TYPE, t.type)}</select></label>
        <label>Project<select data-f="project">${options([["", "No project"], ...projects().map((p) => [p.id, p.name])], t.project)}</select></label>
        <label>Labels<input data-f="labels" placeholder="ui, release" value="${esc(t.labels.join(", "))}"></label>
        <label>Due<input data-f="due" type="date" value="${esc(t.due)}"></label></div>
      <footer>${t.id ? '<button class="danger-soft" data-delete>Delete</button>' : ""}<span></span>
        ${chatById(t.chat) ? '<button data-chat>Open chat</button>' : ""}${t.url ? "<button data-link>Open link</button>" : ""}
        <button data-work>Work on it</button><button data-run title="The assignee starts now, without waiting for you">Run now</button><button class="primary" data-save>Save</button></footer>`, "sheet-dialog");
    const get = (f: string) => e.el.querySelector<HTMLInputElement>(`[data-f="${f}"]`)!.value;
    const values = () => ({ title: get("title").trim(), notes: get("notes"), status: get("status"), priority: get("priority"), type: get("type"),
      project: get("project"), labels: get("labels").split(",").map((l) => l.trim()).filter(Boolean), due: get("due"), agent: get("agent"), chat: t.chat, url: t.url });
    const store = async (extra: Partial<Task> = {}) => {
      const v = { ...values(), ...extra };
      if (!v.title) { e.el.querySelector<HTMLInputElement>('[data-f="title"]')!.focus(); return false; }
      t.id ? await patch(t.id, v) : await addTask(v);
      e.close();
      return true;
    };
    e.el.addEventListener("click", async (ev) => {
      const b = (ev.target as HTMLElement).closest<HTMLElement>("button");
      if (!b) return;
      if ("close" in b.dataset) e.close();
      if ("save" in b.dataset && (await store())) draw();
      if ("delete" in b.dataset && (await confirmBox(`Delete ${t.key}?`, t.title))) { await remove(t.id); e.close(); draw(); }
      if ("chat" in b.dataset) { e.close(); d.close(); ui.show(chatById(t.chat)!); }
      if ("link" in b.dataset) { e.close(); d.close(); ui.browser(t.url); }
      if ("run" in b.dataset) {
        const v = values();
        if (!v.title) return;
        if (!folderFor(v.project)) return void (b.textContent = "Pick a project with a folder");
        if (busy.has(folderFor(v.project))) return void (b.textContent = "An agent is busy in that folder");
        const id = t.id;
        if (!(await store({ agent: v.agent || "auto" }))) return;
        const saved = (await read()).tasks.find((x) => (id ? x.id === id : x.title === v.title && x.project === v.project));
        if (saved) void work(saved);
        return;
      }
      if ("work" in b.dataset) {
        const v = values();
        if (!v.title) return;
        const chat = newChat(nodes[v.project] ? v.project : "", undefined, "code");
        if (nodes[v.project]) chat.cwd = folderFor(v.project) || chat.cwd;
        if (!(await store({ chat: chat.id, status: v.status === "done" ? "done" : "doing" }))) return;
        d.close();
        ui.show(chat);
        dispatchEvent(new CustomEvent("draft", { detail: `${v.title}${v.notes ? `\n\n${v.notes}` : ""}${v.url ? `\n${v.url}` : ""}` }));
      }
    });
    e.el.querySelector<HTMLInputElement>('[data-f="title"]')!.addEventListener("keydown", async (ev) => { if ((ev as KeyboardEvent).key === "Enter" && (await store())) draw(); });
    e.el.querySelector<HTMLInputElement>('[data-f="title"]')!.focus();
  };

  const move = async (id: string, status: string) => { await patch(id, { status }); draw(); };
  d.el.addEventListener("click", (e) => {
    const t = e.target as HTMLElement, b = t.closest<HTMLElement>("button");
    if (b && "close" in b.dataset) return d.close();
    if (b && "new" in b.dataset) return edit({});
    if (b && "queue" in b.dataset) return void runQueue().then(draw), void setTimeout(draw, 100);
    if (b?.dataset.add) return edit({ status: b.dataset.add });
    if (b && "view" in b.dataset) { view.list = !!b.dataset.view; return void draw(); }
    const found = tasks.find((x) => x.id === t.closest<HTMLElement>("[data-task]")?.dataset.task);
    if (found) edit(found);
  });
  contexts.set(body, (target) => {
    const t = tasks.find((x) => x.id === target.closest<HTMLElement>("[data-task]")?.dataset.task);
    if (!t) return [{ label: "New task", run: () => edit({}) }];
    const set = (key: "status" | "priority", list: string[][]): Item[] => list.map(([v, l]) => ({ label: l, checked: t[key] === v, run: async () => { await patch(t.id, { [key]: v }); draw(); } }));
    return [{ label: "Open", run: () => edit(t) }, { label: "Status", sub: set("status", STATUS) }, { label: "Priority", sub: set("priority", PRIORITY) }, "-",
      { label: "Delete", danger: true, run: async () => { if (await confirmBox(`Delete ${t.key}?`, t.title)) { await remove(t.id); draw(); } } }];
  });
  body.addEventListener("keydown", (e) => { const t = tasks.find((x) => x.id === (e.target as HTMLElement).dataset.task); if (t && e.key === "Enter") edit(t); });
  body.addEventListener("dragstart", (e) => e.dataTransfer!.setData("text/task", (e.target as HTMLElement).dataset.task ?? ""));
  body.addEventListener("dragover", (e) => { if ((e.target as HTMLElement).closest("[data-status]")) e.preventDefault(); });
  body.addEventListener("drop", (e) => {
    const to = (e.target as HTMLElement).closest<HTMLElement>("[data-status]")?.dataset.status, id = e.dataTransfer!.getData("text/task");
    if (to && id) { e.preventDefault(); move(id, to); }
  });
  search.addEventListener("input", draw);
  const update = () => (d.el.isConnected ? void draw() : removeEventListener("tasks-changed", update));
  addEventListener("tasks-changed", update);
  pick.addEventListener("change", () => { view.project = pick.value; draw(); });
  draw();
}
