"use client";

import { useEffect } from "react";
import { report } from "@/lib/report";

// The boundary of last resort: a throw in the root layout itself replaces the whole document, so
// this file must render its own <html>/<body> and cannot use anything from the layout — no fonts,
// no providers, no design tokens. Hence the inline styles.
//
// It did not exist before task_058, which meant a root-layout crash was caught by nothing and shown
// as the framework's default page, with nobody told about it.
export default function GlobalError({ error }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    report(error, "boundary");
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0C0F14",
          color: "#E6EAF2",
          fontFamily: "system-ui, sans-serif",
          padding: "24px",
        }}
      >
        <div style={{ maxWidth: 460, textAlign: "center" }}>
          <h1 style={{ fontSize: 20, margin: "0 0 8px" }}>Something went wrong</h1>
          <p style={{ opacity: 0.7, lineHeight: 1.5, margin: "0 0 20px" }}>
            The page failed to load. Reloading usually helps — your funds are held by your own manager
            contract and are not affected by this.
          </p>
          {/* A full document load, not `reset()` and not a `<Link>`: the root layout is what failed,
              so re-rendering it — which is all a soft navigation would do — is the least likely
              thing to work. */}
          <button
            // Правило @next/next/no-location-assign-relative-destination (новое в next 16.3)
            // советует здесь router.push или redirect. Это неверный совет именно для этого места:
            // граница последней надежды сработала на падении корневого layout, а мягкая навигация
            // перерисует тот самый layout, который только что упал. Нужна полная перезагрузка.
            // eslint-disable-next-line @next/next/no-location-assign-relative-destination
            onClick={() => window.location.assign("/")}
            style={{
              border: "none",
              cursor: "pointer",
              font: "inherit",
              display: "inline-block",
              padding: "10px 18px",
              borderRadius: 8,
              background: "#31E5A4",
              color: "#03110C",
              fontWeight: 600,
            }}
          >
            Reload Depilot
          </button>
          {error.digest && (
            <p style={{ opacity: 0.4, fontSize: 12, marginTop: 20 }}>Reference: {error.digest}</p>
          )}
        </div>
      </body>
    </html>
  );
}
