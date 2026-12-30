import { ridgeColors, sportColors } from '@/constants/Colors';
import { columnOn, ridge, svgPoints, type RecapWeek } from '@/lib/recapRidge';

const size = { width: 360, rise: 280, ground: 56 };
const week = (bjj = 0, strength = 0, running = 0): RecapWeek => ({
  start: '2026-08-03',
  bjj_min: bjj,
  strength_min: strength,
  running_min: running,
});
/** A repeatable uneven year. */
const year = (n: number) =>
  Array.from({ length: n }, (_, i) => week((i * 137) % 301, (i * 53) % 181, i % 4 === 0 ? 30 : 0));

const heights = (weeks: RecapWeek[]) => {
  const r = ridge(weeks, size)!;
  return r.columns.map((c) => r.groundY - c.y);
};

describe('ridge', () => {
  it.each([3, 6, 12, 22, 53])(
    'draws %i weeks inside its box with the biggest week highest',
    (n) => {
      const weeks = year(n);
      const r = ridge(weeks, size)!;
      const totals = weeks.map((w) => w.bjj_min + w.strength_min + w.running_min);
      const biggest = totals.indexOf(Math.max(...totals));

      expect(r.columns).toHaveLength(n);
      expect(r.peak.index).toBe(biggest);
      expect(r.groundY - r.peak.y).toBeCloseTo(size.rise);
      expect(Math.min(...r.columns.map((c) => c.y))).toBeCloseTo(r.peak.y);
      for (const layer of r.layers) {
        for (const p of layer.points) {
          expect(p.x).toBeGreaterThanOrEqual(0);
          expect(p.x).toBeLessThanOrEqual(size.width);
          expect(p.y).toBeGreaterThanOrEqual(-0.001);
          expect(p.y).toBeLessThanOrEqual(r.groundY + 0.001);
        }
      }
    },
  );

  it('keeps the biggest week highest when blending would move the peak', () => {
    // A lone 400 beside a long block of 300s: blended alone it would be 220.
    const h = heights([week(40), week(400), week(40), week(300), week(300), week(300)]);
    expect(Math.max(...h)).toBeCloseTo(h[1]);
    expect(h[1]).toBeCloseTo(size.rise);
  });

  it('scales each mountain to its own biggest week', () => {
    expect(heights([week(60), week(60), week(60)])).toEqual(
      heights([week(600), week(600), week(600)]),
    );
  });

  it('reads a week off as a pass, not a hole', () => {
    const h = heights([week(200), week(), week(200)]);
    expect(h[1]).toBeGreaterThan(0);
    expect(h[1]).toBeLessThan(h[0]);
  });

  it('draws one sport only, with nothing in the other layers', () => {
    const r = ridge([week(0, 60), week(0, 90), week(0, 30)], size)!;
    const [bjj, , running] = r.layers;
    expect(bjj.top.every((p) => p.y === r.groundY)).toBe(true);
    expect(running.points).toEqual(expect.arrayContaining(r.layers[1].top));
  });

  it('keeps a tiny run visible without raising the column', () => {
    const r = ridge([week(300), week(299, 0, 1), week(100)], size)!;
    const [, strength, running] = r.layers;
    expect(strength.top[2].y - running.top[2].y).toBeCloseTo(3);
    // The blended week: (300 + 2 * 299 + 100) / 4 minutes, plus its blended run.
    expect(r.groundY - r.columns[1].y).toBeCloseTo((250 / 300) * size.rise);
  });

  it('never erases one sport to show another', () => {
    const r = ridge([week(600), week(), week(), week(4, 4, 1), week(), week(), week(600)], size)!;
    const [bjj, strength, running] = r.layers;
    const at = 4; // the outline starts with the ground point
    expect(r.groundY - bjj.top[at].y).toBeGreaterThanOrEqual(3 - 1e-6);
    expect(bjj.top[at].y - strength.top[at].y).toBeGreaterThanOrEqual(3 - 1e-6);
    expect(strength.top[at].y - running.top[at].y).toBeGreaterThanOrEqual(3 - 1e-6);
  });

  it('does not widen a band the week never had', () => {
    const r = ridge([week(600), week(600, 0, 1), week(600)], size)!;
    const [, strength, running] = r.layers;
    expect(strength.top[1].y - running.top[1].y).toBeLessThan(3);
  });

  it('keeps the dates with the columns after trimming', () => {
    const dated = [week(), week(60), week(90), week(30)].map((w, i) => ({ ...w, start: `w${i}` }));
    const r = ridge(dated, size)!;
    expect(r.columns.map((c) => c.start)).toEqual(['w1', 'w2', 'w3']);
    expect(r.peak.start).toBe('w2');
  });

  it('has no empty weeks at either end', () => {
    const r = ridge([week(), week(60), week(), week(30), week(), week()], size)!;
    expect(r.columns).toHaveLength(3);
  });

  it('is nothing without any minutes', () => {
    expect(ridge([], size)).toBeNull();
    expect(ridge([week(), week()], size)).toBeNull();
  });

  it('shades prominent peaks and not ripples', () => {
    const tall = ridge([week(20), week(20), week(300), week(20), week(20)], size)!;
    expect(tall.shadows).toHaveLength(1);
    const ripple = ridge([week(300), week(290), week(300), week(290), week(300)], size)!;
    expect(ripple.shadows).toHaveLength(0);
  });

  it('never shades the sky', () => {
    // The height of the outline at x, on the segment that spans it.
    const outlineAt = (outline: { x: number; y: number }[], x: number) => {
      const j = outline.findIndex((p, i) => i > 0 && p.x >= x - 1e-9);
      const [a, b] = [outline[j - 1], outline[j]];
      return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x || 1);
    };
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const cliff = [10, 10, 600, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10].map((v) => week(v));
    const years = [cliff].concat(
      Array.from({ length: 300 }, () =>
        Array.from({ length: 30 }, () =>
          week(Math.floor(random() ** 3 * 600), Math.floor(random() * 90), 0),
        ),
      ),
    );
    let faces = 0;
    const above: number[] = [];
    for (const weeks of years) {
      const r = ridge(weeks, size)!;
      const outline = r.layers[2].top;
      for (const face of r.shadows) {
        faces++;
        const corners = [...face, face[0]];
        for (let i = 1; i < corners.length; i++) {
          for (let step = 0; step <= 10; step++) {
            const x = corners[i - 1].x + ((corners[i].x - corners[i - 1].x) * step) / 10;
            const y = corners[i - 1].y + ((corners[i].y - corners[i - 1].y) * step) / 10;
            above.push(outlineAt(outline, x) - y);
          }
        }
      }
    }
    expect(faces).toBeGreaterThan(300);
    expect(above.reduce((worst, v) => Math.max(worst, v), -Infinity)).toBeLessThan(0.01);
  });

  it('shades a summit past a small ripple, and after a level stretch', () => {
    expect(
      ridge(
        [10, 10, 600, 10, 40, 10, 10].map((v) => week(v)),
        size,
      )!.shadows,
    ).toHaveLength(1);
    // Level totals split differently between the sports are still level.
    const level = [week(10), week(100, 200), week(200, 100), week(150, 150), week(10), week(10)];
    expect(ridge(level, size)!.shadows).toHaveLength(1);
  });

  it('writes points the way react-native-svg reads them', () => {
    expect(
      svgPoints([
        { x: 0, y: 1 },
        { x: 2.25, y: 3 },
      ]),
    ).toBe('0.0,1.0 2.3,3.0');
  });
});

describe('ridgeColors', () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  it('uses the sport colours', () => {
    expect(ridgeColors(false)).toEqual({
      bjj: sportColors.bjj,
      strength: sportColors.strength,
      running: sportColors.running,
    });
  });

  it('keeps neighbouring layers apart by lightness in monochrome', () => {
    const c = ridgeColors(true);
    expect(contrast(c.bjj, c.strength)).toBeGreaterThan(1.6);
    expect(contrast(c.strength, c.running)).toBeGreaterThan(1.6);
  });
});

describe('columnOn', () => {
  // 1 January 2026 was a Thursday, so the first week is cut short.
  const columns = ['2026-01-01', '2026-01-05', '2026-01-12'].map((start, x) => ({
    start,
    x,
    y: 0,
  }));
  const on = (day: string) => columnOn(columns, day)?.start;

  it('finds the week a day is in, and nothing outside the mountain', () => {
    expect([on('2026-01-01'), on('2026-01-05'), on('2026-01-11'), on('2026-01-18')]).toEqual([
      '2026-01-01',
      '2026-01-05',
      '2026-01-05',
      '2026-01-12',
    ]);
    expect(on('2025-12-31')).toBeUndefined();
    expect(on('2026-01-19')).toBeUndefined();
  });
});
