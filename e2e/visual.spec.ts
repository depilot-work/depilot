import { test, expect, type Page } from "@playwright/test";
import { installApiFixtures, RECORDING, type Fixtures } from "./apiFixtures";

// Baseline UI screenshots. Volatile bits (live financial numbers, the pulsing status dot, external
// token icons, the on-chain NFT image) are masked or blocked so the diff reflects LAYOUT changes only
// — exactly what the audit refactors (tasks 001–009) must not break.

const MANAGER = "0xb70Ec5C94a352646B210BC1c538B151Aa24D1E0D";
const POSITIONS_MANAGER = "0xa3d8edf658409b0cf43b5ab5d95d5f749489bb04";
const POOL_ID = "0x0fb0e40cec3bb23e13abc585958a93c796fbea56955e19a23727a716a0423239"; // USDC/USDT (a manager position; salt == poolId)

// route id → path (mode is appended per test)
const ROUTES: Record<string, string> = {
  landing: "/",
  // The Think Tank shelf (task_223) — server-rendered from src/lib/data/__fixtures__/think-tank-shelf.json
  // under NEXT_PUBLIC_E2E=1, so it asks the browser-side fixtures for nothing. The landing's row above
  // the Hero comes from the same file.
  strategies: "/strategies",
  // The newcomer wizard (task_243): the dialog on its first question, and the results for one set of
  // answers — both opened by the #start link, from the fixture shelf's profiles.
  "landing-start": "/#start",
  "landing-start-results": "/#start?who=self&risk=balanced&goal=cash_flow&asset=ETH",
  // One strategy's page (task_225): its template from __fixtures__/think-tank-managers/, also server-side.
  strategy: "/strategies/btc-volatility-range-3sigma--wbtc-usdc-3000-ethereum",
  app: "/app",
  // The create wizard is a modal on /app now, opened by the same ?create= deep link the landing CTAs
  // use — snap() connects the mock wallet, which is what lets it open. The mock connects on the first
  // supported chain (Unichain Sepolia), which has no pool index, so step 1 and the Manual tab it opens
  // into are deterministic; steps 2-4 need clicks and live discovery, and stay uncovered.
  "app-create-stable": "/app?create=stable",
  "app-create-volatile": "/app?create=volatile",
  // "Use this strategy" (task_225). The mock wallet is on Unichain Sepolia and the strategy on Ethereum,
  // so this is the switch-network notice; the template is GET /api/strategies/<slug> in the fixtures.
  "app-strategy": "/app?strategy=btc-volatility-range-3sigma--wbtc-usdc-3000-ethereum",
  "manager-portfolio": `/manager/1/${MANAGER}`,
  // The owner's manager above holds no positions, so its portfolio never shows a position card. This
  // Arbitrum Volatile manager held two when the fixtures were recorded (task_185): the cards, their
  // details chevron and the "Expand all" row are covered here.
  "manager-positions": `/manager/42161/${POSITIONS_MANAGER}`,
  "manager-allocate": `/manager/1/${MANAGER}/allocate`,
  "manager-deposit": `/manager/1/${MANAGER}/deposit`,
  "manager-withdraw": `/manager/1/${MANAGER}/withdraw`,
  "manager-operators": `/manager/1/${MANAGER}/operators`,
  pool: `/pool/1/${POOL_ID}`,
  // Hard-coded chart models, no live data — see src/app/(app)/(e2e)/charts/page.tsx. This is the only route
  // whose plot interiors are NOT masked below, and therefore the only pixel coverage the chart
  // geometry has. E2E-gated, so it 404s in a production build.
  //
  // Its `retail` and `advanced` baselines are byte-identical by construction (the gallery renders
  // fixtures, not mode-dependent UI) — that is expected, not a bug, and a divergence between them
  // means something mode-aware leaked into a chart component.
  charts: "/charts",
};

const MODES = ["retail", "advanced"] as const;

// CSS that neutralizes every animation/transition so screenshots are frame-stable.
const FREEZE_CSS = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}`;

async function prepare(page: Page): Promise<Fixtures> {
  // Block external token-icon CDN → deterministic letter-badge fallbacks.
  await page.route(/token-icons\.llamao\.fi/, (r) => r.abort());
  // Everything the screens ask our own API for comes from e2e/fixtures/visual-api.json (task_096).
  // Re-record after a change that alters what the screens request: VISUAL_RECORD=1 npm run test:visual
  return installApiFixtures(page);
}

// `variant` is a state the route only reaches through a click (task_185): it runs after the data has
// settled and names the baseline `<id>-<mode>-<variant.name>`.
type Variant = { name: string; act: (page: Page) => Promise<void> };

async function snap(page: Page, id: string, path: string, mode: string, maskPlots = true, variant?: Variant) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await page.goto(`${path}${sep}mode=${mode}`, { waitUntil: "networkidle" });
  // A deleted route still renders — as not-found.tsx — and a screenshot of it is a perfectly stable
  // baseline. Three routes were being "covered" that way after recenter and oracle became modals.
  expect(res?.status(), `${path} did not resolve — is the route still there?`).toBeLessThan(400);
  // Connect the mock wallet (fresh context each test → click the header Connect; the mock connects
  // instantly with no popup) so wallet-gated + owner-only screens render.
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  if (await connect.isVisible().catch(() => false)) {
    await connect.click();
    await page.waitForLoadState("networkidle").catch(() => {});
  }
  // Let ModeProvider apply ?mode + on-chain data settle after connect.
  await page.waitForTimeout(3000);
  // Recording only: let the late fan-out (per-pool APR after the cards mount) land before the test
  // ends, so the store is the full set of what a screen asks for.
  if (RECORDING) await page.waitForLoadState("networkidle").catch(() => {});
  if (variant) {
    await variant.act(page);
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.waitForTimeout(1500);
  }
  await page.addStyleTag({ content: FREEZE_CSS });
  await expect(page).toHaveScreenshot(`${id}-${mode}${variant ? `-${variant.name}` : ""}.png`, {
    fullPage: true,
    mask: [
      page.locator(".dot-live"), // pulsing status dot (Header, operators rows, in-range)
      page.locator(".num"), // all tabular-mono numbers (TVL / APR / amounts / age / addresses / version)
      page.locator("img"), // token icons (CDN) + on-chain NFT data-URI SVG
      // Chart interiors are geometry driven by live ticks/prices/amounts, so they move between runs.
      // Masking them keeps the plot box's position and size under regression while letting its
      // contents vary. The interiors themselves are covered by the `charts` fixture route, which is
      // the one place this mask is skipped.
      ...(maskPlots ? [page.locator("[data-chart-plot]")] : []),
    ],
    maskColor: "#1D222C",
  });
}

let fixtures: Fixtures;
test.beforeEach(async ({ page }) => {
  fixtures = await prepare(page);
});
test.afterEach(async () => {
  if (!fixtures) return; // the browser never launched; there is nothing to flush or to judge
  await fixtures.flush();
  // A miss means the screen rendered without data it asked for — a quiet empty state is the exact
  // failure this suite used to hide. Fail loudly and say what to re-record.
  if (!RECORDING) {
    expect(fixtures.misses, `requests with no fixture — re-record with VISUAL_RECORD=1 npm run test:visual`).toEqual([]);
  }
});

for (const [id, path] of Object.entries(ROUTES)) {
  for (const mode of MODES) {
    test(`${id} · ${mode}`, async ({ page }) => {
      await snap(page, id, path, mode, id !== "charts");
    });
  }
}

// task_185: in Lite, one position opened from its own chevron — the per-card details, the bottom
// "Hide details" button and the "Collapse all"/"Expand all" label, with the global mode untouched.
test("manager-positions · retail · expanded", async ({ page }) => {
  await snap(page, "manager-positions", ROUTES["manager-positions"], "retail", true, {
    name: "expanded",
    act: async (p) => {
      const chevron = p.getByRole("button", { name: /^Show details for / }).first();
      await chevron.click();
      await expect(p.getByRole("button", { name: /^Hide details for / }).first()).toHaveAttribute("aria-expanded", "true");
      // The click scrolled the card into view; a full-page capture would then paint the sticky
      // header half-way down the page.
      await p.evaluate(() => window.scrollTo(0, 0));
    },
  });
});
