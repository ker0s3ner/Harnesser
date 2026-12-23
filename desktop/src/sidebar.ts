// The chat list, grouped by workspace (code) or by date (chat), with its right-click menus.
import { running } from "./chat";
import { I } from "./icons";
import { esc } from "./md";
import { ask, confirmBox, contexts, Item, menuAt } from "./menu";
import { PROVIDERS } from "./providers";
import { addNode, Chat, editNodes, env, folderFor, foldersOf, newChat, Node, nodes, removeNode, save, state, ui } from "./state";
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
const visible = () => state.chats.filter((c) => c.messages.length || c.id === selected());

export function setupSidebar(current: () => string, onRemove: (c: Chat) => void) {
  selected = current;
  remove = onRemove;
  const box = $("#tree");
  $("#search").addEventListener("input", drawSidebar);
  box.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const chat = state.chats.find((c) => c.id === t.closest<HTMLElement>("[data-chat]")?.dataset.chat);
    const group = t.closest<HTMLElement>("[data-node]")?.dataset.node;
    if (t.closest("[data-add]")) ui.show(newChat(group === "-" ? "" : group));
    else if (chat && t.closest("[data-more]")) menuAt(t.closest("[data-more]")!, chatMenu(chat));
    else if (chat) ui.show(chat);
    else if (group) {
      state.settings.folded[group] = !t.closest(".group")!.classList.contains("folded");
      save();
      drawSidebar();
    }
  });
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
      { label: "Preferences…", run: () => ui.prefs() },
    ];
  });
}

function move(chat: Chat, node: string) {
  chat.node = node;
  if (!chat.messages.length) chat.cwd = folderFor(node) || chat.cwd;
  save();
  drawSidebar();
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

export function chatMenu(chat: Chat): Item[] {
  return [
    { label: "Open", run: () => ui.show(chat) },
    { label: chat.pinned ? "Unpin" : "Pin", run: () => { chat.pinned = !chat.pinned; save(); drawSidebar(); } },
    { label: "Rename…", run: () => rename(chat) },
    { label: "Name automatically", disabled: !chat.messages.length, run: () => { chat.named = undefined; modelTitle(chat); } },
    { label: "Move to", sub: destinations(chat) },
    { label: "Copy transcript", disabled: !chat.messages.length, run: () => { navigator.clipboard.writeText(chat.messages.filter((m) => m.role !== "tool").map((m) => `${m.role}: ${m.text}`).join("\n\n")); } },
    "-",
    { label: "Delete", danger: true, run: async () => { if (await confirmBox("Delete this chat?", `“${chat.title}” will be removed from the app.`)) remove(chat); } },
  ];
}

async function create(kind: "section" | "sub" | "project", parent: string | null) {
  const label = kind === "sub" ? "subsection" : kind;
  const name = await ask(`New ${label}`, "", false, "Name");
  if (!name) return;
  let path = "";
  if (kind === "project") {
    path = (await ask(`Folder for ${name}`, "~/Dev/", false, "Leave empty for none")) ?? "";
    if (path.startsWith("~")) path = env.home + path.slice(1);
    path = path.replace(/\/$/, "");
    if (path === env.home + "/Dev") path = "";
  }
  await addNode(kind, name.replace(/\//g, "-"), parent, path);
  if (parent) state.settings.folded[parent] = false;
  save();
  drawSidebar();
}

export function nodeMenu(n: Node): Item[] {
  return [
    { label: "New chat here", run: () => ui.show(newChat(n.id)) },
    ...(n.kind === "section" ? [{ label: "New subsection…", run: () => create("sub", n.id) }] : []),
    ...(n.kind === "section" || n.kind === "sub" ? [{ label: "New project…", run: () => create("project", n.id) }] : []),
    "-",
    { label: "Rename…", run: async () => { const v = await ask("Rename", n.name); if (v) { await editNodes((all) => { if (all[n.id]) all[n.id].name = v.replace(/\//g, "-"); }); drawSidebar(); } } },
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
  const row = (c: Chat, depth = 0) => `<div class="item ${c.id === active ? "active" : ""}" draggable="true" data-chat="${c.id}" style="--d:${depth}">
    ${running.has(c.id) ? '<i class="pulse"></i>' : ""}<span title="${esc(PROVIDERS[c.provider]?.label ?? "")}">${esc(c.title)}</span>
    <button class="icon" data-more title="More">${I.more}</button></div>`;
  const match = (c: Chat) => !q || c.title.toLowerCase().includes(q) || c.messages.some((m) => m.text.toLowerCase().includes(q));
  const chats = visible().filter(match).sort((a, b) => b.updated - a.updated);
  const box = $("#tree");
  if (q) { box.innerHTML = chats.map((c) => row(c)).join("") || '<p class="none">No matches</p>'; return; }
  const pinned = chats.filter((c) => c.pinned);
  let html = pinned.length ? `<h4>Pinned</h4>${pinned.map((c) => row(c)).join("")}` : "";
  const rest = chats.filter((c) => !c.pinned);
  if (state.settings.mode === "chat") {
    const day = 86_400_000, midnight = new Date().setHours(0, 0, 0, 0);
    for (const [label, from, to] of [["Today", midnight, Infinity], ["Yesterday", midnight - day, midnight], ["Earlier", 0, midnight - day]] as const) {
      const some = rest.filter((c) => c.updated >= from && c.updated < to);
      if (some.length) html += `<h4>${label}</h4>${some.map((c) => row(c)).join("")}`;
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
    html += kids(null).map((n) => node(n, 0)).join("");
    const loose = rest.filter((c) => !inTree(c));
    if (loose.length) html += group("-", "No folder", "loose", 0, () => loose.map((c) => row(c)).join(""));
  }
  box.innerHTML = html || '<p class="none">No chats yet</p>';
}
