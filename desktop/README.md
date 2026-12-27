# Harnesser

A Tauri app that runs the AI tools already installed on your machine, using their own sign-ins (no API keys):
Claude Code, Codex, Gemini CLI, Antigravity, OpenCode, Qwen Code, Ollama and LM Studio.

Chat in the middle; a side panel with tabs for the iOS Simulator (macOS), git changes, browser, files, terminal, side chat
and background tasks; an activity panel; Preferences; custom right-click menus.

## Coding agents

- **Status line:** above the message box: working, waiting for you, stopped (Continue), failed (Retry), out of
  usage or done (Review, Commit) (`src/strip.ts`). The branch and its diff count show in the Activity panel.
- **Any agent:** GitHub Copilot, Cursor, Grok Build, Kiro, goose, Amp, Droid and some 35 more are reached over the
  [Agent Client Protocol](https://agentclientprotocol.com) (`src/acp.ts`, listed in `src/acp-agents.json`). Install the
  agent and sign in with its own command; Harnesser finds it. Settings → Providers also takes any command of your own
  that speaks the protocol. Aider is run directly. What these agents ask before doing is up to each of them, "Plan
  first" is not offered for them, and their models are listed after their first reply.
- **Plan first:** Claude and Codex can be held to reading only, then told to build the plan.
- **Preview, Code, Changes:** one switch on the side panel; Preview finds your running dev server and can show it at
  tablet or phone width (`src/web.ts`).
- **Projects or Activity:** the switch above the sessions (also Settings → General). Activity is one list across
  projects: what needs you first, running sessions tucked under Working, then Settled, as in T3 Code.
- **⌘P:** search every chat and command.
- **Handoff:** when a plan runs out, the message moves to the assistant with the most left, carrying the conversation.
  Local models take over only if you turn that on (Settings → Providers).
- **Local agent** (`src/agent.ts`): files in the chat's folder, shell commands and the in-app browser for Ollama and
  LM Studio. With "Ask first", commands and pages off this computer need your OK.
- **Task queue:** give tasks an assignee and press Run queue. One agent per folder; results land in Review.
- **Memory:** topics in `memory/facts.md`, shared with the terminal version. It updates from every chat, and from what other assistants save on this computer; each has its own switch.
- **Attaching:** `@` adds a model or a file, `/` runs a command, `$` adds a skill. A mentioned model is run by the one
  you're talking to, from its shell, so CLIs need Bypass for that. Logos are credited in `src/logos/CREDITS.md`.

- **Diffs:** in a git folder, each reply ends with the files it changed (`src-tauri/src/changes.rs` notes the folder
  before and after with a temporary index). Edits you or another chat make meanwhile are counted too.
- **Models:** ⌘1–9 picks a row, stars keep favourites. Fast mode is offered for Codex.
- **Queue:** messages sent during a reply wait and go out in order. A message that hit a limit can be sent again when
  it resets (Usage → Limits).
- **Resets:** Codex limits and saved resets are read from `codex app-server`; using one asks first. Claude's resets can
  only be used on claude.ai.
- **Letters:** the envelope (and in winter the snowman) shows `docs/news.json` from the website, so news can go out
  without an app update. Drawings are Twemoji, credited in `public/gift/CREDITS.md`.
- **Long commands:** Claude Code's shell limit is raised to two hours, and the local agent waits up to an hour.
  Anything an assistant leaves in the background stops when its reply ends.

## The chat

A reply is a list of steps and words. Steps (`src/worklog.ts`) open to the full call and its output; once the reply
ends they fold under "Worked for…". `src/blocks.ts` dresses up markdown (highlighting, tables, callouts, Mermaid).

A ```` ```widget ```` block is run in place as a small page. It is served by `src-tauri/src/widget.rs` under its own
rules (scripts yes, network no) in a sandboxed frame, so it can reach neither the app nor the internet.

The work log, turn folding, code and table tools follow [T3 Code](https://github.com/pingdotgg/t3code) (MIT,
© 2026 T3 Tools Inc.), rebuilt here without React.

## Harnesser Web and Android

Settings → Phone & web starts a small server in the app (`src-tauri/src/remote.rs`, port 4280) and shows a QR code.
The page it serves (`remote.html`, `src/remote/`) lists your chats, shows replies, sends and stops messages, switches
model, starts new chats and answers "may I?" with Allow once or Deny. The computer does the work, so it must be awake
with Harnesser open.

- **Off by default.** Choose Tailscale, the local network or this computer only. Traffic is plain HTTP: Tailscale
  encrypts it, a local network does not.
- **Pairing:** every request needs the token in the link (`~/.config/aiterm/remote-token`). Anyone with the link can
  send your assistants messages, and with Bypass permissions on, that means running anything. "Unpair all devices"
  replaces it.
- **Limits:** no `!commands`, no permission changes, no files, terminal or pictures. `src/remote-host.ts` is the whole
  list of what it can do.
- **Android:** `../android` is the same page in an app. The `android` workflow builds the APK; after scanning, tap
  "Open in the Android app", or paste the link into it. It is a debug build, so installing a newer one may mean
  removing the old one first.

## Team

The Team button in the sidebar shares the task board, project folders and memory with teammates on the same
network — not chats, API keys, or anything under Settings → Appearance (`src/team.ts`, `src-tauri/src/team.rs`).

- **No server, no single host.** Every device keeps a full copy. A UDP beacon finds teammates on the LAN; each
  device pulls the others' copy over a small HTTP endpoint (port 4282) and merges it in. If a device goes offline
  the rest keep syncing with each other.
- **Merging:** tasks and folders are last-write-wins per record, timed by each device's clock, with a tombstone
  so a deletion doesn't come back. Memory facts are additive only: a fact removed on one device can still
  resurface from another until that device has synced past it.
- **Joining:** paste the invite code from a device already in the workspace. A new device shows up as a pending
  request until someone already in approves it; that approval then spreads to the rest of the mesh on its own.
- **LAN only for now:** reaching a workspace across the internet (a second office, a remote teammate) isn't built
  yet.

## Files and artifacts

Click a file name in a reply, open it in the Code tab, or run `open <file>` from an agent, and it is shown as what it
is (`src/viewer.ts`):

- **Spreadsheets:** xlsx, xlsm, ods, csv, tsv. Sheet tabs; click a column letter to sort.
- **Documents and slides:** docx, odt, odp, pptx, PDF, markdown, Jupyter notebooks.
- **Also:** pictures, audio, video, fonts, zip listings, iWork previews. Anything else gets a macOS Quick Look
  picture, with buttons to open it in its own app.
- **Claude artifacts:** React components (.jsx, .tsx or a code block in a reply) run with react, recharts,
  lucide-react and Tailwind; HTML, SVG and Mermaid are drawn. They run in the widgets' sandbox, with no network.
- **Claude documents:** a claude.ai document or artifact link becomes a card that opens in the built-in browser,
  where you sign in to claude.ai.

A finished reply ends with cards for the documents it made. Word and slide layouts are approximate: theme art,
charts inside decks and some styling are left out.

## Run and build

Needs Node 20+ and Rust.

    npm install
    npx tauri dev
    npx tauri build --target aarch64-apple-darwin    # Apple Silicon
    npx tauri build --target x86_64-apple-darwin     # Intel Mac

Pushing a `v*` tag makes `.github/workflows/desktop.yml` build all three installers and publish them as a release
(run it by hand to build without publishing). The builds have no developer certificate, so macOS and Windows warn on first launch.

## Releasing an update

Set the version in `package.json`, `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`, run `npm run demo` to refresh
the website's clickable demo (`../docs/demo`, built from the real interface with `demo/`), commit, and push a new tag
(`git tag v0.5.0 && git push origin v0.5.0`). The workflow builds it with that version number and
installed apps offer it. Updates are signed: the public key is in `tauri.conf.json`, the private key in the
repository secret `TAURI_SIGNING_PRIVATE_KEY`. Lose the private key and installed apps can no longer be updated.

## Keys (Cmd on macOS, Ctrl on Windows; rebind in Preferences)

`N` new chat, `B` sidebar, `\` side panel, `J` terminal, `;` side chat, `K` model, `,` Preferences,
`Shift+A` activity, `Shift+D` changes, `Shift+B` browser, `Shift+F` files. In a chat, `!command` runs in your shell.

## Limits

- The Simulator pane only mirrors the screen; tap and type in Simulator.app.
- Ollama and LM Studio have tools only in coding sessions, through the built-in agent; small models make more mistakes.
- Jira (Cloud only) and Linear list issues assigned to you.
- Data lives in `~/.config/aiterm` (or `AITERM_HOME`), shared with the terminal version.

## Art

The logo is the Hamiltonian operator, Ĥ (`app-icon.png`). The pixel buddies beside model names are in `src/buddies.ts`. The installer art is composed by `installer/make.py` from real children's drawings, credited in `installer/CREDITS.md`.
