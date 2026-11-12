import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import { RelayerFooter, RelayerView } from "./RelayerFooter";
import { TreasuryFooter } from "./TreasuryFooter";

const RELAYER = "0x1111111111111111111111111111111111111111";
const snapshot = {
  address: RELAYER,
  updatedAt: 1794470000,
  chains: [
    { chainId: 8453, name: "Base", balance: "0.012345", symbol: "ETH", capacity: 42, status: "ok" },
    { chainId: 42161, name: "Arbitrum", balance: "0.0004", symbol: "ETH", capacity: 1, status: "low" },
  ],
};

afterEach(() => vi.unstubAllGlobals());

const row = (name: string) => screen.getByText(name, { selector: "span" }).closest("li") as HTMLElement;

describe("TreasuryFooter", () => {
  it("lists every production network's FeeRedeemer, not the testnet", () => {
    render(<TreasuryFooter />);
    for (const name of ["Ethereum", "Unichain", "Arbitrum", "Base"]) expect(row(name)).toBeInTheDocument();
    expect(screen.queryByText("Unichain Sepolia")).toBeNull();
    // Ethereum's and Arbitrum's addresses, shortened, each linking to its own explorer.
    expect(within(row("Ethereum")).getByRole("link")).toHaveAttribute(
      "href",
      "https://etherscan.io/address/0x3352dbb1507182140225B9aFbeb40e604208F9Fe",
    );
    expect(within(row("Arbitrum")).getByRole("link").getAttribute("href")).toMatch(/arbiscan\.io\/address\/0x430D/i);
    expect(screen.getAllByRole("button", { name: /Treasury address/ })).toHaveLength(4);
    expect(screen.getByText(/10% of the trading fees/)).toBeInTheDocument();
  });

  it("shows — for a network without a deployment and never the testnet", () => {
    render(<TreasuryFooter chainIds={[1, 1301, 10]} />);
    expect(within(row("Chain 10")).getByText("—")).toBeInTheDocument();
    expect(screen.queryByText("Unichain Sepolia")).toBeNull();
  });
});

describe("RelayerView", () => {
  it("prints the address, balances, capacity and status, and — for a network the snapshot lacks", () => {
    render(<RelayerView state={{ kind: "ready", snapshot: snapshot as never }} />);
    expect(screen.getByText(RELAYER)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy the relayer address" })).toBeInTheDocument();
    expect(within(row("Base")).getByText("0.0123 ETH")).toBeInTheDocument();
    expect(within(row("Base")).getByText("≈42 manager creations")).toBeInTheDocument();
    expect(within(row("Base")).getByText("ok")).toBeInTheDocument();
    expect(within(row("Arbitrum")).getByText("≈1 manager creation")).toBeInTheDocument();
    expect(within(row("Arbitrum")).getByText("low")).toHaveClass("text-warn");
    expect(within(row("Unichain")).getByText("—")).toBeInTheDocument();
    expect(screen.getByText(/Native ETH only, on these networks — check the whole address/)).toBeInTheDocument();
  });

  it("prints — everywhere when there is no snapshot", () => {
    render(<RelayerView state={{ kind: "error" }} />);
    expect(screen.getAllByText("—")).toHaveLength(4); // address + three networks
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("RelayerFooter", () => {
  it("asks only the same-origin /api/relayer and renders its answer", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => snapshot });
    vi.stubGlobal("fetch", fetchMock);
    render(<RelayerFooter />);
    await waitFor(() => expect(screen.getByText(RELAYER)).toBeInTheDocument());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/relayer");
  });

  it("falls back to — on a 503", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({}) }));
    render(<RelayerFooter />);
    await waitFor(() => expect(screen.getAllByText("—")).toHaveLength(4));
    expect(screen.queryByText(RELAYER)).toBeNull();
  });

  it("falls back to — when the request fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    render(<RelayerFooter />);
    await waitFor(() => expect(screen.getAllByText("—")).toHaveLength(4));
  });
});
