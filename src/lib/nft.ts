// Decode an ERC-721 `tokenURI` data URI into its metadata. The StableLP descriptor returns
// `data:application/json;base64,<...>` whose `image` is itself a `data:image/svg+xml;base64,...`.
export type NftMeta = { name?: string; description?: string; image?: string };

export function decodeTokenUri(uri?: string): NftMeta | null {
  if (!uri || !uri.startsWith("data:application/json")) return null;
  const comma = uri.indexOf(",");
  if (comma < 0) return null;
  const header = uri.slice(0, comma);
  const payload = uri.slice(comma + 1);
  try {
    const json = header.includes(";base64")
      ? typeof atob !== "undefined"
        ? atob(payload)
        : Buffer.from(payload, "base64").toString("utf8")
      : decodeURIComponent(payload);
    const meta = JSON.parse(json);
    return { name: meta.name, description: meta.description, image: meta.image };
  } catch {
    return null;
  }
}
