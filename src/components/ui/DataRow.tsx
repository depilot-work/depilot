import type { ReactNode } from "react";

/** Boxed label/value stat tile (used in position & pool detail grids). `note` says why a value is "—". */
export function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="panel p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="num mt-1 text-lg text-fg">{value}</div>
      {note && <div className="mt-0.5 text-[11px] text-muted">{note}</div>}
    </div>
  );
}

/** Inline label-over-value field (used in position & pool detail grids). */
export function Field({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted">{label}</div>
      {/* overflow-wrap: an 18-digit liquidity must wrap at 360 px, not widen the grid past the screen. */}
      <div className="num text-fg [overflow-wrap:anywhere]">{value}</div>
    </div>
  );
}

/** Key/value row for tx previews (allocate & withdraw confirmation panels). */
export function PreviewRow({ k, v }: { k: string; v: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-tx3">{k}</span>
      <span className="num text-tx2">{v}</span>
    </div>
  );
}
