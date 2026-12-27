# task_322 — Depilot: the skill id and the plugin's server names

heal: no — made in the interactive session (rebrand, step 3c, 2026-12-27)

## What changes

- Skill `envelop-mcp-lp` → **`depilot`** (5.0.0). Directory `mcp/plugin/skills/depilot/`; every path that named it
  (build scripts, Dockerfile, skill.check, site corpus, gen-agent-dist) follows.
- Plugin `.mcp.json`: `envelop-mcp-lp` → **`depilot-operator`**, `envelop-lp-insight` → **`depilot`**, matching the servers'
  own `serverInfo.name`. Plugin and package 1.13.0, insight 0.10.5.
- Resource schemes: `depilot-operator://skill/` (local), `depilot://skill/` (hosted). The old schemes answer through a
  `ResourceTemplate` with no `list`, so an agent sees each file once.
- Site: `skills/depilot-latest.zip`; `/.well-known/agent-skills/index.json` lists `depilot`. On the old host a rewrite
  (src/lib/hostRouting.ts) serves `index.legacy.json`: `depilot` plus `envelop-mcp-lp` (same files, frontmatter name
  rewritten), so `npx skills update envelop-mcp-lp` from the old host still works. `skills/envelop-mcp-lp-latest.zip`
  stays for claude.ai uploads under the old name.
- Texts: the skill, READMEs, llms*.txt, /agents, JSON-LD (old names as `alternateName`), hosted server texts, CLI messages.

## Kept on purpose

Paths and names on users' machines: the `envelop-mcp-lp` bin, `~/.config/envelop-mcp-lp/…`, `envelop-mcp-lp.json`, keystore
file prefix and `.active` pointer, keychain service, systemd/launchd/schtasks names, state and log dirs. The strategy format
(`envelop-mcp-lp.strategy-source/1`, `requires["envelop-mcp-lp"]`): Think Tank strategies and executor mandates carry it.
The directory plugin (`mcp/plugin-directory`, `unisafe-insight`) — any change there needs re-review.

## Check

- `npm run check:skill`, lint, typecheck, coverage, build green.
- After deploy: `depilot.work/.well-known/agent-skills/index.json` lists one skill `depilot`; the old host lists two;
  both zips answer 200; `resources/read envelop-lp-insight://skill/SKILL.md` on prod answers.
- Clean profile: a plugin 1.12.0 install updates to 1.13.0 and its tools appear under the new server names.
