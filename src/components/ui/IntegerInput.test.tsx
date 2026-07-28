import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { IntegerInput } from "./IntegerInput";

describe("IntegerInput", () => {
  it("does not emit while a negative number is half-typed", () => {
    const onChange = vi.fn();
    render(<IntegerInput value={0} onChange={onChange} aria-label="lower" />);
    const el = screen.getByLabelText("lower");

    fireEvent.change(el, { target: { value: "" } });
    fireEvent.change(el, { target: { value: "-" } });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(el, { target: { value: "-2" } });
    expect(onChange).toHaveBeenCalledExactlyOnceWith(-2);
  });

  it("keeps the raw text so the field stays typeable", () => {
    render(<IntegerInput value={0} onChange={vi.fn()} aria-label="lower" />);
    const el = screen.getByLabelText("lower") as HTMLInputElement;
    fireEvent.change(el, { target: { value: "-" } });
    expect(el.value).toBe("-");
  });

  it("ignores non-integer input entirely", () => {
    const onChange = vi.fn();
    render(<IntegerInput value={0} onChange={onChange} aria-label="lower" />);
    const el = screen.getByLabelText("lower") as HTMLInputElement;
    for (const bad of ["1e5", "1.5", "abc", "--1"]) {
      fireEvent.change(el, { target: { value: bad } });
    }
    expect(onChange).not.toHaveBeenCalled();
    expect(el.value).toBe("0");
  });

  it("restores the committed value when left half-typed", () => {
    render(<IntegerInput value={-200060} onChange={vi.fn()} aria-label="lower" />);
    const el = screen.getByLabelText("lower") as HTMLInputElement;
    fireEvent.change(el, { target: { value: "-" } });
    fireEvent.blur(el);
    expect(el.value).toBe("-200060");
  });
});
