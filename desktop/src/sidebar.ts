// The chat list, grouped by workspace or by activity (code) or by date (chat), with its right-click menus.
import { pending } from "./approvals";
import { redraw, running } from "./chat";
import { I } from "./icons";
import { esc } from "./md";
import { ask, confirmBox, contexts, Item, menuAt } from "./menu";
import { PROVIDERS } from "./providers";
import { projectDialog } from "./projects";
import { addNode, Chat, editNodes, folderFor, foldersOf, newChat, Node, nodes, removeNode, save, startFolder, state, ui } from "./state";
import { modelTitle } from "./titles";

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector<T>(s)!;
export let selected = () => "";
export let remove: (chat: Chat) => void = () => {};

const kids = (parent: string | null) => Object.values(nodes).filter((n) => (n.parent ?? null) === parent && n.kind !== "folder");
const inTree = (c: Chat) => {
  let n: Node | undefined = nodes[c.node];
  while (n?.kind === "folder") n = nodes[n.parent ?? ""];
  return n?.id ?? "";
};
/** Done with: settled by hand, or left alone for a while. Pinned, running and open chats stay put. */
export function isSettled(c: Chat) {
  if (c.kind !== "code" || c.pinned || running.has(c.id) || !c.messages.length) return false;
  if (c.settled !== undefined) return c.settled;
  const days = state.settings.settleDays;
  return !!days && c.id !== selected() && !c.unread && Date.now() - c.updated > days * 86_400_000;
}

function settle(chat: Chat, done: boolean) {
  chat.settled = done;
  if (done) chat.unread = false;
  save();
  drawSidebar();
}

let settledShown = 10;

const age = (at: number) => {
  const m = Math.max(0, (Date.now() - at) / 60_000);
  return m < 60 ? `${Math.floor(m)}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};
/** Two letters for where a chat works. */
const badgeOf = (c: Chat) => {
  const name = nodes[c.node]?.name ?? c.cwd.split(/[/\\]/).filter(Boolean).pop() ?? "?";
  const words = name.split(/[^a-z0-9]+/i).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 2)).toUpperCase();
};

const visible = () => state.chats.filter((c) => c.kind === state.settings.mode && !c.archived && (c.messages.length || c.id === selected()));

export function setupSidebar(current: () => string, onRemove: (c: Chat) => void) {
  selected = current;
  remove = onRemove;
  const box = $("#tree");
  $("#search").addEventListener("input", drawSidebar);
  box.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const chat = state.chats.find((c) => c.id === t.closest<HTMLElement>("[data-chat]")?.dataset.chat);
    const group = t.closest<HTMLElement>("[data-node]")?.dataset.node;
    if (t.closest("[data-settle]") && chat) return settle(chat, !isSettled(chat));
    if (t.closest("[data-shelf]")) { state.settings.folded.settled = !state.settings.folded.settled; save(); return drawSidebar(); }
    if (t.closest("[data-older]")) { settledShown += 25; return drawSidebar(); }
    const by = t.closest<HTMLElement>("[data-organize]")?.dataset.organize as "project" | "activity" | undefined;
    if (by) { state.settings.organize = by; save(); return drawSidebar(); }
    if (t.closest("[data-working]")) { state.settings.folded.working = !state.settings.folded.working; save(); return drawSidebar(); }
    if (t.closest("[data-add]")) ui.show(newChat(group === "-" ? "" : group));
    else if (chat && (picked.size || e.metaKey || e.ctrlKey || e.shiftKey) && !t.closest("[data-more]")) pick(chat.id, e.shiftKey);
    else if (chat && t.closest("[data-more]")) menuAt(t.closest("[data-more]")!, chatMenu(chat));
    else if (chat) ui.show(chat);
    else if (group) {
      state.settings.folded[group] = !t.closest(".group")!.classList.contains("folded");
      save();
      drawSidebar();
    }
  });
  $("#picked").addEventListener("click", (e) => { const what = (e.target as HTMLElement).closest<HTMLElement>("[data-pick]")?.dataset.pick; if (what) bulk(what); });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && picked.size) { picked.clear(); drawSidebar(); } });
  // drag a chat onto a group to file it there
  box.addEventListener("dragstart", (e) => e.dataTransfer!.setData("text/chat", (e.target as HTMLElement).dataset.chat ?? ""));
  box.addEventListener("dragover", (e) => {
    const g = (e.target as HTMLElement).closest<HTMLElement>("[data-node]");
    if (!g) return;
    e.preventDefault();
    box.querySelectorAll(".drop").forEach((x) => x.classList.remove("drop"));
    g.classList.add("drop");
  });
  box.addEventListener("dragend", () => box.querySelectorAll(".drop").forEach((x) => x.classList.remove("drop")));
  box.addEventListener("drop", (e) => {
    const to = (e.target as HTMLElement).closest<HTMLElement>("[data-node]")?.dataset.node;
    const chat = state.chats.find((c) => c.id === e.dataTransfer!.getData("text/chat"));
    if (to && chat) move(chat, to === "-" ? "" : to);
  });
  contexts.set($("#sidebar"), (t) => {
    const chat = state.chats.find((c) => c.id === t.closest<HTMLElement>("[data-chat]")?.dataset.chat);
    if (chat) return chatMenu(chat);
    const id = t.closest<HTMLElement>("[data-node]")?.dataset.node;
    if (id && nodes[id]) return nodeMenu(nodes[id]);
    return [
      { label: "New chat", run: () => ui.show(newChat()) },
      ...(state.settings.mode === "code" ? [{ label: "New section…", run: () => create("section", null) }] : []),
      { label: "New project…", run: () => projectDialog() },
      { label: "Settings…", run: () => ui.prefs() },
    ];
  });
}

function move(chat: Chat, node: string) {
  chat.node = node;
  if (!chat.messages.length) chat.cwd = folderFor(node) || chat.cwd;
  save();
  drawSidebar();
}

/** Turn a chat into a coding session or back. The assistant starts a fresh session on its side. */
function convert(chat: Chat) {
  chat.kind = chat.kind === "code" ? "chat" : "code";
  chat.node = "";
  chat.cwd = startFolder(chat.kind);
  chat.sessions = {};
  save();
  if (chat.id === selected()) state.settings.mode = chat.kind;
  ui.refresh();
  redraw(chat.id);
}

export async function rename(chat: Chat) {
  const title = await ask("Rename chat", chat.title);
  if (title) { chat.title = title.slice(0, 80); chat.named = "user"; save(); ui.refresh(); }
}

function destinations(chat: Chat): Item[] {
  const walk = (parent: string | null, depth: number): Item[] => kids(parent).flatMap((n) => [
    { label: "  ".repeat(depth) + n.name, checked: chat.node === n.id, run: () => move(chat, n.id) }, ...walk(n.id, depth + 1)]);
  return [{ label: "No folder", checked: !nodes[chat.node], run: () => move(chat, "") }, "-", ...walk(null, 0)];
}

// chats ticked for doing something to all at once
const picked = new Set<string>();
let anchor = "";

function pick(id: string, range: boolean) {
  const shown = [...document.querySelectorAll<HTMLElement>("#tree [data-chat]")].map((e) => e.dataset.chat!);
  const from = shown.indexOf(anchor), to = shown.indexOf(id);
  if (range && from >= 0 && to >= 0) shown.slice(Math.min(from, to), Math.max(from, to) + 1).forEach((x) => picked.add(x));
  else if (!picked.delete(id)) picked.add(id);
  anchor = id;
  drawSidebar();
}

function pickedBar() {
  const bar = $("#picked");
  bar.hidden = !picked.size;
  bar.innerHTML = `<span>${picked.size} selected</span><button data-pick="all">All</button><button data-pick="archive">Archive</button><button data-pick="delete" class="danger">Delete</button><button class="icon" data-pick="none" title="Cancel">${I.close}</button>`;
}

async function bulk(what: string) {
  const chats = state.chats.filter((c) => picked.has(c.id));
  if (what === "all") document.querySelectorAll<HTMLElement>("#tree [data-chat]").forEach((e) => picked.add(e.dataset.chat!));
  if (what === "none") picked.clear();
  if (what === "archive") {
    chats.forEach((c) => (c.archived = true));
    picked.clear();
    save();
    if (chats.some((c) => c.id === selected())) ui.show(newChat());
  }
  if (what === "delete" && (await confirmBox(`Delete ${chats.length} chat${chats.length === 1 ? "" : "s"}?`, "They will be removed from the app."))) {
    picked.clear();
    chats.forEach(remove);
  }
  drawSidebar();
}

export function chatMenu(chat: Chat): Item[] {
  return [
    { label: picked.has(chat.id) ? "Deselect" : "Select", run: () => pick(chat.id, false) },
    { label: "Open", run: () => ui.show(chat) },
    ...(chat.kind === "code" ? [{ label: isSettled(chat) ? "Unsettle" : "Settle", disabled: !chat.messages.length || running.has(chat.id), run: () => settle(chat, !isSettled(chat)) }] : []),
    { label: chat.pinned ? "Unpin" : "Pin", run: () => { chat.pinned = !chat.pinned; save(); drawSidebar(); } },
    { label: "Rename…", run: () => rename(chat) },
    { label: "Name automatically", disabled: !chat.messages.length, run: () => { chat.named = undefined; modelTitle(chat); } },
    ...(chat.kind === "code" ? [{ label: "Move to", sub: destinations(chat) }] : []),
    { label: chat.kind === "code" ? "Turn into basic chat" : "Turn into coding session", disabled: running.has(chat.id), run: () => convert(chat) },
    { label: "Copy transcript", disabled: !chat.messages.length, run: () => { navigator.clipboard.writeText(chat.messages.filter((m) => m.role !== "tool").map((m) => `${m.role}: ${m.text}`).join("\n\n")); } },
    "-",
    { label: "Archive", disabled: !chat.messages.length, run: () => { chat.archived = true; save(); if (chat.id === selected()) ui.show(newChat(chat.node)); drawSidebar(); } },
    { label: "Delete", danger: true, run: async () => { if (!state.settings.confirmDelete || (await confirmBox("Delete this chat?", `“${chat.title}” will be removed from the app.`))) remove(chat); } },
  ];
}

async function create(kind: "section" | "sub", parent: string | null) {
  const name = await ask(`New ${kind === "sub" ? "subsection" : kind}`, "", false, "Name");
  if (!name) return;
  await addNode(kind, name.replace(/\//g, "-"), parent);
  if (parent) state.settings.folded[parent] = false;
  save();
  drawSidebar();
}

const within = (n: Node | undefined, id: string): boolean => !!n && (n.id === id || within(nodes[n.parent ?? ""], id));

async function moveNode(id: string, parent: string | null) {
  await editNodes((all) => { if (all[id]) all[id].parent = parent; });
  if (parent) state.settings.folded[parent] = false;
  save();
  drawSidebar();
}

/** Where a project or subsection can go: never inside itself, and a subsection needs a section above it. */
function homes(n: Node): Item[] {
  const places = Object.values(nodes).filter((x) => (x.kind === "section" || x.kind === "sub") && !within(x, n.id));
  return [...(n.kind === "project" ? [{ label: "Top level", checked: !n.parent, run: () => moveNode(n.id, null) }] : []),
    ...places.map((x) => ({ label: x.name, checked: n.parent === x.id, run: () => moveNode(n.id, x.id) }))];
}

export function nodeMenu(n: Node): Item[] {
  return [
    { label: "New chat here", run: () => ui.show(newChat(n.id)) },
    ...(n.kind === "section" || n.kind === "sub" ? [{ label: "New subsection…", run: () => create("sub", n.id) }] : []),
    ...(n.kind === "section" || n.kind === "sub" ? [{ label: "New project…", run: () => projectDialog(undefined, n.id) }] : []),
    "-",
    ...(n.kind === "project" ? [{ label: "Project settings…", run: () => projectDialog(n) }] : []),
    ...(n.kind === "project" ? [] : [{ label: "Rename…", run: async () => { const v = await ask("Rename", n.name); if (v) { await editNodes((all) => { if (all[n.id]) all[n.id].name = v.replace(/\//g, "-"); }); drawSidebar(); } } }]),
    ...(n.kind === "project" || n.kind === "sub" ? [{ label: "Move to", sub: homes(n) }] : []),
    ...(n.kind === "project" ? [{ label: "Use account memory", checked: !n.isolated, run: async () => { await editNodes((all) => { if (all[n.id]) all[n.id].isolated = !n.isolated; }); } }] : []),
    { label: "Instructions…", run: async () => { const v = await ask(`Instructions for ${n.name}`, n.instructions ?? "", true); if (v !== null) await editNodes((all) => { if (all[n.id]) all[n.id].instructions = v.slice(0, 8000); }); } },
    ...(foldersOf(n)[0] ? [{ label: "Open terminal in folder", run: () => ui.terminal(foldersOf(n)[0]) },
                           { label: "Copy folder path", run: () => { navigator.clipboard.writeText(foldersOf(n)[0]); } }] : []),
    "-",
    { label: "Delete", danger: true, run: async () => {
      if (await confirmBox(`Delete ${n.name}?`, "Items inside it go too. Its chats move to “No folder”. No files on disk are touched.")) { await removeNode(n.id); drawSidebar(); }
    } },
  ];
}

export function drawSidebar() {
  const q = $<HTMLInputElement>("#search").value.trim().toLowerCase();
  const active = selected();
  const row = (c: Chat, depth = 0) => `<div class="item ${c.id === active ? "active" : ""} ${picked.has(c.id) ? "picked" : ""}" draggable="true" data-chat="${c.id}" style="--d:${depth}">
    ${running.has(c.id) ? '<i class="pulse"></i>' : c.unread ? '<i class="unread" title="New reply"></i>' : ""}<span title="${esc(PROVIDERS[c.provider]?.label ?? "")}">${esc(c.title)}</span>
    ${c.kind === "code" && c.messages.length && !running.has(c.id) ? `<button class="icon" data-settle title="Settle">${I.check}</button>` : ""}<button class="icon" data-more title="More">${I.more}</button></div>`;
  const match = (c: Chat) => !q || c.title.toLowerCase().includes(q) || c.messages.some((m) => m.text.toLowerCase().includes(q));
  const chats = visible().filter(match).sort((a, b) => b.updated - a.updated);
  pickedBar();
  const box = $("#tree");
  if (q) { box.innerHTML = chats.map((c) => row(c)).join("") || '<p class="none">No matches</p>'; return; }
  const done = chats.filter(isSettled);
  const pinned = chats.filter((c) => c.pinned);
  const byActivity = state.settings.mode === "code" && state.settings.organize === "activity";
  /** A row that says where it works and what it is doing, for the list that isn't grouped by project. */
  const card = (c: Chat) => `<div class="item card-row ${c.id === active ? "active" : ""} ${picked.has(c.id) ? "picked" : ""}" draggable="true" data-chat="${c.id}" style="--d:0">
    <i class="badge" title="${esc(nodes[c.node]?.name ?? c.cwd)}">${esc(badgeOf(c))}</i>
    ${running.has(c.id) && !pending(c.id) ? '<i class="pulse"></i>' : c.unread ? '<i class="unread" title="New reply"></i>' : ""}<span title="${esc(PROVIDERS[c.provider]?.label ?? "")}">${esc(c.title)}</span>
    ${pending(c.id) ? '<time class="needs">Needs you</time>' : `<time>${age(c.updated)}</time>`}
    ${c.messages.length && !running.has(c.id) ? `<button class="icon" data-settle title="Settle">${I.check}</button>` : ""}<button class="icon" data-more title="More">${I.more}</button></div>`;
  const by = (key: string, label: string) => `<button data-organize="${key}" class="${state.settings.organize === key ? "on" : ""}">${label}</button>`;
  let html = state.settings.mode === "code" ? `<div class="organize">${by("project", "Projects")}${by("activity", "Activity")}</div>` : "";
  if (pinned.length) html += `<h4>Pinned</h4>${pinned.map((c) => (byActivity ? card(c) : row(c))).join("")}`;
  const rest = chats.filter((c) => !c.pinned && !isSettled(c));
  if (state.settings.mode === "chat") {
    const day = 86_400_000, midnight = new Date().setHours(0, 0, 0, 0);
    for (const [label, from, to] of [["Today", midnight, Infinity], ["Yesterday", midnight - day, midnight], ["Earlier", 0, midnight - day]] as const) {
      const some = rest.filter((c) => c.updated >= from && c.updated < to);
      if (some.length) html += `<h4>${label}</h4>${some.map((c) => row(c)).join("")}`;
    }
  } else if (byActivity) {
    // what waits for you stays up here; what is busy by itself steps aside until it is done
    const working = rest.filter((c) => running.has(c.id) && !pending(c.id));
    const open = rest.filter((c) => !working.includes(c)).sort((a, b) => Number(!!pending(b.id)) - Number(!!pending(a.id)) || b.updated - a.updated);
    if (open.length) html += `<h4>Active</h4>${open.map(card).join("")}`;
    if (working.length) {
      const folded = !!state.settings.folded.working;
      html += `<button class="shelf ${folded ? "folded" : ""}" data-working><span>Working</span><small>${working.length}</small>${I.chevron}</button>`;
      if (!folded) html += working.map(card).join("");
    }
  } else {
    const count = (id: string): number => rest.filter((c) => inTree(c) === id).length + kids(id).reduce((n, k) => n + count(k.id), 0);
    const group = (id: string, name: string, kind: string, depth: number, inner: () => string) => {
      const folded = state.settings.folded[id] ?? !count(id);
      return `<div class="group ${kind} ${folded && id !== "-" ? "folded" : ""}" data-node="${id}" style="--d:${depth}"><span>${esc(name)}</span>${I.chevron}
        <button class="icon" data-add title="New chat here">${I.plus}</button></div>${folded && id !== "-" ? "" : inner()}`;
    };
    const node = (n: Node, depth: number): string => group(n.id, n.name, n.kind, depth,
      () => rest.filter((c) => inTree(c) === n.id).map((c) => row(c, depth)).join("") + kids(n.id).map((k) => node(k, depth + 1)).join(""));
    const used = (n: Node): number => Math.max(0, ...rest.filter((c) => inTree(c) === n.id).map((c) => c.updated), ...kids(n.id).map(used));
    const top = kids(null);
    if (state.settings.projectOrder === "recent") top.sort((a, b) => used(b) - used(a));
    html += top.map((n) => node(n, 0)).join("");
    const loose = rest.filter((c) => !inTree(c));
    if (loose.length) html += group("-", "No folder", "loose", 0, () => loose.map((c) => row(c)).join(""));
  }
  if (done.length) {
    const folded = !!state.settings.folded.settled;
    html += `<button class="shelf ${folded ? "folded" : ""}" data-shelf><span>Settled</span><small>${done.length}</small>${I.chevron}</button>`;
    if (!folded) {
      html += done.slice(0, settledShown).map((c) => `<div class="item settled ${c.id === active ? "active" : ""}" data-chat="${c.id}" style="--d:0">
        <i class="badge" title="${esc(nodes[c.node]?.name ?? c.cwd)}">${esc(badgeOf(c))}</i><span>${esc(c.title)}</span><time>${age(c.updated)}</time>
        <button class="icon" data-settle title="Unsettle">${I.retry}</button></div>`).join("");
      if (done.length > settledShown) html += `<button class="older" data-older>${I.chevron}Show ${Math.min(25, done.length - settledShown)} more</button>`;
    }
  }
  box.innerHTML = html + (chats.length ? "" : '<p class="none">No chats yet</p>');
}
