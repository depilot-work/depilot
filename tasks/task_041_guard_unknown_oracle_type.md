# task_041 — Stop guessing "stable" for an oracle type we do not know

## Why

`productFromOracleType` returned `"stable"` for **any** tag that was not 3001:

```ts
export function productFromOracleType(n: bigint | number): Product {
  return BigInt(n) === ORACLE_TYPE.volatile ? "volatile" : "stable";
}
```

That was safe only while exactly two products existed. It no longer is:
`uniswap-smart-wallet` task_043 adds a third implementation, `OpenVolatileLPManager`, with
`ORACLE_TYPE 3002` (the Volatile model with the hook gate lifted). A 3002 manager reaching this function
would be reported as stable, which means the **Stable UI and the Stable ABI** — so `allocate` would be
encoded against the wrong tuple. A manager we cannot identify has to be dropped, not approximated.

Found while planning task_043, before any 3002 manager exists. Shipping the guard first means the
contract side can be deployed without the frontend mislabelling anything in the window before full
third-product support lands.

## What changed

**`src/lib/product.ts`** — the return type is now `Product | undefined`, and an unrecognised tag returns
`undefined`.

**`src/lib/data/envelopOracle.ts`** — the mapping is now *the filter*. It used to keep its own tag
allowlist:

```ts
if (tag !== ORACLE_TYPE.stable && tag !== ORACLE_TYPE.volatile) continue;
...
product: productFromOracleType(tag),
```

which is two definitions of "a tag this build supports" that have to be kept in step. Now:

```ts
const product = productFromOracleType(oracleType);
if (product === undefined) continue;
...
product,
```

Same behaviour, one source of truth, and it is what resolves the only type error the change produced
(`OracleManager.product` is required, so TS could not see that the tag check had already narrowed it).
The `ORACLE_TYPE` import became dead here and was removed — eslint did not flag it.

**No other call site needed touching**, which was worth verifying rather than assuming:

- `src/lib/data/managers.ts:56` (`decodeDeployment`) — `DiscoveredManager.product` is already optional, so
  `undefined` type-checks. Better, it now behaves correctly: the `if (m.product) return m;` shortcut at
  `:173` no longer fires for an unknown tag, so the row falls through to the on-chain `ORACLE_TYPE`
  allowlist at `:181`, which returns `null`, and it is filtered out at `:189`. Previously a 3002
  deployment log short-circuited there *as stable* and never reached that check.
- `src/hooks/useProduct.ts:20` — already typed `Product | undefined`.
- `abiForProduct` — has no callers at all today; left in place (still typed on a non-null `Product`, so a
  caller must resolve the product before asking for an ABI) because the full third-product task needs
  exactly it.

## Tests

- **`src/lib/product.test.ts`** (new) — the two known tags map; 3002, 2002 (an older v2 smart wallet), 0
  and a large tag all return `undefined`. The comment names the regression so the next person does not
  "simplify" the fallback back in.
- **`src/lib/data/envelopOracle.test.ts`** — a 3002 row is dropped rather than mislabelled, alongside the
  existing case that drops 2002 smart wallets.

`npm run lint`, `npm run typecheck` clean. `npm run test:run`: **606 passed** (was 603). `npm run coverage`
clears the gate at 88.31%.

## Not this task

Full support for a third product — a third member of `Product`, `openImpl` in `config/deployments.json`
and `lib/contracts.ts`, the `useManagers` impl filter, `CreateManagerModal`, `mcp/setup.ts`, a generated
ABI file — is ~15 files and belongs on its own. Until then a 3002 manager is *invisible* in this UI, which
is the correct failure mode: absent beats wrong.
