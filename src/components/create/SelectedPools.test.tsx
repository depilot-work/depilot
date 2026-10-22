import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import type { Address } from "viem";
import { SelectedPools } from "./SelectedPools";
import { toSelected } from "@/lib/create/selection";

const pool = (i: number) =>
  toSelected({
    currency0: `0x${(i + 1).toString(16).padStart(40, "a")}` as Address,
    currency1: `0x${(i + 1).toString(16).padStart(40, "b")}` as Address,
    fee: 100,
    tickSpacing: 1,
    hooks: "0x0000000000000000000000000000000000000000",
    symbol0: `T${i}`,
    symbol1: "USDC",
    decimals0: 6,
    decimals1: 6,
  });

describe("SelectedPools", () => {
  it("keeps the rows in a capped scroll box, the count outside it (task_186)", () => {
    const pools = Array.from({ length: 10 }, (_, i) => pool(i));
    render(
      <SelectedPools pools={pools} chainId={1} product="stable" editable={false} onPatch={() => {}} onRemove={() => {}} />,
    );
    const box = screen.getByTestId("selected-pools");
    // Uncapped, every pick grew the modal and pushed the available-pools list out of reach.
    expect(box.className).toMatch(/max-h-\[/);
    expect(box.className).toContain("overflow-y-auto");
    expect(box.children).toHaveLength(10);
    // The heading stays put while the rows scroll.
    expect(box.contains(screen.getByText(/Selected \(10\//))).toBe(false);
  });

  it("shows the empty state without a scroll box", () => {
    render(<SelectedPools pools={[]} chainId={1} product="stable" editable={false} onPatch={() => {}} onRemove={() => {}} />);
    expect(screen.getByText("No pools selected yet.")).toBeInTheDocument();
    expect(screen.queryByTestId("selected-pools")).toBeNull();
  });
});
