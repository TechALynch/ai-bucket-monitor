import { expect, mock, test } from 'claude-code/testing'
import type { Engine, On } from 'claude-code'

const NOW = Date.parse('2026-10-09T15:00:00Z')
const FILE = 'c:/users/t/appdata/local/aibucketmonitor/claude/rate-limits.json'
const LOCAL = { LOCALAPPDATA: 'C:\\Users\\T\\AppData\\Local' }

/** Paths come back in the platform's own spelling; compare them case- and slash-insensitively. */
const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase()

/** An in-memory filesystem, a fixed clock and environment, and an engine bottom for measure. */
function world(on: On, files: Map<string, string>, env: Record<string, string> = LOCAL) {
  mock.clock(on, { now: NOW })
  mock.env(on, env)
  on('fs.read', (_$, e) => {
    const text = files.get(norm(e.path))
    return text === undefined ? { deny: `ENOENT: ${e.path}` } : { value: text }
  })
  on('fs.write', (_$, e) => {
    files.set(norm(e.path), e.text)
    return { value: undefined }
  })
  on('session.measure', (_$, e) => ({ changed: e.changed }))
}

const measure = ($: Engine, rateLimits: { kind: string; percentUsed: number; resetsAt?: string }[]) =>
  $.session.measure({ context: { window: 200000, tokens: 1000, percent: 0.5 }, rateLimits, changed: ['rateLimits'] })

test('records the 5-hour and weekly windows in the dashboard format', async ($, on) => {
  const files = new Map<string, string>()
  world(on, files)
  await measure($, [
    { kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-10-09T18:00:00Z' },
    { kind: 'seven_day', percentUsed: 41, resetsAt: '2026-10-14T19:38:51Z' },
  ])
  const data = JSON.parse(files.get(FILE) ?? 'null')
  expect(data.source).toBe('claude-code-plugin')
  expect(typeof data.updatedAt).toBe('string')
  expect(data.windows.five_hour).toEqual({
    used_percentage: 23.5,
    resets_at: Date.parse('2026-10-09T18:00:00Z') / 1000,
    observed_at: '2026-10-09T15:00:00.000Z',
  })
  expect(data.windows.seven_day.used_percentage).toBe(41)
})

test('keeps a window the latest reading did not include, and writes nothing without readings', async ($, on) => {
  const files = new Map<string, string>()
  world(on, files)
  await measure($, [])
  expect(files.size).toBe(0)
  await measure($, [
    { kind: 'five_hour', percentUsed: 10 },
    { kind: 'seven_day', percentUsed: 20 },
  ])
  await measure($, [{ kind: 'five_hour', percentUsed: 12 }])
  const data = JSON.parse(files.get(FILE) ?? 'null')
  expect(data.windows.five_hour.used_percentage).toBe(12)
  expect(data.windows.five_hour.resets_at).toBe(null)
  expect(data.windows.seven_day.used_percentage).toBe(20)
})

test('honours ABM_DATA_DIR like the dashboard does', async ($, on) => {
  const files = new Map<string, string>()
  world(on, files, { ...LOCAL, ABM_DATA_DIR: 'D:\\Data\\ABM\\' })
  await measure($, [{ kind: 'seven_day', percentUsed: 5 }])
  expect([...files.keys()]).toEqual(['d:/data/abm/claude/rate-limits.json'])
})

test('writes nothing when no data folder can be found', async ($, on) => {
  const files = new Map<string, string>()
  world(on, files, {})
  await measure($, [{ kind: 'seven_day', percentUsed: 5 }])
  expect(files.size).toBe(0)
})
