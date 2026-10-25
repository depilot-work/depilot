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
