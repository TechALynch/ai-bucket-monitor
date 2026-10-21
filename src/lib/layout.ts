// The Overview layout a person chose: the order of the provider cards, what is hidden or
// collapsed, and an optional "show only this" focus. It is presentation only. Nothing here changes
// what the monitor reads, how often it checks, or which alerts it raises.
//
// Everything here is pure (no DOM), so it can be tested under Node. The browser side is in
// useDashboardLayout.ts.

/** Browser storage key. Saved per browser and per address, like the theme. */
export const LAYOUT_STORAGE_KEY = 'abm.dashboardLayout';
export const LAYOUT_VERSION = 1;

export interface LayoutFocus {
  provider: string;
  /** An allowance id, or null to show the whole provider. */
  bucket: string | null;
}

export interface DashboardLayout {
  /** Provider ids in the order the person put them. Providers not listed follow, in their usual order. */
  order: string[];
  hiddenProviders: string[];
  /**
   * Allowance ids hidden from their card. Ids that are not reported right now are kept, so a bucket
   * that comes back later is still hidden. A bucket that was never seen before is always shown.
   */
  hiddenBuckets: string[];
  collapsed: string[];
  /** "Show only this": one provider, or one bucket of it. Undone with "Show everything". */
  focus: LayoutFocus | null;
}

export const DEFAULT_LAYOUT: DashboardLayout = Object.freeze({
  order: [],
  hiddenProviders: [],
  hiddenBuckets: [],
  collapsed: [],
  focus: null,
}) as DashboardLayout;

/** What was found in storage: nothing, a layout, one that needed fixing, or one that couldn't be used. */
export type LayoutLoadStatus = 'empty' | 'ok' | 'repaired' | 'invalid' | 'newer';

// Saved values are capped so a damaged or hand-edited entry can't make the page do much work.
const MAX_PROVIDERS = 32;
const MAX_BUCKETS = 300;
const MAX_ID = 200;
// Ids come from the providers' tools (Codex limit names, Antigravity group names), so anything
// printable is allowed. They are only ever compared, never used as markup or selectors.
const ID_RE = /^[^\s\p{Cc}\p{Cf}]+$/u;

const validId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID && ID_RE.test(v);

function cleanIds(raw: unknown, max: number): { ids: string[]; dropped: boolean } {
  if (raw === undefined) return { ids: [], dropped: false };
  if (!Array.isArray(raw)) return { ids: [], dropped: true };
  const ids = [...new Set(raw.filter(validId))];
  return { ids: ids.slice(0, max), dropped: ids.length !== raw.length || ids.length > max };
}

function cleanFocus(raw: unknown): { focus: LayoutFocus | null; dropped: boolean } {
  if (raw === undefined || raw === null) return { focus: null, dropped: false };
  const f = raw as Record<string, unknown>;
  if (typeof raw !== 'object' || Array.isArray(raw) || !validId(f.provider)) return { focus: null, dropped: true };
  if (f.bucket === undefined || f.bucket === null) return { focus: { provider: f.provider, bucket: null }, dropped: false };
  if (!validId(f.bucket)) return { focus: { provider: f.provider, bucket: null }, dropped: true };
  return { focus: { provider: f.provider, bucket: f.bucket }, dropped: false };
}

/** Reads a stored layout. Anything it can't use falls back to the default layout. */
export function parseLayout(raw: string | null): { layout: DashboardLayout; status: LayoutLoadStatus } {
  if (raw === null || raw === '') return { layout: DEFAULT_LAYOUT, status: 'empty' };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { layout: DEFAULT_LAYOUT, status: 'invalid' };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { layout: DEFAULT_LAYOUT, status: 'invalid' };
  const d = data as Record<string, unknown>;
  if (typeof d.v === 'number' && Number.isInteger(d.v) && d.v > LAYOUT_VERSION) return { layout: DEFAULT_LAYOUT, status: 'newer' };
  if (d.v !== LAYOUT_VERSION) return { layout: DEFAULT_LAYOUT, status: 'invalid' };
  const order = cleanIds(d.order, MAX_PROVIDERS);
  const hiddenProviders = cleanIds(d.hiddenProviders, MAX_PROVIDERS);
  const hiddenBuckets = cleanIds(d.hiddenBuckets, MAX_BUCKETS);
  const collapsed = cleanIds(d.collapsed, MAX_PROVIDERS);
  const focus = cleanFocus(d.focus);
  const dropped = order.dropped || hiddenProviders.dropped || hiddenBuckets.dropped || collapsed.dropped || focus.dropped;
  return {
    layout: { order: order.ids, hiddenProviders: hiddenProviders.ids, hiddenBuckets: hiddenBuckets.ids, collapsed: collapsed.ids, focus: focus.focus },
    status: dropped ? 'repaired' : 'ok',
  };
}

export function serializeLayout(layout: DashboardLayout): string {
  return JSON.stringify({ v: LAYOUT_VERSION, ...layout });
}

export function isDefaultLayout(layout: DashboardLayout): boolean {
  return (
    layout.order.length === 0 &&
    layout.hiddenProviders.length === 0 &&
    layout.hiddenBuckets.length === 0 &&
    layout.collapsed.length === 0 &&
    layout.focus === null
  );
}

/**
 * The providers that are present, in the order the person chose. A provider they never placed (a
 * new one, for example) keeps its usual position relative to the others' usual order, at the end.
 */
export function arrange<P extends string>(layout: DashboardLayout, present: readonly P[]): P[] {
  const have = new Set<string>(present);
  const placed = layout.order.filter((id): id is P => have.has(id));
  const seen = new Set<string>(placed);
  return [...placed, ...present.filter((id) => !seen.has(id))];
}

/** Moves one provider to a new position among the present ones. Saved ids not present now keep their place at the end. */
export function moveProvider(layout: DashboardLayout, present: readonly string[], id: string, toIndex: number): DashboardLayout {
  const current = arrange(layout, present);
  const from = current.indexOf(id);
  if (from < 0) return layout;
  const to = Math.max(0, Math.min(current.length - 1, toIndex));
  if (to === from) return layout;
  const next = [...current];
  next.splice(from, 1);
  next.splice(to, 0, id);
  const absent = layout.order.filter((p) => !present.includes(p));
  return { ...layout, order: [...next, ...absent] };
}

/** Puts the present providers in exactly this order (a finished drag). */
export function setOrder(layout: DashboardLayout, present: readonly string[], ordered: readonly string[]): DashboardLayout {
  const want = ordered.filter((id) => present.includes(id));
  const rest = present.filter((id) => !want.includes(id));
  const absent = layout.order.filter((p) => !present.includes(p));
  return { ...layout, order: [...want, ...rest, ...absent] };
}

function toggle(list: string[], id: string, on: boolean): string[] {
  const has = list.includes(id);
  if (on === has) return list;
  return on ? [...list, id] : list.filter((x) => x !== id);
}

export function setProviderHidden(layout: DashboardLayout, id: string, hidden: boolean): DashboardLayout {
  // Hiding the provider that is in focus ends the focus: otherwise nothing would change on screen.
  const focus = hidden && layout.focus?.provider === id ? null : layout.focus;
  return { ...layout, hiddenProviders: toggle(layout.hiddenProviders, id, hidden), focus };
}

export function setBucketHidden(layout: DashboardLayout, bucketId: string, hidden: boolean): DashboardLayout {
  const focus = hidden && layout.focus?.bucket === bucketId ? null : layout.focus;
  return { ...layout, hiddenBuckets: toggle(layout.hiddenBuckets, bucketId, hidden).slice(-MAX_BUCKETS), focus };
}

export function setCollapsed(layout: DashboardLayout, id: string, collapsed: boolean): DashboardLayout {
  return { ...layout, collapsed: toggle(layout.collapsed, id, collapsed) };
}

export function setFocus(layout: DashboardLayout, focus: LayoutFocus | null): DashboardLayout {
  return { ...layout, focus };
}

/** Shows every provider again (the way out when everything is hidden). Order and collapsed cards stay. */
export function showAllProviders(layout: DashboardLayout): DashboardLayout {
  return { ...layout, hiddenProviders: [], focus: null };
}

export interface LayoutSubject<P extends string> {
  provider: P;
  allowances: readonly { id: string }[];
}

export interface ResolvedLayout<P extends string> {
  /** Every present provider, in order (Customize shows hidden ones too). */
  ordered: P[];
  /** What the Overview shows right now, in order. */
  visible: P[];
  /** Present providers hidden by the person (not counting a focus). */
  hidden: P[];
  /** The focus, when one is set: whether its provider and bucket are reported right now. */
  focus: (LayoutFocus & { found: boolean }) | null;
  /** Whether a bucket of a visible provider is shown on its card. */
  bucketShown: (provider: string, bucketId: string) => boolean;
  /** Hidden buckets of this provider that are reported right now, in the card's order. */
  hiddenBucketsOf: (provider: string) => string[];
  /** Something is hidden or a focus is set, so the Overview shows only part of what is monitored. */
  partial: boolean;
}

/** Works out what the Overview shows for this layout and these providers. */
export function resolveLayout<P extends string>(layout: DashboardLayout, providers: readonly LayoutSubject<P>[]): ResolvedLayout<P> {
  const byId = new Map<string, LayoutSubject<P>>(providers.map((p) => [p.provider, p]));
  const ordered = arrange(
    layout,
    providers.map((p) => p.provider),
  );
  const hiddenSet = new Set(layout.hiddenProviders);
  const hiddenBuckets = new Set(layout.hiddenBuckets);
  const hidden = ordered.filter((id) => hiddenSet.has(id));

  let focus: ResolvedLayout<P>['focus'] = null;
  if (layout.focus) {
    const subject = byId.get(layout.focus.provider);
    const found = Boolean(subject && (layout.focus.bucket === null || subject.allowances.some((a) => a.id === layout.focus!.bucket)));
    focus = { ...layout.focus, found };
  }

  const visible = focus ? (focus.found ? ordered.filter((id) => id === focus!.provider) : []) : ordered.filter((id) => !hiddenSet.has(id));

  const bucketShown = (provider: string, bucketId: string) => {
    if (focus && focus.provider === provider && focus.bucket !== null) return bucketId === focus.bucket;
    return !hiddenBuckets.has(bucketId);
  };
  const hiddenBucketsOf = (provider: string) => (byId.get(provider)?.allowances ?? []).map((a) => a.id).filter((id) => hiddenBuckets.has(id));

  const anyBucketHidden = visible.some((id) => (byId.get(id)?.allowances ?? []).some((a) => !bucketShown(id, a.id)));
  return {
    ordered,
    visible,
    hidden,
    focus,
    bucketShown,
    hiddenBucketsOf,
    partial: focus !== null || hidden.length > 0 || anyBucketHidden,
  };
}
