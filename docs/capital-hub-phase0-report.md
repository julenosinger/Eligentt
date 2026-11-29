# Capital Hub - Phase 0 (UI Foundation) report

Scope: Manage Funds user interface only. No signing, transfer, deposit, mint or confirmation logic was added or changed.

## What was built

* Five Quick Actions in one row on desktop: Deposit (selected first), Send, Cross-chain, Charge in USDC, Withdraw. Purple icons, turquoise highlight on the selected one, smooth transition. Only the selected operation is shown below.
* Operation panel with three areas: Operation Form (left), Transaction Details (centre), Execution Steps (right). It stacks on narrow screens; no horizontal overflow.
* Forms for the five operations (asset, network, recipient, amount, MAX where it applies). Wallet balance, Gateway available balance and the supported networks come from data the app already reads. Typed amounts are validated for decimals, balance and address, for display only.
* Transaction Details show "Not available" for fee and time estimates and only real or typed values otherwise. Execution Steps (Review, Sign, Processing, Confirm) stay neutral; no progress is simulated.
* The primary button of each form was disabled with the note "Native execution is not enabled yet" in this phase. Existing flows stayed reachable through "Use existing deposit window" / "Use existing flow (Send Assets)". Charge had no existing flow to open and said so.
* Footer: "Secure execution - Every operation is signed by your wallet - Powered by Circle Gateway".

Files: `shared/capitalHubManage.js` (new), `shared/capitalHubUI.js`, `shared/capitalHubTabs.js`, `index.html` (scoped CSS and script tag), `tests/capital-hub.test.js`.

## Evidence

* Headless browser with a mocked wallet and Gateway cache: the five actions switch inside the Capital Hub, forms render, validation messages are correct, no overflow in Dark or Light at 1440, 820 and 390 px, no console errors. The only request made from Manage Funds interactions was the existing deposit-parameters call opened by the existing deposit window.
* Tests: 6 added (module has no signing, sending, approval, burn, mint or network code; buttons disabled; steps neutral; only existing launchers). The failing set of the full suite was identical before and after (136).

## Superseded

This phase was deliberately inert. Native execution was connected later by other work on `main` (`7f0de2f`); the test that asserted the disabled primary buttons is now one of the catalogued failures.

## Practical note

The dev server serves `public/shared/*`; those copies are refreshed by `node scripts/build.js`. After editing `shared/*.js`, run the build to see the change in the preview.

## Rollback

Remove `shared/capitalHubManage.js` and its script tag.
