// Decode an ERC-721 `tokenURI` data URI into its metadata. The StableLP descriptor returns
// `data:application/json;base64,<...>` whose `image` is itself a `data:image/svg+xml;base64,...`.
export type NftMeta = { name?: string; description?: string; image?: string };

// `atob` returns one char per BYTE (Latin-1), so a UTF-8 name — Cyrillic, CJK, emoji — came out as
// mojibake in the browser ("тестовый" → "ÑÐµÑÑÐ¾Ð²ÑÐ¹") while the server path, on Buffer, was fine.
// Decode the bytes as UTF-8 on both.
function base64Utf8(payload: string): string {
  if (typeof atob === "undefined") return Buffer.from(payload, "base64").toString("utf8");
  const bin = atob(payload);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

export function decodeTokenUri(uri?: string): NftMeta | null {
  if (!uri || !uri.startsWith("data:application/json")) return null;
  const comma = uri.indexOf(",");
  if (comma < 0) return null;
  const header = uri.slice(0, comma);
  const payload = uri.slice(comma + 1);
  try {
    const json = header.includes(";base64") ? base64Utf8(payload) : decodeURIComponent(payload);
    const meta = JSON.parse(json);
    return { name: meta.name, description: meta.description, image: meta.image };
  } catch {
    return null;
  }
}
