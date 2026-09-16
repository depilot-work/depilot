# Visual regression (Playwright)

Baseline screenshots of the key routes so the audit refactors (`tasks/task_001..009`) can be verified
to **not break the layout**. Diffs are pixel-based and tolerant of internal DOM refactors.

## How it works

- `playwright.config.ts` builds a production bundle with `NEXT_PUBLIC_E2E=1` +
  `NEXT_PUBLIC_DEFAULT_CHAIN_ID=1` and serves it on `:3210`.
- `NEXT_PUBLIC_E2E=1` swaps the wagmi connector for a **mock** auto-connected as a real manager owner
  (`0xB72993…`, owner of `0xb70Ec5…`) — see `src/lib/wagmi.ts`. This unlocks wallet-gated and
  owner-only screens for capture. **No transactions are signed; it is render-only.** The flag is off
  in normal/prod builds.
- Everything the browser asks our own API for — JSON-RPC through `/api/rpc/<chain>`, `/api/managers`,
  `/api/prices`, `/api/pool/…`, `/api/tokens` — is answered from **recorded fixtures**
  (`e2e/fixtures/visual-api.json`, see `e2e/apiFixtures.ts`; task_096). A screenshot therefore
  depends on the code, not on what the owner's manager holds today. A request with no fixture
  **fails the test** and names the key. Volatile values are still neutralized: animations frozen,
  external token icons blocked, `.dot-live` / `.num` / `img` **masked**.
- **Re-record** after a change that alters what a screen requests (a new read, a new route):
  `VISUAL_RECORD=1 npm run test:visual` (or the same env passed to the docker command from
  `e2e/run-in-image.mjs`) — forwards to the live server, stores the answers, then re-baseline with
  `npm run test:visual:ci:update`. Recording needs the RPC URLs in `.env`; replay needs nothing.
- Still live: what the **server** renders on its own — the pool page (`/pool/…`) reads the subgraph
  and the gateway during SSR, which `page.route` cannot see. Its numbers are masked; its shape
  (full card vs the partial fallback) follows the upstream of the day.

## Commands

```bash
npm run test:visual            # fast local check against the committed baselines
npm run test:visual:ci         # the verdict: same container image CI judges with
npm run test:visual:ci:update  # re-capture baselines (after an intended visual change)
npx playwright show-report     # open the HTML diff report after a failure
```

First-time setup for the local run: `npx playwright install chromium`. The `:ci` variants need a
local docker daemon and nothing else.

### The suite needed RPC credentials, and silently lied without them (history; fixtures since task_096)

The screens render **live** data through `/api/rpc`. With no upstream configured, every one of them
renders its empty state instead — and the diff is then enormous and completely uninformative.

The first CI run of the `visual` job failed **34 of 44** tests this way, including routes nobody had
touched, e.g.

```
Expected an image 1280px by 996px, received 1280px by 995px. 176038 pixels (ratio 0.14) are different.
```

Locally the suite picks the RPC URLs up from `.env`, which is why the same code passed on a
workstation and failed in CI, where no `.env` exists. Hiding `.env` from a local run reproduces the
CI result exactly — worth remembering as the diagnostic, because the symptom (every screen slightly
the wrong height) looks like a rendering-environment problem and is not one.

`.gitlab-ci.yml` therefore passes `MAINNET_RPC_URL`, `UNICHAIN_RPC_URL`,
`UNICHAIN_SEPOLIA_RPC_URL`, `ARBITRUM_RPC_URL`, `BASE_RPC_URL` and `THEGRAPH_API_KEY` into the
container. A new chain in the suite's routes needs its variable added there too.

`npm run test:visual:ci` runs the suite in the same image CI uses, mounting your `.env` — the fastest
way to reproduce a CI-only failure before pushing again.

## Workflow for the audit tasks

1. Baselines are committed under `e2e/visual.spec.ts-snapshots/`.
2. After finishing a task (001–009): `npm run test:visual`. Green → layout preserved.
3. Red → open the report; if the change is **unintended**, fix it; if **intended** (e.g. a deliberate
   redesign), re-baseline with `test:visual:update` and review the PNG diff in the PR.

## Caveats

- Baselines are tied to the **recorded state** of `0xb70Ec5…` in `e2e/fixtures/visual-api.json`,
  not to the chain. Mutating the manager changes nothing until someone re-records.
- Recording (not replay) requires `MAINNET_RPC_URL` in `.env` (the `/api/rpc/1` proxy target).

## Ad-hoc screenshots (`e2e/shot.mjs`)

For eyeballing UI work on any screen (not a pixel diff — that's `visual.spec.ts`). Since the standalone
output is now gated (Docker only), `next start` serves a local build correctly:

```bash
npm run build:e2e && npm run start:e2e     # terminal 1 (server on :3210)
npm run shot -- /manager/42161/0xMANAGER   # terminal 2 → PNG in e2e/shots/ (gitignored)
npm run shot -- / "/app?create=volatile" /manager/…/withdraw   # several routes at once
```

The helper auto-connects the E2E mock owner wallet so owner-gated screens (deposit/allocate/withdraw/
operators) render. Reads are live from chain, so `.env` RPC keys must be set. Override the target with
`SHOT_BASE=http://host:port`.
