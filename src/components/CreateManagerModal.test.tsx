import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Hex } from "viem";
import { ARB_USDC, ARB_WETH, ZERO } from "@/test/fixtures";
import type { StrategyTemplate } from "@/lib/strategyTemplate";
import { CreateManagerModal } from "./CreateManagerModal";

// Everything that reaches the chain or the network is stubbed. What the wizard would deploy is read
// from the arguments it hands useCreateManager — the product, name and pools the factory gets.
const hooks = vi.hoisted(() => ({ create: [] as Array<{ product: string; name: string; pools: unknown[] }> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("wagmi", () => ({ useAccount: () => ({ address: "0x00000000000000000000000000000000000000aa" }) }));
vi.mock("@/mode/ModeProvider", () => ({ useMode: () => ({ mode: "simple" }) }));
vi.mock("@/hooks/usePoolDiscovery", () => ({
  usePoolDiscovery: () => ({ hasSource: true, data: [], isLoading: false, isError: false, error: null, tried: [] }),
}));
vi.mock("@/hooks/usePoolsLiquidity", () => ({ usePoolsLiquidity: () => ({ ticks: {}, isLoading: false }) }));
vi.mock("@/hooks/useTokenList", () => ({ useTokenList: () => ({ tokens: [] }) }));
vi.mock("@/hooks/useOnConfirmed", () => ({ useOnConfirmed: () => {} }));
vi.mock("@/hooks/useCreateManager", () => ({
  useCreateManager: (args: { product: string; name: string; pools: unknown[] }) => {
    hooks.create.push(args);
    return { predictedAddress: undefined, create: vi.fn(), isPending: false, isConfirming: false, isConfirmed: false };
  },
}));

const ARB = 42161;
const pool = (fee: number, tickSpacing: number) => ({
  label: `WETH/USDC ${fee}`,
  key: { currency0: ARB_WETH, currency1: ARB_USDC, fee, tickSpacing, hooks: ZERO },
  poolId: `0x${fee.toString(16).padStart(64, "0")}` as Hex,
  allocationShare: null,
  widthTicks: null,
  symbol0: "WETH",
  symbol1: "USDC",
});
const volatileStrategy: StrategyTemplate = {
  slug: "weth-usdc-tt",
  strategyId: "s1",
  title: "WETH/USDC range",
  pair: "WETH/USDC",
  version: null,
  chainId: ARB,
  product: "volatile",
  pools: [pool(500, 10), pool(3000, 60)],
  operator: { required: false, actions: [] },
  cardUrl: null,
  entry: null,
};

const last = () => hooks.create[hooks.create.length - 1];
const props = { open: true, chainId: ARB, onClose: () => {} };

beforeEach(() => {
  hooks.create = [];
});

describe("CreateManagerModal — strategy arriving after open (task_238)", () => {
  it("re-seeds product, name and the strategy's pools when the template lands on an open wizard", () => {
    // /app?strategy=… without create=: nothing known at mount, so the plain Stable wizard.
    const { rerender } = render(<CreateManagerModal {...props} initialProduct={undefined} strategy={undefined} />);
    expect(last().product).toBe("stable");
    expect(last().pools).toHaveLength(0);

    // The template loads; ManagersHub passes it and its product down.
    rerender(<CreateManagerModal {...props} initialProduct="volatile" strategy={volatileStrategy} />);
    expect(screen.getByTestId("strategy-banner")).toBeTruthy();
    expect(last().product).toBe("volatile");
    expect(last().pools).toHaveLength(2);
    expect(last().name).toBe("WETH/USDC Think Tank");
    expect((screen.getByPlaceholderText("My volatile vault") as HTMLInputElement).value).toBe("WETH/USDC Think Tank");
  });

  it("keeps the strategy seed on ordinary rerenders and still clears it on Start from scratch", () => {
    const { rerender } = render(<CreateManagerModal {...props} initialProduct="volatile" strategy={volatileStrategy} />);
    expect(last().pools).toHaveLength(2);
    rerender(<CreateManagerModal {...props} initialProduct="volatile" strategy={{ ...volatileStrategy }} />);
    expect(last().pools).toHaveLength(2);
    expect(last().product).toBe("volatile");

    fireEvent.click(screen.getByText("Start from scratch instead"));
    expect(screen.queryByTestId("strategy-banner")).toBeNull();
    expect(last().pools).toHaveLength(0);
    expect(last().name).toBe("");
    expect(last().product).toBe("volatile");
  });
});
