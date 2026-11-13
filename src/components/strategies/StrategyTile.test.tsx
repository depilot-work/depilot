import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { parseShelf, type ShelfStrategy } from "@/lib/data/thinkTank";
import fixture from "@/lib/data/__fixtures__/think-tank-shelf.json";
import { StrategyDetails } from "./StrategyDetails";
import { StrategyTile } from "./StrategyTile";

// task_251: on /strategies in Advanced the card was not a link — only "Open the strategy →" inside the
// folded details led to the strategy. The whole card opens it now, and what sits in it stays usable.

const s = (() => {
  const out = parseShelf(fixture);
  if (!out.ok) throw new Error("fixture");
  return out.shelf.strategies[0] as ShelfStrategy;
})();

describe("StrategyTile — Advanced card", () => {
  it("opens the strategy from the whole card: the name is a link stretched over it", () => {
    const { container } = render(
      <StrategyTile s={s} variant="advanced" heading href="/strategies/x">
        <StrategyDetails s={s} href="/strategies/x" />
      </StrategyTile>,
    );
    const link = screen.getByRole("link", { name: s.title });
    expect(link.getAttribute("href")).toBe("/strategies/x");
    expect(link.className).toContain("after:absolute");
    expect(link.className).toContain("after:inset-0");
    expect(link.closest("h3")).not.toBeNull();
    expect((container.firstElementChild as HTMLElement).className).toContain("relative");
  });

  it("keeps the details above the stretched link, so they still open", () => {
    const { container } = render(
      <StrategyTile s={s} variant="advanced" href="/strategies/x">
        <StrategyDetails s={s} href="/strategies/x" />
      </StrategyTile>,
    );
    const details = container.querySelector("details")!;
    expect(details.className).toMatch(/\brelative\b/);
    expect(details.className).toMatch(/\bz-10\b/);
  });

  it("stays plain text where no page is given", () => {
    render(<StrategyTile s={s} variant="advanced" />);
    expect(screen.queryByRole("link", { name: s.title })).toBeNull();
    expect(screen.getByText(s.title)).toBeTruthy();
  });
});
