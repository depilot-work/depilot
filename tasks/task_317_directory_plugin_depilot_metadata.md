# task_317 — Depilot: the directory plugin shows Depilot, its id and connector URL stay

heal: no — made in the interactive session (rebrand, step 3b, 2026-12-27)

The Anthropic plugin directory can't change a submission's repository or folder, and it locks the slug ("Submit your plugin"). So `unisafe-insight` keeps its `name`, its repo `dao-envelop/unisafe-plugin`, and its connector `https://unisafe.envelop.is/mcp/directory`. Moving any of those would mean a new submission and delisting the old one, and existing installs would stop getting updates.

- `mcp/plugin-directory/.claude-plugin/plugin.json`:
  - `displayName` is "Depilot Insight"; version 1.12.0;
  - the description says Depilot (formerly unisafe);
  - author is iber.dev;
  - homepage, privacy and documentation point at depilot.work;
  - keywords: `depilot` replaces `envelop`/`unisafe`.
- README and skill `unisafe-insight` (1.0.2) texts now say Depilot. Page links go to depilot.work; the connector URL is unchanged.
- New icon (the Depilot app icon, 1024 px) for both plugins.
- CI job `plugin-github` pushes it to `dao-envelop/unisafe-plugin`, and the directory scans the commit. The display-name change is reviewed with the listing edit in the catalog round.
