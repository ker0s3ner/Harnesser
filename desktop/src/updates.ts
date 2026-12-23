// New versions are published as GitHub releases; the app offers them and installs in place.
import { invoke } from "./api";
import { confirmBox } from "./menu";

type Available = { version: string; notes: string };

async function install(found: Available, button: HTMLButtonElement) {
  if (!(await confirmBox(`Update to ${found.version}?`, "Harnesser downloads it and restarts. Anything still running is stopped.", "Update"))) return;
  button.disabled = true;
  button.textContent = "Downloading…";
  try { await invoke("update_install"); }
  catch (e) {
    button.disabled = false;
    button.textContent = "Update failed, try again";
    button.title = String(e);
  }
}

function offer(found: Available) {
  if (document.querySelector("#update")) return;
  const button = document.createElement("button");
  button.id = "update";
  button.className = "primary";
  button.textContent = `Update to ${found.version}`;
  button.addEventListener("click", () => install(found, button));
  document.querySelector("#sidebar footer")!.prepend(button);
}

/** Returns a sentence for the About page. Throws if GitHub can't be reached. */
export async function checkForUpdates(): Promise<string> {
  const found = await invoke<Available | null>("update_check");
  if (!found) return "You have the newest version";
  offer(found);
  return `${found.version} is ready: see the button in the sidebar`;
}

/** Looks now and every few hours, quietly: being offline is not worth a message. */
export function watchForUpdates(wanted: () => boolean) {
  const look = () => { if (wanted()) checkForUpdates().catch(() => {}); };
  look();
  setInterval(look, 4 * 3600_000);
}
