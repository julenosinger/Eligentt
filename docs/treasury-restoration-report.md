# Treasury - Restoration report

Base: `a9eaa36` (main). Change set: nav item, route and icon only.

## Root cause

Commit `3c5f623` ("feat(network): Arc Mainnet only - remove Testnets from the app", 2026-09-16) hid the Treasury on purpose:

* it removed the `nav-treasury` item from the sidebar, and
* it made `showPage('treasury')` redirect to Send (`if (id === 'treasury') { showPage('send'); return; }`).

The page (`#page-treasury`), the vault engine, the scripts (`treasurySync`, `treasuryIndexer`, `treasuryGuard`), the fee endpoint and the permission logic were never removed.

## What was restored (index.html only)

* The original sidebar item, under PROTOCOL, with the original handler.
* The original route branch: opening the page refreshes the vault view after 50 ms.
* The Treasury icon: `ti-vault` has no glyph in the pinned icon font, so the nav item and the page header now use `ti-building-bank`. Other uses of `ti-vault` were left as they were.
* The Autonoma "Open Treasury" actions work again (they use the same route).

## Evidence

* Browser (headless, no wallet): the page opens in Dark and Light, with the sidebar expanded or collapsed and at 820 px and 390 px, without horizontal overflow or console errors. Navigating Treasury, Send and Bridge repeatedly does not add timers or listeners; the three vault intervals belong to the app init and already existed.
* No simulated values: balances show a dash without a wallet.
* Tests: the two tests that asserted "hidden" (`production-mainnet-hardening`) were rewritten to assert the restored behaviour; `tests/treasury-restoration.test.js` was added (9 tests: single nav item and page, nav under PROTOCOL, no redirect, vault engine present, the 5 s refresh runs only while the page is active, no testnet ids in the page, vault address equal to config, modules and fee endpoint present). The failing set of the full suite was identical before and after (136).
* Build passes.

## Not changed

Contracts, vault address, fees, permissions, APIs, Turbo/CCTP logic, Mint Console, Fee Revenue.

## Limitations

* Not validated with a real wallet: on-chain balances, deposits and withdrawals, and the Fast Bridge (Turbo), which the Mainnet-only release disabled in the Bridge.
* In Light mode the Treasury cards have no border or background and some sub-tab icons are blank. Pre-existing; not changed.

## Rollback

Remove the nav item and restore the redirect line in `showPage()`.
