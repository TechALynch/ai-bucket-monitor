# Remote access

AI Bucket Monitor runs on your PC and, by default, can be opened only on that PC. This page explains the three ways to reach it, what each one exposes, how to turn each off, and what is deliberately not offered.

Related pages: [ARCHITECTURE.md](ARCHITECTURE.md), [PRIVACY.md](PRIVACY.md), [../SECURITY.md](../SECURITY.md).

## Summary

| Path | Default | Reaches | Encryption | What you need |
|---|---|---|---|---|
| This PC | Always on | Loopback only (`127.0.0.1`) | Not needed | Nothing |
| Tailscale Serve ("phone access") | Off | Your own devices, from anywhere | WireGuard, plus HTTPS from Tailscale | Tailscale on the PC and the phone |
| Home Wi-Fi | Off | Devices that can reach port 4843 on any network the PC is connected to (see [Caveats](#caveats)) | HTTPS, self-signed certificate made on the PC | A private network in Windows |
| Tailscale Funnel | **Never enabled** | Would be the public internet | | |
| Cloudflare Tunnel with Access | **Not implemented** | | | See [the evaluation](#cloudflare-tunnel-with-cloudflare-access-evaluation) |

Every path from another device ends at the same password; no-password mode works only on the PC itself. Other devices can't start sign-in windows or installers, connect or disconnect providers, or turn access on or off. Those happen only on the PC, from the dashboard or, for Wi-Fi access, `/aiusage wifi`. A Refresh or opening Settings on another device still makes the PC run read-only checks: the provider CLIs, as the timer does, and `tailscale status`.

## On this PC

The server listens on `127.0.0.1` (and answers to `localhost` and `[::1]`) on port 4829. A non-loopback `ABM_HOST` is refused at startup, and `ABM_EXTRA_HOSTS` accepts only loopback names. The host header must be one of those loopback names, which blocks DNS-rebinding attacks from web pages open in your browser.

Optionally, on this PC only, **no-password mode** signs the browser in without a password. It is refused while phone or Wi-Fi access is on, and turning either on switches it off. See [../SECURITY.md](../SECURITY.md) for its design.

## Tailscale Serve (phone access)

### What it does

Turning on phone access runs this on your PC, using your own Tailscale:

```
tailscale serve --bg --https=443 http://127.0.0.1:4829
```

If your tailnet has HTTPS certificates turned off, it falls back to `tailscale serve --bg --http=4829 http://127.0.0.1:4829`, which is reached at `http://<pc>.<tailnet>.ts.net:4829` and is still encrypted by Tailscale's WireGuard tunnel (but not by TLS). The dashboard server itself never listens beyond loopback: Tailscale receives the request from your phone over the tailnet and forwards it to `127.0.0.1`.

### Security properties

- **Only your tailnet.** Serve is reachable by devices in your tailnet, subject to your Tailscale access policy. It is not reachable from the public internet. The app does not use Funnel (see [below](#tailscale-funnel-is-never-enabled)).
- **The password is always required.** Tailscale's identity headers are not used to sign anyone in. A phone signs in with the same `admin` password as the PC.
- **Relayed requests are never "this PC".** A request forwarded by `tailscale serve` arrives on loopback but carries Tailscale and forwarding headers and a tailnet `Host`. The server treats any request with proxy headers as relayed and accepts it only for the exact tailnet name that phone access recorded, and only while phone access is on. A relayed request cannot use no-password sign-in or start sign-in windows, installers or any other program, apart from the read-only provider and Tailscale status checks that Refresh and Settings trigger.
- **Sessions are revoked** when phone access is turned off.
- **Separate lockout counter.** Failed sign-ins from the tailnet are counted apart from failed sign-ins at the PC, so a tailnet device cannot lock you out at the PC.
- **Secure cookies.** Over HTTPS the session cookie is `Secure`, `HttpOnly` and `SameSite=Strict`.

### Setup

1. Install Tailscale on the PC and sign in.
2. On the PC, open the dashboard, then Settings, Access, **Turn on phone access**, and confirm with your password.
   - The first time only, Tailscale needs the tailnet owner to approve sharing (it turns on HTTPS certificates for the tailnet; MagicDNS has to be on). The dashboard shows Tailscale's own link (on `login.tailscale.com`) and a link to your Tailscale DNS settings, where HTTPS certificates can also be turned on. Approve it signed in to the Tailscale account this PC uses: the dashboard names it (on this PC only, never on other devices), and a browser signed in to a different Tailscale account, such as a GitHub login, approves a different tailnet and changes nothing here. The phone's Tailscale app must use the same account. While it waits, the dashboard reads Tailscale's status every few seconds, and once HTTPS certificates show as on it tries once more by itself, using the password you already typed (kept only in that page's memory, and forgotten as soon as the wait ends, however it ends). It tries again by itself only after Tailscale has reported that HTTPS is not on yet and then that it is, never while phone access is already on. If Tailscale still asks, the message stays and the button is yours. Each attempt is written to `logs\server.log`, and what Tailscale answered when it failed or asked for approval to `logs\server.err.log`.
3. Install the Tailscale app on the phone, sign in with the same account, and switch it on (it says Connected).
4. Scan the QR code in Settings, or open the address it shows, and sign in with your password.

On a phone, "Add to Home Screen" installs the dashboard as an app icon. It still needs the PC to be reachable; it does not cache your usage offline.

**The phone has to be connected to Tailscale.** The address opens only while the phone's Tailscale app is on. Phones switch VPNs off to save battery, and only one VPN app can be on at a time. Settings → Access reads Tailscale's device list (`tailscale status`) and says whether a phone is connected right now, with a **Check again** button; `/aiusage phone` says the same. The app can't switch Tailscale on for the phone; the phone can do it by itself: on an iPhone, turn on **VPN On Demand** in the Tailscale app (profile picture); on Android, set the Tailscale app's battery use to **Unrestricted** and, where the phone offers it, turn on **Always-on VPN** for Tailscale (Settings → Network & internet → VPN). If the phone is connected but the address still doesn't open, check **Use Tailscale DNS** in the Tailscale app and, on Android, that Private DNS is Automatic or Off.

### Keeping the phone link pointed at the dashboard

Tailscale keeps one forward per address, and any program on the PC can change it, for example another app's own `tailscale serve` or a developer tool. If that program then stops, the phone gets "HTTP ERROR 502" (Bad Gateway) although the dashboard is running. While phone access is on, the app reads Tailscale's Serve settings (`tailscale serve status --json`) when it starts, every 2 minutes, and at Refresh all and Check again on the PC. It then looks at what the phone link's address forwards to (`<pc>.<tailnet>.ts.net:443`, or port 4829 over plain HTTP):

- **The dashboard:** nothing to do.
- **Nothing, or a port on this PC where nothing answers** (the program that changed it has stopped): the app runs the same `tailscale serve --bg ...` command that turning phone access on runs, so the link opens the dashboard again, and writes a line to `logs\server.log`. There is no alert, because there is nothing for you to do.
- **A program on this PC that answers, or anything that isn't on this PC:** that forward belongs to another program, and the app leaves it alone. On this PC the dashboard shows a flag, and you get one "Phone access" alert (and a desktop notification, if those are on). To take the link back, turn phone access off and on.
- **Funnel is on for that address:** the app leaves that alone too, and alerts you. It never touches anything Funnel puts on the internet.
- **This PC's name in Tailscale changed:** the phone link itself is new. The app tells you; turn phone access off and on to get the new link and QR code.

To tell whether a program answers, the app opens a connection to that port on `127.0.0.1` and closes it at once, without sending anything. If the PC is too busy to tell within a few seconds, the app changes nothing and looks again at the next check. It puts the forward back at most 3 times an hour: if something keeps changing it, the app stops and tells you instead of fighting over it. Turning phone access off waits for a check that is under way, and a check that starts after phone access was turned off changes nothing, so the app never puts a forward back once you have removed it. Where the forward pointed, and what Tailscale said, is shown on this PC only. Other devices see only whether the link is fine.

### Turning it off, and cleanup

Settings, Access, **Turn off phone access**, on the PC. In order, the server:

1. removes the tailnet name from the allow-list and marks phone access off, so phone requests stop immediately;
2. deletes every remote session (this also signs out Wi-Fi devices);
3. runs `tailscale serve --https=443 off` (or `--http=4829 off`), which removes only the forward this app added. Your other Serve settings are left alone.

If Tailscale cannot confirm step 3 (for example Tailscale is not running), phone access is still off, but a "cleanup pending" mark is kept and the dashboard shows a warning with what to do. You can inspect or remove the forward yourself with `tailscale serve status`, and `tailscale serve reset` clears all Serve settings, not just this one.

Stopping the app does **not** turn phone access off. The setting is remembered, and whatever forward Tailscale kept is still there. Turn phone access off explicitly if you want the forward removed. While the app is stopped, that forward still sends your phone's requests to `127.0.0.1:4829`, so any program that listens on that port then (for example one started by another Windows account) gets them, including a password typed on the phone, and Tailscale still shows the phone a valid HTTPS certificate. On a PC that other accounts use, turn phone access off before you stop the app.

### When the PC is off, asleep or the app is stopped

The dashboard lives on your PC. There is no cloud copy.

- **PC off or asleep:** its Tailscale connection is down and the phone cannot reach it. Nothing is cached on a server. When the PC wakes and Tailscale reconnects, the same address works again.
- **App stopped, PC on:** the forward still points at port 4829. Normally nothing is listening there, so the phone gets a connection error. Start the app again. (If another program has taken the port, the phone reaches that program instead: see above.)
- **Readings** are collected only while the PC is on and the app is running. A gap in history means "not observed", never zero use.

## Home Wi-Fi

### What it does

Turning on Wi-Fi access starts a second listener, in the same process, on port 4843 (`ABM_WIFI_PORT` changes it) using HTTPS. It is on only while you have turned it on, and it starts again when the app starts. Turning it off closes the port.

- It uses a certificate this app makes with Windows' own `New-SelfSignedCertificate`, for the private IPv4 addresses (`10.x`, `192.168.x`, `172.16.x` to `172.31.x`) of this PC's physical Wi-Fi and Ethernet adapters, so not VPN, Tailscale or other virtual adapters. It is RSA 2048 with SHA-256, valid for 2 years, marked as a server certificate and not a certificate authority. It is made again if those addresses change or less than 30 days remain.
- The certificate and its private key are exported to `wifi\server.pfx` in your data folder. The passphrase is stored beside it in `wifi\server.pass`, so the folder's permissions are the real protection. The certificate is then deleted from the Windows certificate store together with its private key. Versions built before this fix left a copy of each certificate's private key in your Windows user key store (under `%APPDATA%\Microsoft\Crypto`).
- There is no plain-HTTP option, so passwords never cross your network unencrypted.

### Setup

1. On the PC: Settings, Access, **Turn on Wi-Fi access**, confirm with your password. (Or `/aiusage wifi` from Claude Code on the PC.)
2. If Windows asks whether to allow Node.js on networks, choose **Private networks**. Your Wi-Fi must be set as a private network in Windows.
3. On a phone on the same Wi-Fi, scan the QR code or open the address (like `https://192.168.1.20:4843/`).
4. The phone warns that the certificate is not trusted, because the PC made it. Compare the SHA-256 fingerprint shown in Settings with the one the browser shows, then continue (Android: Advanced, Proceed; iPhone: Show Details, visit this website).
5. Sign in with your password.

### Caveats

- **Self-signed on purpose.** Each phone and browser warns the first time. The app deliberately does not ask you to install the certificate as a trusted authority, because that would let this PC's key vouch for any website on that phone. Comparing the full SHA-256 fingerprint with the one in Settings is the check: continue only if they are identical. On a network you don't trust, don't use Wi-Fi access at all; use Tailscale.
- **Addresses change.** If your router hands the PC a new address, the certificate is made again with a new fingerprint the next time the app starts or Wi-Fi access is turned off and on, and bookmarks or a home-screen icon for the old address stop working.
- **The listener follows the PC.** It listens on port 4843 on the private addresses of the PC's physical network adapters, as Windows lists them (never on `0.0.0.0`, and not on your Tailscale, VPN or other virtual adapters; if Windows can't list its adapters, the app skips adapters by name instead, which can miss a VPN adapter with a plain name). While Wi-Fi access is on it also opens on a network you move to later, if that network gives the PC a private address, the next time the app starts or Wi-Fi access is turned off and on. Each listener serves only requests addressed to its own address and the Wi-Fi port; any other `Host` gets 403 before the app sees it, so a device on the network can't pose as this PC or the phone, and its failed sign-ins count against the Wi-Fi limit only. The `Host` check is not a barrier, because a client sets its own `Host` header and the certificate lists the addresses it expects: anyone who can reach the port can reach the sign-in page. They still need your password, and failed attempts are throttled. Windows Firewall is what limits it, so allow Node.js on Private networks only and turn Wi-Fi access off before you take the laptop elsewhere.
- **Do not use it on public or shared Wi-Fi.**
- **Some networks block it.** Guest networks and some building networks keep devices apart, and Windows Firewall may block Node.js on the network profile.
- **IPv4 only.** Only IPv4 private addresses are used.
- If no private address is found (the PC is not on a home network), turning it on fails with a message.
- Turning it off signs out every remote device, including phones signed in through Tailscale.

## What other devices can do

Every signed-in device that is not the PC itself (phone through Tailscale, device on Wi-Fi) is "remote".

Remote devices are **view-only by default**:

| Remote device can | Remote device cannot |
|---|---|
| View the dashboard, history, activity calendar, weekly summary and alerts | Change settings or manual values, unless you allow it (below) |
| Press Refresh (checks the providers' own tools, read-only; at most once a minute per provider) | Connect, disconnect, sign in to, or turn providers on or off |
| Dismiss alerts | Turn phone access, Wi-Fi access, no-password mode or changes from other devices on or off |
| Download the CSV export | Clear history, change the password, sign out other devices, or revoke a device |
| Sign out | Stop the server, or start sign-in windows, installers or any program other than the read-only provider and Tailscale status checks that Refresh and Settings already trigger |

The PC can allow remote devices to change settings and manual values (Settings, Access, on the PC, with your password). It is off by default and can be turned off again. Switching monitoring off and on from such a device keeps Refresh's once-a-minute limit. Everything in the right-hand column stays PC-only regardless.

Remember that view-only is not "no information". A signed-in remote device can read all usage data and the data-source details panel. Account e-mail addresses reported by the provider tools are shown to it only in part (first letter and domain, like `o…@example.com`), and file paths on the PC, such as your Windows user folder, are replaced with "(a folder on the laptop)".

## Tailscale Funnel is never enabled

Funnel publishes a service to the public internet. This app only ever runs `tailscale serve` (and `tailscale status`). It never runs `tailscale funnel` and has no setting that does. The server also reads `tailscale serve status --json` and reports whether Funnel is on for a handler that points at this dashboard, so the Access panel can warn about it. That could only happen if you or another tool turned Funnel on.

If Funnel is on for this dashboard, the sign-in page is reachable from the whole internet. The password and throttling still apply, but you should turn Funnel off in Tailscale.

## Cloudflare Tunnel with Cloudflare Access (evaluation)

**Status: not implemented.** There is no code, setting or UI for it in this repository. This section records an evaluation of it as an optional future enhancement and why it is not built now.

### What it would be

Run Cloudflare's `cloudflared` on the PC to make an outbound-only tunnel from the PC to Cloudflare. Cloudflare publishes a hostname on a domain you own, protects it with Cloudflare Access (you sign in with an identity provider or a one-time PIN), and forwards allowed requests through the tunnel to `127.0.0.1:4829`.

### Why someone would want it

- No client app on the phone. A browser is enough.
- A stable hostname that does not depend on Tailscale.
- Access policies can restrict the hostname to your identity, with multi-factor sign-in, before a request ever reaches the PC.
- Outbound-only connection: no inbound port is opened on your router.

### Why it is not implemented now

| Concern | Detail |
|---|---|
| Needs an account and a domain | A named tunnel and Access policies require a Cloudflare account and a domain on it. Quick tunnels on random hostnames have no Access policy and are for testing. This is real setup the project cannot do for you. |
| A public hostname exists | The hostname resolves on the public internet. If an Access policy is missing or wrong, the sign-in page is open to the world. Tailscale Serve has no public name. |
| A third party in the data path | Cloudflare terminates TLS, so it can see the traffic, including the password you type and the session cookie. With Tailscale, traffic is end-to-end encrypted between your devices. This project's promise that nothing leaves your PC except provider tools talking to their own provider would no longer hold for that traffic. |
| More to secure | `cloudflared` is another program running as a service, with its own credentials, updates and misconfiguration risks. |
| Does not fit today's request rules | The server treats `CF-Connecting-IP`, `X-Forwarded-*` and similar as proxy headers and accepts relayed requests only for the Tailscale host. A Cloudflare tunnel pointed at the dashboard is refused (403 forbidden host) unless someone rewrites the `Host` header to a loopback name and strips the proxy headers. **Do not do that.** It would make remote requests look like they come from the PC. See "Assumed, not defended against" in [../SECURITY.md](../SECURITY.md). |

### What a safe design would require

If it is ever built, at minimum:

1. **An Access policy tied to the owner's identity** (a single email, with multi-factor authentication from the identity provider), as the outer gate. Not an "anyone with a link" or "everyone at this domain" policy.
2. **No secrets in the repository.** Tunnel credentials and any Access service tokens live in the owner's own protected storage or environment, never in a file committed here, never in the data folder in plain text where avoidable.
3. **Origin bound to loopback.** `cloudflared` runs on the same PC and connects to `127.0.0.1`. The server keeps refusing any non-loopback bind.
4. **The app's own password stays on.** Access is an additional layer, never a replacement. Throttling, CSRF and session rules stay as they are.
5. **An explicit tunnel hostname in the allow-list, treated as remote.** Like the Tailscale host: never "this PC", no no-password mode, view-only by default, no program-running actions, sessions revoked when it is turned off.
6. **Validate the Access identity.** Verify Cloudflare's signed Access token on every request against the team's published keys, rather than trusting a plain header. Never use `CF-Connecting-IP` for any decision. Fetching those keys would be a new outbound request and would have to be added to [PRIVACY.md](PRIVACY.md).
7. **A clean off switch.** Turning it off stops and removes the tunnel configuration the app created, with the same "cleanup pending" handling phone access has.
8. **Tests and a threat-model update** in [../SECURITY.md](../SECURITY.md) before it ships.

Until then, Tailscale Serve is the supported way to reach the dashboard away from home.

## Threat notes

| Threat | Notes |
|---|---|
| Password guessing | Argon2id (64 MiB, 3 passes); one check at a time; 5 failures in 15 minutes lock sign-in for 1 minute, doubling to 15 minutes. |
| Lockout of phone sign-in | Tailscale and home Wi-Fi each have their own lockout counter, separate from the PC's. A device on your tailnet can keep Tailscale sign-in locked, and a device that can reach the Wi-Fi port can keep Wi-Fi sign-in locked, for as long as it keeps guessing. Each lockout lasts up to 15 minutes, and five more wrong guesses start another. Signing in at the PC does not clear it: run Reset Admin Password on the PC and choose "Only clear a sign-in lockout", and turn off the path the guesses come from. Sign-in at the PC is a separate counter and is not affected. |
| A device on your tailnet | It can reach the sign-in page but needs the password. Use Tailscale's access policy to limit which devices may reach this PC. |
| A device on your Wi-Fi | Same, and it can attempt first-visit certificate interception on a hostile network. Compare the fingerprint, and avoid public networks. |
| Stolen or shared phone | Keep the phone locked. On the PC, open Settings → Access → Signed-in devices and press Sign out next to that phone. Or sign out all other devices, or turn the access path off, which revokes every remote session. A password change signs out every session. |
| Anything running as your Windows account | Can read the data folder, including the tokens, and can use `/aiusage wifi` to turn Wi-Fi access on without a password prompt. No local app can defend against this. See [../SECURITY.md](../SECURITY.md). |
| Another Windows account on the PC | The data folder is made readable only by your account at every start. No-password mode is refused if that fails. |
| Forwarding or tunnelling you set up yourself | Not defended against. Do not point your own reverse proxy or tunnel at the dashboard, and never combine one with no-password mode. |
| Information exposed to a signed-in remote device | Usage data, plan names and the provider account e-mail in part (first letter and domain) from the provider tools, the data-source details without file paths, when the password was last changed, the signed-in device list, and the Access settings: your tailnet address, the operating systems of other devices on your tailnet and how many phones are connected to it, and the PC's Wi-Fi addresses and certificate fingerprint. |
