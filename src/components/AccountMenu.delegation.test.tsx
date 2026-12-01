import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { AccountMenu } from "./AccountMenu";
import { knownDelegate, parseDelegation, walletKind, type ChainDelegation } from "@/lib/delegation7702";

// task_253: the address menu shows whether the connected EOA is delegated (EIP-7702) on any network and,
// in a popup, to what and how to remove it in the wallet — the site cannot remove it itself.

const ADDR = "0x13B9cBcB46aD79878af8c9faa835Bee19B977D3D" as const;
const METAMASK = "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B" as const;
const STRANGER = "0x00000000000000000000000000000000DeaDBeef" as const;
const plain = (ids: number[]): ChainDelegation[] => ids.map((chainId) => ({ chainId }));

const open = (props: Partial<Parameters<typeof AccountMenu>[0]>) => {
  const onRecheck = vi.fn();
  render(<AccountMenu address={ADDR} chainId={8453} onDisconnect={() => {}} onRecheckDelegations={onRecheck} {...props} />);
  fireEvent.click(screen.getByRole("button", { name: /^Account/ }));
  return onRecheck;
};

describe("parseDelegation", () => {
  it("reads the delegate from 0xef0100 ‖ address and nothing else", () => {
    expect(parseDelegation(`0xef0100${METAMASK.slice(2).toLowerCase()}`)).toBe(METAMASK);
    expect(parseDelegation("0x")).toBeNull();
    expect(parseDelegation(undefined)).toBeNull();
    // a real contract (a Safe, say) is not a delegation, even if it starts the same way
    expect(parseDelegation(`0xef0100${METAMASK.slice(2)}00`)).toBeNull();
    expect(parseDelegation(`0x6080${"00".repeat(21)}`)).toBeNull();
  });

  it("knows the wallets' delegates in any case, and nothing else", () => {
    expect(knownDelegate(METAMASK.toLowerCase() as `0x${string}`)?.name).toBe("MetaMask Smart Account");
    expect(knownDelegate(STRANGER)).toBeNull();
  });

  it("tells the wallet by its connector", () => {
    expect(walletKind({ id: "io.metamask", name: "MetaMask" })).toBe("metamask");
    expect(walletKind({ id: "io.rabby", name: "Rabby Wallet" })).toBe("rabby");
    expect(walletKind({ id: "com.coinbase.wallet" })).toBe("coinbase");
    expect(walletKind({ id: "injected", name: "Injected" })).toBe("other");
    expect(walletKind(undefined)).toBe("other");
  });
});

describe("AccountMenu — EIP-7702", () => {
  it("says None for a plain account and puts no mark on the address", () => {
    open({ delegations: plain([1, 8453, 42161, 130]) });
    expect(within(screen.getByRole("menuitem", { name: /EIP-7702 delegation/ })).getByText("None")).toBeTruthy();
    expect(screen.queryByTestId("delegation-mark")).toBeNull();
  });

  it("marks a known wallet's delegation on the current network neutrally", () => {
    open({ delegations: [{ chainId: 8453, delegate: METAMASK }, ...plain([1, 42161])] });
    const mark = screen.getByTestId("delegation-mark");
    expect(mark.className).not.toContain("text-warn");
    expect(mark.getAttribute("title")).toContain("MetaMask Smart Account");
    expect(screen.getByRole("menuitem", { name: /Active · 1 network/ })).toBeTruthy();
  });

  it("warns about an unknown delegate on any network, even one the wallet is not on", () => {
    open({ delegations: [{ chainId: 1, delegate: STRANGER }, ...plain([8453])] });
    expect(screen.getByTestId("delegation-mark").className).toContain("text-warn");
  });

  it("opens the popup with every network, the delegate, wallet steps and no remove button; rechecks on open", () => {
    const onRecheck = open({ wallet: "metamask", delegations: [{ chainId: 1, delegate: STRANGER }, { chainId: 8453, delegate: METAMASK }, { chainId: 42161, error: true }, ...plain([130])] });
    fireEvent.click(screen.getByRole("menuitem", { name: /EIP-7702 delegation/ }));
    expect(onRecheck).toHaveBeenCalledOnce();
    const list = screen.getByRole("list", { name: "Delegation by network" });
    expect(within(list).getByText("Unknown contract — check it")).toBeTruthy();
    expect(within(list).getByText("MetaMask Smart Account")).toBeTruthy();
    expect(within(list).getByText("Could not check")).toBeTruthy();
    expect(within(list).getByText("Not delegated")).toBeTruthy();
    expect(screen.getByText(/Did not set this up yourself\?/)).toBeTruthy();
    expect(screen.getByText("Account details")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /remove|revoke/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(onRecheck).toHaveBeenCalledTimes(2);
  });

  it("tells a plain account there is nothing to remove", () => {
    open({ delegations: plain([1, 8453]) });
    fireEvent.click(screen.getByRole("menuitem", { name: /EIP-7702 delegation/ }));
    expect(screen.getByText(/Nothing to remove/)).toBeTruthy();
    expect(screen.queryByText("How to remove it")).toBeNull();
  });
});

// task_279: a network whose eth_getCode failed is "not checked", never "None" / "plain account".
describe("AccountMenu — EIP-7702, failed checks", () => {
  const openDialog = () => fireEvent.click(screen.getByRole("menuitem", { name: /EIP-7702 delegation/ }));

  it("does not say None when every network failed, and the popup does not call it plain", () => {
    open({ delegations: [1, 8453, 42161, 130].map((chainId) => ({ chainId, error: true })) });
    const item = screen.getByRole("menuitem", { name: /EIP-7702 delegation/ });
    expect(within(item).queryByText("None")).toBeNull();
    expect(within(item).getByText("Could not check")).toBeTruthy();
    expect(screen.queryByTestId("delegation-mark")).toBeNull();
    openDialog();
    expect(screen.queryByText(/Nothing to remove/)).toBeNull();
    expect(screen.queryByText(/plain account/)).toBeNull();
    expect(screen.getByText(/Check again before trusting this address/)).toBeTruthy();
  });

  it("does not say None when some networks failed, and names them in the popup", () => {
    open({ delegations: [{ chainId: 1, error: true }, { chainId: 8453 }] });
    const item = screen.getByRole("menuitem", { name: /EIP-7702 delegation/ });
    expect(within(item).queryByText("None")).toBeNull();
    expect(within(item).getByText("None found · 1 not checked")).toBeTruthy();
    openDialog();
    expect(screen.queryByText(/Nothing to remove/)).toBeNull();
    const note = screen.getByText(/Check again before trusting this address/);
    expect(note.textContent).toContain("Could not check Ethereum.");
    expect(note.textContent).not.toContain("Base");
  });

  it("with a delegate found, still names the networks it could not check", () => {
    open({ delegations: [{ chainId: 1, delegate: STRANGER }, { chainId: 42161, error: true }] });
    expect(screen.getByRole("menuitem", { name: /Active · 1 network/ })).toBeTruthy();
    openDialog();
    expect(screen.getByText("How to remove it")).toBeTruthy();
    const note = screen.getByText(/Check again before trusting this address/);
    expect(note.textContent).toContain("Arbitrum");
    expect(screen.queryByText(/Nothing to remove/)).toBeNull();
  });
});
