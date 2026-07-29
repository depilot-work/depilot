# task_024 — mis-cased stablecoin addresses break every manager read on Unichain

Goal: fix the three Unichain entries whose EIP-55 checksum case is wrong, and make a wrong checksum
impossible to ship again.

## Symptom

```
Address "0x7e10036Acc4B56d4dFCa3b77810356CE52313F9C" is invalid.
```

Every manager page on Unichain fails. `list_positions` and `get_portfolio` keep working — they never
touch this list.

## Cause

`useManagerInfo` passes `stablecoinsFor(chainId)` to `UniLens.managerConfig(manager, extraTokens)`
as "probe these known stables for forgotten idle" (`src/hooks/useManagerInfo.ts:23`). The addresses
go into `encodeFunctionData` verbatim, viem validates each one's checksum, and a single mis-cased
character throws — taking the whole aggregate read down with it.

Two corrections to the initial report:

**Three addresses are wrong, not one.** viem throws on the first, so only USDS appeared in the
error. Running the whole file through `getAddress` — 24 addresses, 3 not in canonical case, all on
Unichain:

| line | token | in file | correct |
|---|---|---|---|
| `config/stablecoins.ts:25` | USDS | `0x7e10036Acc…` | `0x7E10036Acc…` |
| `config/stablecoins.ts:26` | sUSDC | `0x14D9143BEcC…` | `0x14d9143BEcC…` |
| `config/stablecoins.ts:27` | sUSDS | `…04FadF1c13691b5` | `…04FaDf1c13691b5` |

Only the case was wrong — the addresses themselves are right. Read on Unichain, all three answer
`symbol()` with exactly `USDS`, `sUSDC`, `sUSDS` at 18 decimals.

**All-lowercase is valid and was left alone.** On viem 2.53.1, `isAddress(a, { strict: true })`
accepts both canonical checksum case and all-lowercase (the un-checksummed form) and rejects only
mixed case with a bad checksum. The four all-lowercase `stateView` entries in
`config/deployments.json` are therefore fine and were not touched.

Pool discovery was never affected: `exploreGateway.ts:108` and `pools.ts:168` both lower-case the
list before use. Only the lens path hands the addresses over as-is.

## What changed

| File | Purpose |
|---|---|
| `config/stablecoins.ts` | The three addresses, re-cased. |
| `src/lib/config.test.ts` | Two guards. Every `STABLECOINS` entry must equal its `getAddress` form — the file's header already promises checksummed addresses, so it is now held to that. Every `deployments.json` address must pass `isAddress(strict)` — deliberately weaker, so the valid lowercase entries stay valid while a mis-cased one fails. |

A wrong checksum is invisible to both the type checker and the linter and only surfaces at runtime,
on one chain, inside one call — which is how this shipped. The guard fails on the exact bad value
before the fix and passes after.

## Verification

1. `npm run test:run` — 342 tests. The new guard reproduces the bug on the pre-fix values:
   `AssertionError: 0x7e10036Acc… is not checksummed`.
2. `npm run lint`, `npm run typecheck`.
3. Encoding, before vs after — the failing step itself:
   `encodeAbiParameters([{type:"address[]"}], [list])` throws `Address "0x7e10036Acc…" is invalid`
   on the old list and succeeds on the new one.
4. Live `UniLens.managerConfig` on Unichain against manager
   `0x9f7E19B7A3fe5e767C515203446eb9A99A104970` with the full 5-address `extraTokens`: returns
   owner, 2 pools, and the managed USDC / USD₮0 idle balances.
