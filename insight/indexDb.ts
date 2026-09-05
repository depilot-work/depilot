import { readFileSync } from "node:fs";
import pg from "pg";
import { parse, toClientConfig } from "pg-connection-string";
import type { Queryer } from "./sources/graphHistory.js";
import { SourceUnavailable } from "./sources/types.js";

/**
 * The connection to the Substreams index, and the one place its DSN is interpreted.
 *
 * The DSN is shared with the sink that writes the index (`SINK_DSN`, one file on the host, handed to
 * both containers) and it ends in `sslmode=require`. The sink is a Go program and reads that the way
 * libpq does: encrypt, do not verify the chain. `pg` since 8.11 reads it differently — every `sslmode`
 * turns verification ON — so the same string opened a TLS session for the sink and refused one for us,
 * with `self-signed certificate`, on every request (task_089).
 *
 * The fix is to read the string the way its owner does. `pg-connection-string` ships libpq semantics
 * behind `useLibpqCompat` (and `pg` 9 will make them the default), so the DSN is parsed here with that
 * flag and the pool is built from the RESULT, not from the string. That last part matters: `pg` merges a
 * `connectionString` over any explicit config, so passing `ssl: { rejectUnauthorized: false }` next to
 * the string is silently overridden by the string's own `sslmode` — the obvious one-line fix does not
 * work, and there is a test below to keep it from coming back.
 *
 * This is not "turn verification off". `sslmode=verify-full` in the DSN still verifies, exactly as it
 * would for the sink; `require` means what it means to libpq. For real verification of a server that
 * signs its own certificate, hand the certificate over as a file (`INSIGHT_PG_CA_FILE`): the chain is
 * then checked against it and only it. The host name is not — the server is addressed by IP and a
 * self-signed Postgres certificate names nothing — which is libpq's `verify-ca`.
 */

export type Reachability = { ok: true } | { ok: false; error: string };

export type IndexDb = Queryer & {
  /** One round trip, bounded in time. Never throws — this is what `/healthz` reports, not what it dies on. */
  reachable(timeoutMs?: number): Promise<Reachability>;
  end(): Promise<void>;
};

export function indexPoolConfig(dsn: string, caFile?: string): pg.PoolConfig {
  const config = toClientConfig(parse(dsn, { useLibpqCompat: true }));
  if (caFile) {
    const base = typeof config.ssl === "object" && config.ssl ? config.ssl : {};
    config.ssl = {
      ...base,
      ca: readFileSync(caFile, "utf8"),
      rejectUnauthorized: true,
      checkServerIdentity: () => undefined,
    };
  }
  return {
    ...config,
    max: 4,
    // A database that accepts the TCP connection and then says nothing must not hold a request open
    // indefinitely: the cascade has two more sources to try.
    connectionTimeoutMillis: 5_000,
  };
}

export function openIndexDb(dsn: string, opts: { caFile?: string } = {}): IndexDb {
  const pool = new pg.Pool(indexPoolConfig(dsn, opts.caFile));
  // An idle client dropped by the server (restart, network) emits here; unhandled, it takes the
  // process down with it. Logging is all that is needed — the next query gets a fresh client.
  pool.on("error", (err) => console.error(`index: idle client error: ${err.message}`));

  return {
    async query<R extends object>(text: string, values?: unknown[]): Promise<{ rows: R[] }> {
      try {
        return (await pool.query(text, values)) as unknown as { rows: R[] };
      } catch (err) {
        throw translate(err);
      }
    },

    async reachable(timeoutMs = 2_000) {
      let timer: NodeJS.Timeout | undefined;
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer within ${timeoutMs} ms`)), timeoutMs);
      });
      try {
        await Promise.race([pool.query("SELECT 1"), deadline]);
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        clearTimeout(timer);
      }
    },

    end: () => pool.end(),
  };
}

/**
 * Turn "could not ask the index" into the cascade's own word for it.
 *
 * The cascade treats anything but {@link SourceUnavailable} as a bug in the source and labels it
 * `unexpected`. A refused connection, a TLS failure or a timeout is not a bug in the query — it is the
 * index being out of reach, which the cascade already knows how to handle: fall through, say so, and
 * mark it transient. A SQL error, on the other hand, IS a bug here or a schema that does not match, and
 * it stays loud. The two are told apart by the error code: SQL errors carry a five-character SQLSTATE,
 * except for the classes that are themselves about not being able to talk to the server — 08
 * (connection), 28 (authentication), 3D (unknown database), 57 (operator intervention: shutdown,
 * cannot connect now).
 */
export function translate(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  const code = (err as { code?: unknown }).code;
  const sqlstate = typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
  if (sqlstate && !/^(08|28|3D|57)/.test(sqlstate)) return err;
  return new SourceUnavailable(`index unreachable: ${err.message}`, false);
}
