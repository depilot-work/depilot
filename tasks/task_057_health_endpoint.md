# task_057 — Nothing can tell "the site answers" from "the site works"

## Why

Filed as `2026-08-10-no-health-endpoint` on the quality board
(`qa-workspace/quality/findings/`).

The only way to learn that unisafe is alive is to open it and look. The landing page returns 200
even when the RPC upstream is down, `THEGRAPH_API_KEY` never reached the container and pool
discovery is empty — the page renders, the data does not. That is exactly the state task_056 lived
in for months, and what found it was a user, not us.

```
$ curl -sS -o /dev/null -w "%{http_code}\n" https://unisafe.envelop.is/api/health
404
$ curl -sS -o /dev/null -w "%{http_code}\n" https://unisafe.envelop.is/
200
```

Host monitoring (`ai-devops/docs/monitoring-and-alerts.md`) flags a container that is not `running`
or is `health=unhealthy`; the healthchecks live on nginx shims. None of that says the product is
serving true data.

Without this endpoint the external synthetic checker (`qa-workspace/ops/monitoring/`) can only
assert "a page came back", and domain A of the quality contour has nothing to measure.

## What to build

`src/app/api/health/route.ts` — a thin handler over `src/lib/server/health.ts` (logic in `lib/` so
it is covered by the vitest project that CI actually gates on).

Response:

```json
{
  "status": "ok" | "degraded" | "fail",
  "version": "<commit sha or 'dev'>",
  "ms": 123,
  "checks": [
    { "name": "rpc:130", "ok": true, "ms": 41, "critical": true, "detail": "block 0x1a2b3c" },
    { "name": "subgraph", "ok": false, "ms": 12, "critical": true, "detail": "THEGRAPH_API_KEY not set" }
  ]
}
```

Checks:

| name | what it does | critical |
|---|---|---|
| `rpc:<chainId>` | one batched JSON-RPC POST to the upstream: `eth_blockNumber` + `eth_getCode` at the chain's UniLens address. Proves the RPC answers **and** the deployment we ship addresses is really there. | production chains yes, testnet (1301) no |
| `subgraph` | `THEGRAPH_API_KEY` present, and one `{ _meta { block { number } } }` against a configured subgraph | yes |

Aggregation: no critical check passed → `fail` (HTTP 503); some critical check failed → `degraded`
(HTTP 200); everything passed → `ok` (HTTP 200). The synthetic checker gates on the status code, so
`fail` must be the only 503.

Constraints:

* `cache-control: no-store` outbound, `unstable_cache` ~30 s inbound — a 5-minute synthetic check
  must not turn into a per-request RPC storm. Follow `src/app/api/pools/[chainId]/route.ts`; the
  `"use cache"` migration is a separate task (audit 3.8), do not start it here.
* every probe carries its own `AbortSignal.timeout` — the endpoint must answer even when an upstream
  hangs. Total budget under ~8 s.
* never leak the upstream URL or the Graph key into `detail`.
* no new dependency.

`version` comes from `APP_COMMIT`, written into the runtime `.env` by the deploy job
(`APP_COMMIT=${CI_COMMIT_SHORT_SHA}`), and falls back to `"dev"`. A mismatch between this and the
last green pipeline is how we see a deploy that did not land.

## How to verify

```bash
npm run lint && npm run typecheck && npm run coverage && npm run build
curl -s localhost:3000/api/health | jq        # all checks[].ok === true
```

Then break it on purpose: drop `THEGRAPH_API_KEY` from `.env` → `status: "degraded"`, HTTP 200,
`subgraph` check false. Point a chain's RPC URL at a dead host → that `rpc:<id>` check false, and
with every production chain dead → `status: "fail"`, HTTP 503.

After deploy: `curl -s https://unisafe.envelop.is/api/health | jq` and confirm `version` matches the
deployed commit.
