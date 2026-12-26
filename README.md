# Harnesser

One workspace for the AI coding tools on your machine: Claude Code, Codex, Gemini CLI, Antigravity, OpenCode,
Qwen Code, Ollama and LM Studio, plus Aider and any agent that speaks the Agent Client Protocol (GitHub Copilot, Cursor,
Grok Build, Kiro, goose and more), each with its own sign-in. No API keys to paste.

**[Try it in your browser](https://ker0s3ner.github.io/Harnesser/#try)** · **[Download](https://ker0s3ner.github.io/Harnesser/#get)**

![Harnesser with a task list and a queued message](docs/img/shot.jpg)

## What it does

- **One place for every assistant.** Chats are filed by project and run in its folder. Switch models mid-conversation.
- **From your phone.** Harnesser Web and the Android app read your chats, send messages and approve requests.
- **Shows its work.** Each reply is one message, with the files it changed and their diffs underneath.
- **Keeps going.** Queue messages while a reply runs. When a plan runs out, the work moves to another assistant or a
  local model, or waits for the reset.
- **Usage in view.** Cost and tokens from your own logs, what is left of each plan, and saved Codex resets.
- **Agents that take tasks.** A task board whose work assistants pick up, with results filed for review.
- **Local coding agent.** Ollama and LM Studio models can edit files, run commands and use the in-app browser.
- **Shared memory.** One short list of facts about you that every assistant gets.
- **Beside the chat.** Terminal, browser, files, git changes, pull requests and issues (GitHub, GitLab, Jira, Linear),
  and the iOS Simulator on a Mac.

## In this repository

- [`desktop/`](desktop/README.md): the desktop app (Tauri; macOS and Windows)
- [`android/`](android): the Android app (see Harnesser Web and Android in the desktop README)
- [`aiterm/`](aiterm/README.md): the terminal version (Python; launch with `./harnesser`, macOS and Linux)
- `docs/`: the [website](https://ker0s3ner.github.io/Harnesser/)

Harnesser is not affiliated with the makers of the tools it runs.
