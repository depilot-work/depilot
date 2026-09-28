import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Address } from "viem";
import { positionView } from "@/test/fixtures";
import type { ManagerPool } from "@/lib/types";
import { MoveModal } from "./MoveModal";

// The three hooks that reach the chain are stubbed; the test is about the range state, not the move.
vi.mock("@/hooks/useMove", () => ({
  useMove: () => ({ move: vi.fn(), isPending: false, isConfirming: false, isConfirmed: false, error: null, reset: vi.fn() }),
}));
vi.mock("@/hooks/useOnConfirmed", () => ({ useOnConfirmed: () => {} }));
vi.mock("@/hooks/useOracleReference", () => ({ useOracleReference: () => ({ tick: undefined }) }));

const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831" as Address;
const USDT = "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9" as Address;
const DAI = "0xda10009cbd5d07dd0cecc66161fc93d7c9000da1" as Address;
const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const Q96 = 2n ** 96n;
// sqrtPriceX96 for a tick around +30 — the kind of move a refetch on focus brings, not a repricing.
const AT_TICK_30 = BigInt(Math.floor(Math.sqrt(1.0001 ** 30) * 2 ** 48)) * 2n ** 48n;
// …and one far away, for switching destinations.
const AT_TICK_1000 = BigInt(Math.floor(Math.sqrt(1.0001 ** 1000) * 2 ** 48)) * 2n ** 48n;

const source = { currency0: USDC, currency1: USDT, fee: 100, tickSpacing: 1, hooks: ZERO };
const dest = (sqrtPriceX96: bigint): ManagerPool => ({
  key: { currency0: DAI, currency1: USDC, fee: 500, tickSpacing: 10, hooks: ZERO },
  sqrtPriceX96,
});
const position = positionView({ key: source, tickLower: -100, tickUpper: 100, sqrtPriceX96: Q96, amount0: 1_000_000n, amount1: 1_000_000n });
const get = (a: Address) => ({ symbol: a === DAI ? "DAI" : a === USDC ? "USDC" : "USDT", decimals: a === DAI ? 18 : 6 });

function renderModal(pools: ManagerPool[]) {
  const props = { open: true, onClose: () => {}, position, manager: USDC, chainId: 42161, get, isOwner: true, onMoved: () => {} };
  const r = render(<MoveModal {...props} pools={pools} />);
  return { ...r, rerender: (next: ManagerPool[]) => r.rerender(<MoveModal {...props} pools={next} />) };
}

const sliders = () => screen.getAllByRole("slider") as HTMLInputElement[];
// The raw state, printed next to each handle; the input's own value is clamped to the slider domain.
const readouts = () => sliders().map((el) => Number(el.parentElement?.querySelector("span.num")?.textContent));

describe("MoveModal range seed (task_108)", () => {
  it("keeps an edited range when the destination's live tick moves under the open modal", () => {
    const { rerender } = renderModal([dest(Q96)]);
    const [lower, upper] = sliders();
    const seededLower = Number(lower.value);
    const seededUpper = Number(upper.value);
    expect(seededUpper - seededLower).toBe(200); // same width as the source position

    // The user drags both handles.
    fireEvent.change(lower, { target: { value: String(seededLower - 50) } });
    fireEvent.change(upper, { target: { value: String(seededUpper + 50) } });
    expect(Number(sliders()[0].value)).toBe(seededLower - 50);

    // The tab regains focus, managerConfig is re-read, the destination pool's price has moved.
    rerender([dest(AT_TICK_30)]);
    expect(readouts()).toEqual([seededLower - 50, seededUpper + 50]);
  });

  it("still re-seeds when the destination pool itself changes", () => {
    const other: ManagerPool = { key: { currency0: USDC, currency1: DAI, fee: 3000, tickSpacing: 60, hooks: ZERO }, sqrtPriceX96: AT_TICK_1000 };
    renderModal([dest(Q96), other]);
    const before = Number(sliders()[0].value);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: (screen.getByRole("combobox") as HTMLSelectElement).options[1].value } });
    expect(Number(sliders()[0].value)).not.toBe(before);
  });
});

describe("MoveModal out-of-range source (task_132)", () => {
  // USDC/USDT out of range downwards: all USDT, no USDC. The only other pool is DAI/USDC — it trades
  // USDC, which the position holds none of, so a move there would re-deploy nothing and revert.
  const allUsdt = positionView({ key: source, tickLower: -100, tickUpper: 100, sqrtPriceX96: Q96, amount0: 0n, amount1: 1_000_000n });

  it("offers no destination, says why, and points at recenter", () => {
    const props = { open: true, onClose: () => {}, position: allUsdt, manager: USDC, chainId: 42161, get, isOwner: true, onMoved: () => {} };
    render(<MoveModal {...props} pools={[dest(Q96)]} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText(/holds only USDT/)).toBeTruthy();
    expect(screen.getByText(/Recenter it inside/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /Move liquidity/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
