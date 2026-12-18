import type { PhoneForward } from './types.ts';

/**
 * What to tell the owner about Tailscale's forward for the phone link, or null when there is
 * nothing to do (it points at the dashboard, or the app has just put it back). Used by the flag on
 * this PC's dashboard and, with `forAlert`, by the "Phone access" alert (server/phoneWatch.ts),
 * which other signed-in devices see too: that leaves out this PC's Tailscale name and Tailscale's
 * own error text.
 */
export function phoneForwardProblem(forward: PhoneForward | null | undefined, { forAlert = false } = {}): { title: string; body: string } | null {
  if (!forward || forward.state === 'ok' || forward.state === 'repaired') return null;
  const target = forward.target ? ` (${forward.target})` : '';
  switch (forward.state) {
    case 'other':
      return {
        title: 'Your phone link opens another program',
        body: `Another program on this PC changed Tailscale, so your phone link now goes to it${target} instead of the dashboard. The dashboard leaves that program alone. To take the link back, turn phone access off and on in Settings → Access on this PC.`,
      };
    case 'funnel':
      return {
        title: 'Tailscale Funnel is on for your phone link',
        body: `Funnel puts your phone link's address on the public internet${target}, so the dashboard won't put its forward back there. Run "tailscale funnel reset" in a terminal on this PC, then turn phone access off and on in Settings → Access.`,
      };
    case 'renamed':
      return {
        title: "This PC's name in Tailscale changed",
        body: `${!forAlert && forward.target ? `This PC is now ${forward.target} in Tailscale` : "This PC has a new name in Tailscale"}, so your phone link has changed. Turn phone access off and on in Settings → Access on this PC to get the new link.`,
      };
    case 'failed':
      return {
        title: "Phone access is down: Tailscale's forward couldn't be put back",
        body: [
          `Tailscale's forward for your phone link ${forward.target ? `points at ${forward.target}, where nothing answers` : 'is gone'}, and putting it back didn't work.`,
          forAlert ? '' : (forward.error ?? ''),
          forAlert ? 'Turn phone access off and on in Settings → Access on this PC; the dashboard there says what Tailscale answered.' : 'Turn phone access off and on in Settings → Access on this PC.',
        ]
          .filter(Boolean)
          .join(' '),
      };
  }
}
