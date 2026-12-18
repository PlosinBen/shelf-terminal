# Agent Knowledge Bundle

To resume development, first read the assigned Work Note in the root project's Shelf Notes. All its worktrees share that list. Use `get_note` with the Note ID, or find it with `list_notes` first. See [Work Notes and Autopilot](../AGENTS.md#work-notes-與-autopilot) for handoff and acceptance.

Use the categories below for lasting project knowledge.

| Category | Index | What it covers |
|---|---|---|
| Map | [map.md](map.md) | Intent → file locator: where each module lives |
| Architecture | [architecture/index.md](architecture/index.md) | Abstract data flow and system boundaries (no filenames) |
| Contracts | [contracts/index.md](contracts/index.md) | Interface specs, message/persistence formats, routing rules, UI styles & tokens |
| Context | [context/index.md](context/index.md) | Decisions + gotchas grouped by topic; cited from code as `<topic>#N` |
| Preserved branches | [SPIKE_ARCHIVE.md](SPIKE_ARCHIVE.md) | Spike／reevaluation backup refs, evidence locations and deletion restrictions |
| Verification | [verification.md](verification.md) | Available checks, prerequisites, evidence and coverage limits |
| Improvements | [improvements.md](improvements.md) | Active improvement proposals, evidence and revisit conditions |
| Product | [PRODUCT.md](PRODUCT.md) | Project positioning and design constraints |
| Release | [RELEASE_FLOW.md](RELEASE_FLOW.md) | Release authorization, preflight, build and publication |
| Upstream watch | [UPSTREAM_WATCH.md](UPSTREAM_WATCH.md) | Upstream issues and integration criteria to revisit before release |

> Citation: code comments reference a decision/gotcha as `<topic>#N` (e.g. `skills#4`) → open `context/<topic>.md`, entry N.
> Product positioning and release flow are standalone project guides outside the OKF bundle.
