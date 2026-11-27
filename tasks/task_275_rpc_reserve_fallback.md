# task_275 — RPC: switch to a reserve endpoint when the primary key is out of requests

## Symptom

On 2026-11-27 the owner reported that the primary provider keys are hitting their limit. Reserve endpoints are
granted until 2026-12-02. Before this task the code could only partly use them:

- the site's proxy (`/api/rpc/[chainId]`) switched to `<VAR>_FALLBACK` only on HTTP 429 (task_176). A spent
  monthly quota usually looks different: HTTP 402, or HTTP 200 carrying a JSON-RPC limit error
  (`-32005/-32007/-32029`, "capacity limit", "credit limit"). Both went straight to the user;
- lp-insight and lp-monitor (`insight/config.ts makeClients`) had no fallback at all;
- the deploy job passed only `ARBITRUM_RPC_URL_FALLBACK`. Setting a reserve for mainnet or Base in CI
  would have had no effect.

## Done

- `lib/server/rpcUpstream.ts`: `isLimitError` / `isLimitReply` give one meaning of "the key is out of requests"
  shared by the proxy and the health probe. That means 429, 402, or a 200 in which the single reply or
  **every** row of a batch is a limit error. A partly limited batch is a blink the client retries itself.
- Proxy: switches to the reserve on a limit reply and on a connection that fails outright. It does not switch on
  a timeout, because the user already waited the full 15 s. 403 and 5xx still pass through, as task_176 decided.
  The cooldown and the log line `upstream-<why>:fallback` are unchanged in form; `upstream-429:fallback` is the
  same string as before.
- Health probe: HTTP 402 asks the fallback, the same as 429.
- `insight/config.ts`: `<shared>_FALLBACK` backs up whichever URL won, including the per-process override
  `MONITOR_RPC_URL_<id>`. The transport is viem `fallback([primary(retryCount 1), reserve], { rank: false })`.
  The order is fixed, and reverts are not re-asked of the reserve. At start the process logs
  `[rpc] <id> <VAR> → fallback via <host>`, host only.
  lp-relayer is unchanged: it reads `RELAYER_RPC_URL_*` and sends transactions.
- `.gitlab-ci.yml`: the `.env` template passes `MAINNET_/BASE_/UNICHAIN_RPC_URL_FALLBACK` as well.

With no `_FALLBACK` set, behaviour is the same as before.

## Ops (not in this repo)

Devops queue `~/ai-devops/tasks/inbox/20261127-reserve-rpc-until-dec-02.md`:

- the CI variables `MAINNET/BASE/ARBITRUM_RPC_URL_FALLBACK` and the same lines in the lp-insight / lp-monitor
  host env files, taken from the reserve list;
- grabbers moved to the reserve;
- a persistent timer to roll back on **2026-12-02**.

There is no reserve for Unichain (130).
