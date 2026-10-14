import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { telegramSender } from "./telegram.js";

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
});
