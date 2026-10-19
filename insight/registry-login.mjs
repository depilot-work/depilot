// `mcp-publisher login http` without the private key on a command line (task_177).
//
// mcp-publisher (v1.8.1, also main) takes an in-process key ONLY as `--private-key <hex>`, i.e. in argv,
// which anyone on the shared CI runner reads from `ps` / /proc/<pid>/cmdline. This script does the same
// login itself, reading the key from the ENVIRONMENT (/proc/<pid>/environ: same uid or root only):
//
//   1. sign the RFC 3339 UTC timestamp with the ed25519 seed in MCP_REGISTRY_KEY (64 hex chars);
//   2. POST {domain, timestamp, signed_timestamp: hex(sig)} to <registry>/v0/auth/http;
//   3. write {token, method: "http", registry} to $HOME/.config/mcp-publisher/token.json (dir 0700,
//      file 0600) — exactly what `mcp-publisher login` writes and `mcp-publisher publish` reads.
//
// Mirrors cmd/publisher/auth/common.go and cmd/publisher/commands/login.go of the pinned release; if
// PUBLISHER_VERSION in registry-publish.sh moves, re-check those two files. Before any network call the
// public half is compared with public/.well-known/mcp-registry-auth, so a wrong or stale key fails here
// with a clear message instead of a 401 from the registry. Never prints the key.
//
// Usage (from the repository root): node insight/registry-login.mjs <domain> <registry-url>
import { createPrivateKey, createPublicKey, sign } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const [domain, registry] = process.argv.slice(2);
if (!domain || !registry) {
  console.error("usage: node insight/registry-login.mjs <domain> <registry-url>");
  process.exit(2);
}

const hex = (process.env.MCP_REGISTRY_KEY ?? "").trim();
if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
  console.error("registry-login: MCP_REGISTRY_KEY must be a 32-byte ed25519 seed in hex (64 chars)");
  process.exit(1);
}

// A raw 32-byte seed as PKCS#8: the fixed ASN.1 header for an ed25519 private key, then the seed.
const key = createPrivateKey({
  key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(hex, "hex")]),
  format: "der",
  type: "pkcs8",
});

// SPKI DER of an ed25519 public key is a 12-byte header followed by the 32-byte key.
const pub = createPublicKey(key).export({ format: "der", type: "spki" }).subarray(12).toString("base64");
const published = readFileSync("public/.well-known/mcp-registry-auth", "utf8").match(/p=([A-Za-z0-9+/=]+)/)?.[1];
if (pub !== published) {
  console.error("registry-login: MCP_REGISTRY_KEY does not match public/.well-known/mcp-registry-auth");
  process.exit(1);
}

// Same shape as Go's time.RFC3339 on a UTC time: no fractional seconds, "Z".
const timestamp = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
const signature = sign(null, Buffer.from(timestamp), key).toString("hex");

const base = registry.replace(/\/+$/, "");
const res = await fetch(`${base}/v0/auth/http`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Accept: "application/json" },
  body: JSON.stringify({ domain, timestamp, signed_timestamp: signature }),
});
const body = await res.text();
if (!res.ok) {
  console.error(`registry-login: token exchange failed with status ${res.status}: ${body}`);
  process.exit(1);
}
const token = JSON.parse(body).registry_token;
if (!token) {
  console.error("registry-login: token exchange answered without registry_token");
  process.exit(1);
}

const dir = join(homedir(), ".config", "mcp-publisher");
mkdirSync(dir, { recursive: true, mode: 0o700 });
writeFileSync(join(dir, "token.json"), JSON.stringify({ token, method: "http", registry: base }), {
  mode: 0o600,
});
console.log(`registry-login: logged in to ${base} for ${domain}`);
