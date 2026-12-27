# task_311 — Depilot: MCP Registry entry work.depilot/mcp, discovery docs and public URLs on depilot.work

heal: no — made in the interactive session (rebrand, 2026-12-27)

## Goal

The machine-facing surfaces that are not part of a catalog review move to the new name and host:

- **MCP Registry.** New name `work.depilot/mcp` (title "Depilot", remote `https://depilot.work/mcp`, repository `github.com/depilot-work/depilot`, subfolder `insight`), insight 0.10.3.
  - The namespace is proven by HTTP on depilot.work. `public/.well-known/mcp-registry-auth` is the same key and is already served there, so `MCP_REGISTRY_KEY` stays as it is.
  - The registry cannot rename an entry, so `is.envelop.unisafe/insight` stays at 0.10.2 as the old name.
- **`/.well-known/mcp.json` and `/.well-known/mcp/server.json`** are generated from server.json, so they follow.
- **x402.**
  - The discovery docs (`/openapi.json`, `/.well-known/x402[.json]`) and the 402 resource URLs use `https://depilot.work`: insight `publicBase` and the relayer `PUBLIC_BASE` default to it.
  - Payments to old-host URLs keep working, because both hosts route `/v2` to insight.
- **security.txt.** Contact is `security@depilot.work`, with canonicals for both hosts. **OpenAPI contact** is `tech@depilot.work`. tech@niftsy.io is going away before the niftsy.io domain expires in March 2027.
- **llms*.txt** name the new Registry entry and mention the old one.

## Not in this task (3b, together with the catalog re-review)

- Renaming the skill (`envelop-mcp-lp`) and the plugin (`unisafe@envelop`).
- `/mcp/directory`, including its tool texts and the server name `envelop-lp-insight`.
- `@depilot/operator` on npm.
- Tool descriptions in insight.
