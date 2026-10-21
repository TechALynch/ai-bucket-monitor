import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type { UpdateInfo } from '../../../shared/types.ts';
import { ApiError } from '../../lib/api.ts';
import { formatWhen } from '../../lib/format.ts';
import { APP_VERSION, projectLinks, PUBLISHER, settingsApi } from '../../lib/settingsApi.ts';
import { Button, Notice } from '../ui.tsx';
import { ExtLink, Panel, PanelRow } from './primitives.tsx';

function UpdateResult({ info, now }: { info: UpdateInfo; now: Date }) {
  const checked = `Checked ${formatWhen(info.checkedAt, now)}.`;
  if (info.error || info.upToDate === null) {
    return (
      <Notice tone="error">
        Could not check for updates: {info.error ?? 'GitHub did not say which version is newest.'} {checked}
      </Notice>
    );
  }
  if (info.upToDate) {
    return (
      <Notice tone="success">
        You have the newest version ({info.currentVersion}). {checked}
      </Notice>
    );
  }
  return (
    <Notice tone="info">
      <span className="font-medium text-ink">A newer version is available: {info.latestVersion ?? 'unknown'}.</span> You have {info.currentVersion}.{' '}
      {info.url && <ExtLink href={info.url}>Open the release page</ExtLink>}{' '}
      <span className="text-ink-3">{checked}</span>
    </Notice>
  );
}

export function AboutSection({ laptop, now }: { laptop: boolean; now: Date }) {
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = async () => {
    setBusy(true);
    setError(null);
    try {
      setUpdate(await settingsApi.checkForUpdate());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not check for updates.');
    } finally {
      setBusy(false);
    }
  };

  const links = projectLinks(update?.url);

  return (
    <div className="grid gap-4">
      <Panel testId="about-app">
        <PanelRow>
          <dl className="grid gap-1.5 text-[13.5px]">
            <div className="grid gap-x-3 sm:grid-cols-[minmax(110px,34%)_1fr]">
              <dt className="text-ink-3">Version</dt>
              <dd className="text-ink" data-testid="app-version">
                {APP_VERSION}
              </dd>
            </div>
            <div className="grid gap-x-3 sm:grid-cols-[minmax(110px,34%)_1fr]">
              <dt className="text-ink-3">Published by</dt>
              <dd className="text-ink">{PUBLISHER}</dd>
            </div>
            <div className="grid gap-x-3 sm:grid-cols-[minmax(110px,34%)_1fr]">
              <dt className="text-ink-3">License</dt>
              <dd className="text-ink">MIT</dd>
            </div>
          </dl>
          <p className="mt-2.5 text-[12.5px] leading-relaxed text-ink-3">
            Not affiliated with, endorsed by or sponsored by Anthropic, OpenAI, Google or xAI. Claude, ChatGPT, Codex, Gemini, Antigravity and Grok
            are trademarks of their owners, named here only to identify the services this app reads; the symbols beside them are
            generic icons, not their logos.
          </p>
        </PanelRow>
        <PanelRow>
          <h4 className="text-[14px] font-semibold text-ink">Updates</h4>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-3">
            This contacts GitHub only when you press the button. Nothing is downloaded or installed; you get a link to the release page.
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button size="sm" busy={busy} disabled={!laptop} icon={<RefreshCw className="size-3.5" aria-hidden />} onClick={() => void check()} data-testid="check-updates">
              Check for updates
            </Button>
            {!laptop && <span className="text-[12.5px] text-ink-3">Checking for updates is done on the laptop itself.</span>}
          </div>
          {error && (
            <div className="mt-3">
              <Notice tone="error">{error}</Notice>
            </div>
          )}
          {update && (
            <div className="mt-3" data-testid="update-result">
              <UpdateResult info={update} now={now} />
            </div>
          )}
        </PanelRow>
        {links && (
          <PanelRow>
            <h4 className="text-[14px] font-semibold text-ink">Project</h4>
            <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[13.5px]" aria-label="Project links">
              <li>
                <ExtLink href={links.repository}>Source code</ExtLink>
              </li>
              <li>
                <ExtLink href={links.release}>Release notes</ExtLink>
              </li>
              <li>
                <ExtLink href={links.license}>License (MIT)</ExtLink>
              </li>
              <li>
                <ExtLink href={links.security}>Security policy</ExtLink>
              </li>
            </ul>
          </PanelRow>
        )}
      </Panel>

      <div className="rounded-xl border border-line px-4 py-3.5">
        <h4 className="text-[14px] font-semibold text-ink">Privacy</h4>
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink-2">
          Nothing is sent anywhere except each provider's own tools, and, only when you press Check for updates, GitHub. There is no
          account with the publisher, no analytics and no tracking. Your readings, history and settings stay on this PC.
        </p>
      </div>
    </div>
  );
}
