import { describe, expect, it } from "vitest";
import type { Address, Hex } from "viem";
import {
  MOVE_BRIDGE_SELECTOR,
  MOVE_SELECTOR,
  codeHasSelector,
  implFromProxyCode,
  moveSupportFromCode,
  readMoveSupport,
} from "./moveSupport";

const IMPL = "0xFdcBA6be322a293A36eB40f8e01fb572762903E3" as Address;
// The EIP-1167 runtime code a factory clone carries.
const proxyCode = (impl: Address) =>
  `0x363d3d373d3d3d363d73${impl.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3` as Hex;
// A dispatcher fragment: DUP1 PUSH4 <selector> EQ.
const dispatch = (...sels: Hex[]) => `0x6080${sels.map((s) => `8063${s.slice(2)}14`).join("")}00` as Hex;

describe("moveSupport", () => {
  // The selectors the contracts repo pins (uniswap-smart-wallet task_058).
  it("derives the two moveLiquidity selectors from the ABI", () => {
    expect(MOVE_SELECTOR).toBe("0xf959740c");
    expect(MOVE_BRIDGE_SELECTOR).toBe("0x6b154b41");
  });

  it("follows an EIP-1167 proxy to its implementation", () => {
    expect(implFromProxyCode(proxyCode(IMPL))).toBe(IMPL);
    expect(implFromProxyCode("0x6080")).toBeNull();
  });

  it("tells the three generations apart", () => {
    expect(moveSupportFromCode(dispatch(MOVE_SELECTOR, MOVE_BRIDGE_SELECTOR))).toEqual({ move: true, bridge: true });
    expect(moveSupportFromCode(dispatch(MOVE_SELECTOR))).toEqual({ move: true, bridge: false });
    expect(moveSupportFromCode(dispatch("0x7c6f3158"))).toEqual({ move: false, bridge: false });
    expect(moveSupportFromCode(undefined)).toEqual({ move: false, bridge: false });
    expect(moveSupportFromCode("0x")).toEqual({ move: false, bridge: false });
  });

  it("needs the PUSH4 opcode, not just the four bytes somewhere", () => {
    expect(codeHasSelector(`0x00${MOVE_SELECTOR.slice(2)}00`, MOVE_SELECTOR)).toBe(false);
  });

  it("reads the implementation's code, not the proxy's", async () => {
    const codes: Record<string, Hex> = {
      ["0x9999999999999999999999999999999999999999"]: proxyCode(IMPL),
      [IMPL.toLowerCase()]: dispatch(MOVE_SELECTOR),
    };
    const client = { getCode: async ({ address }: { address: Address }) => codes[address.toLowerCase()] };
    expect(await readMoveSupport(client, "0x9999999999999999999999999999999999999999")).toEqual({ move: true, bridge: false });
    expect(await readMoveSupport(client, "0x8888888888888888888888888888888888888888")).toEqual({ move: false, bridge: false });
  });
});
