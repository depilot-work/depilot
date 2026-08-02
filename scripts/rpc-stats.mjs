#!/usr/bin/env node
// Aggregate the JSONL written by RPC_METRICS_LOG into the two numbers task_046 needs: the set of
// methods our own code actually emits (the allowlist), and the burst shape of a real session (the
// rate limit).
//
//   RPC_METRICS_LOG=/tmp/rpc.jsonl npm run start:e2e     # or the mcp server
//   node scripts/rpc-stats.mjs /tmp/rpc.jsonl [--label "scenario name"]
//
// Sliding windows are computed over ARRIVAL timestamps, so the peaks below are what a rate limiter
// would actually have seen — not an average that hides the cold-load spike.

import { readFileSync } from "node:fs";

const file = process.argv[2];
const labelIdx = process.argv.indexOf("--label");
const label = labelIdx > -1 ? process.argv[labelIdx + 1] : undefined;
const phaseIdx = process.argv.indexOf("--phases");
const phaseFile = phaseIdx > -1 ? process.argv[phaseIdx + 1] : undefined;
if (!file) {
  console.error("usage: node scripts/rpc-stats.mjs <log.jsonl> [--label name] [--phases scenarios-stdout.txt]");
  process.exit(1);
}

const rows = readFileSync(file, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => {
    try {
      return JSON.parse(l);
    } catch {
      return null;
    }
  })
  .filter(Boolean)
  .sort((a, b) => a.t - b.t);

if (rows.length === 0) {
  console.error("no samples — was RPC_METRICS_LOG set on the process that served the traffic?");
  process.exit(1);
}

const pct = (arr, p) => {
  if (arr.length === 0) return 0;
  const s = [...arr].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
};

// Peak count of requests in any sliding window of `ms`.
function peakWindow(times, ms) {
  let best = 0;
  let lo = 0;
  for (let hi = 0; hi < times.length; hi++) {
    while (times[hi] - times[lo] >= ms) lo++;
    best = Math.max(best, hi - lo + 1);
  }
  return best;
}

const bySrc = new Map();
for (const r of rows) {
  const src = r.src ?? "proxy";
  if (!bySrc.has(src)) bySrc.set(src, []);
  bySrc.get(src).push(r);
}

console.log(`# RPC traffic${label ? ` — ${label}` : ""}`);
console.log();

for (const [src, list] of bySrc) {
  const times = list.map((r) => r.t);
  const durations = list.map((r) => r.ms);
  const spanSec = (times[times.length - 1] - times[0]) / 1000 || 1;

  // A "call" is one JSON-RPC method invocation; a batch of 5 is 5 calls but 1 HTTP request. The
  // rate limit counts requests; the provider quota counts calls. Both are reported.
  const calls = list.reduce((s, r) => s + (r.n ?? 1), 0);

  console.log(`## source: ${src}`);
  console.log();
  console.log(`| metric | value |`);
  console.log(`|---|---|`);
  console.log(`| HTTP requests | ${list.length} |`);
  console.log(`| JSON-RPC calls (batches expanded) | ${calls} |`);
  console.log(`| wall-clock span | ${spanSec.toFixed(1)}s |`);
  console.log(`| mean request rate | ${(list.length / spanSec).toFixed(2)}/s |`);
  console.log(`| **peak requests in any 1s** | **${peakWindow(times, 1000)}** |`);
  console.log(`| peak in any 5s | ${peakWindow(times, 5000)} |`);
  console.log(`| peak in any 10s | ${peakWindow(times, 10_000)} |`);
  console.log(`| peak in any 60s | ${peakWindow(times, 60_000)} |`);
  console.log(`| upstream latency p50 / p95 / max | ${pct(durations, 50)} / ${pct(durations, 95)} / ${Math.max(...durations)} ms |`);
  console.log(`| request bytes p95 / max | ${pct(list.map((r) => r.in), 95)} / ${Math.max(...list.map((r) => r.in))} |`);
  console.log(`| response bytes p95 / max | ${pct(list.map((r) => r.out ?? 0), 95)} / ${Math.max(...list.map((r) => r.out ?? 0))} |`);
  console.log(`| batch length max | ${Math.max(...list.map((r) => r.n ?? 1))} |`);
  const spans = list.filter((r) => r.span !== undefined).map((r) => r.span);
  if (spans.length) console.log(`| eth_getLogs span max | ${Math.max(...spans)} blocks |`);
  const bad = list.filter((r) => r.st >= 400);
  if (bad.length) console.log(`| non-2xx responses | ${bad.length} (${[...new Set(bad.map((r) => r.st))].join(", ")}) |`);
  console.log();

  // Per-method: how often, and how expensive. Latency is per-request, attributed to every method in
  // the batch, so a slow batch inflates each of its members — fine at batch length 1, which is the
  // norm here.
  const byMethod = new Map();
  for (const r of list) {
    for (const m of r.m ?? []) {
      if (!byMethod.has(m)) byMethod.set(m, { n: 0, ms: [] });
      const e = byMethod.get(m);
      e.n++;
      e.ms.push(r.ms);
    }
  }
  console.log(`| method | calls | share | p50 ms | p95 ms | max ms |`);
  console.log(`|---|---:|---:|---:|---:|---:|`);
  for (const [m, e] of [...byMethod.entries()].sort((a, b) => b[1].n - a[1].n)) {
    const share = ((e.n / calls) * 100).toFixed(1);
    console.log(`| \`${m}\` | ${e.n} | ${share}% | ${pct(e.ms, 50)} | ${pct(e.ms, 95)} | ${Math.max(...e.ms)} |`);
  }
  console.log();

  const chains = [...new Set(list.map((r) => r.chain))].sort((a, b) => a - b);
  console.log(`chains exercised: ${chains.join(", ")}`);
  console.log();
}

// Per-scenario attribution. The totals above mix a whole run together, but the pass/fail numbers in
// the tasks are per scenario ("position-history: 183 requests, 95/s, 57 429s"), so without this the
// gate is read by hand off epoch timestamps every time. `e2e/rpc-scenarios.mjs` prints
// `[phase] <epoch> begin|end <name>` — pipe its stdout to a file and pass it here.
if (phaseFile) {
  const phases = [];
  const marks = readFileSync(phaseFile, "utf8")
    .split("\n")
    .map((l) => l.match(/^\[phase\] (\d+) (begin|end) (.+)$/))
    .filter(Boolean);
  for (const [, t, kind, name] of marks) {
    if (kind === "begin") phases.push({ name, from: Number(t) });
    else {
      const open = [...phases].reverse().find((p) => p.name === name && p.to === undefined);
      if (open) open.to = Number(t);
    }
  }

  console.log(`## per scenario`);
  console.log();
  console.log(`| scenario | requests | peak/s | non-2xx | eth_getLogs |`);
  console.log(`|---|---:|---:|---:|---:|`);
  for (const p of phases) {
    if (p.to === undefined) continue;
    const inWin = rows.filter((r) => r.t >= p.from && r.t <= p.to);
    const bad = inWin.filter((r) => (r.st ?? 200) >= 400);
    const codes = [...new Set(bad.map((r) => r.st))].sort();
    const logs = inWin.filter((r) => (r.m ?? []).includes("eth_getLogs")).length;
    console.log(
      `| ${p.name} | ${inWin.length} | ${peakWindow(inWin.map((r) => r.t), 1000)} | ` +
        `${bad.length}${bad.length ? ` (${codes.join(", ")})` : ""} | ${logs} |`,
    );
  }
  console.log();
}
