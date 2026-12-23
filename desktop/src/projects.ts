// Creating a project and changing its settings. Folders are picked with the system's own dialog.
import { invoke } from "./api";
import { I } from "./icons";
import { esc } from "./md";
import { confirmBox, dialog } from "./menu";
import { addNode, editNodes, foldersOf, Node, nodes, removeNode, save, shortPath, state, ui } from "./state";

export const pickFolder = () => invoke<string | null>("pick_folder");
export const folderName = (path: string) => path.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || path;

export function projectDialog(project?: Node, parent: string | null = null) {
  let folders = [...foldersOf(project)];
  const d = dialog(`<header><h2>${project ? "Project settings" : "Create project"}</h2><button class="icon" data-close title="Close">${I.close}</button></header>
    ${project ? "" : "<label>Project name</label>"}<div class="named">${I.folder}<input spellcheck="false" placeholder="Seed catalogue" value="${esc(project?.name ?? "")}"></div>
    <label>Source folders</label><div class="folders"></div>
    <label>Inside</label><select class="inside"><option value="">Top level</option>${Object.values(nodes).filter((n) => n.kind === "section" || n.kind === "sub")
      .map((n) => `<option value="${n.id}" ${n.id === (project?.parent ?? parent) ? "selected" : ""}>${esc(n.name)}</option>`).join("")}</select>
    <footer>${project ? '<button class="danger-soft" data-remove>Remove local project</button>' : ""}<span></span>
      ${project ? '<button data-close>Cancel</button>' : ""}<button class="primary" data-save>${project ? "Save" : "Create project"}</button></footer>`, "sheet-dialog");
  const q = <T extends HTMLElement = HTMLElement>(s: string) => d.el.querySelector<T>(s)!;
  const name = q<HTMLInputElement>(".named input"), list = q(".folders");

  const draw = () => {
    list.classList.toggle("empty", !folders.length);
    list.innerHTML = folders.length
      ? folders.map((f, i) => `<div>${I.folder}<span title="${esc(f)}">${esc(shortPath(f))}</span><button class="icon" data-drop="${i}" title="Remove folder">${I.close}</button></div>`).join("") +
        `<button data-add>${I.plus}<span>Add folder</span></button>`
      : `<p>Add a folder on this computer</p><button data-add>${I.plus}<span>Add</span></button>`;
  };

  const store = async () => {
    const title = (name.value.trim() || (folders[0] ? folderName(folders[0]) : "")).replace(/\//g, "-");
    if (!title) return name.focus();
    parent = q<HTMLSelectElement>(".inside").value || null;
    const id = project?.id ?? (await addNode("project", title, parent, folders[0] ?? ""));
    await editNodes((all) => { if (all[id]) Object.assign(all[id], { name: title, parent, path: folders[0] ?? "", folders }); });
    if (parent) state.settings.folded[parent] = false;
    state.settings.folded[id] = false;
    save();
    d.close();
    ui.refresh();
  };

  d.el.addEventListener("click", async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if ("close" in b.dataset) d.close();
    if ("add" in b.dataset) {
      const picked = await pickFolder();
      if (picked && !folders.includes(picked)) folders.push(picked);
      if (picked && !name.value.trim()) name.value = folderName(picked);
      draw();
    }
    if (b.dataset.drop) { folders.splice(+b.dataset.drop, 1); draw(); }
    if ("save" in b.dataset) store();
    if ("remove" in b.dataset && (await confirmBox(`Remove ${project!.name}?`, "Its chats move to “No folder”. No files on disk are touched.", "Remove"))) {
      await removeNode(project!.id);
      d.close();
      ui.refresh();
    }
  });
  name.addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") store(); });
  draw();
  name.focus();
}
