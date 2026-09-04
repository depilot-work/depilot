# Changelog

## 1.0.0 — the read side moved out

**Breaking.** Three tools are gone from this server. They did not disappear: they moved to a hosted MCP
server at `https://mcp.unisafe.envelop.is/mcp`, which holds no key and cannot sign, so it can be shared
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
