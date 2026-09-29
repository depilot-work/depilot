import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { positionView, poolKey, USDC, USDT } from "@/test/fixtures";
import { ClaimFeesModal } from "./ClaimFeesModal";

// U3: the popup is a full-screen overlay, and the fee write's outcome used to be drawn on the page
// underneath it — invisible exactly while the user was deciding whether to try again.
const position = positionView({ key: poolKey(USDC, USDT), fees0: 10n ** 6n, fees1: 0n });
const idle = { isPending: false, isConfirming: false };

function renderModal(tx: Parameters<typeof ClaimFeesModal>[0]["tx"]) {
  return render(
    <ClaimFeesModal
      open
      onClose={() => {}}
      position={position}
      get={() => ({ symbol: "TKN", decimals: 6 })}
      protocolFeeBps={0}
      advanced={false}
      tx={tx}
      what="collecting fees"
      chainId={42161}
      onConfirm={vi.fn()}
    />,
  );
}

describe("ClaimFeesModal — the write's outcome", () => {
  it("shows a wallet rejection inside the popup", () => {
    renderModal({ ...idle, error: new Error("User rejected the request.") });
    expect(screen.getByText(/rejected the request in your wallet/i)).toBeTruthy();
  });

  it("shows a mined revert inside the popup", () => {
    renderModal({ ...idle, reverted: true });
    expect(screen.getByText(/collecting fees did not happen/)).toBeTruthy();
  });

  it("tells signing apart from mining", () => {
    const { unmount } = renderModal({ ...idle, isPending: true });
    expect(screen.getByRole("button", { name: "Confirm in wallet…" })).toBeTruthy();
    unmount();
    renderModal({ ...idle, isConfirming: true });
    expect(screen.getByRole("button", { name: "Collecting…" })).toBeTruthy();
  });
});
