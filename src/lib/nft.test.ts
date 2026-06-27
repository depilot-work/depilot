import { describe, it, expect } from "vitest";
import { decodeTokenUri } from "./nft";

const meta = { name: "Envelop UniSmartWallet #1", description: "stable LP", image: "data:image/svg+xml;base64,PHN2Zy8+" };
const json = JSON.stringify(meta);

describe("decodeTokenUri", () => {
  it("decodes a base64 data:application/json URI (golden shape)", () => {
    const uri = `data:application/json;base64,${btoa(json)}`;
    const out = decodeTokenUri(uri);
    expect(out).toEqual({ name: meta.name, description: meta.description, image: meta.image });
    expect(out?.image).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it("decodes a url-encoded (non-base64) JSON payload", () => {
    const uri = `data:application/json,${encodeURIComponent(json)}`;
    expect(decodeTokenUri(uri)?.name).toBe(meta.name);
  });

  it("returns null for malformed base64 JSON", () => {
    expect(decodeTokenUri(`data:application/json;base64,${btoa("not json {")}`)).toBeNull();
  });

  it.each([
    ["undefined", undefined],
    ["non-data URI", "https://example.com/x.json"],
    ["wrong mime", "data:text/plain;base64,QQ=="],
    ["no comma", "data:application/json;base64"],
    ["empty", ""],
  ])("returns null for %s", (_label, uri) => {
    expect(decodeTokenUri(uri as string | undefined)).toBeNull();
  });
});
