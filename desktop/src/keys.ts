// On a Mac this webview can type the key codes of arrows, Home, End and Page Up/Down
// (U+F700–F7FF) as text: empty boxes. Refuse the characters; the arrows still move the cursor.
const CODES = /[\uF700-\uF7FF]/;

export function fnKeys() {
  addEventListener("beforeinput", (e) => { if (CODES.test(e.data ?? "")) e.preventDefault(); }, true);
  addEventListener("keydown", (e) => {
    const field = e.target as HTMLElement;
    // the terminal reads these keys itself
    if ((e.key !== "Home" && e.key !== "End") || field.closest?.(".xterm") || !field.matches?.("textarea, input, [contenteditable]")) return;
    e.preventDefault();
    getSelection()?.modify(e.shiftKey ? "extend" : "move", e.key === "Home" ? "backward" : "forward", "lineboundary");
  }, true);
}
