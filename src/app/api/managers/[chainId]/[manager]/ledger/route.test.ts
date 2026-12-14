import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

const M = "0x2960102e088f56860295f0807d1f025dc7adb7bc";
const call = () => GET(new Request("http://localhost/x"), { params: Promise.resolve({ chainId: "8453", manager: M }) });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("/api/managers/:chain/:manager/ledger error text (task_291)", () => {
  it("does not pass an upstream RPC URL key to the browser", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "HTTP request failed. URL: https://rpc.example/SECRETKEY" }), { status: 500 })),
    );
    const body = await (await call()).json();
    expect(body.status).toBe("unavailable");
    expect(JSON.stringify(body)).not.toContain("SECRETKEY");
    expect(body.error).toContain("rpc.example");
  });

  it("does not pass a URL key from a thrown fetch error either", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connect failed https://rpc.example/SECRETKEY");
      }),
    );
    const body = await (await call()).json();
    expect(body.status).toBe("unavailable");
    expect(JSON.stringify(body)).not.toContain("SECRETKEY");
  });
});
