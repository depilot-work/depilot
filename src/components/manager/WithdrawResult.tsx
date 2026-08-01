import type { Address } from "viem";
import { TxResult } from "@/components/manager/TxResult";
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
  return (
    <TxResult
      title="Withdrawal complete"
      primaryLabel="Sent to recipient"
      primary={result.toRecipient}
      secondaryLabel="Dust returned to manager"
      secondary={result.toManager}
      get={meta}
      onDone={onDone}
    />
  );
}
