#!/usr/bin/env node
// Regression sweep over the create-wizard's pool discovery: every supported chain × both manager
// products. Prints the matrix and exits non-zero when a combination that should be populated comes
// back empty.
//
//   npm run check:pools                                  # against a local `npm run dev`
//   npm run check:pools -- --base=https://unisafe.envelop.is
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
  // Base's only stable/stable V4 pools are hook-managed, so a hookless-only product has nothing to
  // offer there. Volatile depends on an upstream that intermittently returns no V4 at all.
  { chainId: 8453, name: "Base", stable: "empty", volatile: "pools" },
  // Testnet: no discovery source at all — the wizard forces the Manual tab.
  { chainId: 1301, name: "Unichain Sepolia", stable: "empty", volatile: "empty" },
];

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
    }
    if (r.stale) verdict += " [stale fallback — upstream is down]";
    const top = n ? ` ${r.pools[0].symbol0}/${r.pools[0].symbol1}` : "";
    console.log(`${pad(c.name, 18)} ${pad(product, 9)} ${pad(r.source, 10)} ${pad(n, 6)} ${verdict}${top}`);
  }
}

console.log("");
if (failures) {
  console.error(`${failures} combination(s) empty or failing.`);
  process.exit(1);
}
console.log("All chains offer pools where they should.");
