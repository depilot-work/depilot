# task_181 — frontend for contracts v2.2.0 (merge only AFTER the contracts deploy)

## Symptom (what breaks without this)
uniswap-smart-wallet master `38faa91` (tasks 055–061) changes what the dApp talks to.
- **`initialize` gets a new field.** `InitParams` now carries `oracle` right after `descriptor` (task_057), so the selector changes.
  - The current `initData.ts` encodes the v2.1 shape. Against a v2.2 implementation, create fails with `InitFailed`.
  - Patching it with `oracle: 0` would create managers whose operators are blocked.
- **The descriptor's card attributes change** (task_059). It drops `Total Value (USD)` and reports `Liquidity (USD)` and `Unclaimed Fees (USD)`; both are left out when the card is unpriced or truncated.
  - `managerMeta.ts` required the old attribute, so the OG card would lose all of its stats.
- **New errors and a new overload.** Two operator errors `OperatorSwapExceedsHoldings` / `OperatorSwapRoundTrip` (task_060) and a 4-argument `moveLiquidity(…, bridge)` (task_058).

## Done on this branch
- **`abi/`** re-synced from uniswap-smart-wallet `out/` at `38faa91`.
  - Nothing a v2.1 manager is read through was removed. Only `initialize` changed shape.
  - Three OpenZeppelin `Address` errors (`AddressEmptyCode`, `FailedCall`, `InsufficientBalance`) left the synced ABI but are still emitted by live v2.1 managers. They are kept in `src/lib/revertAbi.ts` as legacy.
- **`src/lib/create/initData.ts`**: `oracle` is required, and `undefined` or zero ⇒ no initData.
  - `useCreateManager` passes the chain's `deployments.oracle`.
  - `CreateManagerModal` blocks Deploy with a notice when the chain has no oracle.
  - The success screen no longer tells owners to connect an oracle by hand.
- **`src/lib/server/managerMeta.ts`** reads `Liquidity (USD)`, falling back to `Total Value (USD)` for old descriptors, plus `Unclaimed Fees (USD)`.
  - The position count survives when both sums are absent.
  - The OG image shows Positions / Liquidity / Unclaimed fees.
- **`src/lib/data/positionHistory.ts`** decodes the add leg of both `moveLiquidity` overloads (test added).
- **`src/lib/errors.ts`** has copy for the two task_060 errors. The MCP server gets it through `decodeRevert`, which uses the same `REVERT_ABI`.

## Not here (separate tasks)
- The move planner's bridge route and lifting `move_no_shared_currency` in `mcp/write.ts`, plus insight `suggestMove`.
- `useSupportsMove` per implementation.
- Skill docs (`references/errors.md`) rows for the two new errors, with a skill version bump.

## Rollout runbook (deploy day)
1. **Contracts deploy** (a human with keys), per `uniswap-smart-wallet/script/README.md`:
   - `DeployStableLP.s.sol` on 1, 130, 8453 and 42161, plus 1301 if wanted.
   - The live oracle and lens are kept (task_061). New Stable/Volatile impls and the descriptor are auto-allowlisted on the factory, because the broadcaster is its owner.
2. **Sync addresses.** Pull uniswap-smart-wallet master with the new `deployments/*.json`, then run `npm run sync-deployments` on this branch. Check `config/deployments.json` per chain:
   - `impl`/`volatileImpl`/`descriptor` are the new addresses;
   - the old impls moved into `pastImpls`;
   - `oracle` and `lens` are unchanged and non-zero;
   - `cd ../uniswap-smart-wallet && node script/probe/probe_deployment.mjs` exits 0.
3. **Re-sync ABIs if needed.** If the contracts tree moved since `38faa91`, run `npm run sync-abi` again.
4. **Checks**: `npm run lint && npm run typecheck && npm run coverage && npm run build`, plus `mcp`/`insight` typecheck. Then merge to master; CI deploys.
5. **After deploy:**
   - Create a manager on 1301 (or a fork). The predicted address must match the created one, and `oracle()` must equal the chain's oracle.
   - Open `/manager/<chain>/<new>`: the OG image shows Liquidity / Unclaimed fees, and an old manager's card still shows its value.
   - Run a move on a v2.2 Volatile manager and confirm the history shows the destination's entry basket.
   - Trigger an operator error in preflight and check the copy.
6. **Retire the v2.1 impls on the factory** (owner, `setImplementation(old, false)`) once the UI creates on v2.2. Separate step in the contracts runbook.

## Deploy day log (2026-10-21)
- Contracts v2.2.0 deployed from uniswap-smart-wallet `7898d9c` (deployment info `d2adc03`) on 1, 130, 1301, 8453, 42161.
  `probe_deployment.mjs`: every impl, lens, oracle, factory and descriptor in sync, except the 1301 descriptor,
  which was not redeployed on purpose (`descriptor: false` for 1301 in `chain_params.json`).
- Factory allowlist checked with `isImplementation`: v2.2 Stable/Volatile true, v2.1 ones false on all five chains,
  so the prod UI could not create managers until this branch shipped.
- `npm run sync-deployments` and `sync-abi` from `d2adc03`: new `impl`/`volatileImpl`/`descriptor`, old impls in
  `past*Impls`, provenance fields (commit, tag, solc…) carried over; ABIs unchanged since `38faa91`.
- Visual fixtures: 3 new 1301 records for the new Stable impl (landing/pool), recorded live and merged in
  without touching existing records. 44/44.
