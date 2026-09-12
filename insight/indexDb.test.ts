import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { indexPoolConfig, openIndexDb, translate } from "./indexDb.js";
import { SourceUnavailable } from "./sources/types.js";

// A stand-in host, not the real one. The fixture exercises DSN parsing, which does not care what the
// address is — and this repository is public, so naming the index host here would publish it.
const DSN = "postgresql://sink:s3cret@index-db.internal:25060/substreams?sslmode=require";

describe("index DSN", () => {
  // The production incident. One DSN, two clients: the sink's libpq-style client took `require` as
  // "encrypt, do not verify" and connected; pg took it as "verify" and refused every connection with
  // `self-signed certificate`. Reading the string the way its owner does is the fix.
  it("reads sslmode=require the way libpq and the sink do: encrypted, chain not verified", () => {
    const c = indexPoolConfig(DSN);
    expect(c.ssl).toEqual({ rejectUnauthorized: false });
    expect(c).toMatchObject({ host: "index-db.internal", port: 25060, database: "substreams", user: "sink", password: "s3cret" });
    // Built from the parsed fields, never from the string — see the trap below.
    expect(c).not.toHaveProperty("connectionString");
  });

  it("still verifies when the DSN asks for it, exactly as libpq would", () => {
    const c = indexPoolConfig(DSN.replace("require", "verify-full"));
    expect(c.ssl).toEqual({});
    expect(indexPoolConfig(DSN.replace("require", "disable")).ssl).toBe(false);
  });

  it("verifies the chain against a given certificate, but not the name (verify-ca)", () => {
    const dir = mkdtempSync(join(tmpdir(), "insight-ca-"));
    const caFile = join(dir, "server.crt");
    writeFileSync(caFile, "-----BEGIN CERTIFICATE-----\nnot-really\n-----END CERTIFICATE-----\n");
    const ssl = indexPoolConfig(DSN, caFile).ssl as pg.ConnectionConfig["ssl"] & object;
    expect(ssl).toMatchObject({ rejectUnauthorized: true, ca: expect.stringContaining("BEGIN CERTIFICATE") });
    expect((ssl as { checkServerIdentity: () => unknown }).checkServerIdentity()).toBeUndefined();
  });

  // The obvious one-line fix — keep the connection string, add `ssl: { rejectUnauthorized: false }` next
  // to it — does nothing: pg merges the parsed string OVER the explicit config, and the string's own
  // `sslmode` wins. This pins that fact so nobody "simplifies" indexPoolConfig back into it.
  it("documents why an ssl override next to a connectionString is not a fix", () => {
    const client = new pg.Client({ connectionString: DSN, ssl: { rejectUnauthorized: false } });
    const params = (client as unknown as { connectionParameters: { ssl: unknown } }).connectionParameters;
    expect(params.ssl).toEqual({}); // verification on, override lost
  });
});

describe("index errors", () => {
  it("turns not being able to reach the index into a transient SourceUnavailable", () => {
    for (const code of ["DEPTH_ZERO_SELF_SIGNED_CERT", "ECONNREFUSED", "ETIMEDOUT", undefined, "08006", "28P01", "3D000", "57P03"]) {
      const err = Object.assign(new Error(`boom ${code}`), code ? { code } : {});
      const out = translate(err);
      expect(out, String(code)).toBeInstanceOf(SourceUnavailable);
      expect(out).toMatchObject({ deterministic: false, message: `index unreachable: boom ${code}` });
    }
  });

  it("leaves a SQL error alone — that is a bug or a schema mismatch, and it must stay loud", () => {
    for (const code of ["42P01", "3F000", "22P02", "42601"]) {
      const err = Object.assign(new Error("relation does not exist"), { code });
      expect(translate(err)).toBe(err);
    }
  });

  it("reports an unreachable server from a real pool, without throwing from the probe", async () => {
    // Nothing listens on port 1; the refusal is immediate, so this is fast and needs no database.
    const db = openIndexDb("postgresql://u:p@127.0.0.1:1/x?sslmode=require");
    try {
      await expect(db.query("SELECT 1")).rejects.toMatchObject({ name: "SourceUnavailable", deterministic: false });
      const r = await db.reachable(2_000);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/ECONNREFUSED|connect/i);
    } finally {
      await db.end();
    }
  });
});
