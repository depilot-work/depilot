// Ad-hoc screenshotter for any route — for eyeballing UI work, NOT the pixel-diff harness
// (that's visual.spec.ts). Assumes a server is already up on :3210 (or set SHOT_BASE):
//
//   npm run build:e2e && npm run start:e2e      # in one terminal (needs the standalone gate off — default)
//   node e2e/shot.mjs /manager/42161/0x6072…    # in another; PNGs land in e2e/shots/
//
// Pass one or more routes. NEXT_PUBLIC_E2E=1 auto-connects the mock owner wallet, so owner-only
// screens render. Reads are LIVE from chain via /api/rpc (needs the RPC envs in .env), so the script
// waits for network-idle + a settle before capturing.
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const BASE = process.env.SHOT_BASE || "http://localhost:3210";
const OUT = new URL("./shots/", import.meta.url).pathname;
const routes = process.argv.slice(2);
if (routes.length === 0) {
  console.error("usage: node e2e/shot.mjs <route> [route...]   e.g. /manager/42161/0xabc…");
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

// Best-effort connect of the E2E mock wallet so owner-gated screens (deposit/allocate/withdraw/
// operators) render their forms instead of a "Connect a wallet" notice. No-op on public pages.
async function connectMock(page) {
  try {
    const btn = page.getByRole("button", { name: /^connect$/i }).first();
    if (!(await btn.count())) return;
    await btn.click({ timeout: 4_000 });
    await page.waitForTimeout(600);
    const pick = page.getByRole("button", { name: /mock|injected|metamask/i }).first();
    if (await pick.count()) await pick.click({ timeout: 3_000 }).catch(() => {});
    await page.waitForTimeout(1_500);
  } catch {
    /* not connectable on this page — fine */
  }
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 1600 } });
for (const route of routes) {
  const name = route.replace(/[^a-z0-9]+/gi, "_").replace(/^_|_$/g, "") || "root";
  try {
    await page.goto(BASE + route, { waitUntil: "networkidle", timeout: 60_000 });
    await connectMock(page);
    await page.waitForTimeout(4_000); // let client reads (multicall phases) settle
    const file = `${OUT}${name}.png`;
    await page.screenshot({ path: file, fullPage: true });
    console.log(`✓ ${route} → e2e/shots/${name}.png`);
  } catch (e) {
    console.error(`✗ ${route}: ${e.message.split("\n")[0]}`);
  }
}
await browser.close();
