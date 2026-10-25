# task_208 — audit gate red on 2026-10-25: next RCE, zod, body-parser

## Symptom
Pipeline #420 (master 9364d8e, task_199) failed in `test` at `scripts/audit-gate.mjs`: new advisories
published the same day.

## Evidence
- `next` 16.0.0–16.4.0 — critical, unauthenticated RCE in image optimization (GHSA-2464-fhr4-w9xw,
  GHSA-p3m5-59mp-jv5r, GHSA-673q-mjm6-r5xr).
- `zod` < 4.6.6 — memory exhaustion (GHSA-mrhx-c7xc-m3w5): root (zod 3 under the wagmi 2 wallet
  connectors), `mcp/` and `insight/` (4.4.3).
- `body-parser` 2.0–2.3, `fast-uri`, `ip-address` under the MCP SDK in `mcp/` and `insight/`.
- `viem` ≤ 2.49.3 and `abitype` ≤ 1.0.9 nested under `@walletconnect/*`, `@reown/*`, `@coinbase/cdp-sdk`.

## Fix
- `next`, `@next/third-parties`, `eslint-config-next` → 16.4.3.
- `mcp/`, `insight/`: zod 4.6.7 (exact pin), `npm audit fix` for body-parser / fast-uri / ip-address.
- Root `overrides`: `viem: $viem`, `abitype: ^1.2.3` — the nested copies collapse onto the app's.
- zod 3 has no fixed release; it is used by the wagmi 2 connectors on their own config. Accepted in
  `audit-gate.mjs` with the names flagged only through it, cleared by the wagmi 2 → 3 migration
  (hygiene.md §7), like axios and ws before.

## Verified
lint, typecheck, coverage (2082), Next build, mcp/insight builds, keystore selftest (ox 0.14.57 in the
bundle now), visual 50/50, audit gate green.
