import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page, Route } from "@playwright/test";
import { decodeFunctionData, decodeFunctionResult, encodeFunctionResult, parseAbi, type Hex } from "viem";

// Recorded answers for everything the screens ask the app's own API for, so a screenshot depends on
// the code and on nothing else (task_096).
//
// Until this file the suite read LIVE data through /api/rpc and /api/pools: the baselines were tied
// to what the owner's manager held on the day they were captured, and drifted as positions opened
// and closed — 14 red master pipelines in a row with no layout change behind them, and a job that
// could only be `allow_failure`. Now the same requests are answered from e2e/fixtures/visual-api.json.
//
// Two request classes, two keys:
//   * JSON-RPC through /api/rpc/<chain> — keyed per CALL by chain + method + params, never by the
//     request's `id`, which viem assigns at runtime and which differs between runs. A batch is taken
//     apart, each call answered from its own record, and the batch put back together with the ids
//     the page sent.
//     A Multicall3 `aggregate3` is also stored call by call (`rpcinner:`), because which reads viem
//     coalesces into one aggregate depends on timing (wagmi batches within a 24 ms window): the same
//     screen sends [a, b, c] on one run and [a, b] + [c] on the next, and a key over the whole batch
//     then misses at random. A batch with no record of its own is answered from its calls' records.
//   * every other /api/* GET — keyed by method + path + query.
//
// Recording (VISUAL_RECORD=1) forwards to the real server and stores what came back; replay serves
// the store and FAILS the test on a miss, naming the key, because a screen quietly rendering an
// empty state is exactly the lie this file exists to stop.

// Relative to the repo root, which is where `playwright test` runs (here and in the CI image).
const FIXTURE_FILE = join(process.cwd(), "e2e", "fixtures", "visual-api.json");
export const RECORDING = process.env.VISUAL_RECORD === "1";

type Stored = { status: number; contentType: string; body: string };
type RpcCall = { jsonrpc?: string; id?: number | string; method: string; params?: unknown[] };
type Store = Record<string, Stored | unknown>;

function load(): Store {
  if (!existsSync(FIXTURE_FILE)) return {};
  return JSON.parse(readFileSync(FIXTURE_FILE, "utf8")) as Store;
}

function save(store: Store): void {
  mkdirSync(dirname(FIXTURE_FILE), { recursive: true });
  const sorted = Object.fromEntries(Object.entries(store).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(FIXTURE_FILE, JSON.stringify(sorted, null, 1) + "\n");
}

const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";
const AGGREGATE3 = parseAbi([
  "function aggregate3((address target, bool allowFailure, bytes callData)[] calls) payable returns ((bool success, bytes returnData)[] returnData)",
]);
type Inner = { target: string; callData: Hex };
type InnerResult = { success: boolean; returnData: Hex };

const innerKey = (chain: string, i: Inner) =>
  `rpcinner:${chain}:${i.target.toLowerCase()}:${createHash("sha1").update(i.callData.toLowerCase()).digest("hex").slice(0, 16)}`;

/** The calls inside an `eth_call` to Multicall3.aggregate3, or null for any other request. */
function aggregateCalls(c: RpcCall): Inner[] | null {
  if (c.method !== "eth_call") return null;
  const tx = (c.params?.[0] ?? {}) as { to?: string; data?: Hex; input?: Hex };
  const data = tx.data ?? tx.input;
  if (tx.to?.toLowerCase() !== MULTICALL3 || !data?.startsWith("0x82ad56cb")) return null;
  try {
    const { args } = decodeFunctionData({ abi: AGGREGATE3, data });
    return (args[0] as readonly { target: string; callData: Hex }[]).map((x) => ({ target: x.target, callData: x.callData }));
  } catch {
    return null;
  }
}

const rpcKey = (chain: string, c: RpcCall) =>
  `rpc:${chain}:${c.method}:${createHash("sha1").update(JSON.stringify(c.params ?? [])).digest("hex").slice(0, 16)}`;

export type Fixtures = { misses: string[]; flush: () => Promise<void> };

export async function installApiFixtures(page: Page): Promise<Fixtures> {
  const store = load();
  const misses: string[] = [];
  let dirty = false;
  // Recordings still in flight when the test ends (a pool's APR arrives after the screenshot); the
  // flush waits for them, or the next replay misses exactly those and fails the screen.
  const pending = new Set<Promise<unknown>>();
  const track = <T,>(p: Promise<T>): Promise<T> => {
    pending.add(p);
    p.finally(() => pending.delete(p)).catch(() => {});
    return p;
  };

  await page.route(/\/api\/rpc\/(\d+)(\?.*)?$/, async (route: Route) => {
    const req = route.request();
    const chain = /\/api\/rpc\/(\d+)/.exec(req.url())?.[1] ?? "?";
    let parsed: RpcCall | RpcCall[];
    try {
      parsed = JSON.parse(req.postData() ?? "null") as RpcCall | RpcCall[];
    } catch {
      return route.continue();
    }
    const calls = Array.isArray(parsed) ? parsed : [parsed];

    if (RECORDING) {
      const res = await track(route.fetch());
      const text = await res.text();
      try {
        const answers = JSON.parse(text) as RpcCall[] | RpcCall;
        const list = Array.isArray(answers) ? answers : [answers];
        for (const c of calls) {
          const a = list.find((x) => x.id === c.id) as { result?: unknown; error?: unknown } | undefined;
          if (a) {
            store[rpcKey(chain, c)] = "error" in a && a.error !== undefined ? { error: a.error } : { result: a.result };
            const inner = aggregateCalls(c);
            if (inner && typeof a.result === "string") {
              const results = decodeFunctionResult({ abi: AGGREGATE3, functionName: "aggregate3", data: a.result as Hex }) as readonly InnerResult[];
              inner.forEach((i, k) => {
                if (results[k]) store[innerKey(chain, i)] = { success: results[k].success, returnData: results[k].returnData };
              });
            }
            dirty = true;
          }
        }
      } catch {
        /* a non-JSON answer is not a fixture */
      }
      return route.fulfill({ response: res, body: text });
    }

    const answers = calls.map((c) => {
      let rec = store[rpcKey(chain, c)] as { result?: unknown; error?: unknown } | undefined;
      const inner = rec ? null : aggregateCalls(c);
      if (inner) {
        const parts = inner.map((i) => store[innerKey(chain, i)] as InnerResult | undefined);
        if (parts.every(Boolean)) {
          rec = { result: encodeFunctionResult({ abi: AGGREGATE3, functionName: "aggregate3", result: parts as InnerResult[] }) };
        }
      }
      if (!rec) {
        misses.push(rpcKey(chain, c) + ` (${c.method})`);
        return { jsonrpc: "2.0", id: c.id, error: { code: -32000, message: `no fixture for ${c.method}` } };
      }
      return { jsonrpc: "2.0", id: c.id, ...rec };
    });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(Array.isArray(parsed) ? answers : answers[0]),
    });
  });

  await page.route(/\/api\/(?!rpc\/)/, async (route: Route) => {
    const req = route.request();
    const u = new URL(req.url());
    const key = `${req.method()} ${u.pathname}${u.search}`;

    if (RECORDING) {
      const res = await track(route.fetch());
      const body = await res.text();
      store[key] = { status: res.status(), contentType: res.headers()["content-type"] ?? "application/json", body };
      dirty = true;
      return route.fulfill({ response: res, body });
    }

    const rec = store[key] as Stored | undefined;
    if (!rec) {
      misses.push(key);
      return route.fulfill({ status: 599, contentType: "application/json", body: JSON.stringify({ error: `no fixture for ${key}` }) });
    }
    return route.fulfill({ status: rec.status, contentType: rec.contentType, body: rec.body });
  });

  return {
    misses,
    // Read-merge-write, because the two projects (desktop, mobile) record the same screens and the
    // store on disk must end up as their union, not whichever finished last.
    flush: async () => {
      if (!RECORDING) return;
      await Promise.allSettled([...pending]);
      if (!dirty) return;
      save({ ...load(), ...store });
      dirty = false;
    },
  };
}
