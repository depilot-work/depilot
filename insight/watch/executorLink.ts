/**
 * lp-monitor's link to the cloud executor's notes (task_273). The executor lives in lp-relayer and holds no
 * Telegram token; the Watcher bot lives here and holds it. So the relayer queues notes for the chats owners
 * linked, and this side, over the internal network, links chats (`/start x_<token>`, `/stop`) and delivers the
 * queue: GET /executor/outbox → send → POST /executor/outbox/ack. A note not delivered stays queued.
 */

export type ExecutorLink = {
  bind(token: string, chat: number): Promise<{ manager: string; chainId: number; strategy: string } | null>;
  unbind(chat: number): Promise<number>;
  outbox(): Promise<{ id: string; chat: number; text: string }[]>;
  ack(ids: string[]): Promise<void>;
};

export function executorLink(baseUrl: string, fetchFn: typeof fetch = fetch): ExecutorLink {
  const base = baseUrl.replace(/\/$/, "");
  const post = async (path: string, body: unknown) =>
    fetchFn(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  return {
    async bind(token, chat) {
      const r = await post("/executor/telegram/bind", { token, chat });
      return r.ok ? ((await r.json()) as { manager: string; chainId: number; strategy: string }) : null;
    },
    async unbind(chat) {
      const r = await post("/executor/telegram/unbind", { chat });
      return r.ok ? Number(((await r.json()) as { unbound?: number }).unbound ?? 0) : 0;
    },
    async outbox() {
      const r = await fetchFn(`${base}/executor/outbox`, { signal: AbortSignal.timeout(10_000) });
      if (!r.ok) return [];
      const j = (await r.json()) as { items?: { id: string; chat: number; text: string }[] };
      return Array.isArray(j.items) ? j.items.filter((x) => typeof x.id === "string" && Number.isSafeInteger(x.chat) && typeof x.text === "string") : [];
    },
    async ack(ids) {
      if (ids.length) await post("/executor/outbox/ack", { ids });
    },
  };
}

/** Deliver the executor's queued notes; returns how many went out. Errors leave the rest queued. */
export async function deliverExecutorNotes(link: ExecutorLink, send: (chat: number, html: string) => Promise<boolean>): Promise<number> {
  const items = await link.outbox().catch(() => []);
  const done: string[] = [];
  for (const it of items) if (await send(it.chat, `🤖 Cloud executor · ${it.text}`).catch(() => false)) done.push(it.id);
  await link.ack(done).catch(() => undefined);
  return done.length;
}
