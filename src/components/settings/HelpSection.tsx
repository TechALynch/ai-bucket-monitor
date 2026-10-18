import { Bug, BookOpen, Lightbulb, ListChecks, ShieldAlert, type LucideIcon } from 'lucide-react';
import { APP_VERSION, helpLinks } from '../../lib/settingsApi.ts';
import { Panel, PanelRow } from './primitives.tsx';
import { ExternalLink } from 'lucide-react';

interface HelpItem {
  icon: LucideIcon;
  title: string;
  description: string;
  href: string;
  testId: string;
}

/**
 * Help & feedback: links to the project's GitHub issue forms, open bug reports, the documentation and
 * the security policy. Each one opens GitHub in the browser; nothing is sent from this app.
 */
export function HelpSection() {
  const links = helpLinks();
  if (!links) {
    return <p className="text-[13px] text-ink-3">This copy of the app doesn't say where the project lives, so there are no links to show.</p>;
  }
  const items: HelpItem[] = [
    {
      icon: Bug,
      title: 'Report a bug',
      description: `Something doesn't work as it should. The form asks for your version (${APP_VERSION}) and Windows version.`,
      href: links.reportBug,
      testId: 'help-report-bug',
    },
    {
      icon: Lightbulb,
      title: 'Request a feature',
      description: 'Suggest an improvement or something new.',
      href: links.requestFeature,
      testId: 'help-request-feature',
    },
    {
      icon: ListChecks,
      title: 'Known issues',
      description: 'Problems already reported. Add to one there instead of opening a new report.',
      href: links.knownIssues,
      testId: 'help-known-issues',
    },
    {
      icon: BookOpen,
      title: 'Documentation',
      description: 'Setup, signing in to each provider, phone access through Tailscale, and troubleshooting.',
      href: links.documentation,
      testId: 'help-documentation',
    },
    {
      icon: ShieldAlert,
      title: 'Report a security vulnerability',
      description: 'Privately, never in a public issue. The security policy explains how.',
      href: links.security,
      testId: 'help-security',
    },
  ];
  return (
    <div className="grid gap-4">
      <Panel testId="help-links">
        {items.map(({ icon: Icon, title, description, href, testId }) => (
          <PanelRow key={testId}>
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              data-testid={testId}
              className="group flex items-start gap-3 rounded-md outline-offset-4"
            >
              <span className="mt-0.5 inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-ink-3 group-hover:text-ink">
                <Icon className="size-4" aria-hidden />
              </span>
              <span className="min-w-0">
                <span className="flex items-center gap-1.5 text-[14px] font-semibold text-ink underline-offset-4 group-hover:underline">
                  {title}
                  <ExternalLink className="size-3.5 text-ink-3" aria-hidden />
                  <span className="sr-only">(opens GitHub in a new tab)</span>
                </span>
                <span className="mt-0.5 block text-[13px] leading-relaxed text-ink-3">{description}</span>
              </span>
            </a>
          </PanelRow>
        ))}
      </Panel>
      <div className="rounded-xl border border-line px-4 py-3.5 text-[13px] leading-relaxed text-ink-2">
        <h4 className="text-[14px] font-semibold text-ink">Before you post</h4>
        <p className="mt-1.5">
          These links open GitHub in your browser; this app sends nothing. Issues on GitHub are public, so leave out passwords, setup
          codes, tokens, your Tailscale account or tailnet name, addresses and e-mail addresses, and check screenshots for them too.
        </p>
      </div>
    </div>
  );
}
