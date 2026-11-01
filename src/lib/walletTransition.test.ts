import { describe, expect, it } from "vitest";
import { connectTransition, type WalletStatus } from "./walletTransition";

// task_220: wallet_connect fired on every full page load (auto-reconnect), not on a user connect.
function run(statuses: WalletStatus[]) {
  const events: string[] = [];
  let prev = statuses[0]; // first render is never a transition
  for (const next of statuses.slice(1)) {
    const e = connectTransition(prev, next);
    if (e) events.push(e);
    prev = next;
  }
  return events;
}

describe("connectTransition", () => {
  it("emits wallet_connect on a user connect: disconnected → connecting → connected", () => {
    expect(run(["disconnected", "connecting", "connected"])).toEqual(["wallet_connect"]);
  });

  it("stays silent on an auto-reconnect: disconnected → reconnecting → connected", () => {
    expect(run(["disconnected", "reconnecting", "connected"])).toEqual([]);
  });

  it("stays silent when the first render is already connected / reconnecting", () => {
    expect(run(["connected"])).toEqual([]);
    expect(run(["reconnecting", "connected"])).toEqual([]);
  });

  it("emits wallet_disconnect on connected → disconnected", () => {
    expect(run(["connected", "disconnected"])).toEqual(["wallet_disconnect"]);
  });

  it("stays silent on a failed auto-reconnect: reconnecting → disconnected", () => {
    expect(run(["disconnected", "reconnecting", "disconnected"])).toEqual([]);
  });

  it("stays silent while connected (chain / connector changes keep the status)", () => {
    expect(run(["connected", "connected", "connected"])).toEqual([]);
    expect(connectTransition("connected", "connected")).toBeNull();
  });

  it("stays silent on a cancelled connect: connecting → disconnected", () => {
    expect(run(["disconnected", "connecting", "disconnected"])).toEqual([]);
  });

  it("counts a reload then a manual disconnect → connect exactly once", () => {
    expect(run(["disconnected", "reconnecting", "connected", "disconnected", "connecting", "connected"])).toEqual([
      "wallet_disconnect",
      "wallet_connect",
    ]);
  });
});
