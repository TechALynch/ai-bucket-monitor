## What and why

<!-- One or two sentences: what changes, and what problem it solves. Link the issue if there is one. -->

## How it was checked

<!-- Commands you ran and what you saw. Delete the lines that do not apply. -->

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run build`
- [ ] `npm run test:e2e` (needed for any change to the dashboard, sign-in or access)

## Checklist

- [ ] **No secrets.** No passwords, tokens, API keys, session cookies, setup codes, `.env` files, databases, certificates (`.pfx`, `.cer`) or `test-results/` in this change, and none in the commit messages.
- [ ] **No personal data.** No real names, e-mail addresses, tailnet names, IP addresses or home-folder paths in code, tests, fixtures, screenshots or docs. Use placeholders such as `laptop.tail1234.ts.net` and `C:/Users/Me/...`.
- [ ] **Tests.** New behaviour has a test, and a bug fix has a test that fails without the fix.
- [ ] **Docs.** README.md and SECURITY.md are updated if behaviour, setup, the programs the app runs, or the threat model changed.
- [ ] **Dependencies.** No new runtime dependency, or the reason is explained below. `package-lock.json` changed only because `package.json` did.
- [ ] **Provider rules.** Provider data still comes only from the provider's own official tool or documented interface (no private endpoints, credential files or browser cookies), and unknown values are never shown as zero.
- [ ] **Licenses.** Anything copied in (code, icons, fonts, text) is under a license compatible with this project, and its notice is kept.

## Notes for the reviewer

<!-- Anything risky, anything you were unsure about, anything left for later. -->
