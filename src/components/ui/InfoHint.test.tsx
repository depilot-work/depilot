import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { InfoHint } from "./InfoHint";

const TEXT = "The position's liquidity L — the raw depth constant the pool tracks.";

describe("InfoHint", () => {
  it("names the trigger after the metric and hides the text until asked", () => {
    render(<InfoHint label="Liquidity" text={TEXT} />);
    const btn = screen.getByRole("button", { name: "What is Liquidity?" });
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(TEXT)).toBeNull();
  });

  it("opens on click and describes the trigger with the hint (a description, not a label)", () => {
    render(<InfoHint label="Liquidity" text={TEXT} />);
    const btn = screen.getByRole("button", { name: "What is Liquidity?" });
    fireEvent.click(btn);

    const hint = screen.getByRole("tooltip");
    expect(hint.textContent).toBe(TEXT);
    // The trigger keeps its own name and merely points at the text — screen readers announce the
    // hint as a description, which is what an explanatory "?" is.
    expect(btn.getAttribute("aria-describedby")).toBe(hint.id);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens on keyboard focus and closes on Escape (WCAG 1.4.13 dismissible)", () => {
    render(<InfoHint label="Tick range" text={TEXT} />);
    const btn = screen.getByRole("button");

    fireEvent.focus(btn);
    expect(screen.getByRole("tooltip")).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("closes on a press outside", () => {
    render(<InfoHint text={TEXT} />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("tooltip")).toBeTruthy();

    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  // A tap opening and immediately re-closing the hint is the failure mode this guards: touch
  // browsers synthesize a hover on tap, so an ungated pointerenter would open the hint and let the
  // click that follows toggle it straight back shut. jsdom does not drive React's synthesized
  // pointerenter/leave, so only the tap half is asserted here — the mouse-hover half is exercised
  // in a real browser (see the "?" checks in the manual e2e pass).
  it("opens on tap, unaffected by the hover a touch tap synthesizes", () => {
    render(<InfoHint text={TEXT} />);
    const btn = screen.getByRole("button");

    fireEvent.pointerEnter(btn.parentElement!, { pointerType: "touch" });
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.click(btn);
    expect(screen.getByRole("tooltip")).toBeTruthy();
  });

  it("falls back to a generic accessible name without a label", () => {
    render(<InfoHint text={TEXT} />);
    expect(screen.getByRole("button", { name: "More information" })).toBeTruthy();
  });

  it("anchors to the right edge when align is end", () => {
    render(<InfoHint text={TEXT} align="end" />);
    fireEvent.click(screen.getByRole("button"));
    expect(screen.getByRole("tooltip").className).toContain("right-0");
  });
});
