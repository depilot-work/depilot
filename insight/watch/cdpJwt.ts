import { createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";

/**
 * The Bearer JWT Coinbase's CDP API (the x402 facilitator) wants on each request (task_232) — the same
 * token `@coinbase/cdp-sdk`'s `generateJwt` builds, written on `node:crypto` instead of taking the SDK:
 * the SDK brings zod 3 (a high advisory the audit gate blocks), axios and a Solana tree for forty lines.
 *
 * Header `{alg, kid: <key id>, typ: "JWT", nonce: <16 random bytes, hex>}`; claims
 * `{sub: <key id>, iss: "cdp", uris: ["<METHOD> <host><path>"], iat, nbf, exp}`. Two kinds of secret,
 * told apart as the SDK does: a PEM EC key (ES256) or a base64 Ed25519 key of 64 bytes (seed ‖ public).
 */
const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

function keyOf(secret: string): { key: KeyObject; alg: "ES256" | "EdDSA" } {
  if (secret.includes("BEGIN")) return { key: createPrivateKey(secret.replace(/\\n/g, "\n")), alg: "ES256" };
  const raw = Buffer.from(secret, "base64");
  if (raw.length !== 64) throw new Error("CDP key secret: neither a PEM EC key nor a 64-byte base64 Ed25519 key");
  return {
    key: createPrivateKey({ key: { kty: "OKP", crv: "Ed25519", d: b64url(raw.subarray(0, 32)), x: b64url(raw.subarray(32)) }, format: "jwk" }),
    alg: "EdDSA",
  };
}

export function cdpJwt(opts: { keyId: string; keySecret: string; method: string; host: string; path: string; now?: number; expiresIn?: number }): string {
  const { key, alg } = keyOf(opts.keySecret);
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  const header = { alg, kid: opts.keyId, typ: "JWT", nonce: randomBytes(16).toString("hex") };
  const claims = { sub: opts.keyId, iss: "cdp", uris: [`${opts.method} ${opts.host}${opts.path}`], iat: now, nbf: now, exp: now + (opts.expiresIn ?? 120) };
  const input = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const sig = alg === "ES256" ? sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }) : sign(null, Buffer.from(input), key);
  return `${input}.${b64url(sig)}`;
}
