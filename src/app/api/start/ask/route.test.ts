import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// task_271: the daily budget is spent only by a valid question, and one client cannot spend it all.
const answer = { intent: "answer", answer: "ok", sources: [], answers: {} };
const stub = vi.hoisted(() => ({ ask: vi.fn() }));
vi.mock("@/lib/server/startAsk", async (orig) => ({ ...(await orig<typeof import("@/lib/server/startAsk")>()), ask: stub.ask }));

const { POST } = await import("./route");

const LIMITS_KEY = Symbol.for("unisafe.startAsk.limits");
const post = (ip: string, body: string) =>
  POST(new NextRequest("http://localhost/api/start/ask", { method: "POST", headers: { "cf-connecting-ip": ip, "content-type": "application/json" }, body }));
const valid = JSON.stringify({ question: "What is a manager?" });

describe("/api/start/ask limits (task_271)", () => {
  beforeEach(() => {
    delete (globalThis as Record<symbol, unknown>)[LIMITS_KEY];
    stub.ask.mockReset();
    stub.ask.mockResolvedValue(answer);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-16T10:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("does not spend the daily budget on junk bodies", async () => {
    for (let i = 0; i < 1000; i++) {
      const r = await post(`10.0.${i >> 8}.${i & 255}`, i % 2 ? "not json" : JSON.stringify({ question: "   " }));
      expect(await r.json()).toEqual({ fallback: true });
    }
    expect(stub.ask).not.toHaveBeenCalled();
    expect(await (await post("192.0.2.1", valid)).json()).toEqual(answer);
    expect(stub.ask).toHaveBeenCalledTimes(1);
  });

  it("caps one client at 50 valid questions a day, not the others", async () => {
    for (let i = 0; i < 50; i++) {
      vi.setSystemTime(new Date(Date.parse("2026-11-16T10:00:00Z") + i * 60_000));
      expect(await (await post("198.51.100.7", valid)).json()).toEqual(answer);
    }
    vi.setSystemTime(new Date("2026-11-16T12:00:00Z"));
    expect(await (await post("198.51.100.7", valid)).json()).toEqual({ fallback: true });
    expect(await (await post("198.51.100.8", valid)).json()).toEqual(answer);
    expect(stub.ask).toHaveBeenCalledTimes(51);

    vi.setSystemTime(new Date("2026-11-17T00:00:01Z"));
    expect(await (await post("198.51.100.7", valid)).json()).toEqual(answer);
  });
});
