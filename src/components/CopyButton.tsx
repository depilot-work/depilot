"use client";

import { useState } from "react";

// Copy-to-clipboard icon button with a transient "copied" tick. No icon lib → inline SVGs.
export function CopyButton({ value, title = "Copy", className = "" }: { value: string; title?: string; className?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* clipboard unavailable (insecure context) — no-op */
    }
  }

  return (
    <button
      type="button"
      onClick={copy}
      title={copied ? "Copied" : title}
      aria-label={title}
      className={`inline-flex items-center text-muted transition-colors hover:text-accent ${className}`}
    >
      {copied ? (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )}
    </button>
  );
}

// Text + copy icon. `value` is what's copied; `children` (defaults to value) is what's shown.
export function Copyable({
  value,
  children,
  className = "",
}: {
  value: string;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      <span className="truncate" title={value}>
        {children ?? value}
      </span>
      <CopyButton value={value} />
    </span>
  );
}
