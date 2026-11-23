import { afterEach, describe, expect, it, vi } from "vitest";
import { pageTranslated, report } from "@/lib/report";

// task_272: the client must say whether the page was machine-translated, and must never throw doing so.

afterEach(() => {
  document.documentElement.classList.remove("translated-ltr", "translated-rtl");
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("pageTranslated", () => {
  it("is false on an untouched page", () => {
    expect(pageTranslated()).toBe(false);
  });

  it("sees Chrome's class on <html>", () => {
    document.documentElement.classList.add("translated-rtl");
    expect(pageTranslated()).toBe(true);
  });

  it("sees the translator's <font> wrappers", () => {
    document.body.innerHTML = '<p><font style="vertical-align: inherit;">Привет</font></p>';
    expect(pageTranslated()).toBe(true);
  });
});

describe("report", () => {
  it("sends translated and lang along with the error", async () => {
    document.documentElement.classList.add("translated-ltr");
    const beacon = vi.fn((_url: string, _data?: BodyInit | null) => true);
    Object.defineProperty(navigator, "sendBeacon", { value: beacon, configurable: true });
    report(new Error("boom"), "boundary");
    expect(beacon).toHaveBeenCalledTimes(1);
    const blob = beacon.mock.calls[0][1] as Blob;
    // jsdom's Blob: read it with jsdom's FileReader, not Node's Response.
    const text = await new Promise<string>((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.readAsText(blob);
    });
    const body = JSON.parse(text);
    expect(body.translated).toBe(true);
    expect(body.lang).toBe(navigator.language);
    expect(body.kind).toBe("boundary");
  });
});
