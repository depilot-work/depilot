// Drives the app through the traffic-generating scenarios task_046 needs to size a method allowlist
// and a rate limit. NOT part of the test suite — a measurement rig, run by hand:
//
//   RPC_METRICS_LOG=/tmp/rpc.jsonl npm run start:e2e     # server must have the env set
//   node e2e/rpc-scenarios.mjs                           # then: node scripts/rpc-stats.mjs /tmp/rpc.jsonl
//
// Every scenario gets a FRESH browser context, because the number that matters for a per-IP limiter
// is the cold-load burst a first-time visitor produces, not the warm steady state a cache serves.
// Phase boundaries are printed with epoch timestamps so traffic can be attributed after the fact.

import { chromium } from "@playwright/test";

const BASE = process.env.SHOT_BASE || "http://localhost:3210";
// Overridable, and it matters for the history scenario: the default is a mainnet manager where the
// "Load history" button does not exist, so that scenario prints "no Load history button" and measures
// nothing. A before/after comparison has to drive the SAME position — e.g.
// RPC_SCENARIO_CHAIN=42161 RPC_SCENARIO_MANAGER=0x60723973ABF3BBC2ce7EB4400B728390D55e264b.
const MANAGER = process.env.RPC_SCENARIO_MANAGER || "0xb70Ec5C94a352646B210BC1c538B151Aa24D1E0D";
const CHAIN = process.env.RPC_SCENARIO_CHAIN || "1";
const POOL_ID = "0x0fb0e40cec3bb23e13abc585958a93c796fbea56955e19a23727a716a0423239";
const M = `${BASE}/manager/${CHAIN}/${MANAGER}`;

const marks = [];
const mark = (name) => {
  const t = Date.now();
  marks.push({ name, t });
  console.log(`[phase] ${t} ${name}`);
};

async function settle(page, ms = 6000) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(ms); // polling + late fan-out land after networkidle
}

async function connect(page) {
  const btn = page.getByRole("button", { name: /^connect$/i }).first();
  if (await btn.count()) {
    await btn.click({ timeout: 4000 }).catch(() => {});
    await page.waitForLoadState("networkidle").catch(() => {});
  }
}

// One scenario = one fresh context = one cold load.
async function scenario(browser, name, fn) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  mark(`begin ${name}`);
  try {
    await fn(page);
  } catch (e) {
    console.log(`  ! ${name}: ${e.message.split("\n")[0]}`);
  }
  mark(`end ${name}`);
  await ctx.close();
  await new Promise((r) => setTimeout(r, 2500)); // quiet gap so phases are separable in the log
}

const browser = await chromium.launch();

// --- read-only screens, each a cold load -------------------------------------------------------
await scenario(browser, "landing", async (p) => {
  await p.goto(`${BASE}/`);
  await settle(p, 3000);
});

await scenario(browser, "app-manager-list", async (p) => {
  await p.goto(`${BASE}/app`);
  await connect(p);
  await settle(p, 12_000); // the per-card fan-out; the worst legitimate burst in the product
});

await scenario(browser, "manager-portfolio", async (p) => {
  await p.goto(`${M}?mode=advanced`);
  await connect(p);
  await settle(p, 12_000); // this screen also polls (refetchInterval 30s)
});

await scenario(browser, "manager-portfolio-poll-90s", async (p) => {
  await p.goto(`${M}?mode=advanced`);
  await connect(p);
  await settle(p, 90_000); // three poll cycles: the steady-state rate, not the cold burst
});

for (const tab of ["deposit", "allocate", "withdraw", "operators"]) {
  await scenario(browser, `manager-${tab}`, async (p) => {
    await p.goto(`${M}/${tab}?mode=advanced`);
    await connect(p);
    await settle(p, 10_000);
  });
}

// Renamed from create-stable / create-volatile deliberately: the wizard is a modal on /app now, so
// these numbers include the manager-list fan-out on top of discovery and are NOT comparable to the
// old standalone-page runs. The modal only mounts after connect(), so the settle covers both.
await scenario(browser, "app-create-stable", async (p) => {
  await p.goto(`${BASE}/app?create=stable&mode=advanced`);
  await connect(p);
  await settle(p, 12_000);
});

await scenario(browser, "app-create-volatile", async (p) => {
  await p.goto(`${BASE}/app?create=volatile&mode=advanced`);
  await connect(p);
  await settle(p, 12_000);
});

await scenario(browser, "pool-page", async (p) => {
  await p.goto(`${BASE}/pool/1/${POOL_ID}`);
  await settle(p, 6000);
});

// --- interactions the visual suite never reaches ------------------------------------------------
await scenario(browser, "allocate-optimize", async (p) => {
  await p.goto(`${M}/allocate?mode=advanced`);
  await connect(p);
  await settle(p, 8000);
  const opt = p.getByRole("button", { name: /optimi[sz]e/i }).first();
  if (await opt.count()) {
    await opt.click().catch(() => {});
    await settle(p, 6000);
  } else {
    console.log("  (no Optimize button — nothing idle to allocate?)");
  }
});

await scenario(browser, "position-history", async (p) => {
  await p.goto(`${M}?mode=advanced`);
  await connect(p);
  await settle(p, 10_000);
  // The heaviest read path in the product: block search + chunked getLogs + tx decode.
  const load = p.getByRole("button", { name: /load history/i }).first();
  if (await load.count()) {
    await load.click().catch(() => {});
    // 45s, not 25s: once requests are paced, late ones land after a shorter window closes the
    // context and go uncounted — which would read as an improvement rather than a delay.
    await settle(p, 45_000);
  } else {
    console.log("  (no Load history button — stable manager, or no open position?)");
  }
});

await scenario(browser, "withdraw-flow-preview", async (p) => {
  await p.goto(`${M}/withdraw?mode=advanced`);
  await connect(p);
  await settle(p, 8000);
  const amt = p.locator('input[inputmode="decimal"]').first();
  if (await amt.count()) {
    await amt.fill("1").catch(() => {});
    await settle(p, 6000);
  }
});

await browser.close();

console.log("\n[phases]");
for (const m of marks) console.log(`${m.t}\t${m.name}`);
