/**
 * What the recap's cards say (N593). Pure: a recap in, cards out, so the rules
 * about what appears where are tested without drawing anything.
 *
 * The shape's name is on the last card only: that is the story's ending.
 */
import type { Recap, RecapShape } from './recapStore';
import { formatVolume, formatWeight, weightUnit, weightUnitName, type UnitSystem } from './units';
import { describeBelt, type Belt } from '@/components/Belt';
import { BADGE_ART, type BadgeKind } from '@/components/ui/badges.generated';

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

export type EarnedBadge = { kind: BadgeKind; name: string; date: string };

// `about` is read under a lone badge; with several there is room for names only.
const BADGES: Record<BadgeKind, { name: string; about: string }> = {
  first_landing: {
    name: 'First one in your log',
    about: 'The first move you logged landing live.',
  },
  drilled_landed: {
    name: 'Drilled, then landed',
    about: 'A technique you worked on landed in a later session.',
  },
  new_peak: {
    name: 'New peak',
    about: 'Heavier than your own best from at least four weeks before.',
  },
  light_week: {
    name: 'A light week in the weight room',
    about: 'A week you marked as a deload. Rest is part of training.',
  },
};

export type StoryCard =
  | { kind: 'opening'; kicker: string; title: string; line: string }
  | { kind: 'peak'; kicker: string; title: string; line: string }
  | { kind: 'started'; kicker: string; title: string; line: string }
  | { kind: 'mat'; kicker: string; title: string; line: string }
  | {
      kind: 'iron';
      kicker: string;
      title: string;
      line: string;
      /** The two blocks. Null when no lift rose and the total leads. */
      lift: { from: string; to: string; ratio: number } | null;
      /** The year's total, under the lift. */
      total: string | null;
      units: UnitSystem;
    }
  | { kind: 'game'; kicker: string; title: string; line: string }
  | { kind: 'badges'; kicker: string; title: string; line: string; badges: EarnedBadge[] }
  | {
      kind: 'promotion';
      kicker: string;
      title: string;
      line: string;
      belt: Belt;
      stripes: number;
      degree: number;
      promotedOn: string;
    }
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

const BELTS: readonly string[] = ['white', 'blue', 'purple', 'brown', 'black'];

/**
 * The fact cards. The server decides which there are; the checks here only keep
 * a card from saying zero, or drawing a belt this build does not know.
 */
function facts(recap: Recap, units: UnitSystem): StoryCard[] {
  const { mat, iron, game, promotion } = recap;
  const cards: StoryCard[] = [];
  if (mat && mat.minutes > 0) {
    cards.push({
      kind: 'mat',
      kicker: 'On the mat',
      title: duration(mat.minutes),
      line: `As logged, across ${count(mat.sessions, 'session')}.`,
    });
  }
  if (iron && Math.round(iron.tonnage_kg) > 0) {
    const total = formatVolume(iron.tonnage_kg, units);
    const lift = iron.lift;
    if (lift) {
      const from = formatWeight(lift.from_kg, units);
      const to = formatWeight(lift.to_kg, units);
      cards.push({
        kind: 'iron',
        kicker: 'Under the bar',
        title: lift.exercise,
        line: `From ${from} in your first four weeks of it in ${recap.year} to ${to}, as logged.`,
        lift: { from, to, ratio: lift.from_kg / lift.to_kg },
        total: `${total} lifted in ${recap.year}.`,
        units,
      });
    } else {
      cards.push({
        kind: 'iron',
        kicker: 'Under the bar',
        title: total,
        line: `Lifted in ${recap.year}.`,
        lift: null,
        total: null,
        units,
      });
    }
  }
  if (game && game.landed > 0) {
    cards.push({
      kind: 'game',
      kicker: 'Your game',
      title: game.technique,
      line: `Landed ${count(game.landed, 'time')} across ${count(game.sessions, 'session')}, from your notes.`,
    });
  }
  // A kind this build has no art for is left out, not drawn blank.
  const earned = (recap.badges ?? []).filter((b) => Object.hasOwn(BADGE_ART, b.kind));
  if (earned.length > 0) {
    const badges = earned.map((b) => {
      const kind = b.kind as BadgeKind;
      const on = dayOf(b.achieved_on);
      return { kind, name: BADGES[kind].name, date: `${on.day} ${on.month}` };
    });
    const [only] = badges;
    cards.push({
      kind: 'badges',
      kicker: 'What you earned',
      // The design's headline; a lone badge's own name is the better one.
      title: badges.length === 1 ? only.name : 'Marked on the map',
      line: badges.length === 1 ? `${only.date}. ${BADGES[only.kind].about}` : '',
      badges,
    });
  }
  if (promotion && BELTS.includes(promotion.belt)) {
    const belt = promotion.belt as Belt;
    const on = dayOf(promotion.promoted_on);
    cards.push({
      kind: 'promotion',
      kicker: 'Promotion',
      title: describeBelt(belt, promotion.stripes, promotion.degree),
      line: `${on.day} ${on.month}`,
      belt,
      stripes: promotion.stripes,
      degree: promotion.degree,
      promotedOn: promotion.promoted_on,
    });
  }
  return cards;
}

export function storyCards(recap: Recap, units: UnitSystem): StoryCard[] {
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
      ...facts(recap, units),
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
    ...facts(recap, units),
    poster(recap),
  ];
}

/** A screen reader says a unit's abbreviation as letters, so say the word. */
function spokenWeights(text: string, units: UnitSystem): string {
  const [short, name] = [weightUnit(units), weightUnitName(units)];
  return text
    .replace(new RegExp(`(\\d)k ${short}\\b`, 'g'), `$1 thousand ${name}`)
    .replace(new RegExp(`(\\d)${short}\\b`, 'g'), `$1 ${name}`)
    .replace(/(\d)t\b/g, '$1 tonnes');
}

/** One card read as one sentence, for VoiceOver. */
export function cardSentence(card: StoryCard): string {
  const parts = [card.kicker, card.title];
  if (card.line) parts.push(card.line);
  if (card.kind === 'badges' && card.badges.length > 1) {
    parts.push(...card.badges.map((b) => `${b.name}, ${b.date}`));
  }
  if (card.kind === 'iron' && card.total) parts.push(card.total);
  if (card.kind === 'poster' && card.stats.length > 0) parts.push(card.stats.map((s) => `${s.value} ${s.label}`).join(', '));
  const sentence = parts.map((p) => p.replace(/\.$/, '')).join('. ') + '.';
  return card.kind === 'iron' ? spokenWeights(sentence, card.units) : sentence;
}
