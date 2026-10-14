import { describe, expect, it } from "vitest";
import { chunk, render, step, type Open } from "./alerts.js";
import type { Condition } from "./checks.js";

const c = (key: string, dwellSec = 600, text = key): Condition => ({ key, kind: "range", dwellSec, text });
const all = () => true;
const RENOTIFY = 6 * 3600;

describe("step", () => {
  it("waits out the dwell, fires once, then stays quiet until the reminder is due", () => {
    let open: Open = {};
    let s = step(open, [c("a")], all, 1000, RENOTIFY);
    expect(s.fired).toEqual([]);
    open = s.next;
    s = step(open, [c("a")], all, 1599, RENOTIFY);
    expect(s.fired).toEqual([]);
    s = step(s.next, [c("a")], all, 1600, RENOTIFY);
    expect(s.fired.map((f) => f.key)).toEqual(["a"]);
    s = step(s.next, [c("a")], all, 1600 + RENOTIFY - 1, RENOTIFY);
    expect(s.fired).toEqual([]);
    expect(s.reminders).toEqual([]);
    s = step(s.next, [c("a")], all, 1600 + RENOTIFY, RENOTIFY);
    expect(s.reminders.map((f) => f.key)).toEqual(["a"]);
  });

  it("fires on the first sight when the dwell is zero", () => {
    expect(step({}, [c("seq", 0)], all, 5, RENOTIFY).fired).toHaveLength(1);
  });

  it("resolves a notified condition, and forgets an unnotified one silently", () => {
    const fired = step({}, [c("a", 0), c("b", 600)], all, 0, RENOTIFY).next;
    const s = step(fired, [], all, 60, RENOTIFY);
    expect(s.resolved.map((r) => r.key)).toEqual(["a"]);
    expect(s.next).toEqual({});
  });

  it("resolves only after the condition has been gone for clearSec, and a return cancels it", () => {
    let open = step({}, [c("a", 0)], all, 0, RENOTIFY, 900).next;
    let s = step(open, [], all, 300, RENOTIFY, 900);
    expect(s.resolved).toEqual([]);
    expect(s.next.a.absentSince).toBe(300);
    s = step(s.next, [c("a", 0)], all, 600, RENOTIFY, 900); // back before the clear window
    expect(s.fired).toEqual([]);
    expect(s.next.a.absentSince).toBeUndefined();
    open = step(s.next, [], all, 900, RENOTIFY, 900).next;
    expect(step(open, [], all, 1799, RENOTIFY, 900).resolved).toEqual([]);
    expect(step(open, [], all, 1800, RENOTIFY, 900).resolved.map((r) => r.key)).toEqual(["a"]);
  });

  it("does not resolve what this cycle did not look at", () => {
    const fired = step({}, [c("42161:0xm:0xs:range", 0)], all, 0, RENOTIFY).next;
    const s = step(fired, [], () => false, 60, RENOTIFY);
    expect(s.resolved).toEqual([]);
    expect(s.next).toEqual(fired);
  });

  it("refreshes the text but keeps when it started", () => {
    const first = step({}, [c("a", 0, "1%")], all, 0, RENOTIFY).next;
    const s = step(first, [c("a", 0, "3%")], all, 300, RENOTIFY);
    expect(s.next.a).toMatchObject({ text: "3%", firstSeen: 0, notifiedAt: 0 });
  });
});

describe("render", () => {
  it("is one message for the whole cycle, nothing when nothing changed", () => {
    const s = step({}, [c("a", 0, "pos A"), c("b", 0, "pos B")], all, 0, RENOTIFY);
    const msgs = render(s, 0);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatch(/^🔴 .*2 новых\n• pos A\n• pos B$/);
    expect(render(step(s.next, [c("a", 0), c("b", 0)], all, 60, RENOTIFY), 60)).toEqual([]);
  });
});

describe("chunk", () => {
  it("splits on line boundaries under the limit and clips a single overlong line", () => {
    expect(chunk(["aaaa", "bbbb", "cc"], 9)).toEqual(["aaaa\nbbbb", "cc"]);
    expect(chunk(["x".repeat(20)], 10)[0]).toHaveLength(10);
  });
});
