// Settings → Models: what Ollama has, and getting more from Ollama's library or Hugging Face.
import { invoke, onProc, uid } from "./api";
import { esc } from "./md";
import { confirmBox } from "./menu";
import { state } from "./state";

type Local = { name: string; size: number };
const gb = (n: number) => (n >= 1e9 ? (n / 1e9).toFixed(1) + " GB" : Math.round(n / 1e6) + " MB");
const POPULAR = [["gemma4:e4b", "Google, all-round"], ["qwen3:8b", "Good at code and maths"], ["deepseek-r1:8b", "Thinks before answering"], ["llama3.2:3b", "Small and quick"]];
const NAME = /^[\w./:-]{1,200}$/;

// downloads carry on if you leave the page
const pulling = new Map<string, { done: number; note: string; id: string }>();
let changed = () => {};

function pull(name: string) {
  if (pulling.has(name) || !NAME.test(name)) return;
  const job = { done: 0, note: "Starting…", id: uid() };
  pulling.set(name, job);
  let failed = "";
  onProc(job.id, (e) => {
    if (e.kind === "out") {
      try {
        const j = JSON.parse(e.data);
        if (j.error) failed = j.error;
        if (j.total) job.done = (j.completed ?? 0) / j.total;
        job.note = j.status ?? job.note;
      } catch { /* a partial line */ }
    } else if (e.kind === "err") failed = e.data;
    else if (failed) job.note = "Failed: " + failed;
    else pulling.delete(name);
    changed();
  });
  invoke("http_stream", { id: job.id, url: state.settings.ollama + "/api/pull", body: JSON.stringify({ model: name, stream: true }) })
    .catch((e) => { job.note = "Failed: " + e; changed(); });
  changed();
}

export async function models(box: HTMLElement, install: () => void, start: () => void) {
  box.innerHTML = `<p class="none">Models run on this computer through Ollama.</p><div class="mine"></div>
    <h3>Get a model</h3><div class="getbar"><input data-name placeholder="Name from ollama.com, like qwen3:8b" spellcheck="false"><button class="primary" data-get>Download</button></div>
    <div class="popular">${POPULAR.map(([n, why]) => `<button data-pull="${n}" title="${why}">${n}</button>`).join("")}</div>
    <h3>Search Hugging Face</h3><div class="getbar"><input data-q placeholder="Search for a model, like mistral or coder" spellcheck="false"><button data-search>Search</button></div>
    <div class="found"></div>`;
  const q = <T extends HTMLElement>(s: string) => box.querySelector<T>(s)!;
  let local: Local[] | null = null;
  const draw = () => {
    const jobs = [...pulling].map(([name, j]) => `<div class="model"><span><b>${esc(name)}</b><small>${esc(j.note)}${j.done ? ` · ${Math.round(j.done * 100)}%` : ""}</small><u><i style="width:${j.done * 100}%"></i></u></span><button data-cancel="${esc(name)}">Cancel</button></div>`).join("");
    q(".mine").innerHTML = jobs + (local === null ? `<p class="none">Ollama isn't answering. <button data-start>Start it</button> <button data-install>Install it</button></p>`
      : local.map((m) => `<div class="model"><span><b>${esc(m.name)}</b><small>${gb(m.size)}</small></span><button data-remove="${esc(m.name)}">Delete</button></div>`).join("") || '<p class="none">No models yet.</p>');
  };
  const read = async () => {
    const raw = await invoke<string>("http_get", { url: state.settings.ollama + "/api/tags" }).catch(() => "");
    try { local = (JSON.parse(raw).models as Local[]).map((m) => ({ name: m.name, size: m.size })); } catch { local = null; }
    draw();
  };
  let had = pulling.size;
  changed = () => { if (!box.isConnected) return; if (pulling.size < had) void read(); had = pulling.size; draw(); };

  const search = async () => {
    const found = q(".found"), text = q<HTMLInputElement>("[data-q]").value.trim();
    if (!text) return;
    found.innerHTML = '<p class="none">Searching…</p>';
    try {
      const list = await invoke<{ id: string; downloads: number }[]>("hf_search", { query: text });
      found.innerHTML = list.map((m) => `<details data-repo="${esc(m.id)}"><summary><b>${esc(m.id)}</b><small>${m.downloads.toLocaleString()} downloads</small></summary><div></div></details>`).join("") || '<p class="none">Nothing found.</p>';
      found.querySelectorAll<HTMLDetailsElement>("details").forEach((d) => d.addEventListener("toggle", async () => {
        const into = d.querySelector("div")!;
        if (!d.open || into.innerHTML) return;
        into.innerHTML = '<p class="none">Reading…</p>';
        try {
          const files = await invoke<{ path: string; size: number }[]>("hf_files", { repo: d.dataset.repo });
          // one button per quantisation; split files are fetched together by Ollama
          const sizes = new Map<string, number>();
          for (const f of files) {
            const tag = /[-.]((?:I?Q\d[\w]*)|F16|F32|BF16)(?:-\d{5}-of-\d{5})?\.gguf$/i.exec(f.path)?.[1];
            if (tag && !/mmproj/i.test(f.path)) sizes.set(tag, (sizes.get(tag) ?? 0) + f.size);
          }
          into.innerHTML = [...sizes].sort((a, b) => a[1] - b[1]).map(([tag, size]) => `<button data-pull="hf.co/${esc(d.dataset.repo!)}:${esc(tag)}">${esc(tag)} · ${gb(size)}</button>`).join("") || '<p class="none">No file Ollama can use here.</p>';
        } catch (e) { into.innerHTML = `<p class="none">${esc(String(e))}</p>`; }
      }));
    } catch (e) { found.innerHTML = `<p class="none">${esc(String(e))}</p>`; }
  };

  box.addEventListener("click", async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if (b.dataset.pull) pull(b.dataset.pull);
    if ("get" in b.dataset) pull(q<HTMLInputElement>("[data-name]").value.trim());
    if ("search" in b.dataset) void search();
    if ("install" in b.dataset) install();
    if ("start" in b.dataset) { start(); setTimeout(read, 2500); }
    if (b.dataset.cancel) {
      const job = pulling.get(b.dataset.cancel);
      pulling.delete(b.dataset.cancel);
      if (job) invoke("proc_kill", { id: job.id });
      draw();
    }
    const gone = b.dataset.remove;
    if (gone && NAME.test(gone) && (await confirmBox(`Delete ${gone}?`, "The model is removed from this computer. Downloading it again takes the same time as before.", "Delete"))) {
      await invoke("proc_capture", { bin: "ollama", args: ["rm", gone] }).catch(() => {});
      void read();
    }
  });
  q("[data-q]").addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") void search(); });
  q("[data-name]").addEventListener("keydown", (e) => { if ((e as KeyboardEvent).key === "Enter") pull(q<HTMLInputElement>("[data-name]").value.trim()); });
  await read();
}
