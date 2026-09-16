import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Cushion } from "./cushion";

// Fire-and-forget writes: give the event loop a couple of turns before looking at the disk.
const settle = () => new Promise((r) => setTimeout(r, 30));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cushion-"));
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

describe("Cushion", () => {
  it("is memory-only without a directory, exactly as the old Map was", async () => {
    const c = new Cushion<{ n: number }>(undefined);
    expect(await c.get("k")).toBeUndefined();
    c.set("k", { n: 1 });
    expect(await c.get("k")).toEqual({ n: 1 });
  });

  it("survives a new process: a second instance reads what the first wrote", async () => {
    const first = new Cushion<{ pools: string[] }>(dir);
    first.set("stable-pools,8453", { pools: ["0x1"] });
    await settle();
    expect(await readdir(dir)).toEqual(["stable-pools-8453.json"]);

    const second = new Cushion<{ pools: string[] }>(dir); // "after the deploy"
    expect(await second.get("stable-pools,8453")).toEqual({ pools: ["0x1"] });
    // …and says so where the duty can see it.
    expect(vi.mocked(console.warn).mock.calls.map((c) => String(c[0]))).toContainEqual(expect.stringContaining('"evt":"cushion.restored"'));
  });

  it("reads the disk once per key, and never over a value it has in memory", async () => {
    const c = new Cushion<{ n: number }>(dir);
    expect(await c.get("k")).toBeUndefined();
    expect(await c.get("k")).toBeUndefined(); // no second read attempt (the file still does not exist)
    c.set("k", { n: 2 });
    await settle();
    expect(JSON.parse(await readFile(join(dir, "k.json"), "utf8"))).toEqual({ n: 2 });
    expect(await c.get("k")).toEqual({ n: 2 });
  });

  it("does not throw when the directory cannot be written", async () => {
    const c = new Cushion<{ n: number }>("/proc/definitely/not/writable");
    c.set("k", { n: 1 });
    await settle();
    expect(await c.get("k")).toEqual({ n: 1 }); // memory still serves
  });
});
