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
  const cards = storyCards(full);
  expect(cards.map((c) => c.kind)).toEqual(['opening', 'peak', 'poster']);
  const named = cards.filter((c) => cardSentence(c).includes(SHAPE_NAMES.late_summit));
  expect(named).toEqual([cards[2]]);
  expect(cards[0].title).toBe('3 weeks. One mountain. Yours.');
  expect(cards[1].title).toBe('Week of 17 August');
  expect(cards[1].line).toBe('10 h 30 min of training.');
});

it('counts hours from the weeks and only the weeks trained', () => {
  const poster = storyCards(full)[2];
  expect(cardSentence(poster)).toBe(
    'Your mountain. The Late Summit. August to December 2026. 14 sessions, 12 hours, 2 weeks.',
  );
});

it('starts a small year at its beginning, with no biggest week', () => {
  const cards = storyCards({
    ...full,
    from: '2026-12-09',
    to: '2026-12-09',
    edition: 'trailhead',
    ridge: { ...full.ridge, shape: 'trailhead' },
  });
  expect(cards.map((c) => c.kind)).toEqual(['opening', 'started', 'poster']);
  expect(cards[1].title).toBe('9 December');
  expect(cards[2].line).toBe('December to December 2026');
});

it('never mentions gaps, ranks or other people', () => {
  const words = storyCards(full).map(cardSentence).join(' ');
  expect(words).not.toMatch(/miss|gap|streak|top \d|rank|others/i);
});

it('reads durations plainly', () => {
  expect([duration(45), duration(120), duration(135)]).toEqual(['45 min', '2 h', '2 h 15 min']);
});
