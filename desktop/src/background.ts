// What sits behind the interface: nothing, a gradient, one of the drawings, a colour or your own picture.
import { invoke } from "./api";
import { asset } from "./asset";
import { state } from "./state";

export const BACKGROUNDS: [key: string, label: string, css: string][] = [
  ["none", "None", ""],
  ["dusk", "Dusk", "linear-gradient(135deg, #2b1c4a, #b5546b 60%, #f0a35e)"],
  ["ocean", "Ocean", "linear-gradient(160deg, #071a33, #0f5a78 55%, #58c2b4)"],
  ["forest", "Forest", "linear-gradient(150deg, #0c1f17, #2e6a4a 60%, #b9c77a)"],
  ["ember", "Ember", "radial-gradient(circle at 75% 85%, #e0683f, #5a1d28 45%, #120c14 80%)"],
  ["aurora", "Aurora", "radial-gradient(circle at 20% 20%, #2fbf9f, transparent 45%), radial-gradient(circle at 80% 30%, #7b5cff, transparent 50%), radial-gradient(circle at 50% 90%, #e0589a, #0d1020 60%)"],
  ["mountains", "Mountains", `url("${asset("bg/mountains.jpg")}")`],
  ["valley", "Valley", `url("${asset("bg/valley.jpg")}")`],
  ["desert", "Desert", `url("${asset("bg/horse.jpg")}")`],
  ["church", "Church", `url("${asset("bg/church.jpg")}")`],
];

let picture = ""; // the user's own image, as a data URL

export async function loadPicture() {
  picture = await invoke<string>("store_read", { name: "background.txt" }).catch(() => "");
}

/** Shrinks the chosen file so it stays quick to load, then keeps it next to the settings. */
export async function setPicture(file: File) {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 2200 / Math.max(image.width, image.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  picture = canvas.toDataURL("image/jpeg", 0.86);
  await invoke("store_write", { name: "background.txt", text: picture });
}

export const hasPicture = () => picture.startsWith("data:image/");

export function cssFor(key: string): string {
  if (key === "color") return `linear-gradient(${state.settings.bgColor}, ${state.settings.bgColor})`;
  if (key === "image") return hasPicture() ? `url("${picture}")` : "";
  return BACKGROUNDS.find(([k]) => k === key)?.[2] ?? "";
}

export function applyBackground() {
  const s = state.settings, css = cssFor(s.bg), root = document.body.style;
  document.body.classList.toggle("has-bg", !!css);
  document.body.classList.toggle("glass", s.glass);
  document.body.classList.toggle("animate-bg", !!css && s.bgAnimate);
  root.setProperty("--bg-image", css || "none");
  root.setProperty("--bg-dim", String(Number(s.bgDim) / 100));
  root.setProperty("--bg-blur", s.bgBlur + "px");
}
