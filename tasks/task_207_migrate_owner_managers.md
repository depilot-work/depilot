# task_207 — move the owner's managers from the task_193 bot to the executor

Stage 1 of the LP agent scheme (2026-10-25). Depends on 203.

## What to do
1. On the dev host (through envelop-devops): install the published package build, write
   `autopilot.json` for the four managers (task_193 table) with `envelop/follow-price` (volatile) and
   `envelop/compound` (stable), mode `propose` first.
2. After a day of propose-mode journal that matches expectations, switch to `live`, stop and remove
   `lp-autopilot.timer` and the bot clone; the bot's code (`mcp/autopilot*.ts`, `autopilot-systemd/`)
   is removed from the repo.
3. qa-workspace: the duty check (`quality/checklists/onchain.md` §6) reads the new journal and state.

Owner decisions that still hold: no move, no re-pooling of the stable manager, no consolidation.

## Status 2026-10-25
- Step 1 done (envelop-devops, 16:07 UTC): `~/.config/envelop-mcp-lp/autopilot-v2.json` (propose,
  rules brain, Telegram from `~/monitor/telegram.env`), `rpc.env` (0600, `*_RPC_URL` only), units
  `envelop-mcp-lp-autopilot.{service,timer}` every 10 min, bundle copy in
  `~/.local/share/envelop-mcp-lp/app`, state in `~/.local/state/envelop-mcp-lp/`. Passes clean: 30/30
  positions in range; holds: idle $15 on 42161 (payback ~4600 d); `oracle_stale` on 4 pools whose
  tokens have no feed (`0xdC03…` on 1, `0x9151…` on 130, `0x0c88…` on 42161 — the owner's `setFeed`).
- qa-workspace §6 rewritten for the executor (77e7b54).
- Publishing `mcp-v1.6.0` (tag → GitLab registry) was refused by the session's classifier: the owner
  pushes the tag (`git tag -a mcp-v1.6.0 bd5bf3f && git push origin mcp-v1.6.0`).

## Next (≥ 2026-10-26 16:00 UTC, after a day of propose)
1. Read the journal: `npx`-free — `node ~/.local/share/envelop-mcp-lp/app/dist/server.mjs autopilot status --config ~/codex-work/ev2/stablelp-ui/mcp/envelop-mcp-lp.json`.
2. `"mode": "live"` in `autopilot-v2.json`; `systemctl --user disable --now lp-autopilot.timer`
   (keep `~/lp-autopilot` and its state a week for rollback).
3. Remove `mcp/autopilot.ts`, `autopilot.decide*.ts`, `autopilot.state.ts`, `autopilot-systemd/` and
   the bot's lines in qa-workspace §6.
