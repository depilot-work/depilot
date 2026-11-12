import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleWatch } from "./api.js";
import type { ApiResult, Watcher } from "./service.js";

/**
 * task_247: `/v2/watch` routing over a real socket — what a browser or another agent gets for every
 * path, method and body, with the Watcher itself stubbed (its behaviour is watch.test.ts).
 */
const calls: string[] = [];
const ok = (what: string) => async (...args: unknown[]): Promise<ApiResult> => (calls.push(`${what} ${JSON.stringify(args[0] ?? null)}`), { status: 200, body: { what } });
const watcher = {
  terms: () => ({ priceUsdc: 2, periodDays: 30, payment: null, telegramBot: null, agentGraceSec: 7200 }),
  ownedBy: (o: string) => (calls.push(`owned ${o}`), { status: 200, body: { what: "owned" } }),
  strategyInfo: ok("strategy"),
  list: ok("list"),
  subscribe: ok("subscribe"),
  cancel: ok("cancel"),
  bind: ok("bind"),
} as unknown as Watcher;

let server: Server;
let base: string;
const start = (cors?: string) =>
  new Promise<void>((resolve) => {
    server = createServer(async (req, res) => {
      if (!(await handleWatch(req, res, watcher, cors))) {
        res.writeHead(418);
        res.end();
      }
    }).listen(0, "127.0.0.1", () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });

beforeEach(() => {
  calls.length = 0;
});
afterEach(() => new Promise<void>((r) => server.close(() => r())));

const M = "0x3d536d021f75a96F46f2f07A5Ef6F59014D6dBDe";

describe("/v2/watch routing (task_247)", () => {
  beforeEach(() => start());

  it("routes every documented path and leaves the rest of /v2 alone", async () => {
    expect((await fetch(`${base}/v2/watch/terms`)).status).toBe(200);
    expect(await (await fetch(`${base}/v2/watch/strategy?id=think-tank/x`)).json()).toEqual({ what: "strategy" });
    expect(await (await fetch(`${base}/v2/watch/owned/${M}`)).json()).toEqual({ what: "owned" });
    expect(await (await fetch(`${base}/v2/watch/42161/${M}`)).json()).toEqual({ what: "list" });
    for (const p of ["", "/cancel", "/bind"]) {
      const r = await fetch(`${base}/v2/watch${p}`, { method: "POST", body: JSON.stringify({ chainId: 1 }), headers: { "content-type": "application/json" } });
      expect(r.status).toBe(200);
    }
    expect(calls.map((c) => c.split(" ")[0])).toEqual(["strategy", "owned", "list", "subscribe", "cancel", "bind"]);
    expect((await fetch(`${base}/v2/managers/${M}`)).status).toBe(418); // not ours
  });

  it("is 404 for a wrong method, a bad address or chain, and an unknown sub-path", async () => {
    for (const [method, path] of [
      ["GET", "/v2/watch"],
      ["POST", "/v2/watch/terms"],
      ["DELETE", "/v2/watch"],
      ["GET", `/v2/watch/owned/0x123`],
      ["GET", `/v2/watch/base/${M}`],
      ["GET", `/v2/watch/42161/${M}/extra`],
      ["GET", "/v2/watchers"],
    ] as const) {
      const r = await fetch(`${base}${path}`, { method });
      expect([path, r.status]).toEqual([path, 404]);
      expect(r.headers.get("cache-control")).toBe("no-store");
    }
    expect(calls).toEqual([]);
  });

  it("is 400 for a body that is not JSON or is over 16 KiB, before the Watcher sees it", async () => {
    expect((await fetch(`${base}/v2/watch`, { method: "POST", body: "{not json" })).status).toBe(400);
    const big = JSON.stringify({ pad: "x".repeat(17 * 1024) });
    expect((await fetch(`${base}/v2/watch`, { method: "POST", body: big })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("sends no CORS headers in production (same origin)", async () => {
    const r = await fetch(`${base}/v2/watch/terms`, { headers: { origin: "https://evil.example" } });
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
    expect((await fetch(`${base}/v2/watch`, { method: "OPTIONS" })).status).toBe(404);
  });
});

describe("/v2/watch with a dev CORS origin (task_247)", () => {
  beforeEach(() => start("http://localhost:3000"));

  it("answers the preflight and exposes the payment headers to that origin only", async () => {
    const pre = await fetch(`${base}/v2/watch`, { method: "OPTIONS" });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
    expect(pre.headers.get("access-control-allow-headers")).toMatch(/payment-signature/);
    const r = await fetch(`${base}/v2/watch/terms`);
    expect(r.headers.get("access-control-expose-headers")).toMatch(/PAYMENT-REQUIRED/);
  });
});
