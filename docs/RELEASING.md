# Releasing AI Bucket Monitor

This is the procedure for turning a commit on `main` into a published Windows installer. It is written for the release owner at AJACE Holdings LLC.

Two rules run through all of it:

1. **Nothing publishes by itself.** Pushing a tag builds the installer and creates a *draft* release. A person reads the draft and presses Publish.
2. **Nothing becomes public without the owner's approval.** That includes making the repository public, which is a separate step from releasing (see [section 11](#11-before-the-repository-becomes-public)).

## 1. How the pieces fit

| Step | Where it runs | Who or what |
|---|---|---|
| Version bump, changelog, docs | Your PC, in a pull request | You |
| CI (`ci.yml`): typecheck, unit tests, build, browser tests, packaging smoke test | GitHub, on every push to `main` and every pull request into `main` | Automatic |
| CodeQL and dependency review | GitHub, on pull requests (and CodeQL weekly) | Automatic |
| Clean-machine install test (`clean-install-test.yml`): install, first run, update and uninstall on clean Windows machines | GitHub, on pull requests that touch the installer, the tray program, the scripts or the Claude Code parts, and by hand for a release run's installer | Automatic; you start it for the draft's installer |
| Local verification and a dress-rehearsal build | Your PC | You |
| Tag push (`v1.2.3`) | Your PC, to GitHub | You |
| Release workflow (`release.yml`): checks, build, installer, signing if configured, SBOM, attestations, **draft** release | GitHub | Automatic |
| Review the draft, test the installer, publish | GitHub web page, your PC | You |

The release workflow's four jobs, and why they are split:

- **preflight** refuses to go on unless the tag looks like `vMAJOR.MINOR.PATCH` (or with a suffix such as `-rc.1` or `-beta.1`), matches `package.json`, points at a commit that is on `main`, and has a passing CI run.
- **build** runs the tests and `npm run package:stage`. All third-party npm code runs here, and this job cannot read any secret.
- **package** compiles the installer with `scripts/build-installer.ps1` and signs it when a certificate is configured. It runs no npm and no dependency code. It is the only job that can read the signing secrets, and it does not run with them on forks.
- **publish** checks the checksums, creates the attestations, and creates the draft release.

The split keeps the signing key away from third-party code. To keep it from signing something third-party code changed, the package job first runs `scripts/verify-stage.ps1` on the program folder the build job produced (after running `npm ci`, the tests and the dashboard build). It compares every staged source, script and asset file with the checked-out commit byte for byte, compares the packages with a fresh `npm ci --omit=dev --ignore-scripts` of the lockfile, requires `node.exe` to carry a valid OpenJS Foundation signature and to be byte-for-byte the runtime the build job set up (its SHA-256 is recorded before any third-party code runs there, so an older, still validly signed runtime can't be swapped in), and compiles `AIBucketMonitor.exe` again from the checkout (`csc.exe` only) instead of signing the staged one. Anything that differs stops the release. **One part is not checked:** `dist/`, the built dashboard, because rebuilding it would mean running the build tools in the signing job. A compromised build dependency could still change the dashboard's browser code; its Content-Security-Policy (no third-party origins) limits where such code could send anything.

Not part of the workflow, on purpose: publishing the release, changing the repository's visibility, and anything that needs a secret other than the optional signing certificate.

## 2. One-time repository setup

Do these once, in the repository's Settings, by hand.

- **Branch protection (or a ruleset) on `main`:** require a pull request, require the status checks `Typecheck, unit tests, build`, `Browser tests (Playwright)` and `Packaging smoke test (program folder only)`, and block force pushes. Add `Review dependency changes` and `Analyze (javascript-typescript)` only once the repository is public (or has GitHub Code Security): on a private repository without it both jobs fail, and requiring them would block every pull request.
- **Tag protection (a ruleset for `v*` tags):** only the owner may create or delete them. The release workflow starts from a tag, so who can push tags is who can start a release.
- **Actions permissions:** default `GITHUB_TOKEN` permission "Read repository contents". Allow actions created by GitHub; require approval for workflows from first-time contributors. If the plan offers the setting that requires actions to be pinned to a full commit SHA, turn it on: every action in this repository already is.
- **Code security:** turn on Dependabot alerts and security updates, **Private vulnerability reporting** (SECURITY.md tells people to use it), and, once the repository is public, Secret scanning and Push protection. CodeQL is set up by `codeql.yml`; do not also enable "Default setup".
- **Environment `release-signing`** (recommended, even before you have a certificate): Settings, Environments, New environment. Add yourself as a required reviewer. Put the signing secrets here rather than in repository secrets (section 5).
- **Releases:** if your plan offers "immutable releases", consider turning it on so a published release's files and tag cannot be changed afterwards.
- **Contacts:** `CODE_OF_CONDUCT.md` names the enforcement contact (keep that mailbox monitored), and `.github/CODEOWNERS` names the owner; don't switch on "Require review from Code Owners" while there is a single maintainer, since nobody can approve their own pull request.

## 3. Prepare the release

In a pull request on a branch:

1. **Version.** `package.json` is the only place the version lives. The server, the tray host and the installer all read it from there.

   ```
   npm version 1.2.3 --no-git-tag-version
   ```

   This edits `package.json` and `package-lock.json` together. Pre-releases look like `1.2.3-rc.1` or `1.2.3-beta.1` (any `-` suffix), and the workflow marks those as pre-releases on GitHub.
2. **Changelog.** In `CHANGELOG.md`, rename `[Unreleased]` to `[1.2.3] - YYYY-MM-DD` and start a new empty `[Unreleased]`.
3. **Docs.** README and SECURITY.md describe the behaviour of this version. If the programs the app runs, the network behaviour or the threat model changed, SECURITY.md must change in the same pull request.
4. **Notices.** `node scripts/license-report.mjs --check` must exit 0. If a dependency was added or changed, read `docs/LICENSING.md` section 5.
5. **Node.js runtime.** The installer bundles the `node.exe` that is on the build machine's PATH. The release workflow takes the newest Node.js 24.x patch. Check <https://nodejs.org/en/about/previous-releases> for security releases; a bundled runtime is only as patched as the release that carried it.
6. **Release notes.** Write `docs/releases/v1.2.3.md` (the tag name plus `.md`). The workflow makes it the text of the draft release: without its first-line title and a line starting with `> **Draft, not published.**`, with `../` links pointing at the tagged files, and with the checksums added at the end. It must say whether the installer is code-signed: the words `not code-signed` for an unsigned build, and not those words for a signed one, or the workflow stops before creating the draft. No line may still say `TO FILL IN`. Without the file, the draft gets GitHub's generated notes.
7. Merge the pull request. Wait for CI to pass on `main`.

## 4. Verify locally

From a clean clone of `main` (or your tree, with nothing uncommitted):

```
npm ci
npm run typecheck
npm test
npm run build                 # the browser tests serve dist/
npm run test:e2e              # uses Microsoft Edge; for Playwright's Chromium run `npx playwright install chromium` once and set PW_CHANNEL=chromium
node scripts/license-report.mjs --check
npm audit --omit=dev          # read the result; it is advice, not a gate
```

Then a dress-rehearsal build, which does not touch your installed copy or its data:

```
npm run package
```

It writes `release\AIBucketMonitor-Setup-<version>.exe` and `release\SHA256SUMS.txt`, and prints the SHA-256 and whether the build was signed. An unsigned local build is expected unless you set the signing variables (section 5).

Test the installer where it cannot damage anything: Windows Sandbox, a virtual machine, or a spare Windows user account.

- Install, then start the app from the Start menu. Create the admin password with the setup code.
- Check the dashboard opens, the tray icon appears, and Exit stops the server.
- Install the **previous** release first, then run the new installer over it. Settings and history must survive.
- Uninstall. The data folder (`%LOCALAPPDATA%\AIBucketMonitor`) should be kept unless you chose to delete it.
- Run it with Windows Security (Defender) active and note any warning. See section 5 for SmartScreen.

The clean-machine install test runs install, first-run, update and uninstall checks on GitHub-hosted Windows Server 2022 and 2025 machines that never had the app ([TESTING.md](TESTING.md#clean-machine-install-test)). It runs by itself for pull requests that touch the installer, the tray program, the scripts or the Claude Code parts. It does not replace the list above: it runs on Windows Server, and it tests the update from the previous release only when you give it that release's run (`older_run_id`, while that run still has its installer: 30 days). Once the release workflow has built the draft, it is the way to run the install tests on the draft's own file (section 7):

```
gh workflow run clean-install-test.yml -f run_id=<release run> -f sha256=<installer hash> -f older_run_id=<previous release's run>
```

## 5. Signing

Code signing is optional for the workflow and strongly recommended for users. An unsigned installer works, but Windows treats it as an unknown publisher.

### What an unsigned build looks like to a user

- **SmartScreen.** Opening a downloaded unsigned installer normally shows "Windows protected your PC" with the publisher listed as unknown. The user has to choose "More info" and then "Run anyway". Every new unsigned file starts with no reputation, so each release shows the warning again for a while.
- **Smart App Control.** On Windows 11 machines where it is turned on, it can block unsigned or unknown apps without offering "Run anyway". Some users will not be able to install an unsigned build at all.
- **Browsers** may also warn that a file is "not commonly downloaded".

### Options

| Option | What it is | Honest trade-offs |
|---|---|---|
| **Azure Artifact Signing** (formerly named Trusted Signing) | Microsoft's cloud signing service. Short-lived certificates, the key never leaves Microsoft. Has an official GitHub Action. | Low monthly cost compared with the others. Needs an Azure subscription and an identity validation of the organization. Eligibility depends on country and on how long the organization has existed, so check the current rules for an LLC before relying on it. Works well in CI because nothing is exported. Reputation still has to build. |
| **OV (organization validation) certificate** | A certificate from a public CA after the company is validated. | Cheaper than EV. Since 2023 the CA/Browser Forum rules put the private key on hardware (a token) or in a cloud HSM, so you usually cannot export it as a `.pfx` for a CI secret. Use the CA's cloud-signing service in CI, or sign on a PC with the token. SmartScreen reputation builds over time. |
| **EV (extended validation) certificate** | A stricter validation, always on hardware. | Costs the most and needs the token or a cloud signing service. EV used to give instant SmartScreen reputation. Microsoft has changed how reputation is treated, so do not assume a certificate type removes the warning on day one. |
| **Self-signed certificate** | You create it yourself. | **Testing only.** It proves nothing to other people, and SmartScreen and Smart App Control treat it as unsigned. Never ask users to install your certificate into their trust store: that would let it vouch for anything. |
| **Unsigned** | No signature. | Free. Users get the warnings above. Be upfront about it in the release notes, and publish the SHA-256 and the attestation so people can verify what they have. |

Whatever you choose, **timestamp** the signature (the scripts do, with an RFC 3161 server). A timestamped signature stays valid after the certificate expires.

### How the scripts sign

`scripts/build-installer.ps1` signs `AIBucketMonitor.exe` (the tray host) before it is packed, and then the installer, when it finds its settings in the **environment** (never in a file):

| Variable | Meaning |
|---|---|
| `ABM_SIGN_PFX` and `ABM_SIGN_PFX_PASSWORD` | A certificate file and its password |
| `ABM_SIGN_THUMBPRINT` | SHA-1 thumbprint of a certificate in your Windows store (use this for a hardware token) |
| `ABM_SIGN_TIMESTAMP_URL` | Timestamp server. Default `http://timestamp.digicert.com` |
| `ABM_ISCC` | Path to `ISCC.exe` if Inno Setup is somewhere unusual |

It needs `signtool.exe` (the Windows SDK). It discards signtool's output so a secret cannot reach a log.

### Signing in the release workflow

If a certificate you hold as a `.pfx` is suitable:

1. Create the environment `release-signing` (section 2) and add two secrets to it: `ABM_SIGN_PFX_BASE64` (the file, base64-encoded: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("cert.pfx"))`) and `ABM_SIGN_PFX_PASSWORD`.
2. Optionally set the variable `ABM_SIGN_TIMESTAMP_URL`.
3. Push a tag. The `package` job decodes the file into the runner's temporary folder for one step, builds, deletes it, then requires **both** executables to have a `Valid` signature, or the job fails. It does not quietly fall back to unsigned when you asked for signing.

If the secrets are absent, the job builds an unsigned installer and says so in the log and the run summary.

### Signing with a cloud service (for example Azure Artifact Signing)

The `.pfx` steps do not apply. Replace the "Prepare the signing certificate" and "Build the installer" steps of the `package` job with this order, using the provider's own action, pinned by commit SHA like every other action here:

1. Sign `release\stage\AIBucketMonitor.exe` with the provider's action.
2. Run `scripts/build-installer.ps1 -SkipStage` with no signing variables set (this makes an unsigned installer from the now-signed tray host).
3. Sign `release\AIBucketMonitor-Setup-<version>.exe` with the provider's action.
4. Write `release\SHA256SUMS.txt` again from the signed installer: `(Get-FileHash <installer> -Algorithm SHA256).Hash.ToLower() + '  ' + <file name>`, with an LF line ending. `build-installer.ps1` wrote that file in step 2, before the installer was signed, and the publish job checks the transferred installer against it before it writes the final checksum file, so a stale file makes the publish job fail.

Also change the "Verify the result" step so it requires a `Valid` signature on both files whenever cloud signing is configured. Today it checks the signatures only when the `.pfx` secrets exist, so otherwise the run reports "Code-signed: false" and warns that the installer is not signed. For Azure, Microsoft's action is `Azure/artifact-signing-action`. At the time of writing its latest release was v2.0.0, commit `c7ab2a863ab5f9a846ddb8265964877ef296ee82`. It was not added to the workflow because it needs your Azure account details and has not been exercised here. Re-resolve the SHA when you use it (`gh api repos/Azure/artifact-signing-action/git/ref/tags/v2.0.0`), and use federated credentials (OIDC) rather than a client secret if you can.

## 6. Tag and push

Only when sections 3 and 4 are done and the owner has approved the release.

```
git switch main
git pull --ff-only
git tag -a v1.2.3 -m "AI Bucket Monitor 1.2.3"
git push origin v1.2.3
```

If you have commit signing set up, `git tag -s` makes a signed tag. The tag name must equal `v` plus the `package.json` version, and the commit must be on `main` with a green CI run, or the workflow stops in `preflight` with a message saying which check failed.

To run the workflow by hand instead: Actions, Release, Run workflow, choose the **tag** (not a branch) in "Use workflow from", and type the tag name in the confirmation box.

Attestations need a public repository (GitHub supports them for private ones only on Enterprise Cloud). A tag pushed while the repository is private still builds the installer and the draft, without attestations, so the draft can be tested before anything is public. After the repository is made public, add the attestations to that same build: re-run **only** the job "Attest and create the draft release" on that same workflow run (in the run, the job's re-run button, or `gh run rerun <run-id> --job <job-id>`). It attests the files that run built, and leaves the draft as it is when the draft still has exactly those files (compared by each file's SHA-256). The job records the live visibility in its copy of the event, so the attestations go to the public Sigstore transparency log; its step "Check the attestations are in the public transparency log" warns if one did not. Do it within 30 days of the tag, while the run's artifacts are kept. Then check the attestation (section 8) before publishing.

## 7. Review the draft release

When the workflow finishes, Releases shows a draft named "AI Bucket Monitor <version>". Before publishing:

- [ ] It carries exactly three files that the workflow uploaded: `AIBucketMonitor-Setup-<version>.exe`, `AIBucketMonitor-<version>.sbom.spdx.json` and `SHA256SUMS.txt`. (GitHub adds its own source-code archives.)
- [ ] The run summary says "Code-signed: true" (or you accept an unsigned release and the notes say so).
- [ ] Download the installer **from the draft**, not from your own build, and run the section 4 install tests on that file.
- [ ] The clean-machine install test passes on the draft's own file: `gh workflow run clean-install-test.yml -f run_id=<release run> -f sha256=<installer hash> -f older_run_id=<previous release's run>`, with the number of this release run, the installer's hash from the draft's `SHA256SUMS.txt` and the release run of the version people have now (leave `older_run_id` out when that run no longer has its installer). It downloads the installer that run built and stops if its hash is another one ([TESTING.md](TESTING.md#clean-machine-install-test)).
- [ ] The SHA-256 of the downloaded file matches `SHA256SUMS.txt` (section 8).
- [ ] The attestation verifies (section 8). If the run warned that attestations were skipped, stop and read why.
- [ ] The release notes read right: they come from `docs/releases/<tag>.md` (section 3). Without that file they are GitHub's generated list; then replace it with the `CHANGELOG.md` section, and add the "how to verify" and "how to update" text from sections 8 and 10.
- [ ] Pre-release box is ticked for versions with a `-` suffix (beta, rc) and not for final ones.
- [ ] The run log shows the bundled Node.js version, and it is a current 24.x patch.

If anything is wrong: delete the draft (and the tag, if the cause is in the commit), fix, and start again with a new tag. A draft can be thrown away; a published release should not be rewritten.

## 8. Verify a release (for you, and for users)

Put this section's commands in the release notes.

**Checksum** (PowerShell), in the folder with the downloads:

```powershell
(Get-FileHash .\AIBucketMonitor-Setup-1.2.3.exe -Algorithm SHA256).Hash.ToLower()
Get-Content .\SHA256SUMS.txt
```

The hash the first command prints must equal the one on the installer's line of `SHA256SUMS.txt` (the file also lists the SBOM).

**Signature** (if the release is signed):

```powershell
Get-AuthenticodeSignature .\AIBucketMonitor-Setup-1.2.3.exe | Format-List Status, SignerCertificate
```

`Status` should be `Valid` and the signer should be AJACE Holdings LLC.

**Build provenance** (needs the GitHub CLI): proves the file was built by this repository's release workflow from the tagged commit.

```
gh attestation verify .\AIBucketMonitor-Setup-1.2.3.exe --repo TechALynch/ai-bucket-monitor --signer-workflow TechALynch/ai-bucket-monitor/.github/workflows/release.yml
```

**SBOM attestation:**

```
gh attestation verify .\AIBucketMonitor-Setup-1.2.3.exe --repo TechALynch/ai-bucket-monitor --predicate-type https://spdx.dev/Document/v2.3
```

The SBOM lists the npm packages installed for the build on the Windows runner (development tools included, on purpose). The bundled Node.js runtime is not an npm package and is not in it; it is described in `docs/LICENSING.md`.

A checksum shows the file is the one that was released. The signature and the attestation show who built it and from what. None of them show the code is free of bugs.

## 9. Publish

In the draft release, press **Publish release**. This is the one irreversible step; the tag and the files become public.

Afterwards:

- Open the release page in a private window and download the installer once as a user would.
- Press "Check for updates" in an older install and confirm it reports the new version.
- Make sure CI is still green on `main`.
- After the first published release, update the wording that says nothing is published yet: the README's status note and its installer and Releases paragraphs, and the "State of the history" paragraph in `CHANGELOG.md`.

## 10. How users update

There is no automatic update. The app never downloads anything by itself; the update check only compares version numbers and links to the release page.

**From the installer** (put this in the release notes):

1. Download `AIBucketMonitor-Setup-<version>.exe` and `SHA256SUMS.txt` from the Releases page, and check the hash (section 8).
2. Close AI Bucket Monitor: right-click its icon in the notification area and choose Exit.
3. Run the new installer. It installs over the old version for your account only, and needs no administrator rights.
4. Start AI Bucket Monitor. Your settings, history and password are kept: they live in `%LOCALAPPDATA%\AIBucketMonitor`, outside the program folder.

**From source:** `git pull`, then `npm ci`, then start the app with `.\scripts\Start-AIBucketMonitor.ps1 -Rebuild`.

To go back: install the older installer over the new one. A newer database may not be readable by a much older version, so before an upgrade you might undo, choose Exit in the tray menu and copy the whole `%LOCALAPPDATA%\AIBucketMonitor` folder somewhere safe. From a source checkout, `npm run backup` also writes a copy of the database to the data folder's `backups` folder.

## 11. Before the repository becomes public

Making the repository public is separate from releasing, and it is the owner's decision. Complete this list first, and record the owner's approval in writing (an e-mail or an issue comment is enough) before changing the visibility.

**Assessment and approval**

- [ ] The separate **vulnerability assessment** is finished, its findings are triaged, and nothing rated high or critical is open.
- [ ] The **owner has approved** making the repository public.
- [ ] The licensing decisions are made: project license, trademark note, copyright holder name, provider logos, notice gaps (see [LICENSING.md](LICENSING.md)).

**Contents of the repository**

- [ ] The maintainer's private git-history review (kept in the git-ignored `private/` folder, never committed) is re-run on the final commit: no secrets in history, the live dashboard password differs from the test values, and the commit identity to show publicly is decided.
- [ ] A dedicated secret scanner has been run over the whole history once.
- [ ] No placeholders left: the CODEOWNERS handles (or a decision to leave them commented out), the enforcement contact in `CODE_OF_CONDUCT.md`, and the trademark note (the README's Licensing section; there is no separate `TRADEMARKS.md`).
- [ ] The commit identity is the one you want to show (author and committer name and e-mail of every commit on `main` and every pull-request head).
- [ ] The README, SECURITY.md and `docs/PRIVACY.md` match what the app does in this version.

**Settings, right after the switch**

- [ ] Branch protection and tag protection are on (section 2).
- [ ] Private vulnerability reporting, Secret scanning, Push protection and Dependabot are on.
- [ ] Code scanning (CodeQL) has completed one run on `main`.
- [ ] The first Dependabot pull requests have been looked at.

**First release**

- [ ] The release has attestations: either it was tagged after the switch, or the draft was built while private and the publish job was re-run after the switch (section 6).
- [ ] The draft was reviewed, and its installer passed the clean-machine install test and was tested on a clean Windows account (section 7).
- [ ] The release notes say whether the installer is signed.

## 12. If something goes wrong

| Situation | What to do |
|---|---|
| `preflight` fails | Read the message. It says which check failed (tag form, version mismatch, commit not on `main`, no passing CI). Fix it, delete the tag (`git push --delete origin vX.Y.Z` and `git tag -d vX.Y.Z`), and tag again. |
| `package` fails on signing | Check the secrets, that the certificate is not expired, and that `signtool.exe` exists on the runner (the job fails rather than shipping unsigned). |
| A draft already exists for the tag | The workflow refuses to make a second one. Delete the draft first. |
| A bad release was published | Mark it as a pre-release or delete it, publish a fixed version, and say what happened in the notes. Do not move the tag. If a secret was involved, rotate it first. |
| A signing certificate may be exposed | Revoke it with the CA now, replace the secrets, and re-sign. Timestamped signatures made before revocation may still validate, so tell users which versions to replace. |
| A dependency has a security fix | Dependabot opens a pull request. Merge it, run section 3 and 4, and release a patch version. |

## Appendix: what each secret and setting does

| Name | Kind | Used by | Needed |
|---|---|---|---|
| `GITHUB_TOKEN` | Automatic | All workflows, with only the permissions each job lists | Always |
| `ABM_SIGN_PFX_BASE64` | Secret (in `release-signing`) | `package` job, one step | Only to sign |
| `ABM_SIGN_PFX_PASSWORD` | Secret (in `release-signing`) | `package` job, one step | Only to sign |
| `ABM_SIGN_TIMESTAMP_URL` | Variable | `package` job | Optional |

No workflow that runs on a pull request has access to any secret, and none uses `pull_request_target`.
