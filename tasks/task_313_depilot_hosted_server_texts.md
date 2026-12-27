# task_313 — Depilot: the hosted MCP calls itself depilot and says Depilot in its texts

heal: no — made in the interactive session (rebrand, step 3b part 1, 2026-12-27)

Server-side only. Neither the Anthropic nor the OpenAI listing needs a resubmission for server changes at the same URL and auth (stack-advisor 2026-12-27, citing claude.com "Manage your listing after publishing" and OpenAI "Submit plugins").

- `serverInfo.name` changes from `envelop-lp-insight` to `depilot` on both /mcp and /mcp/directory. Tool **names** stay: they are listing details, and users' permission rules are written against them.
- Instructions, tool descriptions, x402 resource descriptions, Watcher and relayer messages and monitor titles now say Depilot and the Depilot relayer, cloud executor, Watcher, Think Tank and index. App links go to `https://app.depilot.work`, and docs to `https://depilot.work/agents`.
- **Unchanged:**
  - the skill resource scheme `envelop-lp-insight://skill/`;
  - mentions of the local `envelop-mcp-lp` server, which is renamed with npm in a later step;
  - "Other Envelop wNFTs", which refers to the Envelop protocol's own NFTs and is accurate;
  - EIP-712 domains.
- insight 0.10.4; the Registry entry `work.depilot/mcp` follows.
