import { describe, it, expect, vi, beforeEach } from "vitest";
import { createElement, type ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createPublicClient, custom, WaitForTransactionReceiptTimeoutError, type Hash } from "viem";
import { arbitrum } from "viem/chains";
import { waitForTransactionReceipt as wagmiWaitForReceipt } from "wagmi/actions";

// This test used to mock `useWaitForTransactionReceipt` with a hand-written `{ data: { status:
// "reverted" } }` — a state wagmi's real action can never produce, because it THROWS on a revert. The
// mock therefore pinned dead code as working (audit 2026-09 R1). Everything below runs the real viem
// action against a JSON-RPC stub, so the receipt goes through the same formatter and the same code
// path as in the browser.

const HASH = `0x${"ab".repeat(32)}` as Hash;
const FROM = "0x1111111111111111111111111111111111111111";
const TO = "0x2222222222222222222222222222222222222222";

function rpcReceipt(status: "0x1" | "0x0") {
  return {
    blockHash: `0x${"cd".repeat(32)}`,
    blockNumber: "0x10",
    contractAddress: null,
    cumulativeGasUsed: "0x5208",
    effectiveGasPrice: "0x1",
    from: FROM,
    gasUsed: "0x5208",
    logs: [],
    logsBloom: `0x${"00".repeat(256)}`,
    status,
    to: TO,
    transactionHash: HASH,
    transactionIndex: "0x0",
    type: "0x2",
  };
}
const rpcTx = {
  hash: HASH,
  from: FROM,
  to: TO,
  input: "0xdeadbeef",
  value: "0x0",
  nonce: "0x1",
  gas: "0x5208",
  maxFeePerGas: "0x1",
  maxPriorityFeePerGas: "0x1",
  blockHash: `0x${"cd".repeat(32)}`,
  blockNumber: "0x10",
  transactionIndex: "0x0",
  type: "0x2",
  chainId: "0xa4b1",
  v: "0x0",
  r: `0x${"01".repeat(32)}`,
  s: `0x${"01".repeat(32)}`,
  yParity: "0x0",
  accessList: [],
};

type Rpc = (method: string) => unknown;
function stubTransport(rpc: Rpc) {
  return custom(
    {
      async request({ method }: { method: string }) {
        return rpc(method);
      },
    },
    { retryCount: 0 },
  );
}
const client = (rpc: Rpc) => createPublicClient({ chain: arbitrum, transport: stubTransport(rpc), pollingInterval: 20 });

let publicClient: ReturnType<typeof client> | undefined;
let written: { hash?: Hash; error?: Error } = {};

vi.mock("wagmi", () => ({
  useWriteContract: () => ({
    writeContract: vi.fn(),
    data: written.hash,
    isPending: false,
    error: written.error,
    reset: vi.fn(),
    variables: undefined,
  }),
  usePublicClient: () => publicClient,
  // No account: `guard` is not exercised here (writeGuards.test.tsx covers it), and without one it
  // stays out of the way.
  useAccount: () => ({ address: undefined }),
}));

const { useTxStatus, retryReceipt } = await import("./useTxStatus");
// `wagmi` itself is mocked above; the real config factory is needed for the pin below.
const { createConfig } = await vi.importActual<typeof import("wagmi")>("wagmi");

function wrapper({ children }: { children: ReactNode }) {
  // Retries stay on (the hook sets its own policy); only their delay is removed to keep this fast.
  const qc = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  return createElement(QueryClientProvider, { client: qc }, children);
}

beforeEach(() => {
  written = { hash: HASH };
});

describe("wagmi's receipt action (why useTxStatus does not use it)", () => {
  // Pinned so that a wagmi upgrade that stops throwing is noticed — and so nobody "simplifies" the
  // observer back to `useWaitForTransactionReceipt`, under which `reverted` is unreachable.
  it("throws on a reverted receipt instead of returning it", async () => {
    const config = createConfig({
      chains: [arbitrum],
      transports: {
        [arbitrum.id]: stubTransport((m) =>
          m === "eth_getTransactionReceipt" ? rpcReceipt("0x0") : m === "eth_getTransactionByHash" ? rpcTx : m === "eth_call" ? "0x" : m === "eth_blockNumber" ? "0x10" : null,
        ),
      },
    });
    await expect(wagmiWaitForReceipt(config, { hash: HASH, chainId: arbitrum.id })).rejects.toThrow("unknown reason");
  });
});

describe("useTxStatus", () => {
  it("is idle with no hash", () => {
    written = {};
    publicClient = client(() => null);
    const { result } = renderHook(() => useTxStatus(42161), { wrapper });
    expect(result.current.status.isConfirming).toBe(false);
    expect(result.current.status.isConfirmed).toBe(false);
    expect(result.current.status.reverted).toBe(false);
    expect(result.current.status.receiptError).toBeUndefined();
  });

  it("confirms a receipt that succeeded", async () => {
    publicClient = client((m) => (m === "eth_getTransactionReceipt" ? rpcReceipt("0x1") : null));
    const { result } = renderHook(() => useTxStatus(42161), { wrapper });
    expect(result.current.status.isConfirming).toBe(true);
    await waitFor(() => expect(result.current.status.isConfirmed).toBe(true));
    expect(result.current.status.reverted).toBe(false);
    expect(result.current.receipt.data?.transactionHash).toBe(HASH);
  });

  // The bug this exists for (task_050, then R1): a mined revert must be SEEN — not confirmed, not an
  // error, but `reverted`, so the flows can say so and a step machine can stop.
  it("reports a reverted receipt as reverted", async () => {
    publicClient = client((m) => (m === "eth_getTransactionReceipt" ? rpcReceipt("0x0") : null));
    const { result } = renderHook(() => useTxStatus(42161), { wrapper });
    await waitFor(() => expect(result.current.status.reverted).toBe(true));
    expect(result.current.status.isConfirmed).toBe(false);
    expect(result.current.status.isConfirming).toBe(false);
    // The write itself did not fail, which is why gating on `error` alone hangs a step machine…
    expect(result.current.status.error).toBeUndefined();
    // …and a revert is not "could not confirm".
    expect(result.current.status.receiptError).toBeUndefined();
  });

  it("keeps an RPC failure apart from a revert", async () => {
    const calls: string[] = [];
    publicClient = client((m) => {
      calls.push(m);
      if (m === "eth_getTransactionReceipt") throw new Error("upstream 502");
      if (m === "eth_getTransactionByHash") return rpcTx;
      if (m === "eth_blockNumber") return "0x10";
      return null;
    });
    const { result } = renderHook(() => useTxStatus(42161), { wrapper });
    await waitFor(() => expect(result.current.status.receiptError).toBeInstanceOf(Error));
    expect(result.current.status.reverted).toBe(false);
    expect(result.current.status.isConfirmed).toBe(false);
    expect(result.current.status.isConfirming).toBe(false);
    // One attempt plus the hook's two retries — each attempt reads the receipt twice (up front, then
    // on the first block).
    expect(calls.filter((c) => c === "eth_getTransactionReceipt").length).toBe(6);
  });
});

describe("retryReceipt", () => {
  it("retries an RPC failure twice", () => {
    expect(retryReceipt(0, new Error("x"))).toBe(true);
    expect(retryReceipt(1, new Error("x"))).toBe(true);
    expect(retryReceipt(2, new Error("x"))).toBe(false);
  });
  it("never retries a timeout — the full window already elapsed", () => {
    expect(retryReceipt(0, new WaitForTransactionReceiptTimeoutError({ hash: HASH }))).toBe(false);
  });
});
