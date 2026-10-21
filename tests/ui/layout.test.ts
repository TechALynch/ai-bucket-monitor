import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LAYOUT,
  LAYOUT_VERSION,
  arrange,
  isDefaultLayout,
  moveProvider,
  parseLayout,
  resolveLayout,
  serializeLayout,
  setBucketHidden,
  setCollapsed,
  setFocus,
  setOrder,
  setProviderHidden,
  showAllProviders,
  type DashboardLayout,
} from '../../src/lib/layout.ts';

const PRESENT = ['claude', 'openai', 'gemini'] as const;

const providers = [
  { provider: 'claude' as const, allowances: [{ id: 'claude.five_hour' }, { id: 'claude.seven_day' }] },
  { provider: 'openai' as const, allowances: [{ id: 'openai.codex.300' }, { id: 'openai.codex.10080' }, { id: 'openai.credits' }] },
  { provider: 'gemini' as const, allowances: [{ id: 'gemini.five_hour' }, { id: 'gemini.weekly' }] },
];

const layout = (over: Partial<DashboardLayout>): DashboardLayout => ({ ...DEFAULT_LAYOUT, ...over });

describe('reading a saved layout', () => {
  it('starts from the default layout when nothing is saved', () => {
    expect(parseLayout(null)).toEqual({ layout: DEFAULT_LAYOUT, status: 'empty' });
    expect(parseLayout('')).toEqual({ layout: DEFAULT_LAYOUT, status: 'empty' });
  });

  it('round-trips a layout', () => {
    const l = layout({
      order: ['gemini', 'claude'],
      hiddenProviders: ['openai'],
      hiddenBuckets: ['claude.five_hour'],
      collapsed: ['gemini'],
      focus: { provider: 'claude', bucket: 'claude.seven_day' },
    });
    const stored = serializeLayout(l);
    expect(JSON.parse(stored).v).toBe(LAYOUT_VERSION);
    expect(parseLayout(stored)).toEqual({ layout: l, status: 'ok' });
  });

  it('falls back to the default layout for anything it cannot read', () => {
    for (const raw of ['{', 'null', '[]', '"text"', '42', '{}', '{"v":0}', '{"v":"1"}', '{"v":1.5}']) {
      const r = parseLayout(raw);
      expect(r.layout, raw).toEqual(DEFAULT_LAYOUT);
      expect(r.status, raw).toBe('invalid');
    }
  });

  it('does not guess at a layout saved by a newer version', () => {
    expect(parseLayout(JSON.stringify({ v: LAYOUT_VERSION + 1, order: ['gemini'] }))).toEqual({ layout: DEFAULT_LAYOUT, status: 'newer' });
  });

  it('keeps the usable parts of a damaged layout and drops the rest', () => {
    const r = parseLayout(
      JSON.stringify({
        v: 1,
        order: ['gemini', 7, '', 'gemini', 'claude', 'has space', 'x'.repeat(201), '​zero-width'],
        hiddenProviders: 'openai',
        hiddenBuckets: [null, 'openai.credits', { id: 'x' }],
        collapsed: ['claude'],
        focus: { provider: 'claude', bucket: 12 },
      }),
    );
    expect(r.status).toBe('repaired');
    expect(r.layout).toEqual({
      order: ['gemini', 'claude'],
      hiddenProviders: [],
      hiddenBuckets: ['openai.credits'],
      collapsed: ['claude'],
      focus: { provider: 'claude', bucket: null },
    });
  });

  it('drops a focus without a provider', () => {
    for (const focus of ['claude', { bucket: 'claude.five_hour' }, [], { provider: '' }]) {
      const r = parseLayout(JSON.stringify({ v: 1, focus }));
      expect(r.layout.focus).toBeNull();
      expect(r.status).toBe('repaired');
    }
  });

  it('accepts bucket ids with the punctuation provider tools use', () => {
    const ids = ['openai.gpt-6-astra.300', 'gemini.claude_and_gpt_models', 'manual.0b9c7a52-3c1e-4f7e-9d43-8f1a2b3c4d5e', 'openai.codex.spend_control'];
    expect(parseLayout(JSON.stringify({ v: 1, hiddenBuckets: ids })).layout.hiddenBuckets).toEqual(ids);
  });

  it('caps very long lists', () => {
    const many = Array.from({ length: 1000 }, (_, i) => `b${i}`);
    const r = parseLayout(JSON.stringify({ v: 1, hiddenBuckets: many, order: many }));
    expect(r.layout.hiddenBuckets).toHaveLength(300);
    expect(r.layout.order).toHaveLength(32);
    expect(r.status).toBe('repaired');
  });
});

describe('order', () => {
  it('uses the usual order by default', () => {
    expect(arrange(DEFAULT_LAYOUT, PRESENT)).toEqual(['claude', 'openai', 'gemini']);
  });

  it('follows the saved order and adds a provider that was never placed at the end', () => {
    expect(arrange(layout({ order: ['gemini', 'claude'] }), PRESENT)).toEqual(['gemini', 'claude', 'openai']);
    expect(arrange(layout({ order: ['gemini', 'claude', 'openai'] }), [...PRESENT, 'grok'])).toEqual(['gemini', 'claude', 'openai', 'grok']);
  });

  it('ignores saved providers that are not present, but keeps them for later', () => {
    const l = layout({ order: ['grok', 'gemini', 'claude', 'openai'] });
    expect(arrange(l, PRESENT)).toEqual(['gemini', 'claude', 'openai']);
    const moved = moveProvider(l, PRESENT, 'openai', 0);
    expect(arrange(moved, PRESENT)).toEqual(['openai', 'gemini', 'claude']);
    expect(moved.order).toContain('grok');
    expect(arrange(moved, [...PRESENT, 'grok'])).toEqual(['openai', 'gemini', 'claude', 'grok']);
  });

  it('moves a provider and clamps the target position', () => {
    expect(arrange(moveProvider(DEFAULT_LAYOUT, PRESENT, 'claude', 1), PRESENT)).toEqual(['openai', 'claude', 'gemini']);
    expect(arrange(moveProvider(DEFAULT_LAYOUT, PRESENT, 'gemini', -5), PRESENT)).toEqual(['gemini', 'claude', 'openai']);
    expect(arrange(moveProvider(DEFAULT_LAYOUT, PRESENT, 'claude', 99), PRESENT)).toEqual(['openai', 'gemini', 'claude']);
    expect(moveProvider(DEFAULT_LAYOUT, PRESENT, 'claude', 0)).toBe(DEFAULT_LAYOUT);
    expect(moveProvider(DEFAULT_LAYOUT, PRESENT, 'grok', 0)).toBe(DEFAULT_LAYOUT);
  });

  it('takes the order of a finished drag', () => {
    expect(arrange(setOrder(DEFAULT_LAYOUT, PRESENT, ['gemini', 'openai', 'claude']), PRESENT)).toEqual(['gemini', 'openai', 'claude']);
    // A provider the drag didn't know about is not lost.
    expect(arrange(setOrder(DEFAULT_LAYOUT, PRESENT, ['gemini', 'claude']), PRESENT)).toEqual(['gemini', 'claude', 'openai']);
  });
});

describe('what the Overview shows', () => {
  it('shows everything by default', () => {
    const r = resolveLayout(DEFAULT_LAYOUT, providers);
    expect(r.visible).toEqual(['claude', 'openai', 'gemini']);
    expect(r.hidden).toEqual([]);
    expect(r.partial).toBe(false);
    expect(r.bucketShown('openai', 'openai.credits')).toBe(true);
  });

  it('hides providers and buckets, and says the view is partial', () => {
    let l = setProviderHidden(DEFAULT_LAYOUT, 'openai', true);
    l = setBucketHidden(l, 'claude.five_hour', true);
    const r = resolveLayout(l, providers);
    expect(r.visible).toEqual(['claude', 'gemini']);
    expect(r.ordered).toEqual(['claude', 'openai', 'gemini']);
    expect(r.hidden).toEqual(['openai']);
    expect(r.bucketShown('claude', 'claude.five_hour')).toBe(false);
    expect(r.bucketShown('claude', 'claude.seven_day')).toBe(true);
    expect(r.hiddenBucketsOf('claude')).toEqual(['claude.five_hour']);
    expect(r.partial).toBe(true);
  });

  it('shows a bucket it has never seen, even when others are hidden', () => {
    const l = setBucketHidden(DEFAULT_LAYOUT, 'openai.codex.300', true);
    const withNew = providers.map((p) => (p.provider === 'openai' ? { ...p, allowances: [...p.allowances, { id: 'openai.gpt-6-astra.300' }] } : p));
    const r = resolveLayout(l, withNew);
    expect(r.bucketShown('openai', 'openai.gpt-6-astra.300')).toBe(true);
    expect(r.bucketShown('openai', 'openai.codex.300')).toBe(false);
  });

  it('keeps a hidden bucket hidden while it is not reported, and when it comes back', () => {
    const l = setBucketHidden(DEFAULT_LAYOUT, 'openai.credits', true);
    const without = providers.map((p) => (p.provider === 'openai' ? { ...p, allowances: p.allowances.filter((a) => a.id !== 'openai.credits') } : p));
    expect(resolveLayout(l, without).hiddenBucketsOf('openai')).toEqual([]);
    expect(resolveLayout(l, without).partial).toBe(false);
    expect(l.hiddenBuckets).toEqual(['openai.credits']);
    expect(resolveLayout(l, providers).bucketShown('openai', 'openai.credits')).toBe(false);
  });

  it('a provider focus shows only that provider, and undoing it restores the layout as it was', () => {
    const before = setBucketHidden(setProviderHidden(DEFAULT_LAYOUT, 'gemini', true), 'claude.five_hour', true);
    const focused = setFocus(before, { provider: 'openai', bucket: null });
    const r = resolveLayout(focused, providers);
    expect(r.visible).toEqual(['openai']);
    expect(r.focus).toEqual({ provider: 'openai', bucket: null, found: true });
    expect(r.partial).toBe(true);
    expect(setFocus(focused, null)).toEqual(before);
  });

  it('a bucket focus shows only that bucket, even a hidden one', () => {
    const l = setFocus(setBucketHidden(DEFAULT_LAYOUT, 'claude.seven_day', true), { provider: 'claude', bucket: 'claude.seven_day' });
    const r = resolveLayout(l, providers);
    expect(r.visible).toEqual(['claude']);
    expect(r.bucketShown('claude', 'claude.seven_day')).toBe(true);
    expect(r.bucketShown('claude', 'claude.five_hour')).toBe(false);
  });

  it('a focus on something that is not reported shows nothing and says so', () => {
    const r = resolveLayout(setFocus(DEFAULT_LAYOUT, { provider: 'claude', bucket: 'manual.gone' }), providers);
    expect(r.visible).toEqual([]);
    expect(r.focus?.found).toBe(false);
    expect(resolveLayout(setFocus(DEFAULT_LAYOUT, { provider: 'grok', bucket: null }), providers).focus?.found).toBe(false);
  });

  it('hiding the focused provider or bucket ends the focus', () => {
    const f = setFocus(DEFAULT_LAYOUT, { provider: 'claude', bucket: 'claude.five_hour' });
    expect(setBucketHidden(f, 'claude.five_hour', true).focus).toBeNull();
    expect(setBucketHidden(f, 'claude.seven_day', true).focus).not.toBeNull();
    expect(setProviderHidden(f, 'claude', true).focus).toBeNull();
    expect(setProviderHidden(f, 'openai', true).focus).not.toBeNull();
  });

  it('everything hidden shows nothing; "show all" brings the providers back and keeps the rest', () => {
    let l = DEFAULT_LAYOUT;
    for (const id of PRESENT) l = setProviderHidden(l, id, true);
    l = setCollapsed(moveProvider(l, PRESENT, 'gemini', 0), 'claude', true);
    expect(resolveLayout(l, providers).visible).toEqual([]);
    const shown = showAllProviders(l);
    expect(resolveLayout(shown, providers).visible).toEqual(['gemini', 'claude', 'openai']);
    expect(shown.collapsed).toEqual(['claude']);
  });

  it('collapsing does not change what is shown', () => {
    const l = setCollapsed(DEFAULT_LAYOUT, 'openai', true);
    expect(resolveLayout(l, providers).visible).toEqual(['claude', 'openai', 'gemini']);
    expect(resolveLayout(l, providers).partial).toBe(false);
    expect(setCollapsed(l, 'openai', false).collapsed).toEqual([]);
  });

  it('knows the default layout', () => {
    expect(isDefaultLayout(DEFAULT_LAYOUT)).toBe(true);
    expect(isDefaultLayout(setCollapsed(DEFAULT_LAYOUT, 'openai', true))).toBe(false);
    expect(isDefaultLayout(setCollapsed(setCollapsed(DEFAULT_LAYOUT, 'openai', true), 'openai', false))).toBe(true);
  });
});
