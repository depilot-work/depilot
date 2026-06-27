import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { CopyButton } from "./CopyButton";

const writeText = vi.fn().mockResolvedValue(undefined);

beforeEach(() => {
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});

describe("CopyButton", () => {
  it("writes the value to the clipboard and flips to a 'Copied' state", async () => {
    render(<CopyButton value="0xdeadbeef" />);
    const btn = screen.getByRole("button", { name: "Copy" });
    fireEvent.click(btn);
    expect(writeText).toHaveBeenCalledWith("0xdeadbeef");
    await waitFor(() => expect(screen.getByRole("button").title).toBe("Copied"));
  });

  it("swallows clipboard failures (insecure context)", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    render(<CopyButton value="x" />);
    fireEvent.click(screen.getByRole("button"));
    // no throw; stays in the default state
    await waitFor(() => expect(screen.getByRole("button").title).toBe("Copy"));
  });
});
