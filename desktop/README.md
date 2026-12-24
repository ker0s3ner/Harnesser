# Harnesser

A Tauri app that runs the AI tools already installed on your machine, using their own sign-ins (no API keys):
Claude Code, Codex, Gemini CLI, Antigravity, OpenCode, Qwen Code, Ollama and LM Studio.

Chat in the middle; a side panel with tabs for the iOS Simulator (macOS), git changes, browser, files, terminal, side chat
and background tasks; an activity panel; Preferences; custom right-click menus.

## Coding agents

- **Handoff:** when a plan runs out, the message moves to the assistant with the most left, carrying the conversation.
  Local models take over only if you turn that on (Settings → Providers).
- **Local agent** (`src/agent.ts`): files in the chat's folder, shell commands and the in-app browser for Ollama and
  LM Studio. With "Ask first", commands and pages off this computer need your OK.
- **Task queue:** give tasks an assignee and press Run queue. One agent per folder; results land in Review.
- **Memory:** topics in `memory/facts.md`, shared with the terminal version.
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
