import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Address } from "viem";
import { ARB_ARB, ARB_DAI, ARB_USDC, ARB_USDT, ARB_WETH, positionView, Q96, ZERO } from "@/test/fixtures";
import type { ManagerPool } from "@/lib/types";
import type { MoveParams } from "@/lib/planner/move";
import { MoveModal } from "./MoveModal";

// The hooks that reach the chain are stubbed; the tests are about the range state and what the modal
// lets through to the wallet. `hooks` is hoisted with the mocks so each test can set the oracle
// reference it wants — the modal used to be tested with `isOwner: true` only (the audit's M10).
const hooks = vi.hoisted(() => ({
  move: vi.fn(),
  ref: {} as Record<string, unknown>,
}));
vi.mock("@/hooks/useMove", () => ({
  useMove: () => ({ move: hooks.move, isPending: false, isConfirming: false, isConfirmed: false, error: null, reset: vi.fn() }),
}));
vi.mock("@/hooks/useOnConfirmed", () => ({ useOnConfirmed: () => {} }));
vi.mock("@/hooks/useOracleReference", () => ({ useOracleReference: () => hooks.ref }));

const USDC = ARB_USDC;
const USDT = ARB_USDT;
const DAI = ARB_DAI;
// sqrtPriceX96 for a tick around +30 — the kind of move a refetch on focus brings, not a repricing.
const AT_TICK_30 = BigInt(Math.floor(Math.sqrt(1.0001 ** 30) * 2 ** 48)) * 2n ** 48n;
// …and one far away, for switching destinations.
const AT_TICK_1000 = BigInt(Math.floor(Math.sqrt(1.0001 ** 1000) * 2 ** 48)) * 2n ** 48n;

beforeEach(() => {
  hooks.move.mockReset();
  // The owner's view: no reference, nothing loading. The operator tests set their own.
  hooks.ref = { tick: undefined, isLoading: false };
});

const source = { currency0: USDC, currency1: USDT, fee: 100, tickSpacing: 1, hooks: ZERO };
const dest = (sqrtPriceX96: bigint): ManagerPool => ({
  key: { currency0: USDC, currency1: DAI, fee: 500, tickSpacing: 10, hooks: ZERO },
  sqrtPriceX96,
});
const position = positionView({ key: source, tickLower: -100, tickUpper: 100, sqrtPriceX96: Q96, amount0: 1_000_000n, amount1: 1_000_000n });
const get = (a: Address) => ({ symbol: a === DAI ? "DAI" : a === USDC ? "USDC" : "USDT", decimals: a === DAI ? 18 : 6 });

function renderModal(pools: ManagerPool[], isOwner = true) {
  const props = { open: true, onClose: () => {}, position, manager: USDC, chainId: 42161, get, isOwner, onMoved: () => {} };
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

// An operator's range is measured against the oracle reference (task_054), and the modal keeps the
// button disabled for what the manager is already known to refuse (R8). Until task_149 all of this ran
// only in production: every test above renders the owner.
describe("MoveModal — operator", () => {
  const ORACLE = "0x00000000000000000000000000000000000000aa" as Address;
  // The destination pool sits at tick 0; the feeds say the pair trades at 30 — inside the 50 bps spot
  // bound, so the add is allowed at all, and far enough that centring on the pool is refused (10 bps).
  const REF = 30;
  const READY = { tick: REF, tickExact: REF, maxMidOffsetBps: 10, maxSpotDeviationBps: 50, oracle: ORACLE, stale: false, isLoading: false };
  const cta = () => screen.getByRole("button", { name: /Move liquidity/ }) as HTMLButtonElement;
  const mid = () => {
    const [lo, hi] = readouts();
    return (lo + hi) / 2;
  };

  beforeEach(() => {
    hooks.ref = { ...READY };
  });

  it("opens the range on the reference, not on the destination's price, and sends that range", () => {
    renderModal([dest(Q96)], false);
    expect(mid()).toBe(REF);
    expect(screen.getByText(/Centred on the oracle reference/)).toBeTruthy();
    expect(cta().disabled).toBe(false);
    fireEvent.click(cta());
    const sent = hooks.move.mock.calls.at(-1)?.[0] as MoveParams;
    expect((sent.add.tickLower + sent.add.tickUpper) / 2).toBe(REF);
  });

  it("leaves the owner's range on the destination's price with the same reference in hand", () => {
    renderModal([dest(Q96)], true);
    expect(mid()).toBe(0);
    expect(screen.queryByText(/Centred on the oracle reference/)).toBeNull();
    expect(cta().disabled).toBe(false);
  });

  // The seed is keyed on the reference for an operator (task_108 keeps the pool tick out of the key):
  // following the reference is what keeps the default range acceptable.
  it("re-seeds when the reference moves, but not when the destination's price does", () => {
    const { rerender } = renderModal([dest(Q96)], false);
    rerender([dest(AT_TICK_30)]);
    expect(mid()).toBe(REF);
    hooks.ref = { ...READY, tick: 60, tickExact: 60 };
    rerender([dest(AT_TICK_30)]);
    expect(mid()).toBe(60);
  });

  it("keeps the button disabled while the reference is still loading", () => {
    hooks.ref = { ...READY, isLoading: true };
    renderModal([dest(Q96)], false);
    expect(cta().disabled).toBe(true);
  });

  it("blocks an operator on a manager with no oracle, says why, and leaves the owner alone", () => {
    hooks.ref = { isLoading: false };
    const { unmount } = renderModal([dest(Q96)], false);
    expect(screen.getByText(/has no price oracle/)).toBeTruthy();
    expect(cta().disabled).toBe(true);
    unmount();
    renderModal([dest(Q96)], true);
    expect(screen.queryByText(/has no price oracle/)).toBeNull();
    expect(cta().disabled).toBe(false);
  });

  it("blocks an operator while a feed is stale", () => {
    hooks.ref = { ...READY, stale: true };
    renderModal([dest(Q96)], false);
    expect(screen.getByText(/has not updated within its heartbeat/)).toBeTruthy();
    expect(cta().disabled).toBe(true);
  });

  it("blocks a range dragged off the reference, and names the distance", () => {
    renderModal([dest(Q96)], false);
    const [lower, upper] = sliders();
    // Shift the whole range down by 50 ticks: the midpoint lands at -20, ~50 bps from the reference.
    fireEvent.change(lower, { target: { value: String(Number(lower.value) - 50) } });
    fireEvent.change(upper, { target: { value: String(Number(upper.value) - 50) } });
    expect(screen.getByText(/bps from the oracle reference/)).toBeTruthy();
    expect(cta().disabled).toBe(true);
    fireEvent.click(cta());
    expect(hooks.move).not.toHaveBeenCalled();
  });

  // Checked on the price AFTER the balancing swap, which may bring the pool back inside the bound — so
  // a warning, not a block (task_136); the pre-simulation has the last word.
  it("warns, without blocking, when the destination trades past the spot bound", () => {
    hooks.ref = { ...READY, tick: 100, tickExact: 100 };
    renderModal([dest(Q96)], false);
    expect(screen.getByText(/SpotPriceOutOfBounds/)).toBeTruthy();
    expect(cta().disabled).toBe(false);
  });
});

// task_058: on a v2.2 manager a destination that shares nothing with the position is reachable through
// another of the manager's pools. Source USDC/USDT, destination WETH/ARB, bridge ARB/USDC.
describe("MoveModal — bridge (task_058)", () => {
  const foreign: ManagerPool = { key: { currency0: ARB_WETH, currency1: ARB_ARB, fee: 500, tickSpacing: 10, hooks: ZERO }, sqrtPriceX96: Q96 };
  const connector: ManagerPool = { key: { currency0: ARB_ARB, currency1: USDC, fee: 500, tickSpacing: 10, hooks: ZERO }, sqrtPriceX96: Q96 };
  const sym: Record<string, string> = { [USDC]: "USDC", [USDT]: "USDT", [ARB_WETH]: "WETH", [ARB_ARB]: "ARB" };
  const getAny = (a: Address) => ({ symbol: sym[a] ?? "?", decimals: 18 });
  const show = (bridge: boolean) =>
    render(
      <MoveModal
        open
        onClose={() => {}}
        position={position}
        manager={USDC}
        chainId={42161}
        pools={[{ key: source, sqrtPriceX96: Q96 }, foreign, connector]}
        bridge={bridge}
        get={getAny}
        isOwner
        onMoved={() => {}}
      />,
    );
  const options = () => Array.from((screen.getByRole("combobox") as HTMLSelectElement).options).map((o) => o.textContent);

  it("does not offer the pool on a manager without the bridge overload", () => {
    show(false);
    expect(options().some((o) => o?.startsWith("WETH/ARB"))).toBe(false);
  });

  it("offers it on a v2.2 manager, previews the bridge and sends it", () => {
    show(true);
    expect(options().some((o) => o?.startsWith("WETH/ARB"))).toBe(true);
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    const idx = options().findIndex((o) => o?.startsWith("WETH/ARB"));
    fireEvent.change(select, { target: { value: select.options[idx].value } });
    expect(screen.getByText(/Bridge swap/)).toBeTruthy();
    expect(screen.getByText(/USDC → ARB in ARB\/USDC/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Move liquidity/ }));
    const sent = hooks.move.mock.calls.at(-1)?.[0] as MoveParams;
    expect(sent.bridge).toBeDefined();
    expect(sent.bridgeKey).toEqual(connector.key);
    // USDT is not bridged: it stays idle, and the modal says so.
    expect(sent.idle1).toBe(1_000_000n);
    expect(screen.getByText(/Not carried by the bridge/)).toBeTruthy();
  });
});
