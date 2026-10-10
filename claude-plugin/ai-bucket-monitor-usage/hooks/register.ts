// AI Bucket Monitor — Claude Code usage recorder.
//
// Claude Code measures the session after each turn and reports the account's plan
// rate-limit windows (`five_hour`, `seven_day`), the same figures as the status line.
// This mod writes those figures, and nothing else, to the dashboard's data folder.
// Unlike a status-line command, mods also run in the Claude desktop app's Code tab.
// It makes no network or model requests.

import type { Engine, Register, SessionRateLimit } from 'claude-code'

const KINDS = new Set(['five_hour', 'seven_day', 'spend_limit'])

interface Window {
  used_percentage: number
  resets_at: number | null
  observed_at: string
}

/**
 * The dashboard's file for Claude readings, found the way the dashboard finds its data
 * folder: ABM_DATA_DIR when set, otherwise %LOCALAPPDATA%\AIBucketMonitor. '' when unknown.
 */
async function targetFile($: Engine): Promise<string> {
  let dir = ((await $.env.get('ABM_DATA_DIR')) ?? '').trim()
  if (!dir) {
    const local = await $.env.get('LOCALAPPDATA')
    if (local) dir = `${local}/AIBucketMonitor`
  }
  dir = dir.replace(/\\/g, '/').replace(/\/+$/, '')
  return dir ? `${dir}/claude/rate-limits.json` : ''
}

async function record($: Engine, limits: readonly SessionRateLimit[]): Promise<void> {
  const useful = limits.filter(l => KINDS.has(l.kind) && Number.isFinite(l.percentUsed))
  if (useful.length === 0) return
  const file = await targetFile($)
  if (!file) return
  let windows: Record<string, Window> = {}
  try {
    const prev = JSON.parse(await $.fs.read(file)) as { windows?: Record<string, Window> }
    if (prev && typeof prev.windows === 'object' && prev.windows) windows = { ...prev.windows }
  } catch {
    // First reading, or an unreadable file: start fresh.
  }
  const observedAt = new Date(await $.clock.now()).toISOString()
  for (const l of useful) {
    const reset = l.resetsAt ? Date.parse(l.resetsAt) : NaN
    windows[l.kind] = {
      used_percentage: l.percentUsed,
      resets_at: Number.isFinite(reset) ? Math.floor(reset / 1000) : null,
      observed_at: observedAt,
    }
  }
  let claudeVersion: string | null = null
  try {
    claudeVersion = (await $.session.version()).version
  } catch {
    claudeVersion = null
  }
  await $.fs.write(
    file,
    JSON.stringify({ schema: 1, updatedAt: observedAt, claudeVersion, source: 'claude-code-plugin', windows }, null, 2),
  )
}

async function recordCurrent($: Engine): Promise<void> {
  const usage = await $.session.usage()
  await record($, usage.rateLimits)
}

export const register: Register = on => {
  // After each turn the engine pushes the latest rate-limit figures.
  on('session.measure', async ($, e, next) => {
    try {
      await record($, e.rateLimits)
    } catch {
      // Never disturb the session because of the dashboard.
    }
    return next(e)
  })

  // On start, record whatever the engine already holds (empty before the first reply).
  on('session.start', async ($, e, next) => {
    const result = await next(e)
    try {
      await recordCurrent($)
    } catch {
      // ignore
    }
    return result
  })
}
