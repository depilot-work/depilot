# task_330: a manager page opened without a wallet shows a testnet in the header

heal: ok

## Symptom
A link to a manager, the kind we now publish in posts
(https://app.depilot.work/manager/42161/0x5bade790684b189febcdb4f097139cc3a1d78918), opened in a fresh browser with no wallet:
the header network picker reads **«Unichain Sepolia»**, a testnet, while the page shows an Arbitrum manager. A reader who
came from LinkedIn or X sees a network that has nothing to do with the manager, and a testnet at that.

## Evidence
- 2026-12-30, headless Chromium, clean profile, prod `master` `0f475ef`-era build: header text
  `Depilot | v0.6.0 | … | Unichain Sepolia | ▾ | Connect`; the page body is the Arbitrum manager.
- The owner's Chrome saw the same on the same day while publishing the case post.

## Cause
- The header shows wagmi's current chain. With no wallet it is the config's default, `DEFAULT_CHAIN_ID`
  (`config/chains.ts:51`, fallback `"1301"`). The prod build gets `NEXT_PUBLIC_DEFAULT_CHAIN_ID` from CI (default 130), and
  prod shows 1301, so the CI variable is probably set to 1301 — not visible from the repo.
- The manager page knows its chain from the URL (`/manager/[chainId]/…`); reads already go to that chain explicitly, but
  nothing moves the header to it. `ChainMismatchNotice` covers only a connected wallet.

## What to do
1. On `/manager/[chainId]/[address]`, when no wallet is connected, make the header picker show the manager's chain (move
   wagmi's current chain to the URL chain on mount, or let the picker take a page-provided chain). With a connected wallet
   keep today's behaviour: the wallet's chain plus `ChainMismatchNotice`.
2. Unit test: a disconnected render of the manager layout for chain 42161 shows Arbitrum in the picker.
3. Not part of this patch (needs CI access): the prod landing chain should not be a testnet — the duty run checks the
   `NEXT_PUBLIC_DEFAULT_CHAIN_ID` CI variable via `envelop-devops`.

## How to check
Fresh browser, no wallet → the link above → the header reads «Arbitrum».
