import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Address } from "viem";

// task_248: who the wallet is to the manager decides which controls the page shows. The tests pin the
// decision and, as much, the reads it costs: none for a visitor without a wallet, none beyond the shared
// lens read for the owner, one `operators(address)` for anyone else.

const MANAGER = "0x7c77e35faed086b948e68cd2ab534991995c3b3b" as Address;
const OWNER = "0xB72993EbB94dc20E4140AFc99A4BC5E42D3d93B2" as Address;
const OTHER = "0x1111111111111111111111111111111111111111" as Address;

const account = { address: undefined as Address | undefined };
const info = { data: undefined as { owner: Address } | undefined };
const op = { data: undefined as boolean | undefined, isError: false };
const useManagerInfo = vi.fn((_m: unknown, _c: unknown) => info);
const useReadContract = vi.fn((_args: unknown) => op);

vi.mock("wagmi", () => ({
  useAccount: () => account,
  useReadContract: (args: unknown) => useReadContract(args),
}));
vi.mock("@/hooks/useManagerInfo", () => ({ useManagerInfo: (m: unknown, c: unknown) => useManagerInfo(m, c) }));

const { useManagerRole, resolveRole } = await import("./useManagerRole");

const opRead = () => useReadContract.mock.calls.at(-1)![0] as { functionName: string; args?: unknown[]; query: { enabled: boolean } };

describe("resolveRole", () => {
  it("no wallet is a visitor, known at once", () => {
    expect(resolveRole({})).toEqual({ role: "visitor", loading: false });
  });
  it("waits for the owner before saying anything about a connected wallet", () => {
    expect(resolveRole({ account: OTHER })).toEqual({ role: "visitor", loading: true });
  });
  it("matches the owner without regard to case", () => {
    expect(resolveRole({ account: OWNER.toLowerCase(), owner: OWNER })).toEqual({ role: "owner", loading: false });
  });
  it("waits for the operator read, then answers it", () => {
    expect(resolveRole({ account: OTHER, owner: OWNER })).toEqual({ role: "visitor", loading: true });
    expect(resolveRole({ account: OTHER, owner: OWNER, operator: true })).toEqual({ role: "operator", loading: false });
    expect(resolveRole({ account: OTHER, owner: OWNER, operator: false })).toEqual({ role: "visitor", loading: false });
  });
  it("disabled stays loading: nothing is decided, nothing is shown", () => {
    expect(resolveRole({ enabled: false, account: OWNER, owner: OWNER })).toEqual({ role: "visitor", loading: true });
  });
});

describe("useManagerRole", () => {
  beforeEach(() => {
    account.address = undefined;
    info.data = undefined;
    op.data = undefined;
    op.isError = false;
    useManagerInfo.mockClear();
    useReadContract.mockClear();
  });

  it("reads nothing for a visitor without a wallet", () => {
    const { result } = renderHook(() => useManagerRole(1, MANAGER));
    expect(result.current).toMatchObject({ role: "visitor", loading: false, isOwner: false, canOperate: false });
    expect(useManagerInfo).toHaveBeenLastCalledWith(undefined, 1);
    expect(opRead().query.enabled).toBe(false);
  });

  it("the owner: the shared lens read, and no operator read", () => {
    account.address = OWNER;
    info.data = { owner: OWNER.toLowerCase() as Address };
    const { result } = renderHook(() => useManagerRole(1, MANAGER));
    expect(result.current).toMatchObject({ role: "owner", loading: false, isOwner: true, canOperate: true });
    expect(useManagerInfo).toHaveBeenLastCalledWith(MANAGER, 1);
    expect(opRead().query.enabled).toBe(false);
  });

  it("another wallet asks the contract's own operators mapping", () => {
    account.address = OTHER;
    info.data = { owner: OWNER };
    const { result, rerender } = renderHook(() => useManagerRole(1, MANAGER));
    expect(opRead()).toMatchObject({ functionName: "operators", args: [OTHER], query: { enabled: true } });
    expect(result.current).toMatchObject({ loading: true, isOwner: false, canOperate: false });
    op.data = true;
    rerender();
    expect(result.current).toMatchObject({ role: "operator", loading: false, isOwner: false, canOperate: true });
    op.data = false;
    rerender();
    expect(result.current).toMatchObject({ role: "visitor", loading: false, canOperate: false });
  });

  it("a failed operator read is a visitor, not a spinner", () => {
    account.address = OTHER;
    info.data = { owner: OWNER };
    op.isError = true;
    const { result } = renderHook(() => useManagerRole(1, MANAGER));
    expect(result.current).toMatchObject({ role: "visitor", loading: false });
  });

  it("is loading, with nothing allowed, until the owner is known", () => {
    account.address = OWNER;
    const { result } = renderHook(() => useManagerRole(1, MANAGER));
    expect(result.current).toMatchObject({ loading: true, isOwner: false, canOperate: false });
    expect(opRead().query.enabled).toBe(false);
  });

  it("disabled reads nothing", () => {
    account.address = OWNER;
    renderHook(() => useManagerRole(1, MANAGER, false));
    expect(useManagerInfo).toHaveBeenLastCalledWith(undefined, 1);
    expect(opRead().query.enabled).toBe(false);
  });
});
