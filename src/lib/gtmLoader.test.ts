import { afterEach, describe, expect, it, vi } from "vitest";
import { afterPaint, gtmScriptUrl, scheduleGtm } from "./gtmLoader";

const SRC = gtmScriptUrl("GTM-TEST");
const scripts = () => document.head.querySelectorAll(`script[src="${SRC}"]`).length;

function at(search: string) {
  window.history.replaceState(null, "", `/${search}`);
}

describe("scheduleGtm", () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
    document.head.querySelectorAll("script").forEach((s) => s.remove());
    at("");
    vi.useRealTimers();
  });

  it("does not fetch gtm.js before load or an interaction", () => {
    at("");
    Object.defineProperty(document, "readyState", { value: "interactive", configurable: true });
    cleanup = scheduleGtm(SRC);
    expect(scripts()).toBe(0);
    window.dispatchEvent(new Event("pointerdown"));
    expect(scripts()).toBe(1);
    window.dispatchEvent(new Event("keydown"));
    expect(scripts()).toBe(1);
  });

  it("without LCP support: after load, two frames and idle", () => {
    vi.useFakeTimers();
    Object.defineProperty(document, "readyState", { value: "complete", configurable: true });
    cleanup = scheduleGtm(SRC);
    expect(scripts()).toBe(0);
    vi.runAllTimers();
    expect(scripts()).toBe(1);
  });

  it("loads at once for a campaign-tagged visit", () => {
    at("?utm_source=t178&utm_medium=test");
    Object.defineProperty(document, "readyState", { value: "interactive", configurable: true });
    cleanup = scheduleGtm(SRC);
    expect(scripts()).toBe(1);
  });
});

describe("afterPaint", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  // A fake PerformanceObserver that supports LCP; `paint()` delivers the first entry.
  function stubLcp() {
    let deliver: (() => void) | undefined;
    class PO {
      static supportedEntryTypes = ["largest-contentful-paint"];
      constructor(cb: (list: { getEntries: () => unknown[] }) => void) {
        deliver = () => cb({ getEntries: () => [{}] });
      }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal("PerformanceObserver", PO);
    return () => deliver?.();
  }

  it("waits for the first LCP entry, not for load", () => {
    vi.useFakeTimers();
    const paint = stubLcp();
    Object.defineProperty(document, "readyState", { value: "complete", configurable: true });
    const cb = vi.fn();
    afterPaint(cb);
    vi.advanceTimersByTime(1000); // loaded long ago, nothing painted yet
    expect(cb).not.toHaveBeenCalled();
    paint();
    vi.advanceTimersByTime(2000);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it("fires at the 5 s ceiling when no paint is ever reported (a background tab)", () => {
    vi.useFakeTimers();
    stubLcp();
    const cb = vi.fn();
    afterPaint(cb);
    vi.advanceTimersByTime(5000);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it("a cancelled wait never fires", () => {
    vi.useFakeTimers();
    const paint = stubLcp();
    const cb = vi.fn();
    const cancel = afterPaint(cb);
    paint();
    cancel();
    vi.advanceTimersByTime(10_000);
    expect(cb).not.toHaveBeenCalled();
  });
});
