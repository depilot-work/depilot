import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Page, Route } from "@playwright/test";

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
            dirty = true;
          }
        }
      } catch {
        /* a non-JSON answer is not a fixture */
      }
      return route.fulfill({ response: res, body: text });
    }

    const answers = calls.map((c) => {
      const rec = store[rpcKey(chain, c)] as { result?: unknown; error?: unknown } | undefined;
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
