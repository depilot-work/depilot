import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Address } from "viem";
import { positionView, poolKey, Q96, USDC, USDT } from "@/test/fixtures";
import type { RecenterParams } from "@/lib/planner/recenter";
import { RecenterModal } from "./RecenterModal";

// The hooks that reach the chain are stubbed; the test is about what the modal lets through to the
// wallet. `hooks` is hoisted with the mocks so each test can set the oracle reference it wants.
const hooks = vi.hoisted(() => ({
  recenter: vi.fn(),
  reset: vi.fn(),
  ref: {} as Record<string, unknown>,
  status: {} as Record<string, unknown>,
}));
vi.mock("@/hooks/useRecenter", () => ({
  useRecenter: () => ({
    recenter: hooks.recenter,
    reset: hooks.reset,
    isPending: false,
    isConfirming: false,
    isConfirmed: false,
    error: null,
    ...hooks.status,
  }),
}));
vi.mock("@/hooks/useOnConfirmed", () => ({ useOnConfirmed: () => {} }));
vi.mock("@/hooks/useOracleReference", () => ({ useOracleReference: () => hooks.ref }));

const ORACLE = "0x00000000000000000000000000000000000000aa" as Address;
// `tickExact` is what verdicts are measured against since task_145; the hook always returns both.
const READY = { tick: 0, tickExact: 0, maxMidOffsetBps: 50, maxSpotDeviationBps: 50, oracle: ORACLE, isLoading: false };

// All token0 at a 1:1 price into a symmetric range: the modal plans a large token0 → token1 swap.
const position = positionView({
  key: poolKey(USDC, USDT, { fee: 3000, tickSpacing: 60 }),
  tickLower: -600,
  tickUpper: 600,
  sqrtPriceX96: Q96,
  amount0: 10n ** 18n,
  amount1: 0n,
});
const get = () => ({ symbol: "TKN", decimals: 18 });

function renderModal(over: { isOwner: boolean; poolLiquidity?: bigint }) {
  const props = {
    open: true,
    onClose: () => {},
    position,
    manager: USDC,
    chainId: 42161,
    get,
    onRecentered: () => {},
    ...over,
  };
  const r = render(<RecenterModal {...props} />);
  return { ...r, rerender: () => r.rerender(<RecenterModal {...props} />) };
}

const cta = () => screen.getByRole("button", { name: /^Recenter$/ }) as HTMLButtonElement;
const sent = () => hooks.recenter.mock.calls.at(-1)?.[0] as RecenterParams;

beforeEach(() => {
  hooks.status = {};
  hooks.recenter.mockReset();
  hooks.reset.mockReset();
  hooks.ref = { ...READY };
});

describe("RecenterModal — owner", () => {
  beforeEach(() => {
    // The owner's reference read is skipped by nothing here, but the owner is gated by none of it.
    hooks.ref = { isLoading: false };
  });

  // The audit's R4: the owner's rebalance used to go out uncapped, partially fill against the leg's
  // own swapPriceLimit in a thin pool, and come back as a mined SwapSlippage.
  it("caps the balancing swap at the leg's price limit in a thin pool, and says so", () => {
    renderModal({ isOwner: true, poolLiquidity: 10n ** 18n });
    expect(screen.getByText(/Capped: a larger swap would move the pool past its own price limit/)).toBeTruthy();
    expect(screen.queryByText(/price the oracle accepts/)).toBeNull();
    fireEvent.click(cta());
    const p = sent();
    expect(p.zeroForOne).toBe(true);
    // Unclamped it would be about half the position; 100 bps of price on 1e18 of liquidity is ~5e15.
    expect(p.swapAmountIn).toBeGreaterThan(0n);
    expect(p.swapAmountIn).toBeLessThan(10n ** 16n);
  });

  it("is not held back by the operator guards", () => {
    hooks.ref = { isLoading: true };
    renderModal({ isOwner: true });
    expect(cta().disabled).toBe(false);
  });
});

describe("RecenterModal — operator", () => {
  it("sends when the reference is loaded and the range sits on it", () => {
    renderModal({ isOwner: false });
    expect(cta().disabled).toBe(false);
    fireEvent.click(cta());
    expect(hooks.recenter).toHaveBeenCalledOnce();
  });

  it("waits for the reference: the guards cannot be judged while it loads", () => {
    hooks.ref = { isLoading: true };
    renderModal({ isOwner: false });
    expect(cta().disabled).toBe(true);
  });

  it("blocks a manager without an oracle, and says why", () => {
    hooks.ref = { isLoading: false };
    renderModal({ isOwner: false });
    expect(screen.getByText(/has no price oracle/)).toBeTruthy();
    expect(cta().disabled).toBe(true);
  });

  it("blocks a range the mid-offset guard will reject", () => {
    renderModal({ isOwner: false });
    const [lower, upper] = screen.getAllByRole("slider") as HTMLInputElement[];
    // Mid at +900 ticks, ~94 bps from a reference at 0 against a 50 bps bound.
    fireEvent.change(upper, { target: { value: "1200" } });
    fireEvent.change(lower, { target: { value: "600" } });
    expect(screen.getByText(/the manager will reject it/)).toBeTruthy();
    expect(cta().disabled).toBe(true);
  });

  // R9, the part this modal can see: the pool already sits past the spot bound before the swap.
  it("warns when the pool already trades outside the spot bound", () => {
    hooks.ref = { ...READY, tick: -200, tickExact: -200 };
    renderModal({ isOwner: false });
    expect(screen.getByText(/bps\s+above\s+the oracle reference/)).toBeTruthy();
  });

  // task_145 (U6): a feed past its heartbeat makes the oracle decline, and the operator's call fails
  // closed as OperatorSwapUnverified. Known before the wallet opens, so the button waits.
  it("blocks while a feed is stale, and says why", () => {
    hooks.ref = { ...READY, stale: true };
    renderModal({ isOwner: false });
    expect(screen.getByText(/has not updated within its heartbeat/)).toBeTruthy();
    expect(cta().disabled).toBe(true);
  });

  // task_145 (U6): the swap's own oracle check counts the fee. A warning, not a block.
  it("warns when the balancing swap reaches the oracle's maxDeviationBps, for an operator only", () => {
    hooks.ref = { ...READY, maxDeviationBps: 30 }; // a 0.3 % pool: the fee alone is the budget
    renderModal({ isOwner: false, poolLiquidity: 10n ** 24n });
    expect(screen.getByText(/likely reject it with\s+PriceOutOfBounds/)).toBeTruthy();
    expect(cta().disabled).toBe(false);
  });

  it("does not warn at the deployed 100 bps budget in a deep 0.3 % pool", () => {
    hooks.ref = { ...READY, maxDeviationBps: 100 };
    renderModal({ isOwner: false, poolLiquidity: 10n ** 24n });
    expect(screen.queryByText(/PriceOutOfBounds/)).toBeNull();
  });

  // R8: the reference arriving after the modal opened re-seeds the range (deliberately) but must not
  // reset the write — a click in that first second would lose its hash and re-enable the button.
  it("resets the write once per opening, not when the reference lands", () => {
    hooks.ref = { isLoading: true };
    const { rerender } = renderModal({ isOwner: false });
    expect(hooks.reset).toHaveBeenCalledTimes(1);
    hooks.ref = { ...READY, tick: 120 };
    rerender();
    expect(hooks.reset).toHaveBeenCalledTimes(1);
    // …while the range did follow the reference.
    const [lower, upper] = screen.getAllByRole("slider") as HTMLInputElement[];
    expect((Number(lower.value) + Number(upper.value)) / 2).toBe(120);
  });

  // R1: a mined revert carries no `error`, and this modal used to render `error` alone — the button
  // came back and nothing said the recenter had not happened.
  it("says so when the recenter mined and reverted", () => {
    hooks.ref = READY;
    hooks.status = { reverted: true, hash: "0xabc" };
    renderModal({ isOwner: true });
    expect(screen.getByText(/the recenter did not happen/)).toBeTruthy();
    expect(screen.getByText("View transaction").getAttribute("href")).toMatch(/\/tx\/0xabc$/);
  });
});
