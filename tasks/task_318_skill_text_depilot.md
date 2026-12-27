# task_318 — Depilot: the skill's text says Depilot; its id stays envelop-mcp-lp for now

heal: no — made in the interactive session (rebrand, step 3b, 2026-12-27)

- `mcp/plugin/skills/envelop-mcp-lp/**` and `setup-autopilot`: product name, links and service names move to Depilot.
  - App deep links go to `app.depilot.work`; site, docs and the hosted server to `depilot.work`.
  - The description (997 chars, ≤ 1024) opens "Use for Depilot (depilot.work, formerly unisafe)" and still triggers on "unisafe".
  - Skill 4.13.0. Site corpus regenerated.
- `mcp/skill.check.ts` scrapes deep links on the new hosts as well as the old one.
- **Deliberately not in this task:**
  - the skill **id** `envelop-mcp-lp` (to become `depilot` with the old id as an alias);
  - the resource scheme `envelop-mcp-lp://skill/`;
  - the server keys `envelop-mcp-lp` and `envelop-lp-insight` in the plugin.

  `envelop-mcp-lp` appears 219 times in the code. Most of those are paths users already have and must keep: config, keystore, keychain service, autopilot units, the Docker copy of the skill. The id rename needs its own task and a clean-install test.
