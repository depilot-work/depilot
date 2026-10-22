# task_192 — the connected-wallet button opens a menu instead of disconnecting

## Symptom
Once a wallet is connected, the header shows its short address. One click (or tap) on it
disconnected the wallet at once — unexpected for a control that reads as a label. There was no way
to copy the address or open it on an explorer.

At phone width the header was also wider than the screen: `/app` rendered 409px wide on a 390px
viewport (the chain name wrapped onto two lines and pushed the address button out).

## What was done
- `src/components/AccountMenu.tsx`: the address opens a menu with **View on <explorer>** (the wallet
  chain's explorer — Etherscan / Arbiscan / Basescan / Uniscan; no link on an unsupported chain) and
  **Disconnect**. A copy icon on the button itself copies the full address in one tap and does not
  open the menu. Escape and a click outside close the menu.
- `Header.tsx` uses it; analytics events on connect/disconnect are unchanged.
- Phone width (< `sm`): header padding 16px, version badge hidden, chain selector shows only the
  chain icon (name stays in `aria-label`), address in its short form `0x12…abcd`, no chevron.
  `/app` is now exactly 390px at 390 and 360px at 360.

## Tests
- `AccountMenu.test.tsx`: click opens the menu and does not disconnect; Disconnect is in the menu;
  explorer link on 42161; no link on an unsupported chain; copy writes the full address without
  opening the menu; Escape closes.
- Visual: 25 mobile baselines re-recorded (header one row lower than before); desktop unchanged
  (the address button is masked).
