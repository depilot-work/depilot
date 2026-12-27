# task_316 — Depilot: the Claude Code plugin becomes `depilot`, old installs follow through `renames`

heal: no — made in the interactive session (rebrand, step 3b, 2026-12-27)

The decision is stack-advisor's (2026-12-27), checked against the Claude Code docs ("Host and maintain a marketplace", "Marketplace reference"): keep every identifier users already have, add the new ones next to it, and rename only the plugin, through the marketplace `renames` map.

- **Plugin.** `mcp/plugin/.claude-plugin/plugin.json`: `name` `depilot`, `displayName` "Depilot", 1.12.0. Author iber.dev; homepage, privacy and repository on depilot.work / GitHub; `network.hosts` depilot.work, unisafe.envelop.is, registry.npmjs.org.
- **`.mcp.json`.** Runs `npx -y @depilot/operator` from npmjs; the hosted server is `https://depilot.work/mcp`. The server keys stay `envelop-mcp-lp` and `envelop-lp-insight`, because the skill names them. They change together with the skill.
- **Old catalog.** The repo-root `.claude-plugin/marketplace.json` keeps the name `envelop` (Claude Code identifies a marketplace by name and can't rename one) and gains `"renames": {"unisafe": "depilot"}`.
- **New catalog.** `scripts/gen-agent-dist.mjs` also writes `public/.claude-plugin/marketplace.depilot.json`: the same catalog named `depilot`, without `renames`. `src/lib/hostRouting.ts` serves it at `/.claude-plugin/marketplace.json` on depilot.work and app.depilot.work. The old host keeps `envelop`.
- **Copy.** Site, llms*.txt, skill setup reference and READMEs say `depilot@depilot` and `claude plugin marketplace update depilot`. Skill 4.12.2.
- **Checks.** `claude plugin validate` passes on both catalogs and on the plugin. check:skill passes.
- **Follow-ups.**
  - `dao-envelop/claude-plugins`, the second `envelop` catalog: same `renames`, and the entry `depilot`.
  - Skill rename with an alias, plus the server keys.
  - Directory plugin metadata.
  - Operator 1.12.0 tag, since check:skill keeps plugin and package versions equal.
