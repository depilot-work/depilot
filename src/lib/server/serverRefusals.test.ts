import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// task_110: a refused Server Action never reached the sink, because Next refuses it before any hook
// of ours runs. The proxy now records it here; these tests hold the record to the two things the
// stdout line never had — a client prefix and a rate cap that keeps count.

const settle = () => new Promise((r) => setTimeout(r, 30));
let dir: string;

beforeEach(async () => {
  vi.resetModules();
  dir = await mkdtemp(join(tmpdir(), "refusals-"));
  process.env.CLIENT_ERROR_LOG = join(dir, "client-errors.ndjson");
});
afterEach(async () => {
  delete process.env.CLIENT_ERROR_LOG;
  await rm(dir, { recursive: true, force: true });
});

const headers = (ip: string) => new Headers({ "x-forwarded-for": `${ip}, 10.0.0.1` });

describe("recordServerRefusal", () => {
  it("writes one record per burst, with the client's prefix and the count it suppressed", async () => {
    const { recordServerRefusal } = await import("@/lib/server/serverRefusals");
    const input = { kind: "ServerActionRefused", message: 'no server actions exist; next-action "x"', route: "/", headers: headers("203.0.113.9") };
    recordServerRefusal(input, 1_000);
    for (let i = 1; i <= 44; i++) recordServerRefusal(input, 1_000 + i);
    recordServerRefusal({ ...input, message: 'no server actions exist; next-action "yy"' }, 1_500);
    const read = async () => (await readFile(process.env.CLIENT_ERROR_LOG!, "utf8").catch(() => "")).trim().split("\n");
    await vi.waitFor(async () => expect(await read()).toHaveLength(2), { timeout: 2000, interval: 10 });

    const lines = (await read()).map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ kind: "server", type: "ServerActionRefused", route: "/", client: "203.0.1", t: 1_000 });
    expect(lines[0].dropped).toBeUndefined();
    expect(lines[1]).toMatchObject({ client: "203.0.1", dropped: 44, t: 1_500 });
    // A prefix, not an address: the journal must not be a list of who probed us.
    expect(lines[0].client).not.toContain("203.0.113.9");
  });

  it("writes nothing when the sink is not configured", async () => {
    delete process.env.CLIENT_ERROR_LOG;
    const { recordServerRefusal } = await import("@/lib/server/serverRefusals");
    expect(() => recordServerRefusal({ kind: "x", message: "y", route: "/", headers: headers("1.2.3.4") })).not.toThrow();
  });
});

describe("appendLine", () => {
  it("says so, once, when the sink cannot be written", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { appendLine } = await import("@/lib/server/ndjson");
    appendLine("/proc/definitely/not/writable/x.ndjson", "{}");
    appendLine("/proc/definitely/not/writable/x.ndjson", "{}");
    await settle();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.parse(warn.mock.calls[0][0] as string)).toMatchObject({ evt: "sink.append.failed" });
    warn.mockRestore();
  });

  it("keeps the order of lines written in a row (task_209)", async () => {
    const { appendLine } = await import("@/lib/server/ndjson");
    const file = join(dir, "order.ndjson");
    for (let i = 0; i < 200; i++) appendLine(file, String(i));
    const read = async () => (await readFile(file, "utf8").catch(() => "")).trim().split("\n");
    await vi.waitFor(async () => expect(await read()).toHaveLength(200), { timeout: 5_000 });
    expect((await read()).map(Number)).toEqual(Array.from({ length: 200 }, (_, i) => i));
  });
});
