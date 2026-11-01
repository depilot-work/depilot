// Which funnel event (if any) a wagmi account-status change means (task_220). Pure, so it is testable
// without wagmi or React.
//
// wallet_connect = "the user connected a wallet in this tab": only `connecting → connected`, i.e. a
// manual connect(). On every full page load wagmi auto-reconnects the stored connector
// (`reconnecting → connected`), which is not a user action and must not count. The same goes for
// `reconnecting → disconnected` (a failed auto-reconnect) — only `connected → disconnected` is a
// wallet_disconnect.
export type WalletStatus = "connected" | "connecting" | "reconnecting" | "disconnected";

export function connectTransition(prev: WalletStatus, next: WalletStatus): "wallet_connect" | "wallet_disconnect" | null {
  if (prev === "connecting" && next === "connected") return "wallet_connect";
  if (prev === "connected" && next === "disconnected") return "wallet_disconnect";
  return null;
}
