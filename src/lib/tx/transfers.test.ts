import { describe, it, expect } from "vitest";
import { encodeEventTopics, erc20Abi, getAddress, pad, toHex, type Address, type Hex } from "viem";
import { decodeTransferFlows, flowsToList } from "./transfers";

const MGR = "0x2222222222222222222222222222222222222222" as Address;
const PM = "0x3333333333333333333333333333333333333333" as Address;
const REC = "0x4444444444444444444444444444444444444444" as Address;
const TOKA = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as Address;
const TOKB = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as Address;

const transfer = (token: Address, from: Address, to: Address, value: bigint) => ({
  address: token,
  topics: encodeEventTopics({ abi: erc20Abi, eventName: "Transfer", args: { from, to } }) as Hex[],
  data: pad(toHex(value)) as Hex,
});
const approval = (token: Address, owner: Address, spender: Address, value: bigint) => ({
  address: token,
  topics: encodeEventTopics({ abi: erc20Abi, eventName: "Approval", args: { owner, spender } }) as Hex[],
  data: pad(toHex(value)) as Hex,
});
const garbage = { address: TOKA, topics: ["0xdeadbeef" as Hex], data: "0x" as Hex };

describe("decodeTransferFlows", () => {
  it("sums Transfer value per token for each from+to filter (allocate shape)", () => {
    const f = decodeTransferFlows(
      [transfer(TOKA, MGR, PM, 100n), transfer(TOKA, PM, MGR, 30n), transfer(TOKB, MGR, PM, 50n)],
      { deployed: { from: MGR, to: PM }, returned: { from: PM, to: MGR } },
    );
    expect(f.deployed[getAddress(TOKA)]).toBe(100n);
    expect(f.deployed[getAddress(TOKB)]).toBe(50n);
    expect(f.returned[getAddress(TOKA)]).toBe(30n);
    expect(f.returned[getAddress(TOKB)]).toBeUndefined();
  });

  it("matches on `to` only when `from` is absent (withdraw shape)", () => {
    const f = decodeTransferFlows([transfer(TOKA, PM, REC, 70n), transfer(TOKA, MGR, PM, 5n)], {
      toRecipient: { to: REC },
      toManager: { to: PM },
    });
    expect(f.toRecipient[getAddress(TOKA)]).toBe(70n);
    expect(f.toManager[getAddress(TOKA)]).toBe(5n);
  });

  it("first-match-wins across filters (else-if semantics)", () => {
    // A single log matches both filters (both are `to: PM`); it counts only in the first.
    const f = decodeTransferFlows([transfer(TOKA, MGR, PM, 40n)], {
      first: { to: PM },
      second: { to: PM },
    });
    expect(f.first[getAddress(TOKA)]).toBe(40n);
    expect(f.second[getAddress(TOKA)]).toBeUndefined();
  });

  it("accumulates repeated transfers of the same token", () => {
    const f = decodeTransferFlows([transfer(TOKA, MGR, PM, 10n), transfer(TOKA, MGR, PM, 15n)], {
      deployed: { from: MGR, to: PM },
    });
    expect(f.deployed[getAddress(TOKA)]).toBe(25n);
  });

  it("skips non-Transfer (Approval) and undecodable logs", () => {
    const f = decodeTransferFlows(
      [approval(TOKA, MGR, PM, 999n), garbage, transfer(TOKA, MGR, PM, 12n)],
      { deployed: { from: MGR, to: PM } },
    );
    expect(f.deployed[getAddress(TOKA)]).toBe(12n);
  });

  it("ignores transfers matching no filter", () => {
    const f = decodeTransferFlows([transfer(TOKA, REC, REC, 5n)], { deployed: { from: MGR, to: PM } });
    expect(Object.keys(f.deployed)).toHaveLength(0);
  });
});

describe("flowsToList", () => {
  it("maps positive sums to Flow[] and drops zeros", () => {
    const list = flowsToList({ [getAddress(TOKA)]: 100n, [getAddress(TOKB)]: 0n });
    expect(list).toEqual([{ token: getAddress(TOKA), value: 100n }]);
  });
  it("empty → []", () => {
    expect(flowsToList({})).toEqual([]);
  });
});
