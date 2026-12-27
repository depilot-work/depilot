import { esc } from "../monitor/alerts.js";
import { short } from "../monitor/checks.js";
import type { WatchState } from "./store.js";

/**
 * The Watcher's Telegram bot (task_232) — a separate bot from Envelop-WatchDog: this one talks to
 * owners, that one to the duty chat. It receives exactly three commands:
 *
 * - `/start <token>` — the deep link the app shows after subscribing (`t.me/<bot>?start=<token>`); ties
 *   this chat to that watch. The token is the only thing that does: a chat id is never taken from a
 *   request body, so nobody can point someone else's watch at their own chat without the link;
 * - `/stop` — this chat stops receiving anything (the watches stay; the app still shows their advice);
 * - `/status` — what this chat is subscribed to.
 *
 * Updates are pulled with `getUpdates` (no webhook: the monitor is not reachable from Telegram by
 * design, and one owner-facing bot at this volume does not need one).
 */

export type TgUpdate = { update_id: number; message?: { chat?: { id?: number }; text?: string } };
export type Reply = { chat: number; text: string };

const date = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);

export function handleUpdate(state: WatchState, u: TgUpdate, now: number, titles: (strategy: string) => string): { replies: Reply[]; changed: boolean } {
  const chat = u.message?.chat?.id;
  const text = (u.message?.text ?? "").trim();
  if (chat === undefined || !text.startsWith("/")) return { replies: [], changed: false };
  const [cmd, arg] = text.split(/\s+/, 2);
  const mine = Object.values(state.watches).filter((w) => w.telegram?.chat === chat && w.status === "active");

  if (cmd === "/start" && arg) {
    const w = Object.values(state.watches).find((x) => x.linkToken === arg);
    if (!w) return { replies: [{ chat, text: "This link has expired. Open your manager in the app and connect Telegram again." }], changed: false };
    w.telegram = { chat, linkedAt: now };
    return {
      replies: [
        {
          chat,
          text:
            `🛡 Watcher connected.\n` +
            `Strategy: <b>${esc(titles(w.strategy))}</b>\n` +
            `Manager ${short(w.manager)}, ${w.positions.length === 1 ? "1 position" : `${w.positions.length} positions`}, until ${date(w.until)}.\n` +
            (w.mode === "agent"
              ? "Your agent acts on its own; I will write if it misses what the strategy calls for."
              : "When the strategy calls for an action, I will send a link; you sign it in the app with your own wallet."),
        },
      ],
      changed: true,
    };
  }
  if (cmd === "/stop") {
    for (const w of mine) delete w.telegram;
    return { replies: [{ chat, text: mine.length ? "I will not write here any more. The Watcher\u2019s advice stays in the app." : "Nothing is sent here." }], changed: mine.length > 0 };
  }
  if (cmd === "/status") {
    return {
      replies: [
        {
          chat,
          text: mine.length
            ? mine.map((w) => `• ${esc(titles(w.strategy))} — ${short(w.manager)}, until ${date(w.until)}${w.mode === "agent" ? " (auditing your agent)" : ""}`).join("\n")
            : "No watches report to this chat.",
        },
      ],
      changed: false,
    };
  }
  return { replies: [{ chat, text: "I am the Depilot Watcher. Connect me with the link from the app. /status lists your watches, /stop stops messages here." }], changed: false };
}

/** One `getUpdates` call; `timeout` makes it a long poll. */
export async function pollUpdates(token: string, offset: number, timeoutSec: number, fetchFn: typeof fetch = fetch): Promise<TgUpdate[]> {
  const res = await fetchFn(`https://api.telegram.org/bot${token}/getUpdates?offset=${offset}&timeout=${timeoutSec}&allowed_updates=%5B%22message%22%5D`, {
    signal: AbortSignal.timeout((timeoutSec + 10) * 1000),
  });
  if (!res.ok) throw new Error(`getUpdates HTTP ${res.status}`);
  const body = (await res.json()) as { ok?: boolean; result?: TgUpdate[] };
  return body.ok ? (body.result ?? []) : [];
}
