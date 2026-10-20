# task_180 — hosted MCP: cursor.com cannot add `/mcp` ("HTTP 502")

## Symptom
Users cannot add `https://unisafe.envelop.is/mcp` in Cursor. The cursor.com dialog "Add New MCP server"
(type URL, no OAuth) fails with `Failed to save MCP config: {"error":{"message":"HTTP 502","details":[]}}`.
A browser opening the URL gets `{"error":{"code":-32000,"message":"Not Acceptable: Client must accept text/event-stream"}}`.

## Evidence (2026-10-20)
- Our side answers correctly. A full MCP SDK 1.32.1 client goes through initialize → tools → resources → call.
- Cloudflare (`httpRequestsAdaptive`): Cursor's validator came from AWS (ASN 14618: 184.73.225.134, 3.209.66.12, 52.44.113.131) at 10:06–10:24 UTC. Every one of its requests got 200/202 in 0.1–0.35 s, and nothing was blocked.
- At 10:22:16 it opened `GET /mcp` with `Accept: text/event-stream`, and the next POST came only 14 s later.
- `curl -N` on that GET: 200, then `: keepalive` every ~15 s. The server never closes the stream (checked for 200 s).
- The `502` is Cursor's own status for a check that never finished. No 502 for those IPs exists at the edge.

## Cause
The server is stateless (`sessionIdGenerator: undefined`), so it has nothing to send on a standalone stream. Even so, the SDK transport answered GET with an endless keep-alive SSE stream. The spec lets such a server answer 405, and the SDK's own stateless example does that.

## Fix
- `insight/server.ts`:
  - GET and DELETE on `/mcp` → `405` with `Allow: POST` and a JSON-RPC error;
  - a browser GET (`Accept: text/html`) → `302 /agents`;
  - `enableJsonResponse: true`: POST replies are plain JSON, not a one-event SSE stream;
  - one log line per `initialize` (client, version, protocol, cf-connecting-ip, UA), so the next "cannot connect" can be diagnosed from the log.
- `/agents`, `llms*.txt`:
  - Cursor `mcp.json` snippet;
  - an "add to Cursor" deeplink;
  - a note for the cursor.com dialog.
- Infra, done separately on 10-20: Cloudflare Configuration Rule `17c97da1…` turns off Browser Integrity Check for `/mcp`, `/v2` and `/.well-known/` (non-browser agents such as `Python-urllib` used to get 403).

## Verify after deploy
- `curl -i -H 'Accept: text/event-stream' https://unisafe.envelop.is/mcp` → `405` immediately.
- `curl -i https://unisafe.envelop.is/mcp -H 'Accept: text/html'` → `302 /agents`.
- POST initialize returns `content-type: application/json`.
- Retry "Add New MCP server" on cursor.com.
- `docker logs lp_insight_prod | grep 'mcp initialize'`.
