import type { Address } from "viem";
import { PreviewRow } from "@/components/ui/DataRow";
import { fmtAmount, fmtUsd } from "@/lib/format";
import type { Flow } from "@/lib/tx/transfers";

// Pre-confirm summary of the batch (positions opened/topped-up, tokens spent, swap total).
export function AllocPreview({
  opens,
  topups,
  spendList,
  totalSwap,
  source,
  get,
}: {
  opens: number;
  topups: number;
  spendList: Flow[];
  totalSwap: number;
  source: Address | "auto";
  get: (a: Address) => { symbol: string; decimals: number };
}) {
  return (
    <div className="space-y-1 rounded-[11px] border border-line bg-s1 px-3.5 py-3 text-[12px] text-tx2">
      <div className="text-[11px] uppercase tracking-[.06em] text-tx3">Preview</div>
      <PreviewRow k="Positions" v={`${opens} open · ${topups} top up`} />
      {spendList.map((s) => (
        <PreviewRow key={s.token} k={`Spends ${get(s.token).symbol}`} v={fmtAmount(s.value, get(s.token).decimals, 4)} />
      ))}
      {totalSwap > 0 && <PreviewRow k="Swaps" v={`~${fmtUsd(totalSwap)}`} />}
      {source !== "auto" && (
        <div className="pt-1 text-[11px] text-tx3">Only {get(source).symbol} is spent (other side from swap).</div>
      )}
    </div>
  );
}
