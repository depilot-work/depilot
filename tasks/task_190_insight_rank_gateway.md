# task_190 — insight ranks pools from the Uniswap gateway, The Graph only as a reserve

## Symptom
On 2026-10-22 every hosted ranking came back empty. `rank_pools`, `suggest_move` and REST
`/v2/managers/:chain/:manager/pools` listed every pool of every manager as unranked:

```
curl -s https://unisafe.envelop.is/v2/managers/130/0x7c77e35faed086b948e68cd2ab534991995c3b3b/pools
{ "chainId": 130, "ranked": [], "unranked": [
  { "poolId": "0x3258f413…", "reason": "stats lookup failed: auth error: payment required for subsequent requests for this API key" },
  … (all 8 pools) ] }
```

The same happened on 42161 (`0x3d536d021f75a96f46f2f07a5ef6f59014d6dbde`, 13 pools). `suggest_move` held
every position with "no pool in this manager could be scored".

## Evidence
- The Graph gateway answers `payment required` for the configured API key.
- `insight/service/strategy.ts` (`rankWithConfig`) took pool stats only from `fetchPool`, which queries the
  V4 analytics subgraph. It had no other source, so one failed key unranked everything.
- The Uniswap interface gateway (`ExploreStats`, no key) listed all 8 pools of the 130 manager and all 13
  of the 42161 manager on the same day, with TVL and 24h volume. The app already reads APR from it
  (`fetchGatewayPoolAprs`, `resolvePoolApr`).

## Cause
The ranking was built when the subgraph was the only source with per-day fees. The gateway was used only
for token prices to value the subgraph's TVL (task_155), not for the APR itself.

## Fix
Owner's decisions: the gateway goes first everywhere possible; The Graph is a reserve; no 14-day
averaging, APR is a 24h figure.
- `rankWithConfig`:
  - fetches the gateway pool map once per ranking (`fetchGatewayPoolAprs`), in parallel with the lens
    read, bounded by `RANK_PRICES_TIMEOUT_MS` (`rankingGatewayStats`). A failure is kept as a reason, not
    thrown;
  - a pool the gateway lists with TVL > 0 is ranked on the gateway's TVL and 24h APR (1-day volume ×
    reported fee / TVL — the same figure the app shows). No subgraph request is made for it;
  - only a pool the gateway does not list, or lists with no TVL, goes to `fetchPool`. Without a Graph key
    `fetchPool` answers null before any request;
  - when both fail, the reason names both halves, e.g. `stats lookup failed: gateway: explore gateway
    503; subgraph: auth error: payment required…` or `stats lookup failed: not listed by the Uniswap
    gateway; subgraph: not configured`. On a chain with no gateway the old reason stays;
  - the tick comes from the lens's live `sqrtPriceX96` (`getTickAtSqrtRatio`). Neither source has a
    current tick; the subgraph's is the fallback.
- `RankedPool` gains `aprSource: "gateway" | "subgraph"`. Every other field is unchanged; there was no
  multi-day field in the output to drop.
- `suggestMove`: unchanged logic. It now holds ("the destination pool's live price could not be read")
  instead of centring a range on tick 0 when the destination's tick is unknown. The first caveat says
  the APR is a 24h figure and where it comes from.
- `rank_pools` description in `insight/server.ts` and the row in `references/tools.md` say "last 24
  hours" and document `aprSource`.
- Versions: insight 0.4.2 (package, lockfile, `server.json`, `server.ts`); skill 4.4.2 with
  `public/skills/envelop-mcp-lp-4.4.2.zip.sha256`.

## Tests
`insight/service/strategy.test.ts`:
- the gateway answers for every pool → ranked on its numbers, the subgraph is never called;
- the tick comes from the lens price;
- the gateway lacks one pool → only that pool goes to the subgraph (`aprSource: "subgraph"`);
- a gateway row with zero TVL → reserve;
- the gateway fails → reserve for every pool;
- both fail → unranked with both reasons;
- a non-gateway chain keeps the old reason;
- `suggestMove` suggests on gateway numbers alone, centred on the live tick, and holds when the tick is
  unknown;
- `rankingGatewayStats` times out.

The existing subgraph tests run against a mocked gateway that lists nothing, so they test the reserve.

## Live check (local insight, no Graph key, 2026-10-22)
`.env` had the (paid-out) Graph key; the gateway answered for every pool, so the Graph was never asked.
- `/v2/managers/130/0x7c77…3b3b/pools`: 8 ranked, 0 unranked, all `aprSource: "gateway"`. Top:
  USDC/HYPE 0.05 % 5.51 % ($0.97M TVL), ETH/WBTC 0.05 % 4.86 %, WBTC/USDC 0.3 % 2.74 %, ETH/USDC
  0.05 % 0.90 % ($17.4M). Production at the same time: 0 ranked, 8 unranked ("payment required").
- `/v2/managers/42161/0x3d53…bde/pools`: 13 ranked, 0 unranked. Top: ETH/USDC 0.3 % 24.09 %, ETH/USDC
  0.05 % 12.01 %, WETH/USDC 0.05 % 9.90 %.
- MCP `suggest_move` on the two open positions of the 42161 manager:
  - `0x2e10…4c1b` in ETH/USDC 0.05 % (12.01 %) → move to ETH/USDC 0.3 % (24.09 %), gain 12.08 points,
    ticks −204360…−192360 around the live tick −198355;
  - `0xb92a…29d7` in ETH/USDT 0.05 % (2.83 %) → the same destination (shares ETH), gain 21.26 points.
  The 130 manager has no open position.

## Not here
- A pool outside the gateway's ExploreStats list (it carries roughly the top 60–100 V4 pools of a chain)
  still needs the subgraph. A per-pool gateway query could cover it later.
- The app's own APR surfaces (task_189).

## Verify after deploy
- `curl -s https://unisafe.envelop.is/v2/managers/130/0x7c77e35faed086b948e68cd2ab534991995c3b3b/pools`
  returns ranked pools with `aprSource: "gateway"`.
- `insight/suggest_move` on an open position returns a `move` or a `hold` with a reason other than
  "no pool in this manager could be scored".
