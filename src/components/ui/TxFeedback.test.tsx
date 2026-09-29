import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { TxFeedback, hasTxFeedback } from "./TxFeedback";

const HASH = "0x" + "ab".repeat(32);

describe("TxFeedback", () => {
  it("renders nothing for a status with no outcome to report", () => {
    const { container } = render(<TxFeedback status={{}} what="the move" chainId={42161} />);
    expect(container.firstChild).toBeNull();
    expect(hasTxFeedback({})).toBe(false);
  });

  it("renders a write error through friendlyError", () => {
    render(<TxFeedback status={{ error: new Error("User rejected the request.") }} what="the move" />);
    expect(screen.getByText(/rejected the request in your wallet/i)).toBeTruthy();
  });

  // R1: the outcome that used to vanish — mined, reverted, no `error` at all.
  it("renders a mined revert, naming what did not happen and linking the transaction", () => {
    render(<TxFeedback status={{ reverted: true, hash: HASH }} what="the move" chainId={42161} />);
    expect(screen.getByText(/the move did not happen/)).toBeTruthy();
    expect(screen.getByText("View transaction").getAttribute("href")).toMatch(new RegExp(`^https://[^ ]+/tx/${HASH}$`));
    expect(hasTxFeedback({ reverted: true })).toBe(true);
  });

  it("renders an unread receipt as unknown, never as a failure", () => {
    render(<TxFeedback status={{ receiptError: new Error("timeout"), hash: HASH }} what="the move" chainId={42161} />);
    expect(screen.getByText(/could not be confirmed/)).toBeTruthy();
    expect(screen.queryByText(/reverted/)).toBeNull();
  });

  it("shows one notice: a new write error outranks the previous transaction's revert", () => {
    render(<TxFeedback status={{ error: new Error("User rejected the request."), reverted: true }} what="the move" />);
    expect(screen.getByText(/rejected the request in your wallet/i)).toBeTruthy();
    expect(screen.queryByText(/did not happen/)).toBeNull();
  });

  it("prefers a known revert over an unknown receipt", () => {
    render(<TxFeedback status={{ reverted: true, receiptError: new Error("x") }} what="the move" />);
    expect(screen.getByText(/did not happen/)).toBeTruthy();
    expect(screen.queryByText(/could not be confirmed/)).toBeNull();
  });

  it("drops the link when the chain has no explorer", () => {
    render(<TxFeedback status={{ reverted: true, hash: HASH }} what="the move" chainId={999999} />);
    expect(screen.queryByText("View transaction")).toBeNull();
  });
});
