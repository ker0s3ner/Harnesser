// What sits behind the interface: nothing, a gradient, one of the drawings, a colour, or your own picture,
// GIF or short video clip.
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

const MAX_MB = { "image/gif": 20, video: 45 };

let picture = ""; // the user's own picture, GIF or video clip, as a data URL

export async function loadPicture() {
  picture = await invoke<string>("store_read", { name: "background.txt" }).catch(() => "");
}

const kindOf = (mime: string) => (mime.startsWith("video/") ? "video" : mime === "image/gif" ? "image/gif" : "image");

const toDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

/** A still picture is shrunk so it stays quick to load. A GIF or video keeps its motion, so it's kept as
 * given, up to a size that stays reasonable to hold in memory and hand to the window on every launch. */
export async function setPicture(file: File) {
  const kind = kindOf(file.type);
  if (kind !== "image") {
    const cap = kind === "video" ? MAX_MB.video : MAX_MB["image/gif"];
    if (file.size > cap * 1024 * 1024) throw new Error(`That ${kind === "video" ? "video" : "GIF"} is over ${cap} MB. Pick a shorter or smaller one.`);
    picture = await toDataUrl(file);
  } else {
    const image = await createImageBitmap(file);
    const scale = Math.min(1, 2200 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    picture = canvas.toDataURL("image/jpeg", 0.86);
  }
  await invoke("store_write", { name: "background.txt", text: picture });
}

const pictureIsVideo = () => picture.startsWith("data:video/");
export const hasPicture = () => picture.startsWith("data:image/") || pictureIsVideo();
export const pictureKind = (): "" | "image" | "video" => (!hasPicture() ? "" : pictureIsVideo() ? "video" : "image");

export function cssFor(key: string): string {
  if (key === "color") return `linear-gradient(${state.settings.bgColor}, ${state.settings.bgColor})`;
  if (key === "image") return hasPicture() && !pictureIsVideo() ? `url("${picture}")` : "";
  return BACKGROUNDS.find(([k]) => k === key)?.[2] ?? "";
}

/** The fixed layer a video background plays in, matching the ::before behind everything else. Made once. */
function videoLayer(): HTMLVideoElement {
  let v = document.getElementById("bg-video") as HTMLVideoElement | null;
  if (!v) {
    v = document.createElement("video");
    v.id = "bg-video";
    v.autoplay = true; v.loop = true; v.muted = true; v.playsInline = true;
    document.body.prepend(v);
  }
  return v;
}

export function applyBackground() {
  const s = state.settings, css = cssFor(s.bg), root = document.body.style;
  const asVideo = s.bg === "image" && pictureIsVideo();
  // size and position only mean something for a picture; gradients and colours always fill the window
  const isPicture = asVideo || css.startsWith("url(");
  const whole = isPicture && s.bgFit === "fit";
  document.body.classList.toggle("has-bg", !!css || asVideo);
  document.body.classList.toggle("bg-whole", whole);
  document.body.classList.toggle("glass", s.glass);
  document.body.classList.toggle("animate-bg", (!!css || asVideo) && s.bgAnimate && !whole);
  root.setProperty("--bg-image", css || "none");
  root.setProperty("--bg-dim", String(Number(s.bgDim) / 100));
  root.setProperty("--bg-blur", s.bgBlur + "px");
  root.setProperty("--bg-zoom", String(isPicture ? s.bgZoom / 100 : 1));
  root.setProperty("--bg-pos", isPicture ? `${s.bgX}% ${s.bgY}%` : "50% 50%");
  const existing = document.getElementById("bg-video") as HTMLVideoElement | null;
  if (asVideo) {
    const v = videoLayer();
    if (v.src !== picture) v.src = picture;
    v.hidden = false;
    void v.play().catch(() => {}); // a fresh src needs a nudge even with autoplay set
  } else if (existing) { existing.hidden = true; existing.pause(); }
}
