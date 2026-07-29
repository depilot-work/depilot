# task_032 — the MCP skill: progressive disclosure, and copy for the reverts people actually hit

Goal: an operator agent that carries less of the manual in every session and finds more of it exactly
when something breaks — and a human in the browser who is told *why* a swap was refused instead of
"Something went wrong. Please try again."

## Why

`mcp/skill/SKILL.md` (v2.1.0, 171 lines) is one always-loaded file. Every session that so much as
mentions an LP position pays for the install notes, the first-run interview, the wallet rules and the
error triage — and none of that includes what an agent needs at the moment it fails: exact parameters
and defaults, result shapes, the real error vocabulary.

Worse, the part it does spend words on is partly wrong. Audited against the server source:

1. **The oracle-triage section points at a signal nobody sees.** SKILL.md:130-136 tells the agent to
   react to `OperatorSwapGuardRequired` / `OperatorSwapUnverified` / `PriceOutOfBounds`.
   `friendlyError()` (`src/lib/errors.ts:3-19`) has no matcher for any of them, so the catch-all
   fires. The decoded name survives only in the MCP-only `errorName` field (`mcp/write.ts:49-58`);
   the web UI — `RecenterModal`, `VolatileAllocate`, the allocate page, `OracleSection`, all of which
   render `friendlyError` — shows the user nothing at all. Of the 61 custom errors across `abi/*.ts`,
   42 have no copy, including every operator-swap guard.
2. **`reason: "policy"`, promised at SKILL.md:112-113 and :165, is never emitted.** The real
   vocabulary is 16 `PolicyError` reasons thrown across `mcp/policy.ts` and `mcp/write.ts`
   (`manager_not_whitelisted`, `intent_expired`, `execute_disabled`, `no_price_source`, …).
3. Unconfigured mode registers **three** tools (`mcp/server.ts:193-218`) — the rest are absent, not
   failing.
4. Intents are an in-process `Map`: lost on restart or reconnect, and `use_wallet` clears every one of
   them (`mcp/runtime.ts:100`). The rate limiter deliberately survives a wallet switch
   (`mcp/runtime.ts:86`).
5. Smaller drift, all verified: `intentTtlBlocks` defaults to 200; per-token caps and `spendByToken`
   apply to **allocate only**; `propose_recenter` needs *both* new ticks or it silently auto-ranges
   (`mcp/write.ts:172-175`); allocate's default band is ±`tickSpacing*100` (`mcp/ticks.ts:5-9`);
   `get_wallet`'s `chainId` is accepted and ignored; `get_status.chains` degrades to a bare
   `number[]` when there is no wallet; `policy.requireSimulate` is parsed and never read.

## Work

### 1. Copy for the reverts a person can act on — `src/lib/errors.ts`

New matchers go **above** the generic ones: first match wins, and `collectText` flattens the whole
error tree, so a generic pattern placed earlier would swallow the specific name.

| errorName | source | copy |
|---|---|---|
| `OperatorSwapGuardRequired` | `BaseLPManager.sol:324` | operator swaps need an oracle; the owner connects one |
| `OperatorSwapUnverified` | `BaseLPManager.sol:325` | no fresh feed for the pair; the owner adds feeds |
| `PriceOutOfBounds` | `ChainlinkPriceOracle.sol:69` | pool price too far from the oracle; wait or review the limit |
| `UnmanagedStable` | `BaseLPManager.sol:188` | the manager doesn't hold that token |
| `UnknownPool` | `BaseLPManager.sol:187` | pool isn't configured on this manager |
| `UnknownPosition` | `V4PositionManager.sol:100` | position is no longer open |
| `DeltaExceedsLiquidity` | `V4PositionManager.sol:102` | more liquidity than the position holds |
| `ZeroDelta` / `ZeroAmount` / `ZeroLiquidity` | manager + position layer | amount too small to do anything on-chain |
| `ERC721*` ownership/approval | manager NFT | the manager NFT isn't yours or isn't approved |
| `InsufficientBalance` | folded into the existing insufficient-funds matcher | |

Protocol invariants a user cannot act on — `ReentrancyGuardReentrantCall`, `NotPoolManager`,
`UnknownOp`, `AddressEmptyCode`, `FailedCall`, `ArrayLengthMismatch`,
`StringsInsufficientHexLength` — stay on the catch-all **on purpose**, with a comment saying so.

Tests (`src/lib/errors.test.ts`): every new name in the `it.each` table, one nested-viem-cause case
mirroring the existing `NotAuthorized` test, one asserting an unmapped invariant still falls back, and
a guard that reads the ABIs and fails if a name we claim to map no longer exists on-chain — a contract
rename then breaks a test instead of silently reverting to the catch-all.

No component changes: all four surfaces already render `friendlyError`.

### 2. Split the skill — `mcp/skill/`

```
SKILL.md                  ~90 lines, always loaded
references/setup.md       install, client registration, unconfigured mode, setup_from_manager_url →
                          setup_write_config (the draft is in-process — a reconnect between the two
                          loses it), the config shape
references/tools.md       every tool: params, defaults, result shape, and the traps in 5. above
references/errors.md      the 16 PolicyError reasons and the fix for each; simulation_reverted →
                          errorName first; oracle triage; no_price_source; rate limits; intent death
references/wallet.md      keystore flows, passwords, rotation runbook, never print a key
```

SKILL.md keeps only what shapes behaviour *before* anything goes wrong — the operator's authority and
its limits, the session-start order, the propose→execute loop and its TTL, choosing an op, the wallet
safety rules — plus a reference map saying which file to read before which action. The frontmatter
`description` (the part that is always in context) keeps its triggers; `version` → 3.0.0.

Packaging is unchanged: `package.json:files` already ships `skill/` as a directory. Update
`mcp/README.md` §6 and the tool table where this audit corrects them.

### 3. Keep the skill honest — `mcp/skill.check.ts`, `npm run check:skill`

A tsx script in the shape of `mcp/keystore.selftest.ts` (no new dependencies), wired into the CI
`mcp-typecheck` job next to `npm run selftest`:

- tool names registered in `server.ts` ↔ names documented in `references/tools.md` (both directions);
- every `new PolicyError("<reason>"` in `mcp/*.ts` appears in `references/errors.md`.

Text parsing only — no imports across the package boundary, which is what keeps the viem/zod
identities separate (see `mcp/.npmrc`).

## Verification

```bash
npm run test -- errors && npm run lint && npm run build
cd mcp && npm ci && npm run typecheck && npm run check:skill && npm run build
```

Live, with the server connected: `get_status` on 42161 reads cleanly against the skill's start order;
a `propose_allocate` with a `preSwap` on a pair without feeds returns `errorName:
"OperatorSwapUnverified"` **and** an `error` that names the missing feed. Propose never broadcasts, so
this is safe on a manager with `execute: false`.

Out of scope: publishing an `mcp-v*` tag (the owner's call). `mcp/package.json` goes to 0.4.0 so the
release carries the new skill whenever it happens.
