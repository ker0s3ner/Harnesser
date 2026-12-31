// Pasted pictures live in their own files: the chats are rewritten on every change, a picture never changes.
import { invoke } from "./api";
import { esc } from "./md";
import type { Msg } from "./state";

const KEPT = "kept:";
const seen = new Map<string, string>(); // file name → data URL, for this run

/** Moves a message's pictures out of it. A picture leaves only once its file is written. */
export async function shelveImages(m: Msg): Promise<boolean> {
  if (!m.images?.some((u) => u.startsWith("data:"))) return false;
  let moved = false;
  m.images = await Promise.all(m.images.map(async (u) => {
    if (!u.startsWith("data:")) return u;
    const name = await invoke<string>("blob_put", { text: u }).catch(() => "");
    if (!name) return u;
    seen.set(name, u);
    moved = true;
    return KEPT + name;
  }));
  return moved;
}

export function picture(u: string): string {
  if (!u.startsWith(KEPT)) return `<img src="${esc(u)}">`;
  const name = u.slice(KEPT.length), data = seen.get(name);
  return data ? `<img src="${esc(data)}">` : `<img data-kept="${esc(name)}">`;
}

/** Reads in the pictures that were not at hand when the message was drawn. */
export function fillPictures(el: HTMLElement) {
  for (const img of el.querySelectorAll<HTMLImageElement>("img[data-kept]")) {
    const name = img.dataset.kept!;
    void invoke<string>("blob_get", { name }).then((data) => { seen.set(name, data); img.src = data; }, () => { img.alt = "Picture not found"; });
  }
}
