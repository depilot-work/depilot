import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AccountMenu } from "./AccountMenu";

const ADDR = "0x13B9cBcB46aD79878af8c9faa835Bee19B977D3D" as const;
const writeText = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

describe("AccountMenu", () => {
  it("clicking the address opens a menu and does not disconnect", () => {
    const onDisconnect = vi.fn();
    render(<AccountMenu address={ADDR} chainId={42161} onDisconnect={onDisconnect} />);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Account 0x13B9/ }));
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(onDisconnect).not.toHaveBeenCalled();
  });

  it("Disconnect lives in the menu", () => {
    const onDisconnect = vi.fn();
    render(<AccountMenu address={ADDR} chainId={42161} onDisconnect={onDisconnect} />);
    fireEvent.click(screen.getByRole("button", { name: /^Account/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect" }));
    expect(onDisconnect).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("links the address on the wallet chain's explorer", () => {
    render(<AccountMenu address={ADDR} chainId={42161} onDisconnect={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /^Account/ }));
    const link = screen.getByRole("menuitem", { name: /View on Arbiscan/ });
    expect(link.getAttribute("href")).toBe(`https://arbiscan.io/address/${ADDR}`);
    expect(link.getAttribute("target")).toBe("_blank");
  });

  it("an unsupported chain gets no explorer link", () => {
    render(<AccountMenu address={ADDR} chainId={10} onDisconnect={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /^Account/ }));
    expect(screen.queryByRole("menuitem", { name: /View on/ })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "Disconnect" })).toBeTruthy();
  });

  it("the copy icon copies the full address without opening the menu", () => {
    render(<AccountMenu address={ADDR} chainId={1} onDisconnect={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy address" }));
    expect(writeText).toHaveBeenCalledWith(ADDR);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("Escape closes the menu", () => {
    render(<AccountMenu address={ADDR} chainId={1} onDisconnect={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /^Account/ }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
