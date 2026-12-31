// What changed, shown once on the first launch of each new version (and from Settings → About).
import { version } from "../package.json";
import { I } from "./icons";
import { esc } from "./md";
import { dialog } from "./menu";
import { save, state } from "./state";

type Release = { version: string; groups: [title: string, items: string[]][] };
// newest first: add the next version on top when bumping package.json
const RELEASES: Release[] = [
  { version: "1.6.3", groups: [
    ["New", [
      "On a Mac, a command that a chat started is stopped if it and its helpers use more than half your computer’s memory, and the chat says so. The Terminal panel isn’t covered.",
    ]],
    ["Changed", [
      "Claude and Codex get your memory and instructions as background, not pasted above your first message. Codex on Windows gets them as before.",
      "Pasted pictures are kept in their own files, so chats save with far less disk writing.",
    ]],
  ] },
  { version: "1.6.2", groups: [
    ["New", [
      "Edit layout (Settings → Appearance, or right-click the window): drag and resize things right on the screen. Move the background and scroll to zoom it, put the sidebar on either side, set the width and place of the chat, raise the message box, and move or hide the summer sun.",
    ]],
    ["Changed", [
      "The background’s size and position sliders are replaced by Edit layout.",
    ]],
  ] },
  { version: "1.6.1", groups: [
    ["New", [
      "Resize your background in Settings → Appearance: fill the window or show the whole picture, zoom it, and move it left, right, up or down.",
    ]],
    ["Fixed", [
      "The label on your own background's tile no longer spills outside it.",
    ]],
    ["Changed", [
      "Tidier spacing and headings in replies.",
    ]],
  ] },
  { version: "1.6.0", groups: [
    ["New", [
      "Markdown files open as a finished page that you can type straight into: the block with the cursor shows its source.",
      "All text files open ready to edit.",
      "Split Threads (experimental, off until you turn it on in Settings → Experimental): when a chat moves on to another of your projects, it carries on in a new thread filed there.",
    ]],
    ["Faster", [
      "Long chats scroll and stream more smoothly.",
      "File changes are stored outside the chat history, so saving chats is much lighter. A copy of your old history is kept as desktop.json.bak.",
    ]],
    ["Fixed", [
      "Long replies over your own background no longer paint blank or smear while scrolling.",
      "A second table in a reply no longer picks up the one before it.",
    ]],
    ["Changed", [
      "The “Done” line with its Review and Commit buttons under finished replies is gone.",
    ]],
  ] },
  { version: "1.5.0", groups: [
    ["New", [
      "Attach PDF, Word, Excel, PowerPoint, OpenDocument, notebook and zip files. Their text is sent with your message; pictures inside them are not.",
    ]],
    ["Fixed", [
      "“New chat here” on a group such as a section now opens in the folder that holds its projects, not in your home folder.",
      "Assistants are told to check which project a busy port belongs to before saying a server is already running.",
    ]],
  ] },
  { version: "1.4.0", groups: [
    ["New", [
      "Attach files to a message, not just pictures: code, text, CSV, JSON, logs and other text files up to 300 KB. Use the + button, drag them in or paste.",
    ]],
    ["Fixed", [
      "The shell no longer prints “job table full or recursion limit exceeded” when Harnesser is started from its own terminal or restarted.",
    ]],
  ] },
  { version: "1.3.0", groups: [
    ["New", [
      "Maps in chat: ask about a place or a trip and get an OpenStreetMap card with numbered places you can drag and zoom.",
      "Assistants search the web straight away for news, prices, weather and anything else current, instead of asking first or saying they have no live access.",
      "Assistants draw charts, tables, diagrams and small widgets on their own when those explain better than text.",
    ]],
  ] },
  { version: "1.2.2", groups: [
    ["New", [
      "Your own background can now be a GIF or a short video clip, not just a picture.",
    ]],
    ["Fixed", [
      "An embedded browser pane no longer logs a spurious permission error to its own console.",
    ]],
  ] },
  { version: "1.2.1", groups: [
    ["New", [
      "Backgrounds now drift slowly instead of sitting still. Turn it off next to Background in Settings → Appearance.",
    ]],
  ] },
  { version: "1.2.0", groups: [
    ["New", [
      "Team: share the task board, project folders and memory with teammates on the same network. No server — start a workspace from the Team button in the sidebar, or join one with a code. A new device waits for someone already in to approve it.",
    ]],
    ["Fixed", [
      "The status line no longer repeats the elapsed time already shown next to a running reply, or the branch and diff count already shown in Activity.",
    ]],
  ] },
  { version: "1.1.1", groups: [
    ["Fixed", [
      "The animals are back to how they were: they hop onto the message box of a new chat, walk across and hop off.",
    ]],
  ] },
  { version: "1.1.0", groups: [
    ["New", [
      "Some 40 more agents over the Agent Client Protocol, including GitHub Copilot, Cursor, Grok Build, Kiro, goose, Amp and Droid, plus Aider and any agent of your own.",
      "Harnesser Web: read your chats, send messages and allow or deny requests from a phone or browser. Turn it on in Settings → Phone & web.",
      "An Android app for Harnesser Web.",
      "Organize sessions by project or by activity: what needs you first, running ones under Working.",
      "A status line above the message box says whether the assistant is working, waiting for you, stopped or done.",
      "Switch and create branches, commit, push, open pull requests and start a chat in its own worktree.",
      "Plan first: Claude and Codex read and propose before they change anything.",
      "Spreadsheets, documents, slides, PDFs, notebooks, media and Claude artifacts open in the app.",
      "⌘P searches every chat and command.",
      "Preview finds your running dev server and shows it at phone or tablet width.",
    ]],
  ] },
  { version: "1.0.0", groups: [
    ["New", [
      "Claude asks in the chat before it runs something: allow it once, for that chat, or always in that folder.",
      "Files is now Code: an editor for the chat's folder, with a file tree, search, tabs and saving.",
      "Several browser tabs. Links that open a new window get a tab of their own.",
      "Changes has been redrawn, with the branch, totals and a button to open each file in the editor.",
      "Bring your chats with you: ChatGPT, Claude and Gemini exports, and Claude Code and Codex history, from Settings → Data.",
      "Websites stay in Harnesser: agents, terminals and dev servers open pages in the built-in browser.",
      "A cleaner page for downloading local models.",
      "Sources show each page's own title.",
      "Arrow keys no longer type empty boxes at the end of the text.",
      "The terminal version is now Harnesser too, with the Ĥ, a message queue, /import, /pull and a list of changed files.",
      "Each step of a reply has its own row: open one to see the command and its output, or the lines it changed. Thinking shows too, where the model shares it.",
      "A finished reply folds its working-out under “Worked for…”, leaving the answer.",
      "Replies can draw widgets (small interactive pages) and Mermaid diagrams right in the chat.",
      "Code is highlighted, with wrap, copy and “run in terminal”. Tables copy as Markdown or CSV.",
      "⌘F finds text in a chat, marks down the left jump between your messages, and pictures open large.",
      "With Claude, a ring by the model name shows how full its context is.",
    ]],
    ["Fixed", [
      "HTML previews can run their scripts in the installed app.",
    ]],
  ] },
  { version: "0.4.4", groups: [
    ["New", [
      "This screen: after each update, it says what changed.",
      "Usage → Limits shows Claude, Codex and Antigravity together, with what is coming back when. Click the little bars by the model name to get there.",
      "Claude's and Antigravity's limits are read when you open the screen, not only after a reply.",
    ]],
    ["Fixed", [
      "What you have typed stays with its chat when you switch away, attached pictures included.",
      "“Show more” on a list of changed files stays at the bottom, and can fold the list again.",
      "Binary files say so instead of “+0 −0”.",
    ]],
  ] },
  { version: "0.4.3", groups: [
    ["New", [
      "Snow settles along the window and the message box, and the snowball falls properly.",
      "The fox and friends are back on the message box, the bots are in the model menu, and there is a new loading screen.",
    ]],
    ["Fixed", [
      "The stop button and Esc end a reply.",
      "A chat opens at the last message you sent.",
      "The model menu opens at once.",
    ]],
  ] },
];

export function showWhatsNew(releases = RELEASES.slice(0, 1)) {
  const d = dialog(`<header><h2>What's new in Harnesser ${esc(releases[0].version)}</h2><button class="icon" data-close title="Close">${I.close}</button></header>
    <div class="letters">${releases.map((r, i) => (i ? `<h3>Also new since ${esc(r.version)}</h3>` : "") + r.groups.map(([title, items]) =>
      `<article><h3>${esc(title)}</h3><ul>${items.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></article>`).join("")).join("")}</div>
    <footer><span></span><button class="primary" data-close>Got it</button></footer>`, "sheet-dialog");
  d.el.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", d.close));
}

const newer = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true }) > 0;

/** Once per version. Someone who has only just installed has nothing to compare with, so is told nothing. */
export function greetUpdate(fresh: boolean) {
  const seen = state.settings.seenVersion;
  if (seen === version) return;
  state.settings.seenVersion = version;
  save();
  if (fresh) return;
  // versions before this one didn't note what they had seen: show this release and the last
  const missed = RELEASES.filter((r) => !seen || newer(r.version, seen));
  if (missed.length) showWhatsNew(seen ? missed : missed.slice(0, 2));
}
