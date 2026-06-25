"use client";

import { useAccount, useChainId } from "wagmi";
import { useMode } from "@/mode/ModeProvider";
import deployments from "@config/deployments.json";

// HUB (placeholder). Step 3 wires useManagers (Ponder / getLogs) to list the user's
// managers with aggregates. For now it reflects connection + mode + per-chain deploy status.
export default function HubPage() {
  const { isConnected, address } = useAccount();
  const chainId = useChainId();
  const { mode } = useMode();

  const dep = (deployments as Record<string, { factory?: string }>)[String(chainId)];
  const factory = dep?.factory;
  const deployed = !!factory && factory !== "0x0000000000000000000000000000000000000000";

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-lg font-semibold">My Managers</h1>
        <button className="btn btn-accent" disabled={!isConnected || !deployed}>
          + Create
        </button>
      </div>

      {!isConnected && (
        <div className="panel p-6 text-muted">Connect a wallet to view your managers.</div>
      )}

      {isConnected && !deployed && (
        <div className="panel p-6 text-warn">
          StableLP infrastructure is not deployed on this chain yet (no factory in
          <span className="num"> deployments.json</span>). Switch chains or deploy the contracts.
        </div>
      )}

      {isConnected && deployed && (
        <div className="panel p-6 text-muted">
          <p>Connected as <span className="num text-fg">{address}</span></p>
          <p className="mt-1">Mode: <span className="text-fg">{mode}</span> · Factory:{" "}
            <span className="num text-fg">{factory}</span></p>
          <p className="mt-3 text-sm">
            Manager list (UniLens aggregates) lands in step 3. Scaffold is live.
          </p>
        </div>
      )}
    </div>
  );
}
