/**
 * What the recap's cards say (N593). Pure: a recap in, cards out, so the rules
 * about what appears where are tested without drawing anything.
 *
 * The shape's name is on the last card only: that is the story's ending.
 */
import type { Recap, RecapShape } from './recapStore';

export const SHAPE_NAMES: Record<RecapShape, string> = {
  trailhead: 'The Trailhead',
  high_plateau: 'The High Plateau',
  twin_peaks: 'The Twin Peaks',
  late_summit: 'The Late Summit',
  strong_start: 'The Strong Start',
  centre_peak: 'The Centre Peak',
};

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/** Calendar parts read off the string, so no time zone can move the day. */
export function dayOf(iso: string): { day: number; month: string } {
  const [, m, d] = iso.split('-').map(Number);
  return { day: d, month: MONTHS[m - 1] ?? '' };
}

export function monthShort(iso: string): string {
  return dayOf(iso).month.slice(0, 3);
}

export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

const total = (w: Recap['ridge']['weeks'][number]) => w.bjj_min + w.strength_min + w.running_min;

export type Stat = { value: string; label: string };

export type StoryCard =
  | { kind: 'opening'; kicker: string; title: string; line: string }
  | { kind: 'peak'; kicker: string; title: string; line: string }
  | { kind: 'started'; kicker: string; title: string; line: string }
  | { kind: 'poster'; kicker: string; title: string; line: string; stats: Stat[] };

function period(recap: Recap, short: boolean): string {
  if (!short) return `${recap.year}`;
  const [first, last] = [dayOf(recap.from).month, dayOf(recap.to).month];
  return first === last ? `${first} ${recap.year}` : `${first} to ${last} ${recap.year}`;
}

function poster(recap: Recap): StoryCard {
  const { weeks, shape } = recap.ridge;
  const minutes = weeks.reduce((sum, w) => sum + total(w), 0);
  const trained = weeks.filter((w) => total(w) > 0).length;
  const hours = Math.round(minutes / 60);
  const short = !recap.from.startsWith(`${recap.year}-01`);
  return {
    kind: 'poster',
    kicker: 'Your mountain',
    title: SHAPE_NAMES[shape] ?? SHAPE_NAMES.centre_peak,
    line: period(recap, short),
    stats: [
      {
        value: `${recap.totals.sessions}`,
        label: recap.totals.sessions === 1 ? 'session' : 'sessions',
      },
      { value: `${hours}`, label: hours === 1 ? 'hour' : 'hours' },
      { value: `${trained}`, label: trained === 1 ? 'week trained' : 'weeks trained' },
    ],
  };
}

export function storyCards(recap: Recap): StoryCard[] {
  if (recap.edition === 'trailhead') {
    const first = dayOf(recap.from);
    return [
      {
        kind: 'opening',
        kicker: `Your ${recap.year}`,
        title: 'The start of a mountain.',
        line: 'It has a name.',
      },
      {
        kind: 'started',
        kicker: 'Where it began',
        title: `${first.day} ${first.month}`,
        line: 'Your log starts here.',
      },
      poster(recap),
    ];
  }
  const peak = dayOf(recap.ridge.peak.start);
  return [
    {
      kind: 'opening',
      kicker: `Your ${recap.year}`,
      title: `${count(recap.ridge.weeks.length, 'week')}. One mountain. Yours.`,
      line: 'It has a name.',
    },
    {
      kind: 'peak',
      kicker: 'Your biggest week',
      title: `Week of ${peak.day} ${peak.month}`,
      line: `${duration(recap.ridge.peak.minutes)} of training.`,
    },
    poster(recap),
  ];
}

/** One card read as one sentence, for VoiceOver. */
export function cardSentence(card: StoryCard): string {
  const parts = [card.kicker, card.title, card.line];
  if (card.kind === 'poster') parts.push(card.stats.map((s) => `${s.value} ${s.label}`).join(', '));
  return parts.map((p) => p.replace(/\.$/, '')).join('. ') + '.';
}
