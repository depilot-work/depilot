import type { Address } from "viem";
import { fmtAmount } from "@/lib/format";
import type { Flow } from "@/lib/tx/transfers";

// Post-tx breakdown: actual ERC20 flows decoded from the executed transactions' Transfer events.
export function WithdrawResult({
  result,
  meta,
  onDone,
}: {
  result: { toRecipient: Flow[]; toManager: Flow[] };
  meta: (a: Address) => { symbol: string; decimals: number };
  onDone: () => void;
}) {
  const line = (f: Flow) => `${fmtAmount(f.value, meta(f.token).decimals, 4)} ${meta(f.token).symbol}`;
  return (
    <div className="card space-y-4 p-5">
      <div className="flex items-center gap-2">
        <span className="dot-live" />
        <h2 className="font-display text-[16px] font-semibold">Withdrawal complete</h2>
      </div>
      <div className="space-y-2 rounded-[12px] border border-line2 bg-bg p-3.5">
        <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Sent to recipient</div>
        {result.toRecipient.length ? (
          result.toRecipient.map((f) => (
            <div key={f.token} className="num text-[13.5px] font-semibold text-accent">{line(f)}</div>
          ))
        ) : (
          <div className="text-[12px] text-tx3">—</div>
        )}
        {result.toManager.length > 0 && (
          <>
            <div className="mt-2 text-[11px] uppercase tracking-[.06em] text-tx3">Dust returned to manager</div>
            {result.toManager.map((f) => (
              <div key={f.token} className="num text-[12px] text-tx2">{line(f)}</div>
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
