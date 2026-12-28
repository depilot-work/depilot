# task_323: retention periods on /privacy; trim the Telegram send-logs

heal: no (done by the session, 2026-12-28)

## Symptom
The OpenAI plugin review (Depilot LP insight 1.12.0, submitted 2026-12-27) left one remark open: the privacy
policy at https://depilot.work/privacy does not say how long each kind of data is kept.

## Evidence (prod, 2026-12-28, read only)
- GA4 property 544255996: events kept `TWO_MONTHS`, user data kept `FOURTEEN_MONTHS`, Google Signals disabled.
- `/etc/logrotate.d/unisafe-client-errors`: `logs/*.ndjson` rotated weekly with `rotate 8`, so about 9 weeks.
  The rpc log and server-recorded refusals keep a 7-character IP prefix (`client`).
- traefik access log: daily, `rotate 14`.
- Docker logs: json-file 200k × 10, reset when CI recreates the containers on each deploy.
- `insight-usage.json`: `KEEP_DAYS = 35`. Relayer ops: pruned 180 days after they finish. Executor: ledger
  20,000 entries, journal 300 per manager; mandates and credit are never pruned. Watcher records are never pruned.
- `watch.sendlog` (time, Telegram chat id, short manager address) and `monitor.sendlog`: append-only and never
  trimmed, so they would grow forever.
- No backups of the insight volumes exist.

## Done
- `insight/monitor/telegram.ts`: `pruneSendLog` drops send-log lines older than `SEND_LOG_KEEP_DAYS` (90). A
  sender runs it at most once a day before it appends.
- `/privacy`: a period for every item, the 7-character IP prefix in our diagnostic logs, "no backups", and
  the typo "the relayer" fixed. `PRIVACY_UPDATED` is now 2026-12-28.
