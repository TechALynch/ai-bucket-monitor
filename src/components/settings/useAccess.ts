import { useCallback, useEffect, useState } from 'react';
import type { AccessInfo } from '../../../shared/types.ts';
import { api, ApiError } from '../../lib/api.ts';

/** How this PC is reachable (phone, Wi-Fi, no-password mode, remote edits). Reloaded each time the sheet opens. */
export function useAccess(open: boolean) {
  const [access, setAccess] = useState<AccessInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const reload = useCallback(async (fresh = false) => {
    try {
      setAccess(await api.access(fresh));
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : 'Could not read access settings.');
    }
  }, []);

  useEffect(() => {
    if (open) void reload();
  }, [open, reload]);

  return { access, loadError, reload };
}
