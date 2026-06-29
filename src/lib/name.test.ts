import { describe, it, expect } from "vitest";
import { stringToHex } from "viem";
import { encodeManagerName, nameByteLength, MAX_NAME_BYTES } from "./name";

const ZERO32 = `0x${"00".repeat(32)}`;

describe("encodeManagerName", () => {
  it("blank / whitespace ⇒ bytes32(0) (contract default)", () => {
    expect(encodeManagerName("")).toBe(ZERO32);
    expect(encodeManagerName("   ")).toBe(ZERO32);
  });

  it("trims then right-pads to 32 bytes", () => {
    expect(encodeManagerName("  My Vault  ")).toBe(stringToHex("My Vault", { size: 32 }));
  });

  it("ascii encodes to right-zero-padded hex", () => {
    expect(encodeManagerName("abc")).toBe(
      "0x6162630000000000000000000000000000000000000000000000000000000000",
    );
  });

  it("always returns a 32-byte (66-char) hex", () => {
    expect(encodeManagerName("Envelop StableLP")).toMatch(/^0x[0-9a-f]{64}$/);
  });
});

describe("nameByteLength", () => {
  it("counts UTF-8 bytes of the trimmed string", () => {
    expect(nameByteLength("abc")).toBe(3);
    expect(nameByteLength("  abc  ")).toBe(3);
    expect(nameByteLength("é")).toBe(2); // multibyte
    expect(nameByteLength("")).toBe(0);
  });

  it("flags names longer than MAX_NAME_BYTES", () => {
    const ok = "x".repeat(MAX_NAME_BYTES);
    const tooLong = "x".repeat(MAX_NAME_BYTES + 1);
    expect(nameByteLength(ok)).toBe(MAX_NAME_BYTES);
    expect(nameByteLength(tooLong)).toBeGreaterThan(MAX_NAME_BYTES);
  });
});
