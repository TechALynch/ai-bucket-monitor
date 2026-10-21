// Where each provider card goes in the Overview grid. Pure (no DOM), so it can be tested under
// Node; masonry.ts measures the cards and applies the result.

export interface Placement {
  col: number;
  span: number;
  /** Offset from the top of the grid, in pixels. */
  top: number;
  height: number;
}

/**
 * Places the cards in order, each in the shortest column (the leftmost on a tie), so a short card
 * never leaves a hole beside a tall one. Expanded cards (`stretch`) that start on the same line
 * are made equally tall, so a plain row of cards looks like an ordinary grid. The last card widens
 * into any empty columns to its right instead of sitting next to a gap.
 */
export function packCards(heights: readonly number[], stretch: readonly boolean[], cols: number, gap: number): Placement[] {
  const bottoms = new Array<number>(Math.max(1, Math.floor(cols))).fill(0);
  const out: Placement[] = [];
  const settle = (p: Placement) => {
    for (let c = p.col; c < p.col + p.span; c++) bottoms[c] = p.top + p.height + gap;
  };
  for (let k = 0; k < heights.length; k++) {
    let col = 0;
    for (let c = 1; c < bottoms.length; c++) if (bottoms[c]! < bottoms[col]!) col = c;
    const top = bottoms[col]!;
    let span = 1;
    if (k === heights.length - 1) while (col + span < bottoms.length && bottoms[col + span]! <= top) span++;
    const p: Placement = { col, span, top, height: Math.max(1, Math.ceil(heights[k]!)) };
    out.push(p);
    settle(p);
    if (stretch[k]) {
      const line = out.filter((q, j) => stretch[j] && q.top === top);
      if (line.length > 1) {
        const tallest = Math.max(...line.map((q) => q.height));
        for (const q of line) {
          q.height = tallest;
          settle(q);
        }
      }
    }
  }
  return out;
}

/** How many columns the grid offers for this many cards at its widest: never more columns than cards. */
export function columnClass(count: number): string {
  if (count <= 1) return '[--cols:1]';
  if (count === 2) return '[--cols:1] md:[--cols:2]';
  return '[--cols:1] md:[--cols:2] xl:[--cols:3]';
}
