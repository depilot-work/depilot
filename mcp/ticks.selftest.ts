import { rangeAroundTick as uiRangeAroundTick } from "@/lib/data/pools";
import { rangeAroundTick, usableSpacing } from "./ticks.js";

// `ticks.ts` is a deliberate copy of the frontend's `rangeAroundTick` — importing it from
// `src/lib/data/pools.ts` would pull the subgraph client into the published bundle. The copy's header
// asks the reader to "keep the two in sync", and that request was not honoured: the frontend gained a
// `usableSpacing` guard (after a tickSpacing of 0 made every tick NaN and `BigInt(NaN)` threw a
// RangeError inside viem's int24 encoder) that the copy never got — while this server's tickSpacing
// arrives from a model, not from a validated pool row.
//
// So the "keep in sync" comment is mechanized here instead of trusted. This test imports both and
// asserts they agree; it runs as part of `npm run selftest`, which CI invokes.

let failures = 0;

function check(name: string, ok: boolean, detail?: string) {
  if (ok) {
    console.log(`  ok   ${name}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

// Spacings and ticks that actually occur, plus the inputs that used to break the copy.
const SPACINGS = [1, 10, 60, 200, 0, -1, 0.5, NaN];
const TICKS = [0, 1, -1, 60, -276_324, 887_220, -887_220, NaN, Infinity];

console.log("rangeAroundTick: mcp copy vs frontend original");
for (const spacing of SPACINGS) {
  for (const tick of TICKS) {
    const mine = rangeAroundTick(spacing, tick);
    const theirs = uiRangeAroundTick(spacing, tick);
    check(
      `spacing=${spacing} tick=${tick}`,
      mine.tickLower === theirs.tickLower && mine.tickUpper === theirs.tickUpper,
      `mcp ${JSON.stringify(mine)} vs ui ${JSON.stringify(theirs)}`,
    );
  }
}

console.log("\nthe guard itself");
// The degenerate {0,0} is deliberately NOT a valid range: isValidPoolConfig rejects it, so a caller
// that skips validation fails loudly rather than encoding NaN into calldata.
for (const bad of [0, -1, 0.5, NaN]) {
  const r = rangeAroundTick(bad, 100);
  check(`spacing=${bad} → degenerate {0,0}`, r.tickLower === 0 && r.tickUpper === 0, JSON.stringify(r));
  check(`usableSpacing(${bad}) is false`, !usableSpacing(bad));
}
check("a NaN tick is rejected too", (() => { const r = rangeAroundTick(60, NaN); return r.tickLower === 0 && r.tickUpper === 0; })());
check("usableSpacing(60) is true", usableSpacing(60));
check("no tick is ever NaN for a usable spacing", (() => {
  const r = rangeAroundTick(60, -276_324);
  return Number.isInteger(r.tickLower) && Number.isInteger(r.tickUpper);
})());

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
