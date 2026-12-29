/**
 * The year recap's mountain, as geometry: weeks in, polygons out. No colour and
 * no rendering, so every rule about the shape can be tested as numbers.
 *
 * Rules (docs/design/year-recap-2026/implementation-plan.md, 3.2):
 * one column per week; each mountain is scaled to its OWN biggest week; weeks
 * are blended 1-2-1 for drawing, but the biggest week is drawn unblended so it
 * is always the highest point; a sport that happened is always visible.
 */

export type RecapWeek = {
  start: string;
  bjj_min: number;
  strength_min: number;
  running_min: number;
};

export type RidgeSport = "bjj" | "strength" | "running";

/** Bottom to top. */
export const RIDGE_LAYERS: readonly RidgeSport[] = [
  "bjj",
  "strength",
  "running",
];

export type Point = { x: number; y: number };

export type Ridge = {
  width: number;
  /** Total drawing height: the mountain plus the ground under it. */
  height: number;
  groundY: number;
  /** Bottom to top. `top` is the layer's upper edge, for the seam stroke. */
  layers: { sport: RidgeSport; points: Point[]; top: Point[] }[];
  /** The top of each week's column, for flags and labels. */
  columns: Point[];
  peak: Point & { index: number };
  /** Shaded right-hand faces of the prominent peaks. */
  shadows: Point[][];
};

export type RidgeSize = {
  width: number;
  rise: number;
  ground: number;
  minBand?: number;
};

/** A peak earns a shadow when it stands this far above the higher saddle. */
const PROMINENCE = 0.15;

const minutes = (w: RecapWeek): number[] =>
  RIDGE_LAYERS.map((s) => Math.max(0, w[`${s}_min`]));
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);

/** Weeks with nothing at either end are not part of the mountain. */
function trim(weeks: readonly RecapWeek[]): RecapWeek[] {
  const active = weeks.map((w) => sum(minutes(w)) > 0);
  const first = active.indexOf(true);
  return first < 0 ? [] : weeks.slice(first, active.lastIndexOf(true) + 1);
}

/** Lifts a non-zero running band to `min`, taken from the tallest band below. */
function widenRunning(bands: number[], min: number): number[] {
  const [bjj, strength, running] = bands;
  if (running <= 0 || running >= min) return bands;
  const out = [bjj, strength, min];
  const tallest = strength >= bjj ? 1 : 0;
  out[tallest] = Math.max(0, out[tallest] - (min - running));
  return out;
}

export function ridge(
  weeks: readonly RecapWeek[],
  size: RidgeSize,
): Ridge | null {
  const kept = trim(weeks);
  if (kept.length === 0) return null;

  const { width, rise, ground, minBand = 3 } = size;
  const raw = kept.map(minutes);
  const totals = raw.map(sum);
  const biggest = Math.max(...totals);
  const peakIndex = totals.indexOf(biggest);
  const scale = rise / biggest;

  const bands = raw.map((week, i) => {
    const before = raw[i - 1] ?? week;
    const after = raw[i + 1] ?? week;
    const drawn =
      i === peakIndex
        ? week
        : week.map((v, s) => (before[s] + 2 * v + after[s]) / 4);
    return widenRunning(
      drawn.map((v) => v * scale),
      minBand,
    );
  });

  const groundY = rise;
  const step = width / kept.length;
  const x = (i: number) => step * (i + 0.5);
  /** The y of the top of the first `count` layers in week `i`. */
  const edge = (i: number, count: number) =>
    groundY - sum(bands[i].slice(0, count));
  const line = (count: number): Point[] => [
    { x: 0, y: groundY },
    ...bands.map((_, i) => ({ x: x(i), y: edge(i, count) })),
    { x: width, y: groundY },
  ];

  const layers = RIDGE_LAYERS.map((sport, i) => {
    const top = line(i + 1);
    return { sport, top, points: [...top, ...line(i).reverse()] };
  });
  const columns = bands.map((_, i) => ({
    x: x(i),
    y: edge(i, RIDGE_LAYERS.length),
  }));

  return {
    width,
    height: rise + ground,
    groundY,
    layers,
    columns,
    peak: { ...columns[peakIndex], index: peakIndex },
    shadows: shadows(layers[layers.length - 1].top, groundY, rise * PROMINENCE),
  };
}

/** Walks each side of a summit down to its saddle; y grows downwards. */
function shadows(outline: Point[], groundY: number, needed: number): Point[][] {
  const out: Point[][] = [];
  for (let i = 1; i < outline.length - 1; i++) {
    const { y } = outline[i];
    if (!(y < outline[i - 1].y && y <= outline[i + 1].y)) continue;
    let right = i;
    while (
      right < outline.length - 1 &&
      outline[right + 1].y >= outline[right].y
    )
      right++;
    let left = i;
    while (left > 0 && outline[left - 1].y >= outline[left].y) left--;
    if (Math.min(outline[left].y, outline[right].y) - y < needed) continue;
    const foot = outline[i].x + (outline[right].x - outline[i].x) * 0.45;
    out.push([...outline.slice(i, right + 1), { x: foot, y: groundY }]);
  }
  return out;
}

/** `react-native-svg` wants "x,y x,y". */
export function svgPoints(points: readonly Point[]): string {
  return points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
}
