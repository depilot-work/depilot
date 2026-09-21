import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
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

describe("Cushion — one disk read shared by everyone who arrives during it (task_123)", () => {
  it("answers both of two concurrent cold reads with the file, and restores once", async () => {
    const first = new Cushion<{ pools: number[]; updatedAt: number }>(dir);
    first.set("stable-pools,8453", { pools: [1, 2, 3], updatedAt: 1 });
    await settle();

    const cold = new Cushion<{ pools: number[]; updatedAt: number }>(dir);
    const [a, b] = await Promise.all([cold.get("stable-pools,8453"), cold.get("stable-pools,8453")]);
    expect(a?.pools).toEqual([1, 2, 3]);
    expect(b?.pools).toEqual([1, 2, 3]); // was `undefined`: the second caller saw "already loading"
    const restored = vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes('"evt":"cushion.restored"'));
    expect(restored).toHaveLength(1);
  });

  it("lets a value set during the read win over the file", async () => {
    const first = new Cushion<{ n: number; updatedAt: number }>(dir);
    first.set("k", { n: 1, updatedAt: 1 });
    await settle();

    const cold = new Cushion<{ n: number; updatedAt: number }>(dir);
    const pending = cold.get("k");
    cold.set("k", { n: 2, updatedAt: 2 });
    expect(await pending).toEqual({ n: 2, updatedAt: 2 });
    expect(await cold.get("k")).toEqual({ n: 2, updatedAt: 2 });
  });

  it("writes the disk only when updatedAt moves, not on every cache hit", async () => {
    const c = new Cushion<{ n: number; updatedAt: number }>(dir);
    c.set("k", { n: 1, updatedAt: 10 });
    await settle();
    const mtime1 = (await stat(join(dir, "k.json"))).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    c.set("k", { n: 1, updatedAt: 10 }); // the same snapshot again — a cache hit
    await settle();
    expect((await stat(join(dir, "k.json"))).mtimeMs).toBe(mtime1);
    c.set("k", { n: 2, updatedAt: 11 });
    await settle();
    expect(JSON.parse(await readFile(join(dir, "k.json"), "utf8"))).toEqual({ n: 2, updatedAt: 11 });
  });
});
