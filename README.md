# Shelf Terminal

> 中文版：[README-zhtw.md](./README-zhtw.md)

Cross-platform, project-based terminal manager built with Electron — a tmux replacement that grew into an agent workbench.

![Shelf Terminal workspace overview](docs/images/hero-workspace.png)

## What Shelf Is

Shelf is a project-based terminal manager built around one mental model: every project binds to a directory and an environment (Local, SSH, Docker, or WSL), and owns its terminals, CLI agent sessions, notes, and reviews in one place.

Terminal session management remains the core foundation — keeping 10+ terminals organized across multiple projects without manual window housekeeping. Built on that same project model, Shelf also provides a dedicated agent workbench (Claude Code, Copilot CLI, Codex, Antigravity), worktree delegation, read-only consultation, and lightweight utilities so everyday CLI workflows stay under one roof.

## Why Shelf Exists

Shelf started from years of heavy tmux usage across macOS, Windows (WSL), SSH hosts, and Docker containers. While tmux plugins can cover most session-saving needs, maintaining consistent keybindings, plugins, and muscle memory across machines and OS boundaries gradually drifted. As workflows shifted toward CLI-first development with multiple parallel projects and AI coding agents, terminal ergonomics became the primary bottleneck.

CLI agents also introduced a second friction point: they are capable inside a terminal, but multi-line prompt drafting, editing earlier paragraphs, and reviewing long outputs behave differently from an editor. As agent usage grew heavier, Shelf expanded from a terminal organizer into an agent workbench, adding built-in Notes and DevTools to avoid switching to separate utility apps — while keeping a strict boundary: **Shelf is not an IDE**.

## Design Principle: Persists State, Not Processes

Shelf intentionally separates **workspace state** from **live OS processes**:

- **What Shelf persists**: project definitions, environments, default tab templates, quick commands, Agent conversation history (SQLite), undismissed read-only consultations and transcripts, Notes, App-level Skills / MCP configs, and recent Search Everywhere projects.
- **What Shelf does not persist**: running foreground shell processes across app quits or dropped connections.

Read-only consultation illustrates this model directly: after a consultant finishes a turn and sits idle for five minutes, Shelf releases its live CLI process and marks the consultation **Sleeping**, while preserving the full transcript locally across tab closes, disconnects, and app restarts. Asking the original agent to follow up wakes the consultant and resumes the conversation on demand.

## Who It's For

Shelf targets a **workflow profile** rather than a specific engineering role:

**Good fit**:
- **Multiple projects in parallel** — switching frequently across repositories, Git worktrees, and environments throughout the day
- **CLI-first** — terminal and CLI agents are the primary surface, with an IDE or editor used as a companion viewer
- **Agent-heavy workflows** — running Claude Code, Copilot CLI, Codex, or Antigravity continuously across projects
- **Cross-environment daily work** — macOS and Windows (WSL) desktops with Local, SSH, Docker, and WSL treated as first-class targets

**Not a fit**:
- **IDE replacement seekers** — if you want a file tree, LSP, debugger, refactoring tools, and graphical Git client in one window, use VS Code or JetBrains. Shelf is for the terminal and agent layer alongside your editor.
- **Server-side detachable session requirements** — if you need long-running remote processes to survive network drops or client restarts natively at the multiplexer layer, stay with `tmux` (or run `tmux` inside Shelf's terminal tabs).

## Typical Workflow

A common setup keeps 10+ projects registered in the sidebar with only active ones connected. Work moves in a rapid switching rhythm — while an agent works in one project or worktree, jump to another via Search Everywhere (`Cmd/Ctrl+Shift+F`) or shortcuts, then return when the task settles.

| Surface | Role |
|---------|------|
| Terminal | Core shell surface across Local, SSH, Docker, and WSL |
| Agent View | Dedicated multi-line composer, streaming history, tool approvals, and session controls |
| Notes | Markdown notes and images shared by a root project and its worktrees. Track decisions, progress and handoffs. |
| DevTools | Built-in Base64 / JSON / URL / UUID / Timestamp / Hash utilities |

## Where Shelf Shines

1. **Fast workspace switching** — Jump across projects, Git worktrees, and live tabs (including detached project windows) with Search Everywhere (`Cmd/Ctrl+Shift+F`), sidebar selection, or keyboard shortcuts, without manual multiplexer housekeeping.

   ![Search Everywhere across projects and live tabs](docs/images/search-everywhere.png)

2. **Editor-grade prompt drafting for CLI agents** — Draft multi-line prompts, revise earlier paragraphs, attach files/images, use `@` file path completion and `!` shell commands, and queue follow-ups cleanly.

   ![Agent View multi-line composer and file completion](docs/images/agent-workbench.png)

3. **Consistent execution in the project's environment** — Terminals and agents run where the project lives: local machine, SSH host, Docker container, or WSL distribution — operating directly against that environment's files and tools.

## Security Boundary

Shelf is designed with a minimal, auditable security boundary suitable for review in managed environments:

- Workspaces communicate exclusively through the environment's existing local pipes, SSH, Docker, or WSL channels, inheriting existing identity, network isolation, and permission controls.
- Shelf opens no externally reachable network listener and uses no external remote relay or tunnel service for workspace control.
- **Native provider authentication only**: Shelf delegates sign-in exclusively to each provider's official CLI/SDK authentication flow and never extracts, stores, or proxies OAuth tokens or API keys. Copilot and Codex run under per-app isolated config directories separate from standalone CLI credentials; Claude Code and Antigravity use their official CLI/SDK authentication directly (Antigravity stores its Shelf-managed config and session data in an isolated per-app directory).
- New capabilities undergo data-flow, authorization, and connectivity review before shipping.

Note: current release builds are **not code-signed** (see [macOS — Unsigned App](#macos--unsigned-app)) and do not claim formal third-party compliance certification.

## Features

- **Project-based** — each project binds to a folder, with multiple terminal tabs
- **Lazy connect** — projects load without auto-connecting; click or press Enter to open terminal
- **Terminal tabs** — per-project tabs backed by real pty processes (node-pty + xterm.js)
- **Agent tabs** — run Claude Code, Copilot CLI, Codex, or Antigravity in a dedicated tab. The input supports multi-line editing, long prompts, `@` file path completion, and `!` shell commands.
- **Autopilot** — ask an agent to delegate a task to another agent (a worker) in its own Git worktree. Follow worker progress and reports in the Autopilot sidebar.
- **Read-only consultation** — ask another agent to review a design or uncommitted changes in the same project and bring its findings back to your conversation.
- **Search Everywhere** — press `Cmd/Ctrl+Shift+F` (or use the BottomBar / detached window search button, or `Edit → Search Everywhere…` on macOS) for fuzzy and multi-token jumping across projects, Git worktrees, and live tabs across windows, with persistent recent projects
- **Web tabs** — open web pages alongside your terminals (labeled `Local` in remote projects to indicate local network and browser session), and preview local or remote Markdown, HTML, and images in isolated tabs
- **Git review panel** — read-only right sidebar for uncommitted changes, recent commits, and on-demand single-file diffs across local, SSH, Docker, and WSL projects
- **Project windows** — move all of a project’s tabs into a separate window to work across monitors. Terminal sessions and agent conversations carry on when you move the tabs out or bring them back.
- **Split pane** — left/right split within a project
- **SSH / Docker / WSL** — connect to remote hosts via SSH (ControlMaster multiplexing, password auth), Docker containers, or WSL (distro dropdown)
- **Themes** — 8 built-in themes (Catppuccin Mocha/Latte, Dracula, Nord, Tokyo Night, Fern, Saffron, Orchid)
- **Terminal search** — search scrollback buffer
- **Tab management** — double-click to rename, drag to reorder
- **Tab badge** — unread indicator on background tabs with new output
- **Project management** — drag to reorder, right-click context menu (Edit, Connect/Disconnect, Close)
- **Init script** — per-project startup commands (e.g. `conda activate`, `source .venv/bin/activate`)
- **Environment variables** — configure environment variables for each project’s terminals and agents across local, SSH, WSL, and Docker connections.
- **Default tabs** — per-project tab templates with individual commands, auto-opened on connect
- **Custom keybindings** — configure app shortcuts in Settings → Shortcuts
- **File paste / drag-drop** — drop or paste any file into the terminal; Shelf uploads it to `<projectCwd>/.tmp/shelf/` (works for local, SSH, WSL, Docker) and types the path
- **Background notifications** — system notification when long-running commands finish
- **Settings** — font, theme, scrollback, keybindings, log level, persisted to `settings.json`
- **Config backup & copy** — Git-backed backup and cross-machine copy of selected app-level settings, Skills, and MCP server configurations
- **Logging** — date-based log files, configurable level (off/error/info/debug), `LOG_LEVEL` env override
- **Auto-updater** — checks GitHub Releases, user confirms before downloading
- **Skills** — app-level skills the agents can use, edited in-app and projected to local, SSH, Docker, and WSL agents

## Tech Stack

| Layer | Technology |
| --- | --- |
| Desktop app | Electron |
| Terminal | node-pty + @xterm/xterm |
| UI | React + TypeScript |
| Build | Vite + vite-plugin-electron |
| Packaging | electron-builder |
| Testing | Vitest (unit tests), Playwright (Electron E2E) |

## Which tools do I need to install?

Agent View is built into Shelf. Choose a provider and follow its sign-in prompts to start a conversation.

Commands such as `git`, `docker`, and `conda` must be installed in the environment where the project runs, whether you invoke them in a Terminal tab or ask an agent to run them. For example, a Docker project uses the Git executable inside the container.

## Usage

### Init Script

Per-project commands that run automatically when the terminal connects. Set via right-click project → Edit.

Example: `conda activate myenv`

Useful for environment setup that you'd otherwise type every time you open a terminal.

### Default Tabs

Pre-define tabs that auto-open on connect, each with its own command. Set via right-click project → Edit.

Example: a `dev` tab running `npm run dev`, a `test` tab running `npm run test:watch`, and a plain `shell` tab with no command.

### Environment Variables

Right-click a project and choose **Edit** to set variables such as `NODE_ENV=development` for newly started terminals and agents. Project environment variables are stored in plain text in `projects.json`. Shelf does not manage secrets for projects. Use your existing credential manager for tokens, passwords, and API keys.

Shelf prepends project `PATH` entries to the existing path. `SHELF_*` and `ELECTRON_RUN_AS_NODE` are reserved.

### SSH with Shared Connection

Multiple tabs to the same SSH host share a single TCP connection (ControlMaster). Open 5 tabs — authenticate once.

### File Paste & Drag-Drop

Paste or drag any file (image, PDF, archive, log, …) into the terminal. Shelf uploads it to `<projectCwd>/.tmp/shelf/<prefix>-<filename>` and types the shell-quoted path into the terminal input.

- Works for **local, SSH, Docker, and WSL** projects through one unified path. SSH/Docker/WSL streams the buffer over `sh -c "cat > …"` (no scp/docker-cp staging files).
- The destination lives inside the project directory so sandboxed agent CLIs (Claude Code, Gemini, Codex, …) that are restricted to the project can still read the file.
- Multi-file drops are uploaded in parallel and the resulting paths are inserted on a single line, space-separated.
- Files exceeding **Max Upload Size (MB)** in Settings (default 50) are skipped and reported via a popup; the rest still go through.
- A `.tmp/.gitignore` (`*`) is dropped on first upload so the directory stays out of git.
- **Auto-cleanup**: a few seconds after a project's first tab opens, leftover uploads from previous Shelf sessions are deleted in the background. Files created in the current session are never touched (the cutoff is decoded from each file's own timestamp prefix). Use **Edit Project → Clear uploaded files** for a manual purge — the button is disabled with a hint when the remote is not currently connected.

### Read-only consultation

In **Edit Project → Read-only consultation**, select the providers this project can consult. New projects start with none selected. Then ask in Agent View, for example, “Ask Codex to review my uncommitted changes for missing tests.” The consultant reads the current working directory, so it can review changes before you commit them.

Open **View** in the **Consultations** list to read the transcript alongside your conversation. Submitted findings stay in the conversation history under **Consult**. Shelf saves undismissed consultations and their transcripts locally. Once the consultant finishes processing a turn and stays idle for five minutes, Shelf releases the consultant process and shows the consultation as **Sleeping**.

Closing the Agent View, disconnecting the project, or quitting Shelf preserves those records. Reconnect the project and reopen the same Agent View from the New Tab menu (for example, **Reopen Claude**) to read the saved transcript. Ask the original agent to follow up on the consultation to wake the consultant and resume its conversation. **Dismiss consultation** removes the saved consultation and its transcript. Submitted findings remain in **Consult**.

![Read-only consultation side-by-side transcript](docs/images/read-only-consultation.png)

### Shelf Notes

Open **Notes** from the root project or any of its worktrees to pick up where you left off. Closing a worktree keeps its notes and attachments available in the root project.

To bring in an existing Markdown or text file, choose **New → Import local files**. Remote projects also offer **Import remote files**. Shelf keeps the original files in place. Check relative image links after import and attach any images you need in the note.

### Autopilot

While discussing a feature in Agent View, you can delegate an unrelated bug fix to a worker. Record the expected behavior in an Active Work Note and ask the agent to use it for the assignment. The worker updates the note as it implements and tests the fix in its own worktree. Follow progress in the Autopilot sidebar or reopen the same note for follow-up work.

With the required permissions, the assigning agent can merge the verified changes, accept the work and remove the worktree. Acceptance marks the note Done and releases the assignment.

![Autopilot worktree delegation sidebar](docs/images/autopilot-worktree.png)

#### Antigravity Auto approvals

In Antigravity's native Auto mode (including Autopilot workers), Shelf automatically selects the one-time ACP approval (`allow_once`) for active tool requests such as Shelf MCP progress/result reports, external MCP calls, and other prompted operations. Requests without a one-time option or outside Auto mode still prompt in the UI, and Shelf's own confirmation gates (such as Web permissions and Worktree Create/Finish dialogs) remain enforced.

### Background Notification

When a command runs for more than 5 seconds and finishes while Shelf is not focused, a system notification appears. Only triggers after user keyboard input — background output from agent CLIs won't spam notifications.

## Download and install

Download the installer for your platform from [GitHub Releases](https://github.com/PlosinBen/shelf-terminal/releases), install Shelf, and open it. The installer includes the runtime needed to run Shelf.

macOS downloads require a Mac with Apple Silicon (`arm64`).

## Run from source

Requires **Node.js 22+**. The release workflow uses **Node.js 24.24.0**. Run `nvm use` to select the same version from [.nvmrc](.nvmrc).

```bash
# Install dependencies (includes electron-rebuild for node-pty)
npm install

# Development
npm run dev

# After editing code, run lint and TypeScript checks
npm run check

# Production build
npm run build

# Package for distribution
npm run dist:mac    # macOS (.dmg, .zip)
npm run dist:win    # Windows (.exe, .zip)
npm run dist:linux  # Linux (.AppImage, .deb)
```

## Keyboard Shortcuts

`mod` = Cmd (macOS) / Ctrl (Windows/Linux). Common defaults are listed below. See **Settings → Shortcuts** for configurable app shortcuts.

| Action | Default |
|--------|---------|
| Search Everywhere | `Cmd/Ctrl+Shift+F` |
| Toggle project list | `mod+Shift+B` |
| New project | `mod+O` |
| Remove project (with confirmation) | `mod+W` |
| New tab | `mod+T` |
| Switch tab | `mod+1~9` |
| Previous/Next tab | `mod+Shift+[/]` |
| Switch project | `mod+Up/Down` |
| Toggle connected-project filter | `mod+\` |
| Toggle split pane | `mod+Shift+\` |
| Search | `mod+F` |
| Settings | `mod+,` |

In an Agent composer, **Send** submits text or attachments while idle and **Stop** interrupts the active execution with one click. The composer also has these shortcuts.

| Action | Key |
|--------|-----|
| Confirm the highlighted option when the `@` or `/` menu is open; otherwise submit or queue the draft | `Enter` |
| Insert a newline | `Shift+Enter` |
| Stop in the focused Agent pane and keep the draft | `Esc` twice within 1.5 seconds |

When Escape dismisses a menu, preview, or dialog, start a fresh pair of presses to stop the Agent afterward.

## Project Structure

```
src/
  main/           # Electron main process, pty management, IPC handlers
  renderer/       # React UI, xterm.js, store, themes, event bus
  shared/         # Type definitions, IPC channels, defaults
e2e/              # Playwright E2E tests
```

## Testing

```bash
npm run check      # Lint and TypeScript checks
npm run test:unit  # Unit tests
npm run test:e2e   # Build and run the standard Electron E2E suite
```

With Docker running, use `npm run test:docker` or `npm run test:ssh` for the corresponding connector integration suite.

## macOS — Unsigned App

The app is not code-signed. On first launch macOS will block it. To open:

1. Right-click `Shelf.app` → Open (or System Settings → Privacy & Security → Open Anyway)
2. Or run: `xattr -cr /Applications/Shelf.app`

## Settings

Shelf stores application settings in `settings.json` and the project list in `projects.json`. Both files are in the same directory.

| Platform | Default directory |
|---|---|
| macOS | `~/Library/Application Support/shelf-terminal/` |
| Windows | `%APPDATA%\shelf-terminal\` |
| Linux | `$XDG_CONFIG_HOME/shelf-terminal/`, or `~/.config/shelf-terminal/` if unset |

## Maintenance & Contributions

Shelf is an independently maintained open-source project built around real daily CLI and agent workflows, with no formal SLA. Bug reports, focused pull requests, and workflow discussions are welcome; for teams or individuals with specialized environment needs, forking and customizing Shelf is a first-class path.

## License

MIT
