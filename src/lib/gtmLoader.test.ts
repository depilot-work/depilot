import { afterEach, describe, expect, it, vi } from "vitest";
import { gtmScriptUrl, scheduleGtm } from "./gtmLoader";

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

  it("loads after the page has loaded, once idle", () => {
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
