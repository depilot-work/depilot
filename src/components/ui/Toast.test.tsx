import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { ToastProvider, useToast } from "./Toast";

function Harness() {
  const toast = useToast();
  return <button onClick={() => toast("Saved!")}>fire</button>;
}

afterEach(() => vi.useRealTimers());

describe("ToastProvider / useToast", () => {
  it("shows a toast on push and auto-dismisses after 2.2s", () => {
    vi.useFakeTimers();
    render(
      <ToastProvider>
        <Harness />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText("fire"));
    expect(screen.getByText("Saved!")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(2300);
    });
    expect(screen.queryByText("Saved!")).not.toBeInTheDocument();
  });
});
