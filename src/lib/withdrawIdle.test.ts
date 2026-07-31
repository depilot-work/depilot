import { describe, it, expect } from "vitest";
import { encodeFunctionData, erc20Abi, type Address } from "viem";
import { encodeIdleWithdrawBatch } from "./withdrawIdle";

const NATIVE = "0x0000000000000000000000000000000000000000" as Address;
const USDT = "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9" as Address;
const USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831" as Address;
const RECIPIENT = "0x5992Fe461F81C8E0aFFA95b831E50e9b3854BA0E" as Address;

const transferData = (to: Address, amount: bigint) =>
  encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, amount] });

describe("encodeIdleWithdrawBatch", () => {
  it("sends an ERC-20 as a transfer on the token, with no value", () => {
    const b = encodeIdleWithdrawBatch([{ stable: USDT, amount: 50_750_000n }], RECIPIENT);
    expect(b).toEqual({
      targets: [USDT],
      values: [0n],
      datas: [transferData(RECIPIENT, 50_750_000n)],
    });
  });

  it("sends native as a value transfer to the recipient with empty calldata", () => {
    // Empty `datas[i]` is what makes executeEncodedTxBatch take the Address.sendValue branch;
    // targeting address(0) with transfer calldata (the pre-task-044 shape) reverts.
    const b = encodeIdleWithdrawBatch([{ stable: NATIVE, amount: 8_412_684_918_770_929n }], RECIPIENT);
    expect(b).toEqual({
      targets: [RECIPIENT],
      values: [8_412_684_918_770_929n],
      datas: ["0x"],
    });
  });

  it("keeps order and does not mix the two shapes in a sweep", () => {
    const b = encodeIdleWithdrawBatch(
      [
        { stable: USDC, amount: 1_000_000n },
        { stable: NATIVE, amount: 42n },
        { stable: USDT, amount: 2n },
      ],
      RECIPIENT,
    );
    expect(b.targets).toEqual([USDC, RECIPIENT, USDT]);
    expect(b.values).toEqual([0n, 42n, 0n]);
    expect(b.datas).toEqual([transferData(RECIPIENT, 1_000_000n), "0x", transferData(RECIPIENT, 2n)]);
  });

  it("drops zero-amount legs rather than encoding a no-op", () => {
    const b = encodeIdleWithdrawBatch(
      [
        { stable: NATIVE, amount: 0n },
        { stable: USDT, amount: 7n },
      ],
      RECIPIENT,
    );
    expect(b.targets).toEqual([USDT]);
    expect(encodeIdleWithdrawBatch([{ stable: USDT, amount: 0n }], RECIPIENT).targets).toEqual([]);
  });
});
