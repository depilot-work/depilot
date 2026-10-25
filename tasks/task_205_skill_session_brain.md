# task_205 — skill playbook: the session as the brain; `/setup-autopilot`

Stage 2 of the LP agent scheme (2026-10-25). Depends on 203 and 204.

## What to do
- Skill reference `references/autopilot.md`: the layers (L1 MCP only … L4 notifications), strategies
  and how to choose/override one, the journal, and the playbook for an open Claude Code session: arm
  Monitor on `journal.jsonl` (re-arm every 30 min, not restored by `--resume`), on a `judge` event call
  `get_brief` + `list_candidates`, pick one `candidateId` or hold, `execute_candidate`.
- `/setup-autopilot` command in the plugin: a wizard that writes `autopilot.json`, picks a strategy per
  manager, the password storage, Telegram, and runs `autopilot install`.
- Skill version bump; `check:skill` passes.
