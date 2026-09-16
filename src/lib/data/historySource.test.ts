import { describe, expect, it } from "vitest";
import { historySourceLabel, historySourceShort, type DisplayedSource } from "./historySource";

// task_107: on a chain without an index the label lied both ways — the card called the browser's
// scan "by the history service", the header called "unsupported" "in your browser".
describe("historySourceLabel / historySourceShort", () => {
  const cases: Array<[DisplayedSource, RegExp, string]> = [
    ["graph", /From our index/, "index"],
    ["oracle", /Envelop history service/, "Envelop"],
    ["lens", /straight from the contract/, "contract"],
    ["chain", /by the history service/, "chain logs"],
    ["browser", /in your browser — earlier history may be missing/, "browser"],
    ["unsupported", /No history service for this manager/, "contract"],
  ];

  it.each(cases)("%s", (source, label, short) => {
    expect(historySourceLabel(source)).toMatch(label);
    expect(historySourceShort(source)).toBe(short);
  });

  it("never attributes a browser scan to the service, or an unsupported manager to the browser", () => {
    expect(historySourceLabel("browser")).not.toMatch(/service/);
    expect(historySourceLabel("unsupported")).not.toMatch(/browser/);
  });

  it("names the block the index is current to, when it says", () => {
    expect(historySourceLabel("graph", 58_796_050)).toBe("From our index, current to block 58,796,050");
  });
});
