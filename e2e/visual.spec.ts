import { test, expect, type Page } from "@playwright/test";

// Baseline UI screenshots. Volatile bits (live financial numbers, the pulsing status dot, external
// token icons, the on-chain NFT image) are masked or blocked so the diff reflects LAYOUT changes only
// — exactly what the audit refactors (tasks 001–009) must not break.

const MANAGER = "0xb70Ec5C94a352646B210BC1c538B151Aa24D1E0D";
const POOL_ID = "0x0fb0e40cec3bb23e13abc585958a93c796fbea56955e19a23727a716a0423239"; // USDC/USDT (a manager position; salt == poolId)

// route id → path (mode is appended per test)
const ROUTES: Record<string, string> = {
  landing: "/",
  app: "/app",
  create: "/create",
  "create-volatile": "/create/volatile",
  "manager-portfolio": `/manager/1/${MANAGER}`,
  "manager-allocate": `/manager/1/${MANAGER}/allocate`,
  "manager-deposit": `/manager/1/${MANAGER}/deposit`,
  "manager-withdraw": `/manager/1/${MANAGER}/withdraw`,
  "manager-operators": `/manager/1/${MANAGER}/operators`,
  "manager-recenter": `/manager/1/${MANAGER}/recenter`,
  "manager-oracle": `/manager/1/${MANAGER}/oracle`,
  pool: `/pool/1/${POOL_ID}`,
  position: `/position/1/${MANAGER}/${POOL_ID}`,
};

const MODES = ["retail", "advanced"] as const;

// CSS that neutralizes every animation/transition so screenshots are frame-stable.
const FREEZE_CSS = `*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}`;

async function prepare(page: Page) {
  // Block external token-icon CDN → deterministic letter-badge fallbacks.
  await page.route(/token-icons\.llamao\.fi/, (r) => r.abort());
}

async function snap(page: Page, id: string, path: string, mode: string) {
  const sep = path.includes("?") ? "&" : "?";
  await page.goto(`${path}${sep}mode=${mode}`, { waitUntil: "networkidle" });
  // Connect the mock wallet (fresh context each test → click the header Connect; the mock connects
  // instantly with no popup) so wallet-gated + owner-only screens render.
  const connect = page.getByRole("button", { name: "Connect", exact: true });
  if (await connect.isVisible().catch(() => false)) {
    await connect.click();
    await page.waitForLoadState("networkidle").catch(() => {});
  }
  // Let ModeProvider apply ?mode + on-chain data settle after connect.
  await page.waitForTimeout(3000);
  await page.addStyleTag({ content: FREEZE_CSS });
  await expect(page).toHaveScreenshot(`${id}-${mode}.png`, {
    fullPage: true,
    mask: [
      page.locator(".dot-live"), // pulsing status dot (Header, operators rows, in-range)
      page.locator(".num"), // all tabular-mono numbers (TVL / APR / amounts / age / addresses / version)
      page.locator("img"), // token icons (CDN) + on-chain NFT data-URI SVG
    ],
    maskColor: "#1D222C",
  });
}

test.beforeEach(async ({ page }) => {
  await prepare(page);
});

for (const [id, path] of Object.entries(ROUTES)) {
  for (const mode of MODES) {
    test(`${id} · ${mode}`, async ({ page }) => {
      await snap(page, id, path, mode);
    });
  }
}
