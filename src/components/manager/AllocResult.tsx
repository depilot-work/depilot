import type { Address } from "viem";
import { TxResult } from "@/components/manager/TxResult";
import type { Flow } from "@/lib/tx/transfers";

// Post-tx breakdown: net deployed into positions vs residual returned to idle (decoded from Transfers).
export function AllocResult({
  result,
  get,
  onDone,
}: {
  result: { deployed: Flow[]; returned: Flow[] };
  get: (a: Address) => { symbol: string; decimals: number };
  onDone: () => void;
}) {
  return (
    <TxResult
      title="Allocation complete"
      primaryLabel="Deployed into positions"
      primary={result.deployed}
      secondaryLabel="Returned to idle"
      secondary={result.returned}
      get={get}
      onDone={onDone}
    />
  );
}
