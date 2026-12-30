// Patches, read and drawn: the files a reply changed, and the changed lines of each.
import { invoke } from "./api";
import { icon } from "./chips";
import { esc } from "./md";

export type FileChange = { path: string; status: "A" | "D" | "R" | "M"; binary?: boolean; add: number; del: number; patch: string; ref?: string };

export function parsePatch(patch: string): FileChange[] {
  return patch.split(/^diff --git /m).slice(1, 101).map((chunk) => {
    const lines = chunk.split("\n");
    if (lines[lines.length - 1] === "") lines.pop();
    const start = lines.findIndex((l) => l.startsWith("@@"));
    const head = start < 0 ? lines : lines.slice(0, start), body = start < 0 ? [] : lines.slice(start);
    const named = (mark: string) => head.find((l) => l.startsWith(mark))?.slice(mark.length).replace(/\t$/, "").replace(/^"?[ab]\//, "").replace(/"$/, "");
    const status = head.some((l) => l.startsWith("new file")) ? "A" : head.some((l) => l.startsWith("deleted file")) ? "D" : head.some((l) => l.startsWith("rename to")) ? "R" : "M";
    const binary = head.some((l) => l.startsWith("Binary files") || l.startsWith("GIT binary patch"));
    const path = named("rename to ") ?? (status === "D" ? named("--- ") : named("+++ ")) ?? / b\/(.*?)"?$/.exec(lines[0])?.[1] ?? lines[0];
    return { path, status, binary, add: body.filter((l) => l[0] === "+").length, del: body.filter((l) => l[0] === "-").length,
      patch: body.length > 400 ? [...body.slice(0, 400), `… ${body.length - 400} more lines`].join("\n") : body.join("\n") };
  });
}

/** A patch body as numbered, coloured rows. */
export function diffRows(patch: string): string {
  let old = 0, now = 0;
  const rows = patch.split("\n").slice(0, 1500).map((line) => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/.exec(line);
    if (hunk) { old = +hunk[1]; now = +hunk[2]; return `<div class="hunk"><i></i><span>${esc(line)}</span></div>`; }
    const sign = line[0];
    if (sign === "+") return `<div class="plus"><i>${now++}</i><span>${esc(line.slice(1)) || " "}</span></div>`;
    if (sign === "-") return `<div class="minus"><i>${old++}</i><span>${esc(line.slice(1)) || " "}</span></div>`;
    if (sign !== " ") return `<div class="hunk"><i></i><span>${esc(line)}</span></div>`;
    old++;
    return `<div><i>${now++}</i><span>${esc(line.slice(1)) || " "}</span></div>`;
  });
  return `<div class="diff"><div>${rows.join("")}</div></div>`;
}

/** The card under a reply. Each file's lines are drawn when it is opened (see fillDiffs). */
export function changesCard(files: FileChange[], turn: number): string {
  const add = files.reduce((n, f) => n + f.add, 0), del = files.reduce((n, f) => n + f.del, 0), most = Math.max(1, ...files.map((f) => f.add + f.del));
  const row = (f: FileChange, i: number) => `<details class="file" data-turn="${turn}" data-file="${i}"><summary>${icon(f.path)}<span>${esc(f.path)}</span>${f.status === "M" ? "" : `<em class="${f.status}">${f.status}</em>`}
    <small>${f.binary ? "binary" : `<b class="plus">+${f.add}</b> <b class="minus">−${f.del}</b>`}</small><u><i style="width:${(f.add / most) * 100}%"></i><s style="width:${(f.del / most) * 100}%"></s></u></summary></details>`;
  const rest = files.slice(3);
  return `<div class="changed"><header><span>Changed ${files.length} file${files.length === 1 ? "" : "s"}</span><b class="plus">+${add.toLocaleString("en-US")}</b><b class="minus">−${del.toLocaleString("en-US")}</b><button data-m="diffs">View changes</button></header>
    ${files.slice(0, 3).map(row).join("")}${rest.length ? `<div class="rest">${rest.map((f, i) => row(f, i + 3)).join("")}</div><details class="more"><summary><span>Show ${rest.length} more</span><span>Show less</span></summary></details>` : ""}</div>`;
}

export async function fillDiff(box: HTMLDetailsElement, file?: FileChange) {
  if (!box.open || !file || box.querySelector(".diff, .none")) return;
  const patch = file.ref ? await invoke<string>("blob_get", { name: file.ref }).catch(() => "") : file.patch;
  if (!box.querySelector(".diff, .none")) box.insertAdjacentHTML("beforeend", patch ? diffRows(patch) : '<p class="none">No text changes to show.</p>');
}

/** Moves patches out of the chat into their own files: the chats are rewritten on every change, patches never change.
 * A patch leaves the chat only once its file is written. */
export async function shelve(files: FileChange[]): Promise<boolean> {
  let moved = false;
  for (const f of files) {
    if (!f.patch) continue;
    const ref = await invoke<string>("blob_put", { text: f.patch }).catch(() => "");
    if (ref) { f.ref = ref; f.patch = ""; moved = true; }
  }
  return moved;
}
