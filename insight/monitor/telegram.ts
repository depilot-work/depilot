import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";

/**
 * Outgoing Telegram only — a bot library is built around receiving updates, and this process never
 * receives anything. Two things a bare `fetch` must still do right: honour a 429's `retry_after`
 * (otherwise a burst is lost exactly when it matters), and leave a trace of every call. The trace is
 * the send-log the synthetic keeps too: without it, how many alerts actually went out cannot be
 * reconstructed afterwards (the 2026-09-16 finding behind `unisafe-synthetic.sendlog`).
 *
 * A sender answers true when it is done with a text (delivered, or log-only by design) and false when
 * the caller should try it again next cycle.
 */
export type Sender = (text: string) => Promise<boolean>;

/**
 * How long a send-log keeps a line (task_323). The Watcher's log carries subscribers' Telegram chat ids,
 * and the privacy page promises they go after this many days — so the log is trimmed, not left to grow.
 */
export const SEND_LOG_KEEP_DAYS = 90;

/** Drop lines older than `keepDays` (each line starts with an ISO time). tmp + rename; never throws. */
export function pruneSendLog(file: string, nowMs = Date.now(), keepDays = SEND_LOG_KEEP_DAYS) {
  try {
    const cutoff = nowMs - keepDays * 86_400_000;
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
    const kept = lines.filter((l) => {
      const t = Date.parse(l.slice(0, l.indexOf(" ")));
      return Number.isNaN(t) || t >= cutoff;
    });
    if (kept.length === lines.length) return;
    writeFileSync(`${file}.tmp`, kept.length ? `${kept.join("\n")}\n` : "");
    renameSync(`${file}.tmp`, file);
  } catch {
    // No log yet, or a read-only volume: nothing to trim, and the alert must not depend on it.
  }
}

/** Last trim per file, so a busy sender reads its log at most once a day. */
const prunedAt = new Map<string, number>();

/** Telegram HTML → the text a reader sees: tags dropped, the three escapes undone. */
export const plain = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/**
 * `html: true` sends with `parse_mode: "HTML"` (the monitor's manager links, task_175). Markup Telegram
 * refuses is a 400 that would come back every cycle forever — so on a 400 the same text goes once more
 * as plain, links dropped: a message without links beats a message that never arrives.
 */
export function telegramSender(opts: { token?: string; chat?: string; sendLog?: string; html?: boolean; log?: (s: string) => void }): Sender {
  const log = opts.log ?? ((s) => console.log(s));
  // `ref` is what Telegram says it did with a 200: `msg=<message_id> chat=<chat.id>`. A 200 alone proved
  // only that the API accepted the call; with the id, "it went out but nobody saw it" is answered by
  // finding that message in the chat instead of by reading three config files (2026-10-14: two alerts
  // delivered at 10:06 and 10:21, reported as missing).
  const trace = (code: number | string, text: string, ref = "-") => {
    if (!opts.sendLog) return;
    const now = Date.now();
    if (now - (prunedAt.get(opts.sendLog) ?? 0) > 86_400_000) {
      prunedAt.set(opts.sendLog, now);
      pruneSendLog(opts.sendLog, now);
    }
    try {
      appendFileSync(opts.sendLog, `${new Date().toISOString()} ${code} ${ref} ${(opts.html ? plain(text) : text).split("\n")[0].slice(0, 100)}\n`);
    } catch {
      // A full or read-only volume must not stop the alert itself.
    }
  };

  return async (text) => {
    // No credentials ⇒ log-only. Running without a bot (a local run, a host before its secret is in
    // place) is a supported mode, not a crash: the verdicts are in the container log either way.
    if (!opts.token || !opts.chat) {
      log(`[monitor] (no TG_TOKEN/TG_CHAT, not sent)\n${opts.html ? plain(text) : text}`);
      return true;
    }
    let html = !!opts.html;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(`https://api.telegram.org/bot${opts.token}/sendMessage`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(
            html
              ? { chat_id: opts.chat, text, parse_mode: "HTML", disable_web_page_preview: true }
              : { chat_id: opts.chat, text: opts.html ? plain(text) : text, disable_web_page_preview: true },
          ),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          const body = (await res.json().catch(() => ({}))) as { result?: { message_id?: number; chat?: { id?: number } } };
          const ref = `msg=${body.result?.message_id ?? "?"} chat=${body.result?.chat?.id ?? "?"}`;
          trace(res.status, text, ref);
          log(`[monitor] telegram sent ${ref}${html || !opts.html ? "" : " (plain fallback)"}: ${(opts.html ? plain(text) : text).split("\n")[0]}`);
          return true;
        }
        trace(res.status, text);
        if (res.status === 429) {
          const body = (await res.json().catch(() => ({}))) as { parameters?: { retry_after?: number } };
          const wait = Math.min(60, body.parameters?.retry_after ?? 5);
          await new Promise((r) => setTimeout(r, wait * 1000));
          continue;
        }
        log(`[monitor] telegram ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
        if (res.status === 400 && html) {
          html = false;
          continue;
        }
        return false;
      } catch (e) {
        trace("000", text);
        log(`[monitor] telegram unreachable: ${String(e).slice(0, 200)}`);
      }
    }
    return false;
  };
}
