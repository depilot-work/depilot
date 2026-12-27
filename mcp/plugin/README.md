# Depilot — Uniswap v4 liquidity for your agent

[Depilot](https://depilot.work) (formerly unisafe) managers are non-custodial smart-contract wallets, each a single NFT,
that provide liquidity to Uniswap v4 pools and earn trading fees. **Stable** keeps one fixed range per
stablecoin pool; **Volatile** lets you choose ranges and recenter. This plugin lets an agent explain them,
read them and operate them.

## What is inside

| Part | What it does | Where it works |
|---|---|---|
| Skill `depilot` | The product, the roles, fees, deep links; how to operate safely; every tool and error | everywhere |
| Hosted server `depilot` (`https://depilot.work/mcp`, no key) | Which managers a wallet owns, position history and realised fees, operators, which pool pays best, Think Tank strategies, the Watcher, unsigned owner transactions, a manager created for USDC — and the **cloud executor**, which runs a manager on a strategy as its operator for prepaid USDC | everywhere, including claude.ai chat |
| Local server `depilot-operator` (`npx @depilot/operator`, Node 20+) | Signs as **your** operator: allocate, recenter, move liquidity, claim fees, reinvest; the autopilot | Claude Code, Cowork on desktop |
| Skill `setup-autopilot` | Walks you through running the local autopilot on your managers | where the local server runs |

## Safety

An operator — the local server, or the cloud executor — can only rebalance liquidity inside a manager. It can
**never withdraw**, change the price oracle or add another operator: the manager contract enforces that, and
its swaps and adds are checked against a Chainlink price. The owner revokes an operator with one transaction.
Never paste a private key into a chat: the local server keeps its key in an encrypted keystore on your machine,
and every owner action is a wallet signature.

## Install

```
/plugin marketplace add https://depilot.work/.claude-plugin/marketplace.json
/plugin install depilot@depilot
```

In claude.ai: Customize → Plugins → Add, with the same marketplace URL; then connect the
`depilot` connector it lists.

Before 1.13 the servers were named `envelop-mcp-lp` and `envelop-lp-insight`, and the skill `envelop-mcp-lp`.
Permission rules written for the old tool names need writing again for the new ones.

[Privacy](https://depilot.work/privacy) · [For agents](https://depilot.work/agents) · License: MIT
