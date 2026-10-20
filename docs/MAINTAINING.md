# Maintaining AI Bucket Monitor

A short guide for the maintainer: how reports come in, how to triage them, how to be notified on a
laptop or a phone, and which GitHub settings to switch on. Releases have their own guide:
[RELEASING.md](RELEASING.md).

## Where reports come in

| What | Where it arrives | Visible to |
|---|---|---|
| Bug reports | GitHub Issues, through the **Bug report** form | Everyone |
| Feature requests | GitHub Issues, through the **Feature request** form | Everyone |
| New provider ideas | GitHub Issues, through the **Provider or integration request** form | Everyone |
| General security questions (no vulnerability details) | GitHub Issues, through the **Security question** form | Everyone |
| **Vulnerabilities** | GitHub **private vulnerability reporting** (Security tab) | You and the reporter only |
| Code changes | Pull requests, with the pull request template | Everyone |

The app links to the same places: **Settings → Help & feedback** has Report a bug, Request a feature,
Known issues, Documentation and Report a security vulnerability (the last one opens the security
policy, which explains private reporting). Nothing is sent from the app: each link just opens GitHub.
Blank issues are turned off, so every issue goes through a form with a privacy reminder.

## Triage workflow

New issue → **needs-triage** → reproduce → **confirmed** (or **needs-reproduction**) → **in-progress**
→ fixed in a release → closed.

1. New issues from the forms arrive with **bug**, **enhancement**, **provider-request** or **security**,
   and **needs-triage**. A **security** issue titled "Security contact request" asks for a private channel:
   open **Security → Advisories → New draft security advisory**, add the reporter as a collaborator on the
   draft, reply on the issue that they have been invited, and close the issue. Never discuss details there.
2. Read it. If it contains a password, token, cookie, tailnet name, address or e-mail address, edit the
   issue to remove it (you can edit anyone's issue in your repository) and tell the reporter why.
3. If it is a vulnerability posted publicly by mistake: copy what you need, delete the issue (the
   issue's menu, **Delete issue**), and ask the reporter to use private reporting instead.
4. Try to reproduce. Label **confirmed**, or **needs-reproduction** with a question. Remove
   **needs-triage**.
5. Label **priority-high** if it should be fixed before the next release, **good first issue** if a
   newcomer could take it, **duplicate** (with a link) or **wontfix** (with the reason) where they apply.
6. While working on it, label **in-progress**. Mention the issue in the commit or pull request
   (`Fixes #123` closes it when merged to `main`).
7. Say which release contains the fix in CHANGELOG.md.

### Creating the labels (once)

The labels are defined in `scripts/setup-github-labels.mjs`. With the GitHub CLI signed in:

```bash
node scripts/setup-github-labels.mjs
```

That only shows what it would do. Then:

```bash
node scripts/setup-github-labels.mjs --apply
```

It creates or updates the labels and never deletes any.

## Getting notified

Notification settings are personal: nothing in this repository changes them. Set them up once.

**1. Watch the repository.** On the repository page, choose **Watch → Custom**, and tick **Issues**,
**Pull requests**, **Releases** and **Security alerts**. (Owners of a repository are notified of private
vulnerability reports and Dependabot alerts anyway, but this makes sure.)

**2. Choose where notifications go.** On GitHub, open your profile picture → **Settings** →
**Notifications**:

- **Watching**: tick **On GitHub** and **Email**.
- **Participating, @mentions and custom**: tick **On GitHub** and **Email**.
- **Dependabot alerts**: choose how often to get a summary.
- **Default notifications email**: pick the address that should receive them. A filter in your mail
  app can sort them into a folder.

**3. On the phone (Galaxy S24 Ultra or any Android phone).**

1. Install **GitHub** from the Google Play Store (published by GitHub) and sign in with the account that
   owns the repository.
2. In the app: your profile → **Settings** (gear) → **Notifications**, turn on push notifications, and
   allow notifications when Android asks. In Android's own settings → **Apps** → **GitHub** →
   **Notifications**, make sure they are allowed.
3. The **Inbox** tab lists new issues, comments, pull requests and security reports. You can label,
   comment on, close and reopen issues from the app.

**4. On the laptop.** Notifications appear at <https://github.com/notifications> (the bell icon on any
GitHub page), and by e-mail if you ticked **Email** above.

## GitHub settings to switch on

Some security features depend on the repository being public, or on a paid plan. Check this list
again on the day the repository becomes public.

| Setting | Where | Available |
|---|---|---|
| Issues | Settings → General → Features → **Issues** | On already |
| Private vulnerability reporting | Settings → **Code security** → **Private vulnerability reporting** → Enable | Public repositories |
| Dependabot alerts | Settings → **Code security** → **Dependabot alerts** → Enable | Private and public |
| Dependabot security updates | Settings → **Code security** → **Dependabot security updates** → Enable | Private and public |
| Dependency graph | Settings → **Code security** → **Dependency graph** | On by default for public repositories |
| Secret scanning and push protection | Settings → **Code security** → **Secret scanning** | Public repositories (free); private ones need GitHub's paid security product |
| Code scanning (CodeQL, `.github/workflows/codeql.yml`) | Runs from the workflow; results under **Security → Code scanning** | Public repositories (free); private ones need the paid product. While the repository is private the workflow skips the analysis by itself (a notice says so) and starts analysing once it is public |
| Dependency review (`.github/workflows/dependency-review.yml`) | Runs on pull requests | Public repositories (free); skipped by itself while the repository is private |
| Branch protection for `main` | Settings → **Branches** → **Add rule** | See [RELEASING.md](RELEASING.md), section 2 |
| Actions permissions | Settings → **Actions** → **General**: "Read repository contents" as the default token permission, and "Require approval for all outside collaborators" for fork pull requests | Private and public |

Until private vulnerability reporting is switched on, the "Report a security vulnerability" links point
at the security policy, which explains the fallback. Switch it on as soon as the repository is public.

## Repository presentation

Suggested settings for the repository's main page (Settings → General, and the gear next to **About**):

- **Description:** "Private, local dashboard for your Claude, ChatGPT/Codex and Gemini subscription
  limits. Runs on your own Windows PC. By AJACE Holdings LLC."
- **Website:** leave empty, or the README link.
- **Topics:** `ai`, `usage-tracking`, `claude`, `openai`, `codex`, `gemini`, `dashboard`, `windows`,
  `tailscale`, `privacy`, `local-first`.
- Tick **Releases** and untick **Packages** and **Deployments** in the About box, so the page shows
  what exists.
- Keep the README's first screen as it is: what it does, a screenshot, and where to download it.

## Private notes

Notes that are only for the maintainer (security findings before they are fixed, release-readiness
reviews, history reviews, legal questions) go in the `private/` folder at the top of the repository.
`.gitignore` excludes it, so nothing in it is ever committed or pushed, and the installer build never
copies it. Check with `git check-ignore -v private/<file>` if in doubt. Undisclosed vulnerabilities
belong there or in a draft security advisory, never in an issue, a pull request, a commit message or
the public docs.

The folder stays out of git, but not out of backups: if the PC's Documents folder is synced to a cloud service, the folder
is synced with it, so keep secrets (passwords, tokens) out of these notes too.
