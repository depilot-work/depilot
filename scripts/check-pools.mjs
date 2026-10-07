#!/usr/bin/env node
// Regression sweep over the create-wizard's pool discovery: every supported chain × both manager
// products. Prints the matrix and exits non-zero when a combination that should be populated comes
// back empty.
//
//   npm run check:pools                                  # against a local `npm run dev`
//   npm run check:pools -- --base=https://unisafe.envelop.is
//
// Non-empty is not enough: on 2026-09-22 every chain was green while the Ethereum volatile shelf
// opened with USDC/1xUSDC at "$1 000 049 998" — a token no price source knows (task_126). So the
// first row is judged too: at least one side must be priced by the product's own /api/prices/<chain>
// — the shelf values a pair by its priced side since task_126, so USDC/OUSD with no OUSD price is a
// real $10M pool, not a defect — and it must not claim more than $500M, which no hookless V4 pool
// holds (that is what catches 1xUSDC, whose USDC side is priced).
//
// Deliberately NOT wired into CI: it talks to Uniswap's explore gateway, which flaps (Base has been
// observed serving 94 V4 pools and then 0 within the hour). Run it before a release, or on a timer
// with an alert, not as a merge gate.

const args = process.argv.slice(2);
const base = (args.find((a) => a.startsWith("--base=")) ?? "--base=http://localhost:3000").slice(7).replace(/\/$/, "");

// expect: "pools" — must be non-empty; "empty" — legitimately has none, flag it if pools appear.
const CASES = [
  { chainId: 1, name: "Ethereum", stable: "pools", volatile: "pools" },
  { chainId: 130, name: "Unichain", stable: "pools", volatile: "pools" },
  { chainId: 42161, name: "Arbitrum", stable: "pools", volatile: "pools" },
  // Base has hookless stable/stable V4 pools now — 8 on the subgraph (task_158), 1–2 when the shelf
  // falls to the gateway. Volatile depends on an upstream that intermittently returns no V4 at all.
  { chainId: 8453, name: "Base", stable: "pools", volatile: "pools" },
  // Testnet: no discovery source at all — the wizard forces the Manual tab.
  { chainId: 1301, name: "Unichain Sepolia", stable: "empty", volatile: "empty" },
];

// Native ETH is priced by the chain's WETH, as the app does (config/tokens.ts WETH_BY_CHAIN).
const WETH = {
  1: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  8453: "0x4200000000000000000000000000000000000006",
  42161: "0x82af49447d8a07e3bd95bd0d56f35241523fbab1",
  130: "0x4200000000000000000000000000000000000006",
  1301: "0x4200000000000000000000000000000000000006",
};
const NATIVE = "0x0000000000000000000000000000000000000000";
const MAX_FIRST_ROW_TVL_USD = 5e8;

const priceMaps = new Map();
function pricesFor(chainId) {
  if (!priceMaps.has(chainId)) {
    priceMaps.set(
      chainId,
      fetch(`${base}/api/prices/${chainId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => (j && j.prices && Object.keys(j.prices).length ? j.prices : null))
        .catch(() => null),
    );
  }
  return priceMaps.get(chainId);
}

/** Why the shelf's first row is not believable, or null. `prices` null = the price half is skipped. */
function firstRowProblem(chainId, row, prices) {
  const tvl = Number(row.tvlUsd);
  if (tvl > MAX_FIRST_ROW_TVL_USD) return `first row claims ${fmtUsd(tvl)}`;
  if (!prices) return null;
  const priced = (a) => {
    const key = String(a).toLowerCase() === NATIVE ? WETH[chainId] : String(a).toLowerCase();
    return key !== undefined && prices[key] > 0;
  };
  const unpriced = [
    [row.currency0, row.symbol0],
    [row.currency1, row.symbol1],
  ].filter(([a]) => !priced(a));
  return unpriced.length === 2 ? `first row has no price in /api/prices/${chainId}: ${unpriced.map(([, s]) => s).join(", ")}` : null;
}

function fmtUsd(v) {
  return Number.isFinite(Number(v)) ? `$${Math.round(Number(v)).toLocaleString("en-US")}` : "$?";
}

async function probe(chainId, stableOnly) {
  const url = `${base}/api/pools/${chainId}?stableOnly=${stableOnly}`;
  try {
    const res = await fetch(url);
    const json = await res.json().catch(() => ({}));
    return {
      ok: res.ok,
      status: res.status,
      source: json.source ?? "?",
      stale: json.stale === true,
      pools: Array.isArray(json.pools) ? json.pools : [],
      error: json.error,
    };
  } catch (e) {
    return { ok: false, status: 0, source: "unreachable", stale: false, pools: [], error: e.message };
  }
}

const pad = (s, n) => String(s).padEnd(n);
let failures = 0;

console.log(`pool discovery @ ${base}\n`);
console.log(`${pad("chain", 18)} ${pad("product", 9)} ${pad("source", 10)} ${pad("pools", 6)} verdict`);
console.log("-".repeat(72));

for (const c of CASES) {
  for (const product of ["stable", "volatile"]) {
    const r = await probe(c.chainId, product === "stable");
    const n = r.pools.length;
    const expect = c[product];
    let verdict;
    if (!r.ok) {
      verdict = `FAIL http ${r.status}${r.error ? ` — ${r.error}` : ""}`;
      failures++;
    } else if (expect === "pools" && n === 0) {
      verdict = "FAIL — expected pools, got none";
      failures++;
    } else if (expect === "empty" && n > 0) {
      verdict = `note — expected none, got ${n} (update the expectation?)`;
    } else {
      verdict = "ok";
      if (n > 0) {
        const prices = await pricesFor(c.chainId);
        const problem = firstRowProblem(c.chainId, r.pools[0], prices);
        if (problem) {
          verdict = `FAIL — ${problem}`;
          failures++;
        } else if (!prices) {
          verdict = "ok (first row not price-checked: /api/prices unavailable)";
        }
      }
    }
    if (r.stale) verdict += " [stale fallback — upstream is down]";
    const top = n ? ` ${r.pools[0].symbol0}/${r.pools[0].symbol1} ${fmtUsd(r.pools[0].tvlUsd)}` : "";
    console.log(`${pad(c.name, 18)} ${pad(product, 9)} ${pad(r.source, 10)} ${pad(n, 6)} ${verdict}${top}`);
  }
}

console.log("");
if (failures) {
  console.error(`${failures} combination(s) empty, failing, or led by an implausible pool.`);
  process.exit(1);
}
console.log("All chains offer pools where they should.");
