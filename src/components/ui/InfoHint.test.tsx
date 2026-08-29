import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { InfoHint } from "./InfoHint";

const TEXT = "The position's liquidity L — the raw depth constant the pool tracks.";

afterEach(() => vi.restoreAllMocks());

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

  // — placement —
  //
  // The popup is `fixed`, placed from the trigger's rect, because `absolute bottom-full` was clipped
  // by any ancestor with overflow-hidden — which is what sliced the tops off both manager-hero hints
  // — and had nowhere to go near the top of the viewport. jsdom reports zero for every measurement,
  // so each test below states the geometry it is about.

  /** Pin the trigger's rect and the popup's box, the two inputs placement reads. */
  function geometry({ trigger, popup }: { trigger: Partial<DOMRect>; popup: { w: number; h: number } }) {
    const rect = { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, ...trigger } as DOMRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ ...rect, toJSON: () => rect });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(popup.w);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(popup.h);
  }

  const openHint = (ui: React.ReactElement) => {
    render(ui);
    fireEvent.click(screen.getByRole("button"));
    return screen.getByRole("tooltip") as HTMLElement;
  };

  it("hangs from the trigger's right edge when align is end", () => {
    geometry({ trigger: { top: 500, bottom: 513, left: 700, right: 713 }, popup: { w: 256, h: 120 } });
    const tip = openHint(<InfoHint text={TEXT} align="end" />);
    expect(tip.style.left).toBe(`${713 - 256}px`); // right edges flush
    expect(tip.style.top).toBe(`${500 - 8 - 120}px`); // above, GAP of 8
  });

  it("hangs from the left edge when align is start", () => {
    geometry({ trigger: { top: 500, bottom: 513, left: 700, right: 713 }, popup: { w: 256, h: 120 } });
    const tip = openHint(<InfoHint text={TEXT} align="start" />);
    expect(tip.style.left).toBe("700px");
  });

  it("flips below when the text does not fit above", () => {
    // The manager hero's case: a tall hint on a tile near the top of the page. Upward is where it
    // used to go, and where it used to be cut off.
    geometry({ trigger: { top: 180, bottom: 193, left: 60, right: 73 }, popup: { w: 256, h: 420 } });
    const tip = openHint(<InfoHint text={TEXT} />);
    expect(tip.style.top).toBe(`${193 + 8}px`);
  });

  it("clamps into the viewport rather than hanging off the right edge", () => {
    // window.innerWidth is 1024 in jsdom: a 256px box at left 900 would end at 1156.
    geometry({ trigger: { top: 500, bottom: 513, left: 900, right: 913 }, popup: { w: 256, h: 120 } });
    const tip = openHint(<InfoHint text={TEXT} align="start" />);
    expect(tip.style.left).toBe(`${1024 - 256 - 8}px`);
  });

  it("closes on scroll — a fixed box would otherwise sit still while its trigger slides away", () => {
    geometry({ trigger: { top: 500, bottom: 513, left: 60, right: 73 }, popup: { w: 256, h: 120 } });
    openHint(<InfoHint text={TEXT} />);
    fireEvent.scroll(window);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
