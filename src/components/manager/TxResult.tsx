import type { Address } from "viem";
import { fmtAmount } from "@/lib/format";
import type { Flow } from "@/lib/tx/transfers";

// The post-tx breakdown both the allocate and withdraw flows end on: a headline list of where the
// money went, an optional secondary list of what came back, and the way out. AllocResult and
// WithdrawResult were the same 38 lines of markup apart from three strings and the prop names.
export function TxResult({
  title,
  primaryLabel,
  primary,
  secondaryLabel,
  secondary,
  get,
  onDone,
}: {
  title: string;
  primaryLabel: string;
  /** The main flows. An empty list renders an em dash — "the tx did nothing" is a real answer. */
  primary: Flow[];
  secondaryLabel: string;
  /** Residual/dust flows; the whole section is hidden when there are none. */
  secondary: Flow[];
  get: (a: Address) => { symbol: string; decimals: number };
  onDone: () => void;
}) {
  const line = (f: Flow) => `${fmtAmount(f.value, get(f.token).decimals, 4)} ${get(f.token).symbol}`;
  return (
    <div className="card space-y-4 p-5">
      <div className="flex items-center gap-2">
        <span className="dot-live" />
        <h2 className="font-display text-[16px] font-semibold">{title}</h2>
      </div>
      <div className="space-y-2 rounded-[12px] border border-line2 bg-bg p-3.5">
        <div className="text-[11px] uppercase tracking-[.06em] text-tx3">{primaryLabel}</div>
        {primary.length ? (
          primary.map((f) => (
            <div key={f.token} className="num text-[13.5px] font-semibold text-accent">
              {line(f)}
            </div>
          ))
        ) : (
          <div className="text-[12px] text-tx3">—</div>
        )}
        {secondary.length > 0 && (
          <>
            <div className="mt-2 text-[11px] uppercase tracking-[.06em] text-tx3">{secondaryLabel}</div>
            {secondary.map((f) => (
              <div key={f.token} className="num text-[12px] text-tx2">
                {line(f)}
              </div>
            ))}
          </>
        )}
      </div>
      <button className="btn-accent w-full" onClick={onDone}>
        Back to manager
      </button>
    </div>
  );
}
