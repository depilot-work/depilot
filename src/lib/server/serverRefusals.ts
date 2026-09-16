import { clientErrorSinkEnabled, recordClientError, toRecord } from "./clientErrors";
import { clientKey } from "./rpcLimit";

// Requests Next refuses before any handler of ours runs, made visible (task_110).
//
// `onRequestError` in instrumentation.ts is the sink's server half, and it catches what surfaces from
// a render or a route handler. A Server Action whose id does not exist is refused at the door: Next
// prints "Server Reference ID did not match" to stdout, answers 404, and never calls the hook. So a
// night of 45 such refusals in 50 seconds left client-errors.ndjson at 0 bytes while the container's
// 2 MB stdout ring rolled over. Reproduced locally on 2026-09-16: sink enabled, `next-action: x`,
// 404 in 90 ms, nothing written.
//
// This product has no Server Actions at all, so every `next-action` request is a probe, and the
// proxy answers it itself — with the same 404 — after writing it here. The record carries a prefix of
// the client key, which the stdout line never had, so the source of a burst can be named.
//
// Rate-capped per kind the way rpcLog.ts caps refusals, and for the same reason: the line is written
// on EVERY refusal, refusals arrive exactly when someone is hammering, and a defence that fills the
// disk is a second vulnerability. The suppressed count rides in the next record, not into the void.

const MIN_GAP_MS = 200;
const lastAt = new Map<string, number>();
const dropped = new Map<string, number>();

export function recordServerRefusal(
  input: { kind: string; message: string; route: string; headers: Headers },
  now: number = Date.now(),
): void {
  if (!clientErrorSinkEnabled) return;
  const prev = lastAt.get(input.kind);
  if (prev !== undefined && now - prev < MIN_GAP_MS) {
    dropped.set(input.kind, (dropped.get(input.kind) ?? 0) + 1);
    return;
  }
  lastAt.set(input.kind, now);
  const n = dropped.get(input.kind) ?? 0;
  dropped.set(input.kind, 0);

  const record = toRecord({ kind: "server", name: input.kind, message: input.message, stack: "", route: input.route }, { now: () => now });
  if (!record) return;
  recordClientError({
    ...record,
    client: clientKey(input.headers).slice(0, 7),
    ...(n > 0 ? { dropped: n } : {}),
  });
}

/** Test seam: forget the rate-cap state. */
export function resetServerRefusals(): void {
  lastAt.clear();
  dropped.clear();
}
