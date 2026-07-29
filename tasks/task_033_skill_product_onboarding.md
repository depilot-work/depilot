# task_033 — the skill as a first contact with unisafe, and where it can run at all

Goal: someone whose first encounter with unisafe is an agent gets a real answer — what a Manager is, what
it costs, what happens in what order, and which half of that only they can do in the browser. And an
agent that finds no tools in the session knows whether that is a missing install or a client that can
never run this server, and says so instead of guessing.

## Why

Two gaps, both from the same assumption. task_032 rewrote the skill for an operator agent that already
has a manager, an authorized address and a connected server:

1. **The product is never explained.** `SKILL.md` opens mid-story: manager, Stable vs Volatile, operator,
   idle balance, salt — all assumed. Worse, roughly half the lifecycle is **impossible** for the agent:
   creating a manager, funding it, withdrawing, `setOperator`, `setPriceOracle`, transferring or retiring
   the NFT are owner-only browser actions. Without that split written down, the agent either fails
   quietly at something it was never allowed to do, or leaves the human waiting for it.

   The wording already exists and is canonical — `src/content/landing.ts` (the FAQ, which also feeds the
   JSON-LD), `src/components/HowItWorks.tsx` (the five lifecycle steps),
   `src/components/CreateManagerModal.tsx` (the Stable/Volatile one-liners),
   `src/components/manager/OracleSection.tsx` (the operator-swap guard). Reuse it; don't invent a second
   vocabulary for the same product.

2. **Nothing says where the server can run.** It is a local stdio process (`server.ts:215`), Node ≥ 20.9,
   with no `os`/`cpu` constraint. So: desktop and CLI clients on Linux/macOS/Windows work; a client that
   can only reach remote MCP servers (phones) will never have these tools; a cloud sandbox starts the
   process where the keystore and RPC env are not. Windows deserves its own line — `mkdirSync(0o700)` /
   `writeFileSync(0o600)` / `chmodSync` (`wallet.ts:218,228,229,310`) are no-ops on NTFS, so the
   empty-password keystore option, whose warning says "the file mode (0600) is the only protection"
   (`wallet.ts:105`), protects nothing there. Documented, not code-changed, by the owner's decision.

## Work

### 1. `mcp/skill/references/product.md` (new)

What a Manager is (a smart-contract wallet that is itself a singleton NFT; holder controls the funds;
clone from the factory; a frozen allow-list of ≤ 8 hookless v4 pools). Stable vs Volatile as a table,
keyed to the on-chain discriminator (`oracleType` 3000/3001) rather than a name. The lifecycle as a
table — step, page, what happens, **who may** — marking every browser-only step. Roles (owner /
operator / treasury) and why an operator is a bounded risk. The oracle guard in product terms. Money: no
deposit or withdrawal fee, 10% of *earned* fees, gas-only creation, and the three APR numbers that are
supposed to disagree. Newcomer traps: chains, frozen pool list, frozen Stable range, no discovery on
testnets, retiring requires an empty manager. Finally the deep links, so the agent can hand over
cleanly.

### 2. `mcp/skill/SKILL.md`

`description` gains the first-contact triggers ("unisafe", "manager NFT", "what is a manager") so the
skill actually loads for a product question. A new opening branch: the short product answer, the
you-are-at-most-an-operator line, and the no-tools case (server not connected, or a client that cannot
run one) — with the explicit rule never to compensate by asking for a private key. `product.md` joins
the reference map. Version → 3.1.0.

### 3. `mcp/skill/references/setup.md` + `mcp/README.md` §5

A "Where this can run at all" section stated as client capabilities rather than a list of apps, so it
does not rot: local process + Node ≥ 20.9 + keystore/RPC on the same machine; the Windows file-mode
caveat; phones; cloud sandboxes.

### 4. `mcp/skill.check.ts`

New third check: every app route quoted in `product.md` must exist under `src/app/**`
(`/manager/<chainId>/<address>/withdraw` → `src/app/manager/[chainId]/[address]/withdraw`). A renamed
page now fails CI instead of sending a human to a 404. The existing SKILL.md link check already covers
the new reference file.

## Verification

```bash
cd mcp && npm run typecheck && npm run check:skill && npm run build
```

`check:skill` reports tools / policy reasons / app routes; break one route in `product.md` on purpose and
it must fail. Against the live server, `get_manager_config` on a real manager should agree with what
`product.md` claims about `oracleType` and `protocolFeeBps`. Finally, read `SKILL.md` alone and answer
"what is unisafe and how do I start?" from it — it has to be enough for the first answer and to point at
`product.md` for the rest.
