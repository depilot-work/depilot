import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import type { Address } from "viem";
import { ARB_USDC, ARB_USDT, positionView, Q96, ZERO } from "@/test/fixtures";
import { PositionCard } from "./PositionCard";
import { isExpanded, toggleFlip } from "./cardDetails";

// The two hooks that reach the network are stubbed; these tests are about the per-card details
// toggle (task_185), not about what the details show.
vi.mock("@/hooks/usePool", () => ({
  usePool: () => ({ pool: undefined, apr: undefined, days: undefined, isPending: false, isError: false, hasSource: false }),
}));
vi.mock("@/hooks/useManagerLedger", () => ({ useManagerLedger: () => ({ data: undefined }) }));
vi.mock("@/hooks/usePositionHistory", () => ({
  usePositionHistory: () => ({ data: undefined, loaded: false, loading: false, load: () => {}, error: undefined, source: undefined }),
}));

const get = (a: Address) => ({ symbol: a === ARB_USDC ? "USDC" : "USDT", decimals: 6 });
const p = positionView({
  key: { currency0: ARB_USDC, currency1: ARB_USDT, fee: 100, tickSpacing: 1, hooks: ZERO },
  tickLower: -100,
  tickUpper: 100,
  sqrtPriceX96: Q96,
  amount0: 1_000_000n,
  amount1: 1_000_000n,
  fees0: 1_000n, // non-zero so "Collect fees" is enabled and its click is a real click
});

// The page's wiring in miniature: a flip set over a global mode, the card's state derived from both.
function Harness({ globalAdvanced = false, spies }: { globalAdvanced?: boolean; spies?: Record<string, () => void> }) {
  const [flipped, setFlipped] = useState<Set<string>>(() => new Set());
  const toggle = (salt: string) => setFlipped((s) => toggleFlip(s, salt));
  return (
    <PositionCard
      p={p}
      chainId={42161}
      manager={ARB_USDC}
      get={get}
      protocolFeeBps={0}
      advanced={isExpanded(p.salt, flipped, globalAdvanced)}
      onToggleDetails={toggle}
      busy={false}
      onCollect={spies?.collect ?? (() => {})}
      onMove={spies?.move ?? (() => {})}
      onRecenter={spies?.recenter ?? (() => {})}
    />
  );
}

const chevron = () => screen.getByRole("button", { name: /details for USDC\/USDT 0.01%/ });
const expanded = () => chevron().getAttribute("aria-expanded") === "true";
// A Field label that only exists in the details body.
const detailsShown = () => screen.queryByText("Position salt") !== null;

afterEach(() => {
  window.getSelection()?.removeAllRanges();
});

describe("PositionCard details toggle (task_185)", () => {
  it("opens and closes the details on a click on the pair name", () => {
    render(<Harness />);
    expect(expanded()).toBe(false);
    expect(detailsShown()).toBe(false);
    fireEvent.click(screen.getByText("USDC/USDT"));
    expect(expanded()).toBe(true);
    expect(detailsShown()).toBe(true);
    fireEvent.click(screen.getByText("USDC/USDT"));
    expect(expanded()).toBe(false);
    expect(detailsShown()).toBe(false);
  });

  it("names the pair and the state on the chevron", () => {
    render(<Harness />);
    expect(chevron()).toHaveAttribute("aria-label", "Show details for USDC/USDT 0.01%");
    expect(chevron()).toHaveAttribute("title", "Show details");
    fireEvent.click(chevron());
    expect(chevron()).toHaveAttribute("aria-label", "Hide details for USDC/USDT 0.01%");
    expect(chevron()).toHaveAttribute("title", "Hide details");
  });

  it("does not toggle on the row's own controls", () => {
    const spies = { collect: vi.fn(), move: vi.fn(), recenter: vi.fn() };
    render(<Harness spies={spies} />);
    fireEvent.click(screen.getByRole("button", { name: "Collect fees" }));
    fireEvent.click(screen.getByRole("button", { name: "Move" }));
    fireEvent.click(screen.getByRole("button", { name: "Recenter" }));
    expect(spies.collect).toHaveBeenCalledOnce();
    expect(spies.move).toHaveBeenCalledOnce();
    expect(spies.recenter).toHaveBeenCalledOnce();
    expect(expanded()).toBe(false);
  });

  it("does not toggle on a CopyButton inside the details", () => {
    render(<Harness />);
    fireEvent.click(chevron());
    const copy = screen.getAllByRole("button", { name: /copy/i })[0];
    fireEvent.click(copy);
    expect(expanded()).toBe(true);
  });

  it("toggles from the keyboard on the chevron (a real button: Enter and Space)", () => {
    render(<Harness />);
    const btn = chevron();
    expect(btn.tagName).toBe("BUTTON");
    expect(btn).toHaveAttribute("type", "button");
    // jsdom does not synthesise a click from a key press; a native <button> does in every browser,
    // which is the point of using one. Assert the element, then drive the click it would produce.
    btn.focus();
    expect(document.activeElement).toBe(btn);
    fireEvent.keyDown(btn, { key: "Enter" });
    fireEvent.click(btn);
    expect(expanded()).toBe(true);
    fireEvent.keyDown(btn, { key: " " });
    fireEvent.click(btn);
    expect(expanded()).toBe(false);
  });

  it("points aria-controls at the details region", () => {
    const { container } = render(<Harness />);
    const id = chevron().getAttribute("aria-controls");
    expect(id).toBeTruthy();
    const region = container.querySelector(`[id="${id}"]`);
    expect(region).not.toBeNull();
    expect(region?.childElementCount).toBe(0); // rendered empty while collapsed
    fireEvent.click(chevron());
    expect(region?.textContent).toContain("Position salt");
  });

  it("does not toggle when the click ends a text selection", () => {
    render(<Harness />);
    const name = screen.getByText("USDC/USDT");
    const range = document.createRange();
    range.selectNodeContents(name);
    window.getSelection()?.addRange(range);
    expect(window.getSelection()?.toString()).toBe("USDC/USDT");
    fireEvent.click(name);
    expect(expanded()).toBe(false);
  });

  it("collapses a card when the global mode is Advanced, from the row and from the bottom button", () => {
    render(<Harness globalAdvanced />);
    expect(expanded()).toBe(true);
    fireEvent.click(screen.getByText("USDC/USDT"));
    expect(expanded()).toBe(false);
    expect(detailsShown()).toBe(false);
    fireEvent.click(chevron());
    expect(expanded()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Hide details" }));
    expect(expanded()).toBe(false);
  });
});
