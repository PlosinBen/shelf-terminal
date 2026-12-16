---
type: architecture
title: Search Everywhere
related:
  - architecture/projects
  - context/keybindings-shell
  - context/renderer-shell
  - contracts/ui-styles
---

# Search Everywhere

The default shortcut is Cmd+Shift+F on macOS and Ctrl+Shift+F on Windows and Linux. Each Shelf renderer handles the configured combo at keydown, including when Terminal or the Agent composer has focus. While a Web guest has focus, the main process matches the same configured combo on the guest's keyboard input and requests the overlay in its owning renderer. The renderer checks its overlay and exit state before opening. The toolbar buttons and macOS Edit menu provide additional entry points.

The main process combines project repository metadata with the latest runtime tab summary from each Shelf window. Window reports contain display summaries and the last visited project and tab. The main process accepts reports from the owning top-level frame and resolves each project against its current presentation owner, including during detach and return. Reload and window destruction drop the old window's report.

Both windows read the same snapshot. A renderer can search the snapshot synchronously. The provider contract also accepts a promise and gives each query an AbortSignal. The coordinator publishes synchronous groups immediately, updates each pending group as it settles, and aborts the previous query when text, scope or snapshot changes. Providers supply their display fields, fuzzy match indices and selection hooks. Adding a provider uses the same scope and result rendering.

Project titles and tab subtitles use the Sidebar's worktree label. A worktree with a branch shows its branch name. A detached worktree shows its checkout directory name followed by `(detached)`. Both providers also match the saved project name.

Live Agent tabs report the provider key and the name of the bound Agent View. Tabs display the runtime tab label as the title and add distinct provider and View names after the project label. The renderer resolves provider labels from the registry. A default numbered View name already identifies its provider. Search can match the provider key, display label and View name through aliases. Terminal search uses the existing tab and project fields. Web search also includes the URL.

Projects and Tabs match every whitespace-separated query token across the displayed title, subtitle and aliases. Each token contributes its best field score to the total, with weights of 1 for title, 0.8 for subtitle and 0.7 for aliases. Token order leaves the score unchanged. The renderer highlights the union of matching Unicode code-point positions in each visible field. Alias hits can affect the score without adding highlights.

For a non-empty query, the invoking renderer's active project and active tab receive a `Current` badge. The active tab follows the project's active tab index, including in split views. A disconnected active project can show `Current`. A detached project can show both `Window` and `Current` when invoked in its own window. Its placeholder in the main window has no current destination. Fuzzy scores determine the order, and keyboard selection moves independently of the badge. Empty or whitespace-only queries use the same destination match to exclude the active project and tab from Recent.

Projects retain stable repository IDs and Tabs retain runtime IDs. The main process checks that a selected destination still exists, routes to the current owning renderer and waits for that renderer to confirm the selection before focusing a different window. The destination renderer rechecks its current runtime before activating the project and, for a tab destination, selecting the tab. A disconnected project opens the Connect prompt in the main window. Connection starts when the user activates the prompt.

Main keeps up to 40 recent projects and 40 recent tabs in visit order. Project recents load from the active user-data profile and resolve against the canonical repository. Canonical removals prune their entries after the project save succeeds. Pending project changes flush on normal shutdown. Tab recents live in memory and providers resolve them against the current snapshot to omit closed tabs.
