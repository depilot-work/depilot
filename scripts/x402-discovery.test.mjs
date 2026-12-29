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
    expect(doc.resources[0]).toMatch(/^https:\/\/depilot\.work\/v2\/agent\/executor\/\d+\/0x[0-9a-f]{40}\/topup\?amount=2$/);
  });

  it("mark the paid operations with x-payment-info and the free ones with security: []", () => {
    const paid = ["/v2/agent/create/{quoteId}", "/v2/agent/executor/{chainId}/{manager}/topup"];
    for (const p of paid) expect(spec.paths[p].post["x-payment-info"].protocols).toEqual(["x402"]);
    expect(spec.paths["/v2/agent/quote"].post.security).toEqual([]);
  });

  it("catch a URL that is not a paid route and a price without bounds", () => {
    const bad = openapi("0.0.0");
    bad.paths["/v2/agent/executor/{chainId}/{manager}/topup"].post["x-payment-info"].price.max = "1";
    expect(checkDiscovery(bad, { version: 1, resources: ["https://depilot.work/v2/relayer"] })).toHaveLength(2);
  });
});

// task_319: catalogs show info.title and summaries — the documents must carry the Depilot brand, not unisafe.
describe("x402 discovery branding", () => {
  it("names the product Depilot and has no leftover unisafe text", () => {
    const spec = openapi("0.0.0");
    expect(spec.info.title).toBe("Depilot agent API");
    expect(JSON.stringify(spec)).not.toMatch(/unisafe/i);
    expect(JSON.stringify(wellKnownX402())).not.toMatch(/unisafe/i);
  });
});

// task_327: the relayer is named as in llms.txt — "the Depilot relayer", not "Envelop's relayer".
describe("x402 discovery relayer name", () => {
  it("names the relayer Depilot in the quote and create operations", () => {
    const spec = openapi("0.0.0");
    expect(JSON.stringify(spec)).not.toMatch(/Envelop's relayer/i);
    expect(spec.paths["/v2/agent/quote"].post.summary).toBe("Quote creating a manager through the Depilot relayer (free)");
    expect(spec.paths["/v2/agent/create/{quoteId}"].post.description).toMatch(/^The Depilot relayer sends the creation transaction/);
  });
});
