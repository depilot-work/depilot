import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { PoolStatusDot } from "@/components/ui/PoolStatusDot";

describe("PoolStatusDot", () => {
  it("is an image named by its status text, with the same text on hover", () => {
    render(<PoolStatusDot variant="warn" pulse label="Your position is out of range · you have 1 position" />);
    const dot = screen.getByRole("img", { name: "Your position is out of range · you have 1 position" });
    expect(dot.getAttribute("title")).toBe("Your position is out of range · you have 1 position");
    expect(dot.className).toContain("pool-dot--warn");
    expect(dot.className).toContain("pool-dot--pulse");
  });

  it("does not pulse without a position", () => {
    render(<PoolStatusDot variant="idle" pulse={false} label="No fees" />);
    const dot = screen.getByRole("img", { name: "No fees" });
    expect(dot.className).toContain("pool-dot--idle");
    expect(dot.className).not.toContain("pool-dot--pulse");
  });
});
