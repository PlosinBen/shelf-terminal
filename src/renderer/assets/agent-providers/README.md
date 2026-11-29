---
type: reference
title: Agent provider icon sources and notices
---

These local monochrome SVGs identify the provider selected for an Agent View.
They are not Shelf branding and do not imply sponsorship or endorsement.
No artwork was generated or redrawn. Geometry is unchanged; CSS uses its alpha
mask at 14 × 14 px in the surrounding text color for light/dark readability.
The MIT notice is prepended to each SVG so it travels with the bundled asset.

| File | Upstream source | Copyright / redistribution license |
|---|---|---|
| `copilot.svg` | [GitHub's Primer Octicons copilot-16.svg](https://github.com/primer/octicons/blob/35b70b19ae02abf88ae6d91af1e523ac44b9d9eb/icons/copilot-16.svg) | GitHub Inc.; [MIT](OCTICONS-LICENSE) |
| `codex.svg` | [Lobe Icons codex.svg](https://github.com/lobehub/lobe-icons/blob/05260484d9f4de68f90cc87a634ae68fa4043efd/packages/static-svg/icons/codex.svg) | LobeHub; [MIT](LOBE-LICENSE) |
| `antigravity.svg` | [Lobe Icons antigravity.svg](https://github.com/lobehub/lobe-icons/blob/05260484d9f4de68f90cc87a634ae68fa4043efd/packages/static-svg/icons/antigravity.svg) | LobeHub; [MIT](LOBE-LICENSE) |

Official sources investigated include [Anthropic's trademark guidelines](https://www.anthropic.com/legal/trademark-guidelines),
[OpenAI's brand guidelines](https://openai.com/brand/), and
[Google Antigravity press assets](https://antigravity.google/press).
Copilot comes directly from GitHub's icon library. Codex and Antigravity use the
version-pinned MIT icon library rather than assuming a downloadable press asset
alone grants redistribution rights. This keeps the provenance and copyright
license explicit without adding a package dependency for three icons.

Claude uses the ordinary text letter **C**, rendered in Shelf's UI font. It is
Shelf's provider identifier, not a Claude logo or a recreation of the sunburst.
No Claude SVG is shipped. This avoids depending on the unresolved conditions
for that artwork; it neither makes a legal determination about Anthropic's
terms nor requires the user to obtain brand permission to use the UI.

MIT covers the supplied icon code, not ownership of the depicted trademarks.
Claude belongs to Anthropic, Codex to OpenAI, GitHub Copilot to GitHub, and
Antigravity to Google. This use identifies the actual integrated provider only;
it does not claim brand-owner approval or a general trademark license.
Do not reuse these assets for Shelf's own logo, promotional partnership claims,
or imply that the upstream icon library speaks for the trademark owners.

The renderer mapping is in `components/AgentProviderIcon.tsx`. Internal/test or
unknown providers use Shelf's generic Agent icon. New product providers need a
reviewed asset and source/license record before being added to that mapping.
