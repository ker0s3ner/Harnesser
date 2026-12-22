# aiterm desktop

A Tauri app that runs the AI tools already installed on your machine, using their own sign-ins (no API keys):
Claude Code, Codex, Gemini CLI, Antigravity, OpenCode, Qwen Code, Ollama and LM Studio.

Panes side by side: chat, terminal, web browser, iOS Simulator mirror (macOS) and HTML preview.

## Run and build

Needs Node 20+ and Rust.

    npm install
    npx tauri dev
    npx tauri build --target aarch64-apple-darwin    # Apple Silicon
    npx tauri build --target x86_64-apple-darwin     # Intel Mac

Windows installers are built by `.github/workflows/desktop.yml` (run it by hand, or push a `v*` tag).
The builds are not signed, so macOS and Windows will warn on first launch.

## Keys (Cmd on macOS, Ctrl on Windows)

`N` new chat, `\` chat beside, `J` terminal, `B` browser, `K` model, `W` close pane, `,` settings.
In a chat, `!command` runs in your shell.

## Limits

- The Simulator pane only mirrors the screen; tap and type in Simulator.app.
- Ollama and LM Studio are chat only, with no tools.
- Data lives in `~/.config/aiterm` (or `AITERM_HOME`), shared with the terminal version.
