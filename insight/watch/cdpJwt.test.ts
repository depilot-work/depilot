import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { cdpJwt } from "./cdpJwt.js";

const parts = (t: string) => t.split(".");
const json = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

describe("cdpJwt", () => {
  it("signs an Ed25519 key in the CDP secret format (seed ‖ public, base64) with the SDK's header and claims", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const jwk = privateKey.export({ format: "jwk" });
    const secret = Buffer.concat([Buffer.from(jwk.d!, "base64url"), Buffer.from(jwk.x!, "base64url")]).toString("base64");
    const t = cdpJwt({ keyId: "kid-1", keySecret: secret, method: "POST", host: "api.cdp.coinbase.com", path: "/platform/v2/x402/settle", now: 1_700_000_000_000 });
    const [h, c, s] = parts(t);
    expect(json(h)).toMatchObject({ alg: "EdDSA", kid: "kid-1", typ: "JWT" });
    expect(json(h).nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(json(c)).toEqual({ sub: "kid-1", iss: "cdp", uris: ["POST api.cdp.coinbase.com/platform/v2/x402/settle"], iat: 1_700_000_000, nbf: 1_700_000_000, exp: 1_700_000_120 });
    expect(verify(null, Buffer.from(`${h}.${c}`), publicKey, Buffer.from(s, "base64url"))).toBe(true);
  });

  it("signs a PEM EC key as ES256 (raw r‖s)", () => {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const pem = privateKey.export({ format: "pem", type: "sec1" }).toString();
    const [h, c, s] = parts(cdpJwt({ keyId: "k", keySecret: pem, method: "GET", host: "h", path: "/p" }));
    expect(json(h).alg).toBe("ES256");
    expect(Buffer.from(s, "base64url")).toHaveLength(64);
    expect(verify("sha256", Buffer.from(`${h}.${c}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"))).toBe(true);
  });

  it("refuses a secret that is neither", () => {
    expect(() => cdpJwt({ keyId: "k", keySecret: "bm90IGEga2V5", method: "GET", host: "h", path: "/" })).toThrow(/neither/);
  });
});
