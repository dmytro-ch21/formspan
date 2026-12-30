/**
 * The year recap's mountain, as geometry: weeks in, polygons out. No colour and
 * no rendering, so every rule about the shape can be tested as numbers.
 *
 * Rules (docs/design/year-recap-2026/implementation-plan.md, 3.2):
 * one column per week; each mountain is scaled to its OWN biggest week; weeks
 * are blended 1-2-1 for drawing, but the biggest week is drawn unblended so it
 * is always the highest point; a sport done in a week is visible in that week.
 */

export type RecapWeek = {
  start: string;
  bjj_min: number;
  strength_min: number;
  running_min: number;
};

export type RidgeSport = 'bjj' | 'strength' | 'running';

/** Bottom to top. */
export const RIDGE_LAYERS: readonly RidgeSport[] = ['bjj', 'strength', 'running'];

export type Point = { x: number; y: number };

export type Column = Point & { start: string };

export type Ridge = {
  width: number;
  /** Total drawing height: the mountain plus the ground under it. */
  height: number;
  groundY: number;
  /** Bottom to top. `top` is the layer's upper edge, for the seam stroke. */
  layers: { sport: RidgeSport; points: Point[]; top: Point[] }[];
  /** The top of each drawn week, with its date, for flags and labels. */
  columns: Column[];
  peak: Column & { index: number };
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

const minutes = (w: RecapWeek): number[] => RIDGE_LAYERS.map((s) => Math.max(0, w[`${s}_min`]));
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);

/** Weeks with nothing at either end are not part of the mountain. */
function trim(weeks: readonly RecapWeek[]): RecapWeek[] {
  const active = weeks.map((w) => sum(minutes(w)) > 0);
  const first = active.indexOf(true);
  return first < 0 ? [] : weeks.slice(first, active.lastIndexOf(true) + 1);
}

/**
 * Lifts each sport done that week to `min`, taking the difference from the
 * tallest band without ever taking that one below `min` itself.
 */
function widen(bands: number[], done: number[], min: number): number[] {
  const out = [...bands];
  for (let s = 0; s < out.length; s++) {
    if (done[s] <= 0 || out[s] >= min) continue;
    const tallest = out.indexOf(Math.max(...out));
    out[tallest] -= Math.max(0, Math.min(min - out[s], out[tallest] - min));
    out[s] = min;
  }
  return out;
}

export function ridge(weeks: readonly RecapWeek[], size: RidgeSize): Ridge | null {
  const kept = trim(weeks);
  if (kept.length === 0) return null;

  const { width, rise, ground, minBand = 3 } = size;
  const raw = kept.map(minutes);
  const totals = raw.map(sum);
  const biggest = Math.max(...totals);
  const peakIndex = totals.indexOf(biggest);
  const scale = rise / biggest;

  // Same weighting as the server's shape name: an end week is blended with the
  // one neighbour it has.
  const blend = (i: number, s: number) => {
    let total = 2 * raw[i][s];
    let weight = 2;
    for (const j of [i - 1, i + 1]) {
      if (raw[j] === undefined) continue;
      total += raw[j][s];
      weight += 1;
    }
    return total / weight;
  };
  const bands = raw.map((week, i) => {
    const drawn = i === peakIndex ? week : week.map((_, s) => blend(i, s));
    const scaled = drawn.map((v) => v * scale);
    return widen(scaled, week, minBand);
  });

  const groundY = rise;
  const step = width / kept.length;
  const x = (i: number) => step * (i + 0.5);
  /** The y of the top of the first `count` layers in week `i`. */
  const edge = (i: number, count: number) => groundY - sum(bands[i].slice(0, count));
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
    start: kept[i].start,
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

/** Two heights this close are level: the same total split between sports. */
const LEVEL = 1e-6;
/** A descent that reaches no new low for this many weeks has ended. */
const STALL = 3;

/**
 * The foot of one side of a summit: the lowest point reached walking away from
 * it, before higher ground or before the descent levels off. y grows downwards.
 * A level top belongs to the summit and is not a stall.
 */
function saddle(outline: Point[], summit: number, step: 1 | -1): number {
  const top = outline[summit].y;
  let low = summit;
  let stalls = 0;
  let onTop = true;
  for (let j = summit + step; j >= 0 && j < outline.length; j += step) {
    const { y } = outline[j];
    if (y < top - LEVEL) break;
    onTop = onTop && y <= top + LEVEL;
    if (onTop) continue;
    if (y > outline[low].y + LEVEL) {
      low = j;
      stalls = 0;
    } else if (++stalls === STALL) break;
  }
  return low;
}

function shadows(outline: Point[], groundY: number, needed: number): Point[][] {
  const out: Point[][] = [];
  for (let i = 1; i < outline.length - 1; i++) {
    const peak = outline[i];
    if (!(peak.y < outline[i - 1].y - LEVEL && peak.y <= outline[i + 1].y + LEVEL)) continue;
    const right = saddle(outline, i, 1);
    const left = saddle(outline, i, -1);
    if (Math.min(outline[left].y, outline[right].y) - peak.y < needed) continue;

    // The face's inner edge runs from the summit to a foot on the ground. Bring
    // the foot in far enough that the edge never leaves the mountain.
    const face = outline.slice(i, right + 1);
    let reach = (outline[right].x - peak.x) * 0.45;
    for (const p of face) {
      if (p.y > peak.y + LEVEL) {
        reach = Math.min(reach, ((groundY - peak.y) * (p.x - peak.x)) / (p.y - peak.y));
      }
    }
    out.push([...face, { x: peak.x + reach, y: groundY }]);
  }
  return out;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The drawn week a `YYYY-MM-DD` day falls in, if the mountain has it. */
export function columnOn(columns: readonly Column[], day: string): Column | undefined {
  const at = Date.parse(day);
  let found: Column | undefined;
  for (const c of columns) if (Date.parse(c.start) <= at) found = c;
  return found && at - Date.parse(found.start) < 7 * DAY_MS ? found : undefined;
}

/** `react-native-svg` wants "x,y x,y". */
export function svgPoints(points: readonly Point[]): string {
  return points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
}
