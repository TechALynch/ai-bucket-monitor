import { describe, expect, it } from 'vitest';
import { columnClass, packCards, type Placement } from '../../src/lib/pack.ts';

const GAP = 19;

/** No two placements share a pixel of the same column. */
function noOverlap(plan: Placement[]) {
  for (let i = 0; i < plan.length; i++) {
    for (let j = i + 1; j < plan.length; j++) {
      const a = plan[i]!;
      const b = plan[j]!;
      const cols = a.col < b.col + b.span && b.col < a.col + a.span;
      const rows = a.top < b.top + b.height && b.top < a.top + a.height;
      expect(cols && rows, `cards ${i} and ${j} overlap`).toBe(false);
    }
  }
}

describe('packing the provider cards', () => {
  it('a row of expanded cards shares one height, like a plain grid', () => {
    const plan = packCards([600, 700, 650], [true, true, true], 3, GAP);
    expect(plan.map((p) => [p.col, p.top, p.height])).toEqual([
      [0, 0, 700],
      [1, 0, 700],
      [2, 0, 700],
    ]);
  });

  it('puts the next card under a short collapsed one instead of leaving a hole', () => {
    // Two columns: Claude collapsed, OpenAI tall, Gemini expanded.
    const plan = packCards([200, 700, 600], [false, true, true], 2, GAP);
    expect(plan[0]).toEqual({ col: 0, span: 1, top: 0, height: 200 });
    expect(plan[1]).toEqual({ col: 1, span: 1, top: 0, height: 700 });
    expect(plan[2]).toEqual({ col: 0, span: 1, top: 200 + GAP, height: 600 });
    noOverlap(plan);
  });

  it('does not stretch a collapsed card to its neighbours', () => {
    const plan = packCards([700, 180, 650], [true, false, true], 3, GAP);
    expect(plan[1]!.height).toBe(180);
    expect(plan[0]!.height).toBe(700);
    expect(plan[2]!.height).toBe(700);
  });

  it('widens a card left alone on the last line into the empty columns', () => {
    const two = packCards([600, 640, 500], [true, true, true], 2, GAP);
    expect(two[2]).toEqual({ col: 0, span: 2, top: 640 + GAP, height: 500 });
    const three = packCards([600, 600, 600, 300, 400], [true, true, true, true, true], 3, GAP);
    expect(three[3]).toMatchObject({ col: 0, span: 1 });
    expect(three[4]).toMatchObject({ col: 1, span: 2 });
    // The two on the last line share a height.
    expect(three[3]!.height).toBe(400);
    noOverlap(three);
  });

  it('never widens a card that has something beside it', () => {
    const plan = packCards([200, 700, 600], [false, true, true], 2, GAP);
    expect(plan[2]!.span).toBe(1);
  });

  it('handles one column, one card and no cards', () => {
    expect(packCards([300, 200], [true, true], 1, GAP).map((p) => p.top)).toEqual([0, 300 + GAP]);
    expect(packCards([300], [true], 3, GAP)).toEqual([{ col: 0, span: 3, top: 0, height: 300 }]);
    expect(packCards([], [], 3, GAP)).toEqual([]);
    expect(packCards([0.4], [false], 0, GAP)).toEqual([{ col: 0, span: 1, top: 0, height: 1 }]);
  });

  it('keeps any mix of heights free of overlaps', () => {
    for (let seed = 1; seed <= 200; seed++) {
      let x = seed;
      const rnd = () => ((x = (x * 48271) % 2147483647) / 2147483647);
      const n = 1 + Math.floor(rnd() * 7);
      const heights = Array.from({ length: n }, () => 80 + Math.floor(rnd() * 700));
      const stretch = heights.map(() => rnd() > 0.4);
      const cols = 1 + Math.floor(rnd() * 3);
      const plan = packCards(heights, stretch, cols, GAP);
      noOverlap(plan);
      plan.forEach((p, i) => {
        expect(p.height).toBeGreaterThanOrEqual(Math.ceil(heights[i]!));
        expect(p.col + p.span).toBeLessThanOrEqual(cols);
      });
    }
  });

  it('never offers more columns than there are cards', () => {
    expect(columnClass(1)).toBe('[--cols:1]');
    expect(columnClass(2)).not.toContain('xl:');
    expect(columnClass(3)).toContain('xl:[--cols:3]');
  });
});
