import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pruneSendLog, telegramSender } from "./telegram.js";

afterEach(() => vi.unstubAllGlobals());

describe("telegramSender", () => {
  it("records the message id and chat Telegram reports for a delivered message", async () => {
    const sendLog = join(mkdtempSync(join(tmpdir(), "tg-")), "sendlog");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, result: { message_id: 4242, chat: { id: -1001 } } }), { status: 200 })));
    const lines: string[] = [];
    const send = telegramSender({ token: "t", chat: "-1001", sendLog, log: (s) => lines.push(s) });
    expect(await send("🔴 unisafe · позиции: 1 новых\n• detail")).toBe(true);
    expect(readFileSync(sendLog, "utf8")).toMatch(/^\S+ 200 msg=4242 chat=-1001 🔴 unisafe · позиции: 1 новых\n$/);
    expect(lines[0]).toContain("msg=4242");
  });

  it("logs a refusal without an id and asks for a retry", async () => {
    const sendLog = join(mkdtempSync(join(tmpdir(), "tg-")), "sendlog");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{\"ok\":false}", { status: 400 })));
    const send = telegramSender({ token: "t", chat: "c", sendLog, log: () => {} });
    expect(await send("x")).toBe(false);
    expect(readFileSync(sendLog, "utf8")).toMatch(/^\S+ 400 - x\n$/);
  });

  it("sends HTML with parse_mode and falls back to plain text once when Telegram refuses the markup", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        const b = JSON.parse(init.body) as Record<string, unknown>;
        bodies.push(b);
        return b.parse_mode
          ? new Response('{"ok":false,"description":"Bad Request: can\'t parse entities"}', { status: 400 })
          : new Response(JSON.stringify({ ok: true, result: { message_id: 7, chat: { id: 1 } } }), { status: 200 });
      }),
    );
    const sendLog = join(mkdtempSync(join(tmpdir(), "tg-")), "sendlog");
    const send = telegramSender({ token: "t", chat: "c", sendLog, html: true, log: () => {} });
    expect(await send('• <a href="https://x/manager/1/0xabc">0xabc…</a> &lt;Z&gt; &amp; co')).toBe(true);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ parse_mode: "HTML" });
    expect(bodies[1].parse_mode).toBeUndefined();
    expect(bodies[1].text).toBe("• 0xabc… <Z> & co");
    expect(readFileSync(sendLog, "utf8")).toMatch(/ 400 - • 0xabc… <Z> & co\n\S+ 200 msg=7 chat=1 • 0xabc… <Z> & co\n$/);
  });

  it("trims send-log lines older than the kept days and leaves the rest", () => {
    const file = join(mkdtempSync(join(tmpdir(), "tg-")), "sendlog");
    const now = Date.parse("2026-12-28T00:00:00Z");
    writeFileSync(file, "2026-09-01T00:00:00.000Z 200 msg=1 chat=5 old\n2026-10-15T00:00:00.000Z 200 msg=2 chat=5 recent\nnot-a-time keep\n");
    pruneSendLog(file, now, 90);
    expect(readFileSync(file, "utf8")).toBe("2026-10-15T00:00:00.000Z 200 msg=2 chat=5 recent\nnot-a-time keep\n");
  });

  it("does nothing when the log does not exist", () => {
    expect(() => pruneSendLog(join(mkdtempSync(join(tmpdir(), "tg-")), "none"))).not.toThrow();
  });
});
