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

The main process combines project repository metadata with the latest runtime tab summary from each Shelf window. Window reports contain display summaries and the last visited project and tab. The main process accepts reports from the owning top-level frame and resolves each project against its current presentation owner, including during detach and return. Reload and window destruction drop the old window's report.

Both windows read the same snapshot. A renderer can search the snapshot synchronously. The provider contract also accepts a promise and gives each query an AbortSignal. The coordinator publishes synchronous groups immediately, updates each pending group as it settles, and aborts the previous query when text, scope or snapshot changes. Providers supply their display fields, fuzzy match indices and selection hooks. Adding a provider uses the same scope and result rendering.

Projects retain stable repository IDs and Tabs retain runtime IDs. The main process checks that a selected destination still exists, routes to the current owning renderer and waits for that renderer to confirm the selection before focusing a different window. The destination renderer rechecks its current runtime before activating the project and, for a tab destination, selecting the tab. A disconnected project opens the Connect prompt in the main window. Connection starts when the user activates the prompt.

Recent destinations live in main process memory for the current app session. Project and tab IDs share one bounded most-recently-used list. The providers omit closed tabs and deleted projects by resolving IDs against the current snapshot.
