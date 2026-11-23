"use client";

// Client half of the error sink (task_058). Sends what broke to /api/client-error and, whatever
// happens, gets out of the way: every path here swallows its own failures, because this code runs
// at the exact moment the app is already in trouble.
//
// Deliberately tiny and dependency-free. The alternative considered was @sentry/nextjs, whose client
// bundle costs ~57 KB gz — against a first-load budget the audit already flags — while its one
// decisive advantage, symbolication, is broken on Next 16 + Turbopack. See tasks/task_058.

const ENDPOINT = "/api/client-error";

export type ErrorKind = "error" | "unhandledrejection" | "boundary";

let installed = false;

function send(payload: Record<string, unknown>): void {
  try {
    const body = JSON.stringify(payload);
    // sendBeacon survives the page going away — which is exactly when a fatal error fires. It is
    // also fire-and-forget by definition, so a slow sink cannot stall the tab.
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      navigator.sendBeacon(ENDPOINT, new Blob([body], { type: "application/json" }));
      return;
    }
    void fetch(ENDPOINT, { method: "POST", body, keepalive: true, headers: { "content-type": "application/json" } }).catch(
      () => {},
    );
  } catch {
    // Reporting must never be the thing that breaks.
  }
}

/**
 * Was the page machine-translated when it broke? Chrome's translator marks <html> with
 * translated-ltr/-rtl and wraps text in <font style="vertical-align: inherit">, which React then
 * fails to remove (removeChild / #418, task_272). Never throws.
 */
export function pageTranslated(): boolean | undefined {
  try {
    if (typeof document === "undefined") return undefined;
    const cl = document.documentElement.classList;
    if (cl.contains("translated-ltr") || cl.contains("translated-rtl")) return true;
    return !!document.body?.querySelector('font[style*="vertical-align"]');
  } catch {
    return undefined;
  }
}

function browserLang(): string | undefined {
  try {
    return typeof navigator !== "undefined" && typeof navigator.language === "string" ? navigator.language : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Report one error. `route` is sent as the current path and normalized server-side into a pattern —
 * the raw path contains wallet addresses, so nothing here should be treated as safe to keep.
 */
export function report(error: unknown, kind: ErrorKind = "error", chainId?: number): void {
  const e = error instanceof Error ? error : undefined;
  const translated = pageTranslated();
  const lang = browserLang();
  send({
    kind,
    name: e?.name ?? (typeof error === "string" ? "Error" : typeof error),
    message: e?.message ?? (typeof error === "string" ? error : ""),
    stack: e?.stack ?? "",
    route: typeof location !== "undefined" ? location.pathname : "/",
    ...(chainId !== undefined ? { chainId } : {}),
    ...(translated !== undefined ? { translated } : {}),
    ...(lang !== undefined ? { lang } : {}),
  });
}

/**
 * Catch what no React boundary can: throws outside render, and rejected promises nobody awaited —
 * which in this app means most wallet and RPC failures.
 *
 * Idempotent: React 18+ mounts effects twice in development, and two listeners would double every
 * report.
 */
export function installGlobalReporting(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;

  window.addEventListener("error", (event: ErrorEvent) => {
    report(event.error ?? event.message, "error");
  });

  window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    report(event.reason, "unhandledrejection");
  });
}
