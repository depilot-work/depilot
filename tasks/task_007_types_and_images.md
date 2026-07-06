# task_007 — Type the log decoders + next/image for static assets

**Priority:** Low · **Effort:** S · **Audit:** C6 / C2 (`docs/audit-nextjs.md`)

## Problem
- **C6** — `as any` (6×) for untyped event-arg extraction in `lib/data/operators.ts:39-40` and
  `lib/data/managers.ts:49-52` (`(l as any).args.*`).
- **C2** — 9 `<img>` usages, each with `eslint-disable @next/next/no-img-element`. Some are legitimately
  raw (on-chain data-URI SVG NFT; CDN token icons with `onError` fallback); the static local assets are not.

## Do
- Type the decoders via viem `parseAbiItem` + `decodeEventLog` generics (or a narrow typed helper);
  remove the `as any` casts.
- Convert the **static local** assets to `next/image`: chain logos (`page.tsx:57`), `envelop.svg`
  (`Header`), any other `/public` images. **Keep** the data-URI NFT (`manager/page:101`,
  `ManagerNft`) and CDN-fallback `TokenIcon`/`NetworkSelector`/`ManagerCard` as `<img>`, but add a
  short comment on each explaining why (and keep the scoped eslint-disable once ESLint runs — task_001).

## Acceptance
- No `as any` in the log decoders. Static assets served via `next/image`; remaining `<img>` are documented.
