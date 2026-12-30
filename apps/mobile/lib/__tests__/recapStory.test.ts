import { cardSentence, duration, SHAPE_NAMES, storyCards } from '../recapStory';
import type { Recap } from '../recapStore';

const week = (start: string, bjj: number) => ({
  start,
  bjj_min: bjj,
  strength_min: 0,
  running_min: 0,
});
const full: Recap = {
  year: 2026,
  from: '2026-08-03',
  to: '2026-12-27',
  edition: 'full',
  ridge: {
    shape: 'late_summit',
    weeks: [week('2026-08-03', 60), week('2026-08-10', 0), week('2026-08-17', 630)],
    peak: { start: '2026-08-17', minutes: 630 },
  },
  totals: { sessions: 14 },
};

it('tells a full year in three cards and names the shape only on the last', () => {
  const cards = storyCards(full, 'metric');
  expect(cards.map((c) => c.kind)).toEqual(['opening', 'peak', 'poster']);
  const named = cards.filter((c) => cardSentence(c).includes(SHAPE_NAMES.late_summit));
  expect(named).toEqual([cards[2]]);
  expect(cards[0].title).toBe('3 weeks. One mountain. Yours.');
  expect(cards[1].title).toBe('Week of 17 August');
  expect(cards[1].line).toBe('10 h 30 min of training.');
});

it('counts hours from the weeks and only the weeks trained', () => {
  const poster = storyCards(full, 'metric')[2];
  expect(cardSentence(poster)).toBe(
    'Your mountain. The Late Summit. August to December 2026. 14 sessions, 12 hours, 2 weeks trained.',
  );
});

it('starts a small year at its beginning, with no biggest week', () => {
  const cards = storyCards(
    {
      ...full,
      from: '2026-12-09',
      to: '2026-12-09',
      edition: 'trailhead',
      ridge: { ...full.ridge, shape: 'trailhead' },
    },
    'metric',
  );
  expect(cards.map((c) => c.kind)).toEqual(['opening', 'started', 'poster']);
  expect(cards[1].title).toBe('9 December');
  expect(cards[2].line).toBe('December 2026');
  // The name is the ending here too.
  expect(cards.slice(0, 2).map(cardSentence).join(' ')).not.toContain(SHAPE_NAMES.trailhead);
});

it('never mentions gaps, ranks or other people', () => {
  const words = storyCards(full, 'metric').map(cardSentence).join(' ');
  expect(words).not.toMatch(/miss|gap|streak|top \d|rank|others/i);
});

it('reads durations plainly', () => {
  expect([duration(45), duration(120), duration(135)]).toEqual(['45 min', '2 h', '2 h 15 min']);
});

it('does not say "1 hours"', () => {
  const cards = storyCards(
    { ...full, ridge: { ...full.ridge, weeks: [week('2026-08-03', 60)] } },
    'metric',
  );
  expect(cardSentence(cards[2])).toContain('1 hour, 1 week trained');
});

const facts: Recap = {
  ...full,
  mat: { minutes: 5795, sessions: 61 },
  iron: {
    tonnage_kg: 248000,
    lift: { exercise: 'Back squat', from_kg: 110, to_kg: 132.5, session_id: 's' },
  },
  game: { technique: 'Knee cut pass', landed: 14, sessions: 9 },
  promotion: { belt: 'blue', stripes: 1, degree: 0, promoted_on: '2026-12-19' },
};
const factCards = (recap: Recap) =>
  storyCards(recap, 'metric').filter((c) => ['mat', 'iron', 'game', 'promotion'].includes(c.kind));

it('puts the fact cards between the biggest week and the name', () => {
  expect(storyCards(facts, 'metric').map((c) => c.kind)).toEqual([
    'opening',
    'peak',
    'mat',
    'iron',
    'game',
    'promotion',
    'poster',
  ]);
  expect(factCards(facts).map(cardSentence)).toEqual([
    'On the mat. 96 h 35 min. As logged, across 61 sessions.',
    'Under the bar. Back squat. From 110 kilograms in your first four weeks of it in 2026 to 132.5 kilograms, as logged. 248.0 tonnes lifted in 2026.',
    'Your game. Knee cut pass. Landed 14 times across 9 sessions, from your notes.',
    'Promotion. Blue belt, 1 stripe. 19 December.',
  ]);
});

it('writes every weight in the athlete’s own unit', () => {
  const iron = storyCards(facts, 'imperial').find((c) => c.kind === 'iron')!;
  if (iron.kind !== 'iron') throw new Error('not the iron card');
  expect(iron.line).toBe(
    'From 242.5lb in your first four weeks of it in 2026 to 292.1lb, as logged.',
  );
  expect(iron.total).toBe('546.7k lb lifted in 2026.');
  // Spoken in words, not letters.
  expect(cardSentence(iron)).toContain('to 292.1 pounds, as logged. 546.7 thousand pounds lifted');
  expect(cardSentence(iron)).not.toMatch(/kg|kilograms|lb/);
  expect(iron.lift).toEqual({
    from: '242.5lb',
    to: '292.1lb',
    ratio: 110 / 132.5,
  });
});

it('lets the total lead when no lift rose', () => {
  const [iron] = factCards({ ...full, iron: { tonnage_kg: 5400, lift: null } });
  expect(cardSentence(iron)).toBe('Under the bar. 5.4 tonnes. Lifted in 2026.');
  expect(iron).toMatchObject({ lift: null, total: null });
});

it('has no card for a fact that is null, or was never sent', () => {
  expect(factCards({ ...full, mat: null, iron: null, game: null, promotion: null })).toEqual([]);
  expect(factCards(full)).toEqual([]);
});

it('never draws a card that says zero, or a belt it does not know', () => {
  expect(
    factCards({
      ...full,
      mat: { minutes: 0, sessions: 5 },
      iron: { tonnage_kg: 0.2, lift: null },
      game: { technique: 'Armbar', landed: 0, sessions: 0 },
      promotion: { belt: 'grey', stripes: 0, degree: 0, promoted_on: '2026-05-01' },
    }),
  ).toEqual([]);
});

it('keeps a promotion in a small year', () => {
  const cards = storyCards(
    { ...facts, edition: 'trailhead', mat: null, iron: null, game: null },
    'metric',
  );
  expect(cards.map((c) => c.kind)).toEqual(['opening', 'started', 'promotion', 'poster']);
});

it('says nothing about gaps, ranks or other people on the fact cards', () => {
  const words = factCards(facts).map(cardSentence).join(' ');
  expect(words).not.toMatch(/miss|gap|streak|top \d|rank|others|only|just/i);
});

describe('the badges card (N597)', () => {
  const base = {
    year: 2026,
    from: '2026-08-03',
    to: '2026-12-27',
    edition: 'full' as const,
    ridge: {
      shape: 'late_summit' as const,
      weeks: [{ start: '2026-08-03', bjj_min: 60, strength_min: 0, running_min: 0 }],
      peak: { start: '2026-08-03', minutes: 60 },
    },
    totals: { sessions: 14 },
  };
  const badgesOf = (badges: { kind: string; achieved_on: string }[] | undefined) =>
    storyCards({ ...base, badges }, 'metric').find((c) => c.kind === 'badges');

  it('is absent with nothing earned, or nothing this build can draw', () => {
    expect(badgesOf(undefined)).toBeUndefined();
    expect(badgesOf([])).toBeUndefined();
    expect(badgesOf([{ kind: 'toString', achieved_on: '2026-09-01' }])).toBeUndefined();
  });

  it('names a lone badge and says what it was for', () => {
    const card = badgesOf([{ kind: 'new_peak', achieved_on: '2026-11-19' }])!;
    expect(card.title).toBe('New peak');
    expect(card.line).toBe(
      '19 November. Heavier than your own best from at least four weeks before.',
    );
  });

  it('sits after the game card and before the promotion', () => {
    const kinds = storyCards(
      {
        ...base,
        game: { technique: 'Knee cut', landed: 6, sessions: 4 },
        promotion: { belt: 'blue', stripes: 1, degree: 0, promoted_on: '2026-09-01' },
        badges: [{ kind: 'new_peak', achieved_on: '2026-09-01' }],
      },
      'metric',
    ).map((c) => c.kind);
    expect(kinds.slice(-4)).toEqual(['game', 'badges', 'promotion', 'poster']);
  });

  it('headlines several as the design has it, and reads each one out', () => {
    const card = badgesOf([
      { kind: 'first_landing', achieved_on: '2026-08-11' },
      { kind: 'unknown_yet', achieved_on: '2026-09-01' },
      { kind: 'light_week', achieved_on: '2026-11-30' },
    ])!;
    expect(card.title).toBe('Marked on the map');
    expect(cardSentence(card)).toBe(
      'What you earned. Marked on the map. First one in your log, 11 August. A light week in the weight room, 30 November.',
    );
  });

  it('never speaks of missed days or other people', () => {
    const every = ['first_landing', 'drilled_landed', 'new_peak', 'light_week'];
    const words = every
      .map((kind) => cardSentence(badgesOf([{ kind, achieved_on: '2026-09-01' }])!))
      .join(' ');
    expect(words).not.toMatch(/miss|streak|gap|rank|top |better than|others|only /i);
  });
});
