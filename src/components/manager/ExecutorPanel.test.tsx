import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Address } from "viem";
import { signable } from "@/lib/executorApi";

// task_273: the cloud executor on the Operators page — shown only when the service runs on this chain,
// three owner steps in order, and nothing to press for anyone else.

const MANAGER = "0x7c77e35faed086b948e68cd2ab534991995c3b3b" as Address;
const OPERATOR = "0x2611A5eDCa32DC8c393e911DbE62D8291Bc8779B" as Address;
const OWNER = "0x2222222222222222222222222222222222222222" as Address;

const signTypedDataAsync = vi.fn(async () => "0xsig");
vi.mock("wagmi", () => ({
  useAccount: () => ({ address: OWNER, chainId: 42161 }),
  useSwitchChain: () => ({ switchChainAsync: vi.fn() }),
  useSignTypedData: () => ({ signTypedDataAsync }),
  useReadContracts: () => ({ data: undefined, isLoading: false }),
}));

const terms = {
  operator: OPERATOR,
  chains: [42161, 8453],
  pricing: { perOperation: "", markup: 1.5, minOperationUsdc: { "42161": 0.02 } },
  topup: { minUsdc: 2, maxUsdc: 200, networks: ["eip155:8453"] },
  mandateDefaults: { maxOpsPerDay: 6, maxUsdcPerDay: 2, days: 90, maxOpsPerDayCap: 48 },
  intervalMin: 10,
  conditions: [],
};
const off = { chainId: 42161, manager: MANAGER, operator: OPERATOR, running: false, why: "no mandate for this manager", mandate: null, creditUsdc: 0, today: { operations: 0, chargedUsdc: 0 }, ledger: [], notes: [] };
const typedData = {
  domain: { name: "Envelop Executor", version: "1", chainId: 42161 },
  types: { Mandate: [{ name: "manager", type: "address" }, { name: "strategy", type: "string" }, { name: "maxOpsPerDay", type: "uint32" }, { name: "issuedAt", type: "uint64" }] },
  primaryType: "Mandate",
  message: { manager: MANAGER, strategy: "envelop/compound", maxOpsPerDay: "6", issuedAt: "1800000000" },
};

let status: unknown = off;
const calls: { url: string; method: string; body?: string }[] = [];

beforeEach(() => {
  status = off;
  calls.length = 0;
  signTypedDataAsync.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body as string | undefined });
      const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url.endsWith("/terms")) return ok(terms);
      if (url.endsWith("/prepare")) return ok({ typedData, managerType: "stable", strategy: { id: "envelop/compound" }, operator: { address: OPERATOR, authorized: true } });
      if (url.endsWith("/subscribe")) {
        status = { ...off, running: true, why: undefined, mandate: { owner: OWNER, type: "stable", strategy: "envelop/compound", strategySha256: "0x", maxOpsPerDay: 6, maxUsdcPerDay: 2, expiresAt: 1_900_000_000 } };
        return ok(status);
      }
      if (url.includes("/topup")) return new Response(JSON.stringify({ x402Version: 2, accepts: [{ network: "eip155:8453", amount: "5000000", asset: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }] }), { status: 402 });
      return ok(status);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const { ExecutorPanel } = await import("./ExecutorPanel");

function renderPanel(over: Partial<Parameters<typeof ExecutorPanel>[0]> = {}) {
  const setOperator = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ExecutorPanel chainId={42161} manager={MANAGER} isOwner product="stable" operators={[]} setOperator={setOperator} operatorBusy={false} {...over} />
    </QueryClientProvider>,
  );
  return { setOperator };
}

describe("ExecutorPanel", () => {
  it("is absent on a chain the executor does not run on", async () => {
    renderPanel({ chainId: 130 });
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/terms"))).toBe(true));
    expect(screen.queryByTestId("executor-panel")).toBeNull();
  });

  it("asks the owner to allow the operator first, and cannot sign before that", async () => {
    const { setOperator } = renderPanel();
    await screen.findByTestId("executor-panel");
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(setOperator).toHaveBeenCalledWith(OPERATOR, true);
    expect(screen.getByRole("button", { name: "Sign mandate" })).toBeDisabled();
  });

  it("signs the mandate with integer fields as bigint and posts the strings back", async () => {
    renderPanel({ operators: [OPERATOR] });
    await screen.findByTestId("executor-panel");
    expect(screen.getByLabelText("Strategy")).toHaveValue("envelop/compound");
    fireEvent.click(screen.getByRole("button", { name: "Sign mandate" }));
    await screen.findByText("Running");
    expect(signTypedDataAsync).toHaveBeenCalledWith(expect.objectContaining({ message: expect.objectContaining({ maxOpsPerDay: 6n, issuedAt: 1_800_000_000n }) }));
    const sub = calls.find((c) => c.url.endsWith("/subscribe"))!;
    expect(JSON.parse(sub.body!)).toMatchObject({ chainId: 42161, message: typedData.message, signature: "0xsig" });
    // A running mandate offers credit and a stop, not another mandate.
    expect(screen.queryByRole("button", { name: "Sign mandate" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Top up" }));
    await screen.findByRole("button", { name: /Pay 5 USDC/ });
    expect(screen.getByRole("button", { name: "Stop the executor" })).toBeEnabled();
  });

  it("shows status, but no controls, to anyone but the owner", async () => {
    renderPanel({ isOwner: false });
    await screen.findByTestId("executor-panel");
    expect(screen.getByText(/Only the owner/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("signable", () => {
  it("turns only the integer fields into bigint", () => {
    expect(signable(typedData).message).toEqual({ manager: MANAGER, strategy: "envelop/compound", maxOpsPerDay: 6n, issuedAt: 1_800_000_000n });
  });
});
