# Notifications

AI Bucket Monitor raises usage alerts on the computer that runs the monitor. This page explains
what is implemented, how it avoids noise, and what was investigated for phones.

## What is implemented

| Where | Status | Notes |
|---|---|---|
| In the dashboard (bell icon, alert list) | Supported | Every alert is stored while the "Usage alerts" switch in Settings → Alerts is on (the newest 200 are kept), so you see what happened while you were away. |
| Windows desktop notifications on the monitoring PC | Supported | Off by default. Turn on in Settings → Alerts, and use "Send a test notification" to check. While the tray app is running, the test is handed to it, so it takes the same path as real alerts. |
| Phone push notifications | Planned | See "Investigation: phones" below. Nothing is sent to a phone today. |

## Rules

- Alerts are evaluated on the monitoring computer after every reading, so they work with the
  dashboard closed. They are not produced by an open browser tab.
- You choose 1 to 4 levels between 50% and 99%. The defaults are 80% and 95%.
- Each level fires **once per window**. A level fires again only after that window has reset.
- A limit that is used up (100%) raises one "used up" alert, and a high window that resets can
  raise one "reset" alert. Both can be switched off.
- A window that is already high the first time the app sees it is recorded quietly. Turning alerts
  on never produces a burst for things that were already high.
- Only provider-reported, current readings can raise alerts. Stale readings, manual values and
  balances (credits) never do.
- One or two alerts from a refresh are shown as separate desktop notifications. More than two are
  combined into one notification ("N usage alerts"), so a refresh can never produce a flurry.
- **Phone access.** While phone access is on, the PC checks every 2 minutes whether a phone is
  connected to your tailnet (`tailscale status`). Once a phone has been connected, if no phone can
  reach the dashboard for 5 minutes in a row (the phone's Tailscale app is switched off, or
  Tailscale stopped on this PC), one "Phone access" alert is raised, with a desktop notification
  if those are on. It fires once per disconnection: it can fire again only after a phone has been
  connected again. A check that gets no answer from Tailscale (on a very busy PC, `tailscale status`
  can run out of time) says nothing about the phone, so it neither starts nor ends a disconnection,
  and the dashboard keeps the last check that could tell. Only if Tailscale gives no answer for 15
  minutes in a row is there an alert, "Tailscale on this PC isn't answering". The dashboard also shows a flag under the top bar while no phone can reach it
  (on this PC only), with **Check again**; **Refresh all** checks again too. Those checks (and
  opening Settings → Access) ask the phone to answer a `tailscale ping` and show a waiting bar until
  it has: Tailscale's device list keeps a phone "online" for a few minutes after it is switched off.
  The timed check pings too when it last found no phone, so it doesn't believe that list too soon.

## How desktop notifications are delivered

1. The server queues the notification.
2. If the tray app is running, it collects the queue (it asks the local server every 10 seconds)
   and shows the notification itself, branded as AI Bucket Monitor.
3. If the tray app has not asked for 90 seconds (for example when the app was started from
   source), the server shows the notification itself after 30 seconds, through Windows
   PowerShell's toast support. The text is passed to PowerShell through environment variables,
   never inside the script text.

"Send a test notification" takes the same path: while the tray app is running, the test is handed
to it; otherwise the server shows it through PowerShell straight away.

Windows decides whether a notification is displayed: Focus assist / Do not disturb and the
per-app notification settings apply. When the server shows the test itself, the app says "A test
notification was sent to this PC." if Windows accepted it, and "Windows didn't show the
notification. Check that notifications and Focus assist allow it." if it did not. Accepted means
Windows took the notification, not that anyone was looking at the screen.

## Investigation: phones

The requirement was to look at mobile notifications without creating a mandatory cloud service.

**Web Push** is the realistic option. A home-screen web app (PWA) can receive push messages after
the person grants permission:

- The monitoring computer would hold a VAPID key pair (generated locally, never leaving the PC).
- The phone would register a service worker and subscribe; the subscription (an opaque URL on the
  browser vendor's push service) would be sent to the local server.
- When an alert fires, the local server would send an encrypted push message to that URL. The
  payload is encrypted end to end to the phone; the push service (Apple, Google or Mozilla,
  depending on the phone) only relays it and sees metadata such as timing and size.
- AJACE Holdings LLC would not operate any part of this.

Why it is not implemented in this release:

- It needs a service worker, which browsers only allow on a trustworthy origin. The Tailscale
  HTTPS address qualifies. The home Wi-Fi address uses a self-signed certificate that phones do
  not treat as trustworthy for service workers, so it would work through Tailscale only.
- It means the monitoring PC contacts third-party push services, which should be an explicit,
  documented opt-in with its own privacy notice.
- It needs subscription management (list, revoke, expire) and careful handling of the VAPID key.
- iOS delivers web push only to web apps added to the Home Screen (iOS 16.4 and later).

**Not chosen:** a hosted relay run by the project (this would be a central service holding
people's alert content), and third-party notification apps such as ntfy.sh as a default
(alert text would go to a third party the person did not choose).

If you want phone alerts today, the dashboard's bell and the home-screen app show the same alert
list, and Tailscale-connected phones can open it at any time.
