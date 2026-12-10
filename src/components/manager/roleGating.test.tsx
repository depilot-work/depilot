import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { Address } from "viem";
import type { ManagerRole } from "@/hooks/useManagerRole";
import { ARB_USDC, ARB_USDT, positionView, Q96, ZERO } from "@/test/fixtures";

// task_248: on someone else's manager the page shows what is there and nothing to press. These tests hold
// the controls to the role — and to "nothing until the role is known".

const MANAGER = "0x7c77e35faed086b948e68cd2ab534991995c3b3b" as Address;
const base = `/manager/42161/${MANAGER}`;

const role = { role: "visitor" as ManagerRole, loading: false };
const account = { address: undefined as Address | undefined };
const watches = { data: undefined as unknown };
let pathname = base;

vi.mock("@/hooks/useManagerRole", () => ({
  useManagerRole: () => ({
    ...role,
    isOwner: !role.loading && role.role === "owner",
    canOperate: !role.loading && role.role !== "visitor",
  }),
}));
vi.mock("wagmi", () => ({ useAccount: () => account }));
vi.mock("next/navigation", () => ({
  usePathname: () => pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: () => {} }),
}));
vi.mock("@/components/ModeSwitch", () => ({ ModeSwitch: () => null }));
vi.mock("@/hooks/useWatch", () => ({ useWatches: () => watches }));
vi.mock("@/hooks/usePool", () => ({
  usePool: () => ({ pool: undefined, apr: undefined, days: undefined, isPending: false, isError: false, hasSource: false }),
}));
vi.mock("@/hooks/useManagerLedger", () => ({ useManagerLedger: () => ({ data: undefined }) }));
vi.mock("@/hooks/usePositionHistory", () => ({
  usePositionHistory: () => ({ data: undefined, loaded: false, loading: false, load: () => {}, error: undefined, source: undefined }),
}));
// The banner's own reads: a strategy that applies, nothing placed by it yet.
vi.mock("@/hooks/useManagerStrategy", () => ({
  useManagerStrategy: () => ({
    state: "ok",
    slug: "steady",
    origin: "shelf",
    template: { slug: "steady", title: "Steady", pools: [], entry: "Place one position.", operator: { required: true, actions: ["recenter"] }, strategyId: "think-tank/steady" },
    salts: [],
    sharedSalts: [],
  }),
}));
vi.mock("@/hooks/useStrategyBindings", () => ({ useStrategyBindings: () => ({ bindings: [], update: () => {} }) }));
vi.mock("@/hooks/useBindStrategy", () => ({ useBindStrategy: () => async () => {}, signError: (e: unknown) => String(e) }));
vi.mock("@/hooks/usePortfolio", () => ({ usePortfolio: () => ({ data: undefined }) }));
vi.mock("@/components/strategies/WatchPanel", () => ({
  WatchPanel: ({ isOwner }: { isOwner: boolean }) => <div data-testid="watch-panel">{isOwner ? "owner" : "not owner"}</div>,
}));

const { ManagerNav } = await import("@/components/ManagerNav");
const { RoleGate } = await import("./RoleGate");
const { WatchAdviceCard } = await import("./WatchAdviceCard");
const { PositionCard } = await import("./PositionCard");
const { ManagerStrategyBanner } = await import("@/components/strategies/ManagerStrategyBanner");

const as = (r: ManagerRole, loading = false) => {
  role.role = r;
  role.loading = loading;
};
const tabs = () => screen.getAllByRole("link").map((a) => a.textContent);

beforeEach(() => {
  as("visitor");
  account.address = undefined;
  watches.data = undefined;
  pathname = base;
});

describe("ManagerNav", () => {
  it("a visitor sees the tabs anyone can use", () => {
    render(<ManagerNav base={base} chainId={42161} manager={MANAGER} />);
    expect(tabs()).toEqual(["Portfolio", "Deposit", "Operators"]);
  });
  it("an operator gets Allocate, not Withdraw", () => {
    as("operator");
    render(<ManagerNav base={base} chainId={42161} manager={MANAGER} />);
    expect(tabs()).toEqual(["Portfolio", "Deposit", "Allocate", "Operators"]);
  });
  it("the owner gets every tab", () => {
    as("owner");
    render(<ManagerNav base={base} chainId={42161} manager={MANAGER} />);
    expect(tabs()).toEqual(["Portfolio", "Deposit", "Allocate", "Withdraw", "Operators"]);
  });
  it("shows neither while the role is read", () => {
    as("owner", true);
    render(<ManagerNav base={base} chainId={42161} manager={MANAGER} />);
    expect(tabs()).toEqual(["Portfolio", "Deposit", "Operators"]);
  });
});

describe("RoleGate", () => {
  const gate = (allow: "owner" | "operate") =>
    render(
      <RoleGate chainId={42161} manager={MANAGER} allow={allow} what="withdraw from this manager">
        <div>the form</div>
      </RoleGate>,
    );

  it("a visitor gets a line and a way back, not the form", () => {
    gate("operate");
    expect(screen.queryByText("the form")).toBeNull();
    expect(screen.getByText("Only the owner or an operator can withdraw from this manager")).toBeInTheDocument();
    expect(screen.getByText(/Connect the owner's or an operator's wallet/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the portfolio" })).toHaveAttribute("href", base);
  });
  it("says the connected wallet is not the owner when there is one", () => {
    account.address = MANAGER;
    gate("owner");
    expect(screen.getByText("The connected wallet is not this manager's owner.", { exact: false })).toBeInTheDocument();
  });
  it("an operator passes an operate gate and not an owner one", () => {
    as("operator");
    const { unmount } = gate("operate");
    expect(screen.getByText("the form")).toBeInTheDocument();
    unmount();
    gate("owner");
    expect(screen.queryByText("the form")).toBeNull();
    expect(screen.getByTestId("role-gate")).toBeInTheDocument();
  });
  it("renders nothing while the role is read", () => {
    as("owner", true);
    const { container } = gate("owner");
    expect(container).toBeEmptyDOMElement();
  });
});

describe("WatchAdviceCard", () => {
  const p = positionView({ key: { currency0: ARB_USDC, currency1: ARB_USDT, fee: 100, tickSpacing: 1, hooks: ZERO }, sqrtPriceX96: Q96 });
  const due = { status: "active", mode: "owner", strategy: { title: "Steady" }, advice: [{ salt: p.salt, poolLabel: "USDC/USDT", outForSec: 7200, waitSec: 3600, action: "recenter", state: "due" }] };

  it("keeps the advice as text and the Recenter button for whoever may act", () => {
    watches.data = [due];
    const { rerender } = render(<WatchAdviceCard chainId={42161} manager={MANAGER} positions={[p]} canAct={false} onRecenter={() => {}} />);
    expect(screen.getByText(/The strategy says recenter/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recenter" })).toBeNull();
    rerender(<WatchAdviceCard chainId={42161} manager={MANAGER} positions={[p]} canAct onRecenter={() => {}} />);
    expect(screen.getByRole("button", { name: "Recenter" })).toBeInTheDocument();
  });
});

describe("PositionCard", () => {
  const p = positionView({
    key: { currency0: ARB_USDC, currency1: ARB_USDT, fee: 100, tickSpacing: 1, hooks: ZERO },
    tickLower: -100,
    tickUpper: 100,
    sqrtPriceX96: Q96,
    amount0: 1_000_000n,
    amount1: 1_000_000n,
    fees0: 1_000n,
  });
  const get = (a: Address) => ({ symbol: a === ARB_USDC ? "USDC" : "USDT", decimals: 6 });

  it("a card without handlers has no action buttons, and still its figures", () => {
    render(<PositionCard p={p} chainId={42161} manager={MANAGER} get={get} protocolFeeBps={0} advanced={false} busy={false} />);
    for (const name of ["Collect fees", "Move", "Recenter"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByText("USDC/USDT")).toBeInTheDocument();
  });
  it("shows them when the page passes them", () => {
    render(
      <PositionCard p={p} chainId={42161} manager={MANAGER} get={get} protocolFeeBps={0} advanced={false} busy={false} onCollect={() => {}} onMove={() => {}} onRecenter={() => {}} />,
    );
    for (const name of ["Collect fees", "Move", "Recenter"]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
  });
});

describe("ManagerStrategyBanner", () => {
  const banner = () => render(<ManagerStrategyBanner chainId={42161} manager={MANAGER} />);

  it("a visitor does not see the strategy card at all", () => {
    const { container } = banner();
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText("Steady")).toBeNull();
  });
  it("shows nothing until the role is known", () => {
    role.loading = true;
    try {
      const { container } = banner();
      expect(container).toBeEmptyDOMElement();
    } finally {
      role.loading = false;
    }
  });
  it("an operator may place and run an agent, not leave or bind", () => {
    as("operator");
    banner();
    expect(screen.getByText("Place liquidity as the playbook says")).toBeInTheDocument();
    expect(screen.getByTestId("strategy-agent")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Leave the strategy" })).toBeNull();
    expect(screen.getByTestId("watch-panel")).toHaveTextContent("not owner");
  });
  it("the owner gets all of it", () => {
    as("owner");
    banner();
    expect(screen.getByText("Place liquidity as the playbook says")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Leave the strategy" })).toBeInTheDocument();
    expect(screen.getByTestId("watch-panel")).toHaveTextContent("owner");
  });
});
