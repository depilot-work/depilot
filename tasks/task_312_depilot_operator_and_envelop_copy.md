# task_312 — Depilot: iber.dev as the operator, no "Envelop" in the site's copy

heal: no — made in the interactive session (rebrand, 2026-12-27)

The owner's decisions on 2026-12-27: the product drops the Envelop brand, and **iber.dev** operates Depilot.

- `config/app.ts` gains `OPERATOR_NAME` (`iber.dev`), `OPERATOR_URL` and `CONTACT_EMAIL` (`hello@depilot.work`).
- The footer reads "Depilot — operated by iber.dev". Terms and Privacy name iber.dev as the provider, use `hello@depilot.work` for questions and are dated 2026-12-27. The JSON-LD Organization `sameAs` and the metadata `creator` point at iber.dev.
- In the site copy, the FAQ, the Hero chat corpus, the start wizard and llms*.txt, "Envelop Think Tank", "Envelop Watcher", "Envelop's relayer", "Envelop's cloud executor" and "the Envelop index/history" become Depilot.
- **Unchanged on purpose:**
  - the EIP-712 domains "Envelop Executor" and "Envelop Watch": signed mandates and watch requests depend on them;
  - on-chain contract names (Envelop Stable/Volatile LP Manager);
  - JSON-LD `alternateName`, which still carries the old name for search;
  - the skill's product.md and its generated corpus, which change with the skill in 3b.
