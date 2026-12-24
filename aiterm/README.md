# Harnesser in the terminal

Three-pane terminal workspace: chats (left) · conversation (centre) · context (right).
Talks to your installed `claude` and `codex` CLIs using their existing logins (no API keys).

    ./harnesser [dir]       # launch (./term works too)
    uv venv --python 3.14 .venv-term && uv pip install --python .venv-term/bin/python \
        textual rich pillow pylatexenc matplotlib textual-image pyte

Corner logo: the Ĥ; replace it with `~/.config/aiterm/logo.png` or `logo.txt` (ANSI art). State lives in `~/.config/aiterm/state.json`.
`/import` brings chats over, `/pull` downloads a local model, and messages sent while a reply runs are queued.
Inside the app: `/help`.

## Workspace tree
Sidebar = sections › subsections › projects › folders, with chats filed inside.

    /mk section Acme
    /mk sub Acme/Web
    /mk project Acme/Web/Website --dir ~/Dev/site --desc "marketing site"
    /mk folder Acme/Web/Website/Bugs
    /mv Acme/Web/Website/Bugs     # file this chat   (/mv inbox to unfile)
    /new Acme                       # new chat filed there (or select a node, press n)
    /rm Acme/Labs                # removes the item; chats go to Inbox; no files touched
    /tree  /scan                                # show tree · add every ~/Dev/* dir as a project

Stored in `~/.config/aiterm/workspace.json`. A project's directory becomes the cwd of chats filed in it.

## Shared memory (Claude + Codex)
`~/.config/aiterm/memory/` — `facts.md`, `projects/<name>.md`, `chats/<id>.md` (full transcripts, kept after a tab is closed).
Every turn both providers get a briefing: facts, the workspace outline with the current location marked, the current
project's notes and the recent chats. They can read old transcripts and append to facts / project notes themselves.
`/remember <fact>` · `/note <project note>` · `/memory`. Files are plain markdown — edit freely.

## Mouse / menus
- **Right-click** the sidebar: on empty space or a section → new section / subsection / project; on a project → new chat, new folder, **Edit project…**, delete; on a chat → rename / move to Inbox / close.
- **+** at the right of a section or subsection: subsection → *Create project*; section → menu (new subsection / new project).
- **Click a section, subsection or project name** to fold / unfold it. Chats live in projects and folders (or the Inbox), not directly in sections.
- Projects have several **source folders** (Tab completes paths) and **custom instructions** (8,000 chars, under *Advanced*), both given to Claude and Codex.

## Drag & drop and menus
- **Drag** a chat, project, folder or subsection in the sidebar (a label follows the mouse: green = valid, red says why not; `esc` cancels).
  - onto a section/subsection/project → goes **inside** it; onto a sibling of the same kind → placed **before** it (reorder); onto empty space → **top level** (projects only); a chat dropped on a project takes that project's folder as its cwd.
- **Right-click → Move to…** lists every valid destination; **Move up / Move down** reorder; **Reveal in Finder** for projects.
- Right-click the **conversation** (copy last reply / whole chat, new chat, switch provider, shell⇄chat, clear) and the **prompt box** (cut / copy / paste / paste image / select all / clear).

## History & restore
Every create / delete / rename / edit / move of a section, subsection, project or folder is saved in `workspace.json` and mirrored to
`~/.config/aiterm/memory/project-history.md` (Claude and Codex both get the recent entries each turn).
Deleted items keep a full snapshot (including everything inside) and **stay deleted** — auto-discovery from `~/Dev` and `/scan` won't re-add them.
`/history` shows the log; `/restore` lists deleted items; `/restore <number|name>` or right-click ▸ **Recently deleted…** brings one back.
Explicitly creating a project with the same folder again also unblocks it.

## Settings, tracker, input box
- **⚙ Settings** (sidebar footer or `/settings`): theme (Graphite / Black / Midnight / Slate / Forest), pulse + accent colours, sidebar / context widths,
  show/hide logo and context panel, *standing instructions* sent with every chat to both providers, *saved prompts* (`## name` blocks, used via `/p name`
  or the `+` button), default provider / effort, auto-switch, YOLO, memory on/off, and a shortcuts cheat-sheet. Stored in `~/.config/aiterm/settings.json`.
- **▤ Tracker** (footer, `/tracker`, or right-click a project ▸ Tracker…): every project with status (click to cycle active / paused / done / idea) and progress; a
  To do / In progress / Done board per project (buttons, keys `] [ p e d n`, right-click a ticket). `/ticket <title>` (`!` = high), `/tickets`.
  Tickets are markdown checklists in `~/.config/aiterm/memory/tickets/` that Claude and Codex can read and edit; open tickets are part of each briefing.
- **Pulse:** while a chat is working, a pulsing dot (colour from Settings) shows on the chat and on every project / subsection / section that contains it.
- **Input box:** attachments as real image thumbnails on top (click = full preview, ✕ = remove), `+` menu (paste image, attach file, saved prompts, settings),
  clickable model label (switch provider / model / effort), ↑ send / ■ stop. Typing `/` opens a command palette (arrows, Tab, Enter or click).
- Images are sent to Claude and Codex as actual images (previously only a file path, which Claude was not allowed to open).

## Effort slider, limit bars, keybinds, settings (latest)
- `/effort` (or `ctrl+e`) opens a Faster ⇄ Smarter slider: ←/→ pick, Enter saves it as the default, `s` this chat only.
  On `xhigh`/`max` the whole input box glows / cycles colour (switch off in Settings ▸ Appearance).
- Two bars above the input show what is **left** of your 5-hour session and weekly limits for the provider/model in use.
  Codex is read from its local rollout files; Claude only reports limits inside a turn, so it fills in after your first
  message (or `/usage probe`) and is remembered in `limits.json`.
- Sidebar folds are remembered across restarts. New commands: `/copy /export /retry /search /status /usage /theme /lang /keys /sidebar /context /expand /collapse`.
- Settings is two-pane: General (language, defaults, switches), Appearance, Prompts, Keybinds (click, press a combo), Memory, About.
- Codex's "Model metadata … not found" notice is a warning, not a failure, so it no longer triggers a provider switch.

## Shell commands, panes, vim, more models

- `!cmd` runs a shell command from any chat (pipes included). If it asks a question, type the answer in the box.
  `!!cmd` gives the whole terminal to it (use this for passwords and full-screen programs).
- Panes: `F4` or `/split` (another chat), `F5` or `/term` (a real terminal), `F6` switch, `F7` close, up to three.
  A focused terminal receives every key except the four pane shortcuts.
- Vim: `/vim on`. `/vim edit` opens `~/.config/aiterm/init.lua` (`vim.keymap.set` with string targets,
  `vim.g.mapleader`; needs `lua`). `ctrl+w` then `v` / `t` / `h` / `l` / `q` works on panes.
- Models: `ctrl+l` or `/model` searches everything found on this computer, recently used first:
  Claude, Codex, Gemini CLI, Antigravity, OpenCode, Qwen Code, Ollama, LM Studio and llama.cpp (GGUF files).
  Ollama, LM Studio and llama.cpp models are chat only (no tools). Only Claude and Codex hand over to each other
  automatically, so a chat on a local model never falls back to a cloud one.
- Sign-ins happen in the tool itself, once: `!!gemini`, `!!agy`.
