import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { Modal } from "./Modal";

// jsdom does no layout, so these pin the classes that make the layout work (task_186): a panel that
// can never be taller than the viewport and scrolls inside itself, on an overlay that no parent
// `space-y-*` can push down.
describe("Modal", () => {
  it("caps the panel at the viewport and lets it scroll", () => {
    render(
      <Modal open onClose={() => {}}>
        <p>body</p>
      </Modal>,
    );
    const panel = screen.getByText("body").parentElement as HTMLElement;
    expect(panel.className).toContain("max-h-[calc(100dvh-2rem)]");
    expect(panel.className).toContain("overflow-y-auto");
  });

  it("zeroes the overlay margin a space-y parent would give it", () => {
    render(
      <div className="space-y-6">
        <div>sibling</div>
        <Modal open onClose={() => {}}>
          <p>body</p>
        </Modal>
      </div>,
    );
    const overlay = screen.getByText("body").parentElement?.parentElement as HTMLElement;
    expect(overlay.className).toMatch(/\bfixed\b/);
    expect(overlay.className).toContain("!m-0");
  });

  it("closes on a backdrop click but not on a panel click", () => {
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose}>
        <p>body</p>
      </Modal>,
    );
    screen.getByText("body").click();
    expect(onClose).not.toHaveBeenCalled();
    (screen.getByText("body").parentElement?.parentElement as HTMLElement).click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders into <body>, out of any ancestor that would trap a fixed overlay", () => {
    render(
      <header className="backdrop-blur-[14px]" data-testid="hdr">
        <Modal open onClose={() => {}}>
          <p>body</p>
        </Modal>
      </header>,
    );
    const overlay = screen.getByText("body").parentElement?.parentElement as HTMLElement;
    expect(overlay.parentElement).toBe(document.body);
    expect(screen.getByTestId("hdr").contains(overlay)).toBe(false);
  });
});
