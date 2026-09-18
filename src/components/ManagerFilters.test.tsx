import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ManagerFilters } from "./ManagerFilters";

vi.mock("@/components/ChainIcon", () => ({ ChainIcon: () => null }));

describe("ManagerFilters", () => {
  it("offers one chip per chain plus All, and reports the choice", () => {
    const onChain = vi.fn();
    render(<ManagerFilters chains={[1, 42161]} filters={{ chainId: null, hideDust: false }} onChain={onChain} onHideDust={vi.fn()} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["All", "ETH", "AR"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.click(tabs[2]);
    expect(onChain).toHaveBeenCalledWith(42161);
  });

  it("shows no chips for a single-chain wallet — nothing to choose between", () => {
    render(<ManagerFilters chains={[130]} filters={{ chainId: null, hideDust: false }} onChain={vi.fn()} onHideDust={vi.fn()} />);
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByRole("checkbox")).toBeInTheDocument();
  });

  it("reads a persisted chain the wallet no longer owns on as All", () => {
    render(<ManagerFilters chains={[1, 130]} filters={{ chainId: 8453, hideDust: false }} onChain={vi.fn()} onHideDust={vi.fn()} />);
    expect(screen.getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");
  });

  it("toggles the dust switch", () => {
    const onHideDust = vi.fn();
    render(<ManagerFilters chains={[1]} filters={{ chainId: null, hideDust: false }} onChain={vi.fn()} onHideDust={onHideDust} />);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(onHideDust).toHaveBeenCalledWith(true);
    expect(screen.getByText(/Hide/).textContent).toBe("Hide < $7");
  });
});
