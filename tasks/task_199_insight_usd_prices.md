# task_199 — USD prices and gas in insight; skill gaps

Part of the LP agent scheme accepted by the owner on 2026-10-25 (stage 1 of 199–207, page
https://claude.ai/artifact/Qg19BVxFviJWv1nrXqczgP).

## Symptom
Neither MCP can say what anything is worth. The local `envelop-mcp-lp` returns raw base units; the hosted
`envelop-lp-insight` ranks pools by APR but has no tool for a token's USD price or for what an operation
costs in gas. The autopilot bot (task_193) works around it by calling the Next route
`/api/prices/<chainId>` and pricing gas itself; the strategy engine (task_201–203) needs both numbers
for every economic rule (fees over gas, payback, idle above $X, daily gas budget).

## Evidence
- `insight/server.ts`: 4 tools (`get_position_history`, `list_operators`, `rank_pools`, `suggest_move`),
  no price tool, no `/v2/prices` route.
- `mcp/autopilot.ts:fetchPrices` — `${origin}/api/prices/${chainId}` (the app, not the agent API).
- Skill `references/tools.md`: provenance lists graph/oracle/chain, the code has a fourth value `lens`
  (`insight/sources/types.ts:15`); `rank_pools` row fields `feeAprPct`, `tvlUsd`, `tick`,
  `symbol0/symbol1`, `unranked[]` are not documented.

## What to do
1. `insight/service/prices.ts`: per chain, the gateway token → USD map (`fetchGatewayTokenPricesStrict`),
   the native token priced as the chain's WETH, the chain's gas price (`getGasPrice`), and the USD cost of
   the typical operator ops (recenter 500k, move 700k, allocate 400k, reinvest 300k, claim 200k gas units).
   Cached in memory (prices 5 min, gas 30 s); a failed refresh serves the last good copy with `stale: true`.
2. MCP tool `get_prices` (`chainId`, `tokens?`) and REST `GET /v2/prices/<chainId>[?tokens=a,b]` — the
   same function, as for the other tools.
3. Skill: document `insight/get_prices`, provenance `lens`, the `rank_pools` fields. Versions: insight
   0.5.0 (`package.json`, `server.json`, `VERSION`), skill 4.5.0.

## Done when
- Unit tests for the price service (cache, stale fallback, native = WETH, op gas in USD, unknown chain).
- `curl https://unisafe.envelop.is/v2/prices/42161` answers in prod after deploy.
