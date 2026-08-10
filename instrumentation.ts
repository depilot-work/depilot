// Server half of the error sink (task_058).
//
// Next redacts server-component errors before they reach the browser: the client is handed a generic
// message and a `digest`, nothing else. So the client report for a server-side failure says "an
// error happened" and names an opaque id — useful only if the other half of the pair is written
// somewhere. This hook is that other half, and it writes the same NDJSON record shape with the same
// digest, so the two can be joined.

import type { Instrumentation } from "next";

export const onRequestError: Instrumentation.onRequestError = async (err, request, context) => {
  // Next compiles this file for EVERY runtime it may start, edge included — and the build fails
  // there on `node:fs`/`node:crypto`, which the sink is built on. The runtime check has to come
  // first and the import has to be dynamic; a top-level import would be bundled for edge regardless
  // of any guard around its use.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { toRecord, recordClientError, clientErrorSinkEnabled } = await import("@/lib/server/clientErrors");
  if (!clientErrorSinkEnabled) return;

  const e = err as { name?: string; message?: string; stack?: string; digest?: string };
  const record = toRecord({
    kind: "server",
    name: e?.name ?? "Error",
    // The digest is the only thing tying this to the browser's report, so it rides along in the
    // message rather than in a field of its own — the record shape stays Sentry-shaped.
    message: e?.digest ? `${e.message ?? ""} [digest ${e.digest}]` : (e?.message ?? ""),
    stack: e?.stack ?? "",
    route: request.path,
  });
  if (!record) return;

  recordClientError({ ...record, kind: "server", type: `${record.type} (${context.routerKind})` });
};
