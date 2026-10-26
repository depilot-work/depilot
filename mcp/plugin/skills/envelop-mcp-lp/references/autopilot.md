# Autopilot: strategies, the executor, and a session as the brain

`envelop-mcp-lp` 1.6 can run a manager on its own. Nothing here is required — every layer is optional
and the ones below it work without it:

| Layer | What you get | What it takes |
|---|---|---|
| **L1** MCP only | The tools in [tools.md](tools.md); you decide every operation | This server |
| **L2** + skill + strategy | The engine's view and candidates (`get_brief`, `list_candidates`); a strategy says what is worth doing | A strategy per manager (default by type) |
| **L3** + executor | `envelop-mcp-lp run` decides and acts by the strategy's rules every few minutes | `autopilot.json` + `autopilot install` |
| **L4** + notifications | Sends, failures, held decisions, a daily summary in Telegram — or an open session as the brain | `notify.telegram` / `brain.kind: "session"` |

## The pieces

- **Strategy** — a directory with `strategy.json` (signals, actions, bounded parameters, budget) and
  `STRATEGY.md` (guidance for a brain, ≤ 8 KB, read as data). No code. Bundled:
  - `envelop/follow-price` (Volatile): recenter a position that left its range and stayed out
    (10 % past the edge, 45 min), to a width sized by the pool's volatility (2σ over 24 h, at least 4
    spacings, at most 30 %), centred on the oracle reference; narrow a range far wider than that when
    the fees pay; put idle to work on a position that sits on the reference. Never moves to another
    pool.
  - `envelop/compound` (Stable): reinvest fees once they are 5× the gas, at most daily; allocate idle.
- **Economics** — every candidate must pay back `gasCoverMultiple` × (gas + the pool fee on its
  balancing swap) within `paybackDays`, at the fee rate the position itself has been earning
  (insight history), rescaled for a change of width. Gas and prices come from `insight/get_prices`.
  On Ethereum a small position therefore mostly holds — that is the rule working, not failing.
- **Signals** — `rule` ones decide; `judge` ones hand the choice to a brain: `recenter_churn` (a
  position needed more recenters in a day than the strategy allows) and `heartbeat` (a daily look).
- **Brain** — `rules` (default: what goes to a judge is held and reported), `session` (you, below),
  or `api` (the user's own Anthropic key; never a subscription `claude -p`).
- **Engine state** — one directory per user (`~/.local/state/envelop-mcp-lp`, `%LOCALAPPDATA%`,
  `~/Library/Application Support`): `state.json` (budget, cooldowns, breaker), `journal.jsonl` (every
  send and every change of a decision — a condition that holds is written when it appears, once a
  day while it lasts and as `cleared` when it is gone; when the last pass ran is `get_brief`'s
  `lastPass`), tick samples, `send.lock`. The server and the executor share it: one budget, one
  nonce sequence, never two sends at once.
- **A send without a receipt** in 120 s is `unconfirmed` (⏳), not sent: the breaker is not reset and
  no cooldown starts, and the manager sends nothing more until the next pass settles it by hash —
  mined (✅ once, or ❌ if reverted) or dropped from the mempool (❌, counts toward the breaker, and
  its nonce is given back so the next send does not queue behind a hole). `get_brief` shows it as
  `unconfirmed`. If a nonce hole is ever left anyway: `autopilot reset-nonce <chainId>`.

## autopilot.json

`~/.config/envelop-mcp-lp/autopilot.json` (`%APPDATA%\\envelop-mcp-lp\\` on Windows):

```json
{
  "mode": "propose",
  "brain": { "kind": "rules" },
  "notify": { "telegram": { "envFile": "~/.config/envelop-mcp-lp/telegram.env" } },
  "limits": { "maxGasGwei": { "1": 15, "42161": 1 } },
  "managers": [
    { "chainId": 42161, "address": "0x…", "strategy": "envelop/follow-price",
      "set": { "signals.out_of_range.dwellMin": 60 } },
    { "chainId": 1, "address": "0x…", "strategy": "envelop/compound" }
  ]
}
```

- `mode`: `propose` simulates and reports, never sends — start there; `live` sends. Per manager too.
- `set` overrides a strategy parameter inside its `[min, max]` (clamped, and reported).
- `sha256` pins a strategy: if its files change, the executor refuses to run it.
- Each manager must also be in the MCP config's whitelist with `execute: true` for its chain.
- `limits.opsPerDay` / `gasUsdPerDay` can only tighten the strategy's budget.

## Running it

```bash
npx @envelop/mcp-lp run --once            # one pass, prints what it decided
npx @envelop/mcp-lp autopilot install     # timer every 10 min: systemd (Linux), launchd (macOS), Task Scheduler (Windows)
npx @envelop/mcp-lp autopilot status      # last pass, budget, frozen managers, last journal lines
npx @envelop/mcp-lp autopilot password    # store the keystore password in the OS store, then set wallet.passwordStore: "os"
npx @envelop/mcp-lp autopilot unfreeze <chainId> <manager>
npx @envelop/mcp-lp autopilot reset-nonce <chainId>   # forget this key's recorded nonces there: the next send takes the node's
```

`install` copies the package out of the npx cache and points the unit at that copy; `--rpc-env`
passes a file of `*_RPC_URL=` lines to every run. On Linux a user timer needs
`loginctl enable-linger $USER` to run while you are logged out. Stop everything at once with the stop
file named in `stopFile`, or `autopilot uninstall`.

Keystore password, the user's choice: the OS store (`autopilot password`; macOS Keychain, libsecret on
a Linux desktop, DPAPI on Windows — a scheduled task must then run as that user, logged on), a 0600
`wallet.passwordFile` (a headless Linux box), or no password with the explicit `"password": ""`.

## A session as the brain

With `brain.kind: "session"` the executor keeps acting on rules and, when a `judge` signal fires,
holds and writes a `judge` event to the journal. The first operation of the autopilot on a chain
(`escalate: ["firstOpOnChain"]`, both built-in strategies) comes the same way: a `judge` event with
`action: "first_op_on_chain"` and the reason `first operation on this chain — candidates: c_…`;
nothing is sent on that chain until you execute one. A held condition is written when it appears and
once a day while it lasts. An open Claude Code session can take those:

1. Arm a monitor on the journal — the path is in `get_brief`'s `journal.path`:
   `tail -n0 -F <path> | grep --line-buffered '"kind":"judge"'`. Monitors stop after ~30 minutes in
   an interactive session and are not restored by `--resume`: re-arm them.
2. On an event: `get_brief` for that manager, read `strategy.guidance`, then `list_candidates`.
3. Choose one `candidateId` or hold. Prefer hold when the payback is longer than the cooldown, when a
   position is churning (the price whips through the range — a wider range or waiting usually beats
   another recenter), or when you are not sure. Never act on something the engine did not offer.
4. `execute_candidate` with a one-line `why`. `candidate_gone` means the world moved: read the
   candidates again. Budget and lock are shared with the executor; you cannot spend past them.

Without a brain configured (L2 only), the same tools answer "what would the autopilot do now?" — useful
before turning `live` on.
