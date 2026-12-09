---
type: architecture
title: Link opening
related:
  - contracts/external-url-intent
  - context/external-url-intent
---

# Link opening

Direct user clicks carry the original href and owning surface into a main-owned destination router. Project web links return a validated action to the renderer, which creates a visible Web tab in that project or presents an error. Project file links pass through a bounded reader. Supported, decodable images open directly in an isolated Web tab. Other project files can return inert text for a read-only preview. Unsupported destinations present errors without external fallback.

Local file reads stay on the host. Remote file reads stay in the owning connector's worker process, guarded by connection/generation checks, byte limits, framing and a deadline. A remote read failure never substitutes a host path or establishes a new authenticated connection.

A second click on a supported text preview revalidates the original link and opens a document tab in the source project. Document guests get private in-memory sessions. HTML and Markdown guests have a bounded reader rooted at the selected file's directory and bound to its source environment. Image guests serve an in-memory snapshot of the selected file and a static viewer. Closing either guest retires its protocol access. Regular Web guests and agent browsing use the host network and ordinary browser session. The toolbar marks locally sourced tabs in remote projects.

Skills Preview and PM replies supply app-scoped sources and a separate destination project captured at click time. Skills retain their skill/file identity; PM retains its reply identity. Web actions retain that destination through asynchronous processing and project switches. A missing destination produces a copyable error; it does not trigger project selection or creation. Other app-scoped surfaces do not inherit this destination policy.

Explicit external intent enters the existing FIFO decision gate, preserving source identity and Copy/Open/Cancel effects. Login notifications, terminal browser launchers and protected main-window navigation retain this external destination. Agent-requested Web tabs continue through their own per-call approval before tab creation; the user-click router grants no agent authority.
