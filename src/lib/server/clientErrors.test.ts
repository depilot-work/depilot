import { beforeEach, describe, expect, it } from "vitest";
import {
  allow,
  fingerprint,
  parseFrames,
  redact,
  resetThrottle,
  routePattern,
  shouldIgnore,
  toRecord,
} from "@/lib/server/clientErrors";

// This sink handles reports from an app where a stack trace can contain a wallet address and a
// route is an account identifier. The tests are therefore mostly about what must NOT come out the
// other side, and about not drowning in extension noise.

const STACK = `Error: boom
    at allocate (https://unisafe.envelop.is/_next/static/chunks/app-2f1.js:4:120)
    at onSubmit (https://unisafe.envelop.is/_next/static/chunks/app-2f1.js:9:44)
    at HTMLButtonElement.handle (https://unisafe.envelop.is/_next/static/chunks/main-8a2.js:1:8)
    at flush (https://unisafe.envelop.is/_next/static/chunks/main-8a2.js:1:99)`;

describe("redact", () => {
  it("removes anything address- or hash-shaped", () => {
    expect(redact("transfer to 0xb70Ec5C94a352646B210BC1c538B151Aa24D1E0D failed")).toBe(
      "transfer to 0x… failed",
    );
    expect(redact("tx 0xdeadbeefdeadbeef reverted")).toBe("tx 0x… reverted");
  });

  it("keeps short hex that carries meaning, like a chain id or a selector prefix", () => {
    expect(redact("chain 0x1 unsupported")).toBe("chain 0x1 unsupported");
  });
});

describe("routePattern", () => {
  it("turns a manager URL into a pattern — the raw path names a user's wallet", () => {
    expect(routePattern("/manager/130/0xb70Ec5C94a352646B210BC1c538B151Aa24D1E0D/allocate")).toBe(
      "/manager/:n/:hex/allocate",
    );
  });

  it("drops the query string, which is where deep links carry state", () => {
    expect(routePattern("/app?create=stable&ref=abc")).toBe("/app");
  });

  it("never returns an empty route", () => {
    expect(routePattern("")).toBe("/");
  });
});

describe("parseFrames", () => {
  it("keeps the top three frames and strips the origin so hosts group together", () => {
    const frames = parseFrames(STACK);
    expect(frames).toHaveLength(3);
    expect(frames[0]).toEqual({ fn: "allocate", at: "/_next/static/chunks/app-2f1.js:4:120" });
  });

  it("survives a stack that is not a stack", () => {
    expect(parseFrames("no frames here")).toEqual([]);
    expect(parseFrames("")).toEqual([]);
  });
});

describe("fingerprint", () => {
  it("is stable for the same error and different for another", () => {
    const a = fingerprint("TypeError", parseFrames(STACK));
    const b = fingerprint("TypeError", parseFrames(STACK));
    const c = fingerprint("RangeError", parseFrames(STACK));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toHaveLength(12);
  });
});

describe("shouldIgnore", () => {
  it("drops wallet-extension noise, which is most of a dapp's error volume", () => {
    expect(shouldIgnore("Error", "User rejected the request.", "")).toBe(true);
    expect(shouldIgnore("Error", "MetaMask Tx Signature: User denied transaction signature.", "")).toBe(true);
    expect(shouldIgnore("TypeError", "Cannot redefine property: ethereum", "")).toBe(true);
    expect(shouldIgnore("Error", "boom", "at x (chrome-extension://abc/inpage.js:1:1)")).toBe(true);
  });

  it("drops the cross-origin placeholder, which carries no information at all", () => {
    expect(shouldIgnore("Error", "Script error.", "")).toBe(true);
  });

  it("keeps a real application failure", () => {
    expect(shouldIgnore("TypeError", "cannot read properties of undefined", STACK)).toBe(false);
  });
});

describe("toRecord", () => {
  const opts = { now: () => 1_000, version: "abc1234" };

  it("builds an allowlisted, redacted record", () => {
    const rec = toRecord(
      {
        kind: "boundary",
        name: "ContractFunctionExecutionError",
        message: "reverted for 0xb70Ec5C94a352646B210BC1c538B151Aa24D1E0D",
        stack: STACK,
        route: "/manager/130/0xb70Ec5C94a352646B210BC1c538B151Aa24D1E0D",
        chainId: 130,
      },
      opts,
    );
    expect(rec).toMatchObject({
      t: 1_000,
      kind: "boundary",
      type: "ContractFunctionExecutionError",
      value: "reverted for 0x…",
      route: "/manager/:n/:hex",
      chainId: 130,
      version: "abc1234",
    });
    expect(rec?.frames).toHaveLength(3);
  });

  it("drops fields nobody asked for — the payload is built, not filtered", () => {
    const rec = toRecord(
      { name: "Error", message: "boom", stack: STACK, route: "/", cookie: "session=1", email: "a@b.c" } as never,
      opts,
    );
    expect(JSON.stringify(rec)).not.toContain("session");
    expect(JSON.stringify(rec)).not.toContain("a@b.c");
  });

  it("returns null for noise", () => {
    expect(toRecord({ name: "Error", message: "User rejected the request.", route: "/" }, opts)).toBeNull();
  });

  it("returns null when there is nothing actionable — no message and no frame", () => {
    expect(toRecord({ name: "Error", message: "", stack: "", route: "/app" }, opts)).toBeNull();
  });

  it("refuses an unknown kind rather than storing whatever arrived", () => {
    expect(toRecord({ name: "Error", message: "boom", route: "/", kind: "../../etc" }, opts)?.kind).toBe("error");
  });

  it("ignores a non-integer chainId", () => {
    expect(toRecord({ name: "Error", message: "boom", route: "/", chainId: "130" }, opts)?.chainId).toBeUndefined();
  });

  it("caps the message so one huge error cannot fill the disk", () => {
    const rec = toRecord({ name: "Error", message: "x".repeat(5_000), route: "/" }, opts);
    expect(rec!.value.length).toBeLessThanOrEqual(300);
  });
});

describe("allow", () => {
  beforeEach(() => resetThrottle());

  it("lets a handful through, then collapses the repeat", () => {
    const results = Array.from({ length: 8 }, () => allow("1.2.3.4", "fp1", 1_000));
    expect(results.filter(Boolean)).toHaveLength(5);
  });

  it("throttles per (client, fingerprint), so one loud client cannot silence another", () => {
    for (let i = 0; i < 8; i++) allow("1.2.3.4", "fp1", 1_000);
    expect(allow("5.6.7.8", "fp1", 1_000)).toBe(true);
    expect(allow("1.2.3.4", "fp2", 1_000)).toBe(true);
  });

  it("forgives after the window", () => {
    for (let i = 0; i < 8; i++) allow("1.2.3.4", "fp1", 1_000);
    expect(allow("1.2.3.4", "fp1", 1_000 + 11 * 60_000)).toBe(true);
  });

  it("has a global ceiling, so rotating fingerprints cannot flood the disk", () => {
    const accepted = Array.from({ length: 200 }, (_, i) => allow(`ip${i}`, `fp${i}`, 1_000)).filter(Boolean);
    expect(accepted.length).toBeLessThanOrEqual(120);
  });
});

describe("toRecord: translation signal (task_272)", () => {
  const base = { name: "NotFoundError", message: "Failed to execute 'removeChild' on 'Node'", stack: STACK, route: "/" };

  it("keeps translated and lang when well-formed", () => {
    const r = toRecord({ ...base, translated: true, lang: "ru-RU" });
    expect(r?.translated).toBe(true);
    expect(r?.lang).toBe("ru-RU");
    expect(toRecord({ ...base, translated: false, lang: "en" })?.translated).toBe(false);
  });

  it("drops malformed values instead of sanitizing them", () => {
    for (const extra of [{ translated: "yes" }, { lang: "<script>" }, { lang: "x".repeat(50) }, { lang: 7 }]) {
      const r = toRecord({ ...base, ...extra });
      expect(r).not.toBeNull();
      expect(r).not.toHaveProperty("translated");
      expect(r).not.toHaveProperty("lang");
    }
  });

  it("does not change the fingerprint", () => {
    expect(toRecord({ ...base, translated: true, lang: "ru-RU" })?.fingerprint).toBe(toRecord(base)?.fingerprint);
  });
});
