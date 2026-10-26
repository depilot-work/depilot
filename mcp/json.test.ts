import { describe, it, expect } from "vitest";
import { fail, ok, redactDeep, redactUrls, toJson } from "./json.js";

// The provider RPC URL carries the operator's API key, usually in the PATH. viem folds its
// metaMessages — which include `URL: …` — into Error.message and strips only basic-auth userinfo, so
// any unmapped RPC failure used to hand the key to the model and to whatever stores the transcript.
// These tests are the lock on that.

const body = (r: { content: { text: string }[] }) => JSON.parse(r.content[0].text);

describe("redactUrls", () => {
  it("reduces a provider URL to its host, key and all", () => {
    expect(redactUrls("HTTP request failed. URL: https://arb-mainnet.g.alchemy.com/v2/SUPERSECRET")).toBe(
      "HTTP request failed. URL: arb-mainnet.g.alchemy.com",
    );
  });

  it("strips a key in the query string too", () => {
    expect(redactUrls("at https://rpc.example.com/?apikey=abc123")).toBe("at rpc.example.com");
  });

  it("strips basic-auth credentials", () => {
    // viem's own redaction covers this one; ours must not be a regression on it.
    expect(redactUrls("https://user:pa55@rpc.example.com/v2/k")).toBe("rpc.example.com");
  });

  it("handles several URLs in one message", () => {
    expect(redactUrls("tried https://a.example.com/k1 then https://b.example.com/k2")).toBe(
      "tried a.example.com then b.example.com",
    );
  });

  it("does not swallow the words around the URL", () => {
    // A message stripped to nothing is unactionable; the agent still has to be able to diagnose.
    const out = redactUrls('{"reason":"timeout","url":"https://rpc.example.com/v2/KEY"}');
    expect(out).toContain("timeout");
    expect(out).not.toContain("KEY");
  });

  it("leaves a message with no URL alone", () => {
    expect(redactUrls("execution reverted: NotAuthorized")).toBe("execution reverted: NotAuthorized");
  });

  it("redacts a URL-shaped string it cannot parse rather than passing it through", () => {
    // Fail closed: if we cannot take the host out of it, none of it goes out.
    expect(redactUrls("see https://[nonsense")).toBe("see <redacted-url>");
  });

  it("leaves a bare scheme alone", () => {
    // `http://` on its own carries nothing to leak, and rewriting it would only make a diagnostic
    // message harder to read. Documented rather than "fixed".
    expect(redactUrls("malformed endpoint: http://")).toBe("malformed endpoint: http://");
  });
});

describe("fail", () => {
  it("redacts the error field, so a new catch inherits the protection", () => {
    // The redactor lives at the envelope for exactly this reason: server.ts's generic catch, and any
    // catch added after it, cannot forget to call it.
    const r = fail({ error: "HTTP 429. URL: https://arb-mainnet.g.alchemy.com/v2/LEAKME", reason: "internal_error" });
    expect(r.isError).toBe(true);
    expect(body(r).error).toBe("HTTP 429. URL: arb-mainnet.g.alchemy.com");
    expect(r.content[0].text).not.toContain("LEAKME");
  });

  it("keeps the machine-readable fields intact", () => {
    const b = body(fail({ error: "reverted", reason: "simulation_reverted", errorName: "PriceOutOfBounds" }));
    expect(b.reason).toBe("simulation_reverted");
    expect(b.errorName).toBe("PriceOutOfBounds");
  });
});

describe("toJson / ok", () => {
  it("serialises bigints as decimal strings", () => {
    // Every uint from viem arrives as a bigint and JSON.stringify throws on them; amounts must also
    // survive as exact integers rather than becoming floats.
    expect(toJson({ a: 12345678901234567890n }, false)).toBe('{"a":"12345678901234567890"}');
  });

  it("wraps a payload in the MCP text envelope without marking it an error", () => {
    const r = ok({ n: 1n });
    expect(r).not.toHaveProperty("isError");
    expect(JSON.parse(r.content[0].text)).toEqual({ n: "1" });
  });
});

describe("redactDeep (task_212)", () => {
  it("redacts every string in nested objects and arrays, and leaves the rest alone", () => {
    const out = redactDeep({ a: "URL: https://arb-mainnet.g.alchemy.com/v2/KEY1", b: [{ c: "https://x.example/KEY2" }], n: 1, big: 2n });
    expect(toJson(out)).not.toMatch(/KEY1|KEY2/);
    expect(out).toEqual({ a: "URL: arb-mainnet.g.alchemy.com", b: [{ c: "x.example" }], n: 1, big: 2n });
  });
});
