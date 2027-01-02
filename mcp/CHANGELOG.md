# Changelog

## 1.14.0 — move bridges the side the destination does not trade

- Skill 5.3.0: the bridge of `propose_move` also sells idle the manager already holds of the currency it bridges, so a
  move clears a WETH (or ETH) balance an earlier move stranded; the app's Move dialog does the same. The
  skill explains how an operator puts idle in a currency no pool trades to work with a two-leg allocate
  (task_337).
- Skill 5.2.0: `propose_move` between pools that share **one** currency now bridges the other side on a v2.2 manager
  instead of leaving it idle: it is swapped, in one of the manager's own pools (the source pool included),
  into a currency the destination trades, and the plan shows it under `bridge`. A manager whose pools mix
  native ETH and WETH used to strand a third of the capital on WETH/USDC → ETH/USDC, since an operator
  cannot wrap. `insight/suggest_move` names that bridge too. Older managers, or no connecting pool: the
  side stays `idle`, as before (task_336).
- Skill 5.1.0: the result against what was put in — `insight/get_manager_ledger` (insight 0.11.0) prices every
  deposit and withdrawal at its block (Chainlink from logs, a stablecoin at $1, or through a manager pool) and
  returns `flowsUsd`, `unpriced` and `noPrice`. An owner who deposited $2,240 of ETH and holds $1,420 asked why
  the app showed −$94 of impermanent loss: IL compares the position with holding the same coins, and the rest of
  the −$800 was the market. The skill now splits the answer into the market, fees, IL and the rest, the same
  way as the Result card on the manager page (task_300).

## 1.13.0 — skill `depilot`, servers `depilot-operator` and `depilot`

- The skill is now **`depilot`** (5.0.0; it was `envelop-mcp-lp`). In the plugin the servers are registered as
  **`depilot-operator`** (local, `npx -y @depilot/operator`) and **`depilot`** (hosted, `https://depilot.work/mcp`);
  they were `envelop-mcp-lp` and `envelop-lp-insight`. Claude Code tool names move with them
  (`mcp__plugin_depilot_depilot-operator__*`, `mcp__plugin_depilot_depilot__*`): permission rules written for the
  old names need writing again (task_322).
- Skill resources: `depilot-operator://skill/…` on the local server and `depilot://skill/…` on the hosted one. The old
  `envelop-mcp-lp://skill/…` and `envelop-lp-insight://skill/…` URIs still answer, through a resource template that
  `resources/list` does not enumerate.
- `npx skills add https://depilot.work` installs `depilot`. The old host's discovery index also lists
  `envelop-mcp-lp` (same files), so `npx skills update envelop-mcp-lp` keeps working; `skills/envelop-mcp-lp-latest.zip`
  stays as a claude.ai upload under the old name.
- Unchanged, so installed setups keep working: the `envelop-mcp-lp` bin, config and keystore paths
  (`~/.config/envelop-mcp-lp/…`, `envelop-mcp-lp.json`), the keychain service, the autopilot's timer and task names,
  the strategy file format (`requires["envelop-mcp-lp"]`).
- README of the package and of the repository describe Depilot and the npmjs package (task_320).

## Unreleased — skill 4.13.0

- Skill 4.13.0 (still named `envelop-mcp-lp`): the product is Depilot (formerly unisafe) throughout. Deep links
  go to `https://app.depilot.work/manager/...`, site and docs links to `https://depilot.work`, and the hosted server
  to `https://depilot.work/mcp`. The relayer, cloud executor, Watcher and Think Tank are Depilot's. The skill id,
  the resource scheme and the server names are unchanged (task_318).

## 1.12.0 — plugin `depilot`

- The Claude Code plugin is now **`depilot`** (display name "Depilot"); it was `unisafe` before (task_316).
  The catalog that existing users added keeps its name `envelop` and carries `"renames": {"unisafe": "depilot"}`,
  so Claude Code moves `unisafe@envelop` to `depilot@envelop` on the next marketplace update. New installs use
  `/plugin marketplace add https://depilot.work/.claude-plugin/marketplace.json` → `depilot@depilot`. depilot.work
  serves the same catalog under the name `depilot`.
- The plugin's local server runs `npx -y @depilot/operator` from npmjs (no GitLab registry flag). The hosted server
  is `https://depilot.work/mcp`. Server keys stay `envelop-mcp-lp` and `envelop-lp-insight` until the skill is renamed.
- Permission rules written against `mcp__plugin_unisafe_*` tool names do not carry over: allow them again as
  `mcp__plugin_depilot_*`. Skill 4.12.2 (install and update commands).

## 1.11.1

- The Claude Code catalog (`/.claude-plugin/marketplace.json`) fetches the plugin from the public GitHub mirror
  `github.com/depilot-work/depilot` (same `mcp/plugin` path), matching `repository` in package.json. The first
  release published to npmjs by the GitHub workflow with trusted publishing and provenance (task_315).

## 1.11.0 — Depilot

- The package is **`@depilot/operator`** on npmjs (task_314). It is the same server, now named Depilot,
  formerly unisafe by Envelop. The same build is still published to the GitLab registry as `@envelop/mcp-lp`.
  Both packages ship two bins, `depilot-operator` and `envelop-mcp-lp`, so existing configs keep working.
- The server announces itself as `depilot-operator`. Config paths, the keychain service, autopilot unit names
  and the skill (`envelop-mcp-lp`, scheme `envelop-mcp-lp://skill/`) are unchanged.

- Skill 4.12.1: the description names "Uniswap v4 liquidity and stablecoin yield" up front, the phrases catalogs
  (skills.sh, MCP Registry copies) match whole; the rest is shortened to stay under 1024 characters (task_305).
- Skill 4.12.0: impermanent loss by segment and the manager against holding — `insight/get_manager_ledger`
  on the hosted server (0.10.0). A position is no longer measured against its opening deposit after a
  recenter, move or reinvest: what left the range went to the idle balance, and that comparison showed −73%
  on a position ahead of holding (task_289).
- Engine: `width_off_target` (narrowing a position that is in range) is not sent when its balancing swap was
  cut and the new range would take back under 70% of the principal (`plan.redeployShare` of
  `propose_recenter`). The oracle bounds an operator's swap; in a pool already trading off the reference it
  can be cut to nothing, and the narrowing then left most of the position idle. Recenters of positions that
  left their range are unchanged. The strategy files are unchanged, so signed mandates stay valid (task_289).
- RPC reserve: each chain may name a reserve endpoint (`rpcFallbackUrl`, `rpcFallbackUrlEnv`, or the
  conventional `<VAR>_FALLBACK`, e.g. `ARBITRUM_RPC_URL_FALLBACK`). Reads and sends move to it when the primary
  is out of requests or unreachable, and stay on the primary otherwise. The cloud executor and the relayer
  use the same reserve as the site (task_282).
- Skill 4.11.2: `lifetimeFees0/1` from `insight/get_position_history` are fees **collected** since opening and do
  not include the current uncollected `fees0/1`. The skill used to call them "earned since opening", which
  led agents to report lifetime < uncollected as a data error (issue #1, task_280).
- Engine: a Stable manager with idle stablecoins and **no position yet** gets its first position. `idle_above`
  only topped up open positions, so a fresh manager (create → deposit → autopilot or the cloud executor) sat
  idle forever. Now the configured pools with no position, at their fixed range (salt = poolId), are
  candidates too; the same economics, oracle and in-range checks apply. Volatile is unchanged — its range is
  the operator's choice.

## 1.10.1 — skill 4.11.1

- Skill 4.11.1: `executor_subscribe` returns a Telegram link for the owner — the cloud executor's notes
  (acted, held a decision, stopped) arrive through the Watcher bot. 1.10.0 was never tagged; this is the
  release that carries the cloud executor in the plugin.

## 1.10.0 — the cloud executor in the skill; the plugin for the directory — skill 4.11.0

No change to this server's tools. The plugin and the skill catch up with the hosted server 0.9.0 (task_273):

- Skill 4.11.0: `references/executor.md` — Envelop's cloud executor, which runs a manager on a strategy as its
  operator for prepaid USDC where no local server can run (claude.ai chat, phones): `executor_terms`,
  `prepare_set_operator`, `executor_prepare` → the owner's EIP-712 Mandate → `executor_subscribe`,
  `executor_topup` (x402), `executor_status`, `executor_cancel`. SKILL.md points at it where the local
  server is missing, and gains a `compatibility` line (what works in chat and what needs this server).
- Plugin 1.10.0: `/setup-autopilot` moves from `commands/` to `skills/setup-autopilot` (commands are
  superseded by skills; chat loads it either way); an icon, `privacyPolicyUrl`
  (https://unisafe.envelop.is/privacy), `network.hosts`, its own README and LICENSE — what the Claude
  plugin directory asks for.

## 1.9.0 — descriptions that match the code — skill 4.10.0

Release of the copy audit (task_260): the npm package carried skill 4.7.0 while the site served 4.9.0;
this release ships the current skill with the server, so both routes agree again.

- Tool descriptions: `propose_move` says a v2.2 manager bridges to a pool that shares no currency (it was
  described as refused); `oracle_status` covers every operator swap **and** add and its full answer;
  `propose_recenter` says an operator's range is centred on the oracle reference; leg fields describe their
  units (`fee` in pips, amounts in raw base units, the 5 bps Stable floor); `list_chains` no longer promises
  a `name`; `setup_write_config` says the human reconnects; `execute_*` says it spends gas.
- `get_wallet` honours `chainId` (it was accepted and ignored).
- A disabled-execution hint names the real config, not `mcp.config.json`. `requireSimulate` is documented
  as ignored (simulation is mandatory).
- Skill 4.10.0: owner steps can be signed from the hosted server's `prepare_*` (not "browser only");
  managers take up to 32 pools (not 8); the oracle gates every operator add, not only pre-swaps, and a
  missing feed is Envelop's to add; the v2.2 move bridge, the v2.2 NFT card, the v2.1 fee accounting,
  24h APR; Think Tank and the Watcher in product.md; `get_status` / `oracle_status` / execute shapes;
  `maxAmountPerTx` keys must be lower case; `lastPass` is in `get_budget`.

## Unreleased — skill 4.9.0

- The skill documents creating a manager through Envelop's relayer on the hosted `envelop-lp-insight` 0.8.0
  (task_249, stage 2): `quote_create_manager` (free; price = gas + 50 %, at least $0.10 in USDC),
  `create_manager` (paid by x402 in `_meta` or plain HTTP 402 at `payUrl`), `get_operation`,
  `relayer_status`. No change to this server's tools.

## Unreleased — skill 4.8.0

- The skill documents the hosted `envelop-lp-insight` 0.7.0 tools (task_249): Think Tank strategies
  (`list_strategies`, `get_strategy`), the Watcher (`watch_*`, x402 in `_meta` or by plain HTTP 402) and
  unsigned owner transactions (`prepare_set_operator`, `prepare_deposit`, `prepare_withdraw`,
  `prepare_create_manager`). No change to this server's tools.

## 1.8.0 — a send carries gas headroom

- Every `execute_*` (and the autopilot's sends) now estimates gas itself and sends with the estimate
  plus 25 % (task_228). viem used to send the bare `eth_estimateGas`: recenters ran at 93–94 % of
  their limit, and on 2026-11-05 one on Unichain ran out of gas in a nested USDC transfer
  (`WrappedError … ERC20TransferFailed`, which read like a token problem). Unused gas is not charged.
- A revert in that estimate is answered `send_reverted` and the id dropped, as before; any other
  estimate failure now leaves the id unspent (nothing was counted or marked), so the same id can be
  retried.
- The `execute_*` answer carries `gasLimit`.

## 1.7.0 — Envelop Think Tank strategies, run on chosen positions — skill 4.7.0

- `strategy add think-tank/<slug>` (task_230): installs a strategy from the Think Tank shelf
  (unisafe.envelop.is/strategies) — refused if the factory stopped it or its release expired, unless
  both files hash to the shelf's sha256, and unless it loads as `run` will load it; the strategy's
  manager template is checked for its pools. Installed under `strategies/think-tank/<slug>/` next to
  autopilot.json, with a `source.json`. `--manager 0x… [--salts …] [--mode …]` writes the manager's
  autopilot.json entry with the hash pinned, keeping the rest of the file. `strategy list`.
- `managers[].scope` (`pools`, optional `salts`): the positions a strategy runs. A Think Tank strategy
  defaults to its own pools; every other position of the manager is left alone (not observed, not
  acted on). `get_brief` shows the scope and how many positions it leaves alone; the daily summary
  says so too. A bundled strategy without `scope` runs the whole manager, as before.
- `think-tank/<slug>` resolves to the installed copy; a missing one says how to install it.

## Unreleased before 1.7.0 — skill 4.6.5

- insight 0.6.0 (task_217): `insight/list_managers` (`owner`) and `GET /v2/managers/{owner}` — every
  Stable and Volatile manager a wallet owns, on every chain the Envelop oracle indexes, with the app link.
  The way in when an agent knows the owner and not the managers; an oracle that cannot answer is an
  error (503), never an empty list.

## 1.6.2 — a send without a receipt is not a success; no RPC key in the journal — skill 4.6.4

- `brain: session`: the first operation of the autopilot on a chain (`firstOpOnChain`) is no longer
  held silently (task_213) — a `judge` event `first_op_on_chain` naming the candidates, and a 🔔 note
  with the `execute_candidate` id.
- Prices (insight 0.5.1, task_196): a known stablecoin the Uniswap gateway leaves unpriced takes the
  price of a gateway-priced stablecoin it is pooled with, and is named in `derived` — a USDT/USDS
  position no longer reads "value unknown" and holds. Volatile tokens are never priced this way.

- A send whose receipt does not come within the Writer's 120 s wait is `unconfirmed` (task_211), not
  `sent`: no ✅, the breaker is not reset, no cooldown starts, and the manager sends nothing more
  until the next `run` pass looks it up by hash — mined (✅ once, or ❌ if it reverted) or dropped
  from the mempool (❌, counted toward the breaker). `execute_candidate` answers
  `{ kind: "unconfirmed", tx }`; `get_brief` shows it; `autopilot status` lists it.
- No nonce hole after a dropped send (task_211): the nonce recorded for the key no longer wins over
  the node's pending count when the node does not know that transaction any more (asked with
  `getTransaction`, after a 60 s grace for a lagging RPC; any other RPC error keeps the old,
  cautious rule). A settled drop gives its nonce back. `autopilot reset-nonce <chainId>` forgets the
  recorded nonces by hand. `execute_*` results carry the `nonce` and `from` the guard signed with.
- No RPC key in the journal, `get_brief` or Telegram (task_212): an oracle read error (viem puts the
  provider URL, key in its path, into the message) is redacted where it is caught, and as a backstop
  every journal event written, every note sent, and the `get_brief` / `list_candidates` /
  `get_journal` results pass through `redactUrls`.

## 1.6.1 — the journal keeps changes — skill 4.6.2

- `run` no longer writes the same held decision on every pass (task_215): a pool without an oracle
  feed or idle that does not pay was six journal lines every ten minutes. A condition is written when
  it appears or changes (its numbers aside), once a day while it lasts, and as `cleared` when it is
  gone; sends, failed sends and a brain's answers are always written. A pass that changed nothing
  writes no `run` line — the time of the last pass stays in `get_brief`'s `lastPass` and in
  `autopilot status`. Pool-level conditions (`oracle_stale`) carry their `pool`, so two pools of one
  manager are two conditions (task_216).

## 1.6.0 — the autopilot: strategies, the `run` executor, a shared engine — skill 4.5.0

- `envelop-mcp-lp run [--once|--loop]` (task_203): one pass over the managers in `autopilot.json` —
  observe, decide by the strategy, send at most one candidate per manager through the same
  propose → simulate → execute path as the tools, under the send lock and the shared daily budget
  (ops per manager, gas USD per chain), with a gas-price ceiling, a circuit breaker and a stop file.
  Modes `propose` (simulate, never send — the default) and `live`. Telegram notifications optional.
- `envelop-mcp-lp autopilot install|uninstall|status|password|unfreeze`: a systemd user timer, a
  launchd agent or a Task Scheduler task running `run --once`, pointed at a copy of the package
  outside the npx cache; `password` stores the keystore password in the OS store (macOS Keychain,
  libsecret, Windows DPAPI) for `wallet.passwordStore: "os"`.
- Brains: `rules` (default — what a rule hands to a judge is held and reported), `session` (an open
  Claude Code session decides), `api` (task_206: the user's Anthropic key, structured output over
  opaque candidate labels; anything unexpected holds; daily call cap).
- The build refuses a bundle that does not start.

- Engine state on disk (task_200): `state.json`, `journal.jsonl` and tick samples in a per-user
  directory (`~/.local/state/envelop-mcp-lp`, `%LOCALAPPDATA%\envelop-mcp-lp`,
  `~/Library/Application Support/envelop-mcp-lp`; `ENVELOP_MCP_LP_STATE` or `engine.stateDir` to move
  it, `engine.enabled: false` to keep everything in memory). `maxOpsPerHour` now counts across
  restarts and across every process using the key; a send takes a cross-process lock (`send.lock`)
  and picks its nonce past both the node's pending count and the last one this key used, so the
  server and the coming `run` executor cannot sign at once. Every send is a `sent` journal event.
- Strategy format v1 (task_201): `strategy.json` + `STRATEGY.md`, no code; bounded parameters a user
  overrides inside their limits, a budget that can only be tightened, a sha256 pin. Shipped:
  `envelop/follow-price` (Volatile) and `envelop/compound` (Stable) in `strategies/`. The autopilot's
  settings (`autopilot.json`) are a separate file from the MCP config.
- Signals and candidates (task_202): pool tick samples → hourly volatility → a target width; recenter
  around the oracle reference (an operator's range must sit there — the refusal the task_193 bot hit
  on 2026-10-24); narrowing a range far wider than the target; idle onto a position that is in range
  and on the reference; reinvest when fees pay the gas. Every candidate must pay its cost back several
  times within days at the position's own fee rate (insight history), and carries a stable id.

- Skill: `insight/get_prices` (insight 0.5.0) — token USD prices and the typical USD cost of each operator
  operation at the chain's gas price; provenance `lens` documented; `insight/rank_pools` row fields
  (`feeAprPct`, `tvlUsd`, `tick`, `symbol0/1`, `unranked[]`) listed (stablelp-ui task_199).

## 1.5.1 — skill 4.4.1: the openings of a reopened salt

- Skill: `insight/get_position_history` documents `lives[]`. A salt closed to zero and opened again
  (every "withdraw all, allocate again" on a Stable manager) is one record whose `lifetimeFees0/1` and
  `entryAmount0/1` sum every opening; `lives[]` splits them, and the last entry with `closed: false`
  is the position as it is now (stablelp-ui task_188, apiservice task 012). No code change.

## 1.5.0 — moves between pools with no currency in common (v2.2 bridge) — skill 4.4.0

- `propose_move` bridges on managers created from v2.2 (2026-10-21): when the destination trades none of
  what the position frees, the plan adds a swap in another of the manager's own pools that connects a
  currency the position holds to one the destination trades, and encodes the four-argument
  `moveLiquidity`. The plan shows it under `bridge`. The bridge never sells more than the position
  frees, the destination's balancing swap never buys back what the bridge sold (task_060's
  `OperatorSwapExceedsHoldings` / `OperatorSwapRoundTrip`), and an operator is refused
  `operator_no_oracle_feed` / `operator_oracle_stale` for the bridge pool before any simulation.
- Whether a manager can bridge is read from the code behind its EIP-1167 proxy (the selector of the
  overload), not from the deployment list. Older managers keep `move_no_shared_currency`, now saying
  why; a v2.2 manager with no connecting pool answers `move_no_bridge_pool`. New `move_round_trip`.
- Skill: `references/errors.md` rows for `OperatorSwapExceedsHoldings`, `OperatorSwapRoundTrip` and every
  `move_*` reason; `references/tools.md` documents the bridge and `insight/suggest_move`'s `bridge`
  (stablelp-ui task_183).
- Skill (4.3.8, carried into this release): `insight/get_position_history` documents the `move` event (both positions of a `moveLiquidity`,
  `direction` in/out, `counterpartSalt`, `liquidity`), entry amounts on index answers, and the log scan
  declining on Unichain, Base and Arbitrum (stablelp-ui task_165).

## 1.4.0 — reverts named, execute answers what it knows, operator guards shared with the app

- `execute_*` on an unknown id answers `intent_not_found`, as documented, instead of `internal_error`.
- A revert in the send's own gas estimate is `send_reverted` with the decoded `errorName`, and the id is
  dropped: nothing reached a node. It used to stay marked broadcast with no hash, and the retry sent
  the agent to check a transaction that never existed. Every other send failure keeps the marker.
- `execute_*` re-simulates without a separate gas estimate; the send's own estimate is the last check.
- A proposal whose gas estimate failed says so in `warnings`. The TTL counts from the block read
  before the simulation, not after it.
- `chains.<id>.intentTtlBlocks` overrides the global TTL for one chain; `get_status` reports it per chain.
- `maxAmountPerTx`: recenter counts the principal without adding the swap that sells part of it, and
  move counts the principal the source frees instead of the destination's add plus its swap. A full
  move and a recenter of the same position now weigh the same. Skill 4.3.6.
- An operator is refused `operator_oracle_stale` while a feed of the pool's pair is past its heartbeat
  (chain time): the oracle declines to judge then, and the call would revert `OperatorSwapUnverified`.
- An operator's automatic pre-swap budget counts where the pool already sits against the reference, so
  a clamped swap no longer lands past the spot bound; a caller's `preSwap` is measured the same way.
- The range and spot verdicts use the unrounded reference and the contract's own rounding.
- Proposals warn when an operator's pre-swap is expected to realize past `maxDeviationBps` below fair
  value (fee, impact, pool offset). Skill 4.3.7.

## 1.3.1 — the docs stop promising an update that does not happen

The skill and the README said the Claude Code plugin "updates itself". Claude Code auto-updates only
Anthropic's own marketplaces; for `envelop` it is off until the user enables it (`/plugin` → Marketplaces
→ envelop → Enable auto-update), and a marketplace cannot turn it on for them. The manual route now ends
in `/reload-plugins` instead of a restart. Also written down: the local server is fetched fresh by `npx`
on every start regardless of the plugin, and does not start at all while the GitLab registry is
unreachable. No server code changed. Skill 4.3.1.

## 1.3.0 — reads work before the wallet does

A configured server with no operator key refused every tool with `no_wallet`, including the read-only
ones: a new user who had just pointed it at their manager met an error on the very first question. The
reads need only a public client, so now they answer — `get_manager_config`, `list_positions`,
`get_pool_price`, `oracle_status` — and `get_status` reports the chains without a balance. Signing is
unchanged: `propose_*`, `execute_*` and `get_wallet` still refuse with `no_wallet` until
`generate_wallet` or `import_wallet` has run, and the signer refuses on its own as a backstop. Skill 4.3.0.

## 1.2.1 — the skill's frontmatter is valid YAML again

Since 1.0.0 the skill's `description` carried two unquoted `: ` ("operator key: allocate…", "no key:
position…"), which a regex reads happily and every YAML parser rejects. Clients that parse the frontmatter
properly reported the file as broken or silently dropped the skill — `npx skills` among them. The wording
is unchanged apart from two semicolons; skill 4.2.1.

- `npm run check:skill` now holds every unquoted frontmatter value to YAML's plain-scalar rules, so this
  cannot ship again unnoticed.
- The site publishes an Agent Skills Discovery index at `/.well-known/agent-skills/index.json`. Install the
  skill with `npx skills add https://unisafe.envelop.is` and update it with `npx skills update
  envelop-mcp-lp`; the old `npx skills add <zip URL>` is refused by current `skills` versions.
- No server code changed.

## 1.2.0 — an operator's range is built on the oracle reference

Since task_054 the manager measures an operator's range midpoint against the oracle reference and
rejects anything past `maxMidOffsetBps`. This server centred it on the **pool tick** instead, in both
`propose_move` and `propose_recenter`, so every operator-driven move and recenter was refused exactly
when the pool had drifted — which is when either is worth doing. The dApp has centred on the reference
since task_091; only the server was missed. Measured on a live manager while it was failing: 20.4 bps
off on one pool and 17.7 on another, against a 10 bps bound.

- The owner keeps the pool price — the oracle does not measure them, so moving their range off the
  price they are about to trade at would cost them for nothing.
- Two refusals that now happen before a simulation instead of as a revert: `operator_no_oracle_feed`
  (the oracle has no feed for one of the pool's currencies, so `checkOp` returns no opinion and an
  operator's swap or add fails closed) and `operator_range_off_reference`.
- `oracle_status` gained nothing; the reference is resolved per pool from the feeds it already reports.

## 1.1.0 — a move now has to be fundable

`propose_move` built its add from the source position's `amount0`/`amount1` copied slot-for-slot into the
destination pool. The two pools are two different pairs, so that retyped one token's units as another's;
the ratio still matched the destination's price, nothing downstream noticed, and the transaction reverted
on-chain settling a currency the manager holds none of. On a manager whose eight pools are eight distinct
pairs, that was every move.

- The freed principal now crosses to the destination **by currency address**. A currency the destination
  does not trade is not declared — it lands on the manager as an idle balance, and the plan reports it
  under `idle`.
- Two new policy reasons: `move_no_shared_currency` (the destination trades neither of the position's
  currencies, so there is nothing to fund the add with) and `move_destination_price_unavailable` (no live
  price for the destination; the old code fell back to the *source* pool's price, which prices the pair
  being left behind).
- The balancing pre-swap in `propose_move` and `propose_recenter` is now bounded by the leg's own
  `swapPriceLimit`. Past that bound the swap partially fills and the manager answers `SwapSlippage` —
  what a rebalancing swap does in a thin pool.
- `insight/suggest_move` no longer recommends a pool the position cannot be moved into, and says when a
  better-paying one exists but shares no currency with it.

## 1.0.0 — the read side moved out

**Breaking.** Three tools are gone from this server. They did not disappear: they moved to a hosted MCP
server at `https://unisafe.envelop.is/mcp`, which holds no key and cannot sign, so it can be shared
and cached. Connect both — the plugin now declares both.

| Removed here | Ask instead |
|---|---|
| `get_position_history` | `get_position_history` on the hosted server — index first, then the Envelop oracle, then a log scan, with the source and the block it is current as of on every answer |
| `list_operators` | `list_operators` on the hosted server — an ordered fold in an index instead of a log scan that can silently miss a revocation |
| `get_portfolio` | `list_positions` here for what a transaction is built from; valuation and realised yield on the hosted server |

New there, and the reason the split was worth doing: `rank_pools` and `suggest_move` — which of a
manager's pools is paying best, and whether moving is worth it. `suggest_move` returns numbers, never
calldata, and those numbers come back here to be re-derived and re-checked before anything is signed.

**Why.** This server's job is the key: build calldata, check it against the policy, simulate, sign.
Everything that is knowledge about the market had no business running on a user's machine. After the
split this process makes **no outbound HTTP call except RPC**, so "a remote service cannot hand you
calldata to sign" stopped being a promise in the documentation and became a property of the architecture.

### Added

- **`propose_move` / `execute_move`** (Volatile only) — free a position and re-deploy it in another of
  the manager's pools in one transaction, instead of `withdrawTo` + `allocate`. That pair costs two
  transactions, two settlement passes and two oracle checks at two different prices, and leaves the
  capital deployed nowhere in between. Measured on the contract side at about 66k gas saved.

  The destination must be one of the manager's configured pools; that set is fixed when the manager is
  created, so a better pool found elsewhere on the chain is not a destination this can reach. Refused
  with `pool_not_configured`. Moving into the pool the position is already in is refused with
  `move_same_pool` — that is what `recenter` is for.

### Fixed

- **`policy.maxAmountPerTx` now bites on every operation.** It only ever populated for `allocate`, so
  the one quantitative limit in a default-deny policy did nothing on recenter — which moves a position's
  entire principal — nor on claim or reinvest. Every operation now reports what it puts in motion.

  What the cap measures is stated explicitly: **how much moves in one transaction**, not how much leaves
  the manager. An operator has no path outward at all, so a cap on outflow would bound a number that is
  always zero; what is worth bounding is how much of the owner's capital one call can pick up and put
  down somewhere else.

### Removed

- The `oracle` config block, along with `history.ts`. Both belonged to `get_position_history`.
