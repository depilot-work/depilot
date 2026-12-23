import { describe, it, expect } from "vitest";
import { checkDiscovery, openapi, wellKnownX402 } from "./x402-discovery.mjs";

// task_302: x402 catalogs list a route only from these documents, and only if an unpaid probe of it gets a 402.
describe("x402 discovery documents", () => {
  const spec = openapi("0.0.0");
  const doc = wellKnownX402();

  it("are consistent: every advertised URL is a paid operation with a 402 and a bounded price", () => {
    expect(checkDiscovery(spec, doc)).toEqual([]);
  });

  it("advertise only the top-up for probing — create needs a live quote first", () => {
    expect(doc.version).toBe(1);
    expect(doc.resources).toHaveLength(1);
    expect(doc.resources[0]).toMatch(/^https:\/\/unisafe\.envelop\.is\/v2\/agent\/executor\/\d+\/0x[0-9a-f]{40}\/topup\?amount=2$/);
  });

  it("mark the paid operations with x-payment-info and the free ones with security: []", () => {
    const paid = ["/v2/agent/create/{quoteId}", "/v2/agent/executor/{chainId}/{manager}/topup"];
    for (const p of paid) expect(spec.paths[p].post["x-payment-info"].protocols).toEqual(["x402"]);
    expect(spec.paths["/v2/agent/quote"].post.security).toEqual([]);
  });

  it("catch a URL that is not a paid route and a price without bounds", () => {
    const bad = openapi("0.0.0");
    bad.paths["/v2/agent/executor/{chainId}/{manager}/topup"].post["x-payment-info"].price.max = "1";
    expect(checkDiscovery(bad, { version: 1, resources: ["https://unisafe.envelop.is/v2/relayer"] })).toHaveLength(2);
  });
});
