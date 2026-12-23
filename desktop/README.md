# Harnesser

A Tauri app that runs the AI tools already installed on your machine, using their own sign-ins (no API keys):
Claude Code, Codex, Gemini CLI, Antigravity, OpenCode, Qwen Code, Ollama and LM Studio.

Chat in the middle; a side panel with tabs for the iOS Simulator (macOS), git changes, browser, files, terminal, side chat
and background tasks; an activity panel; Preferences; custom right-click menus.

## Run and build

Needs Node 20+ and Rust.

    npm install
    npx tauri dev
    npx tauri build --target aarch64-apple-darwin    # Apple Silicon
    npx tauri build --target x86_64-apple-darwin     # Intel Mac

Pushing a `v*` tag makes `.github/workflows/desktop.yml` build all three installers and publish them as a release
(run it by hand to build without publishing). The builds have no developer certificate, so macOS and Windows warn on first launch.

## Releasing an update

Push a new tag (`git tag v0.2.0 && git push origin v0.2.0`). The workflow builds it with that version number and
installed apps offer it. Updates are signed: the public key is in `tauri.conf.json`, the private key in the
repository secret `TAURI_SIGNING_PRIVATE_KEY`. Lose the private key and installed apps can no longer be updated.

## Keys (Cmd on macOS, Ctrl on Windows; rebind in Preferences)

`N` new chat, `B` sidebar, `\` side panel, `J` terminal, `;` side chat, `K` model, `,` Preferences,
`Shift+A` activity, `Shift+D` changes, `Shift+B` browser, `Shift+F` files. In a chat, `!command` runs in your shell.

## Limits

- The Simulator pane only mirrors the screen; tap and type in Simulator.app.
- Ollama and LM Studio are chat only, with no tools.
- Data lives in `~/.config/aiterm` (or `AITERM_HOME`), shared with the terminal version.

## Art

The logo is the Hamiltonian operator, Ĥ (`app-icon.png`). The pixel buddies beside model names are in `src/buddies.ts`. The installer art is composed by `installer/make.py` from real children's drawings, credited in `installer/CREDITS.md`.
