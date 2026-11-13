import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StartWizard } from "./StartWizard";

vi.mock("@/lib/analytics", () => ({ track: () => {} }));

// Regression, 2026-11-10: recent Chrome returns a Promise from scrollIntoView. The feed's effect used
// an expression-bodied arrow, so React got that Promise as the effect's cleanup and threw
// "destroy is not a function" on the next answer — the landing showed "Something went wrong".
describe("StartWizard — answering in a browser whose scrollIntoView returns a Promise", () => {
  const original = Element.prototype.scrollIntoView;
  beforeEach(() => {
    Element.prototype.scrollIntoView = function () {
      return Promise.resolve();
    } as unknown as typeof original;
    window.location.hash = "#start";
  });
  afterEach(() => {
    cleanup();
    Element.prototype.scrollIntoView = original;
    window.location.hash = "";
  });

  it("goes through all four questions to the results", () => {
    const { baseElement: container } = render(<StartWizard items={[]} inline />); // the wizard is a Modal, portalled to <body>
    for (const v of ["self", "balanced", "cash_flow", "ETH"]) {
      const btn = container.querySelector(`[data-option="${v}"]`);
      expect(btn, v).not.toBeNull();
      fireEvent.click(btn!);
    }
    expect(screen.getByTestId("start-results")).toBeTruthy();
    // and back: "change" unmounts the results and the later answers
    fireEvent.click(screen.getAllByRole("button", { name: "change" })[0]);
    expect(container.querySelector('[data-option="self"]')).not.toBeNull();
  });
});
