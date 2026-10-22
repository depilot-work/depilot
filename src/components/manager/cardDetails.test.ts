import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { allExpanded, flipsForAll, isExpanded, rowClickToggles, toggleFlip, useDetailFlips } from "./cardDetails";

const A = "0xaa";
const B = "0xbb";

describe("cardDetails helpers (task_185)", () => {
  it("a flip inverts the global mode, both ways", () => {
    const f = new Set([A]);
    expect(isExpanded(A, f, false)).toBe(true);
    expect(isExpanded(A, f, true)).toBe(false);
    expect(isExpanded(B, f, false)).toBe(false);
    expect(isExpanded(B, f, true)).toBe(true);
  });

  it("toggleFlip returns a new set and leaves the old one alone", () => {
    const before = new Set([A]);
    const after = toggleFlip(before, B);
    expect([...after].sort()).toEqual([A, B]);
    expect([...before]).toEqual([A]);
    expect([...toggleFlip(after, A)]).toEqual([B]);
  });

  it("labels: Expand all unless every card is open", () => {
    expect(allExpanded([A, B], new Set(), false)).toBe(false); // Lite, nothing flipped
    expect(allExpanded([A, B], new Set([A]), false)).toBe(false); // one of two open
    expect(allExpanded([A, B], new Set([A, B]), false)).toBe(true);
    expect(allExpanded([A, B], new Set(), true)).toBe(true); // Advanced, nothing flipped
    expect(allExpanded([A, B], new Set([B]), true)).toBe(false); // one collapsed in Advanced
    expect(allExpanded([], new Set(), true)).toBe(false);
  });

  it("flipsForAll reaches the target from either global mode", () => {
    const salts = [A, B];
    for (const advanced of [false, true]) {
      for (const target of [false, true]) {
        const f = flipsForAll(salts, advanced, target);
        expect(salts.every((s) => isExpanded(s, f, advanced) === target)).toBe(true);
      }
    }
  });

  it("rowClickToggles skips controls inside the row and text selections", () => {
    const row = document.createElement("div");
    row.innerHTML = `<span id="name">USDC/USDT</span><button id="b"><svg id="icon"></svg></button><a id="l" href="#">x</a><span data-no-toggle><i id="n"></i></span>`;
    const q = (id: string) => row.querySelector(`#${id}`);
    expect(rowClickToggles(q("name"), row, "")).toBe(true);
    expect(rowClickToggles(q("icon"), row, "")).toBe(false); // inside a button
    expect(rowClickToggles(q("l"), row, "")).toBe(false);
    expect(rowClickToggles(q("n"), row, "")).toBe(false);
    expect(rowClickToggles(q("name"), row, "USDC")).toBe(false);
    expect(rowClickToggles(q("name"), row, "  ")).toBe(true); // whitespace is not a selection
    // A button AROUND the row is not the row's own control.
    const outer = document.createElement("button");
    outer.appendChild(row);
    expect(rowClickToggles(q("name"), row, "")).toBe(true);
  });
});

describe("useDetailFlips (the manager page's state)", () => {
  it("a change of global mode drops every flip", () => {
    const { result, rerender } = renderHook(({ scope }) => useDetailFlips(scope), { initialProps: { scope: "retail:1:0xm" } });
    act(() => result.current.toggle(A));
    expect([...result.current.flipped]).toEqual([A]);
    rerender({ scope: "advanced:1:0xm" });
    expect(result.current.flipped.size).toBe(0);
    // …and going back does not resurrect the old flips.
    rerender({ scope: "retail:1:0xm" });
    expect(result.current.flipped.size).toBe(0);
  });

  it("a change of manager drops every flip", () => {
    const { result, rerender } = renderHook(({ scope }) => useDetailFlips(scope), { initialProps: { scope: "retail:1:0xm" } });
    act(() => result.current.setAll(new Set([A, B])));
    expect(result.current.flipped.size).toBe(2);
    rerender({ scope: "retail:1:0xother" });
    expect(result.current.flipped.size).toBe(0);
  });

  it("keeps the toggle stable across renders of one scope", () => {
    const { result, rerender } = renderHook(({ scope }) => useDetailFlips(scope), { initialProps: { scope: "retail:1:0xm" } });
    const first = result.current.toggle;
    act(() => result.current.toggle(A));
    rerender({ scope: "retail:1:0xm" });
    expect(result.current.toggle).toBe(first);
  });
});
