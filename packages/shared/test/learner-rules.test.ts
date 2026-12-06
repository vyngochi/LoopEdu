import { describe, expect, it } from 'vitest';
import {
  FRAMEWORKS,
  PreferredNameSchema,
  UpdateProfileRequestSchema,
  addDays,
  computeStreak,
  creditPeriod,
  defaultReviewLevel,
  nextPeriodStart,
  personalValues,
  renderPlaceholders,
  structureIssues,
  weekBounds,
  type Structure,
} from '../src/index.js';

describe('addDays and weekBounds', () => {
  it('shifts across month, year and leap day', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });

  it('runs Monday to Sunday', () => {
    // 2026-12-06 is a Sunday.
    expect(weekBounds('2026-12-06')).toEqual({ start: '2026-11-30', end: '2026-12-06' });
    expect(weekBounds('2026-11-30')).toEqual({ start: '2026-11-30', end: '2026-12-06' });
    expect(weekBounds('2026-12-02')).toEqual({ start: '2026-11-30', end: '2026-12-06' });
  });
});

describe('computeStreak (PRD 6)', () => {
  it('counts consecutive days ending today', () => {
    expect(computeStreak(['2026-12-04', '2026-12-05', '2026-12-06'], '2026-12-06')).toEqual({ current: 3, longest: 3, studiedToday: true });
  });

  it('stays alive until the end of today when only yesterday is done', () => {
    expect(computeStreak(['2026-12-04', '2026-12-05'], '2026-12-06')).toEqual({ current: 2, longest: 2, studiedToday: false });
  });

  it('breaks after a missed day and remembers the longest run', () => {
    const r = computeStreak(['2026-11-01', '2026-11-02', '2026-11-03', '2026-12-05'], '2026-12-06');
    expect(r).toEqual({ current: 1, longest: 3, studiedToday: false });
    expect(computeStreak(['2026-12-01'], '2026-12-06').current).toBe(0);
  });

  it('ignores duplicates and crosses month and year ends', () => {
    expect(computeStreak(['2026-12-31', '2026-12-31', '2027-01-01'], '2027-01-01').current).toBe(2);
    expect(computeStreak([], '2026-12-06')).toEqual({ current: 0, longest: 0, studiedToday: false });
  });
});

describe('quota period', () => {
  it('resets on the first of next month, also in December', () => {
    expect(creditPeriod('2026-11-30')).toBe('2026-11');
    expect(nextPeriodStart('2026-11-30')).toBe('2026-12-01');
    expect(nextPeriodStart('2026-12-06')).toBe('2027-01-01');
  });
});

describe('defaultReviewLevel', () => {
  it('goes from keywords at D+3 to none, and keeps the last level for an extra review', () => {
    expect(defaultReviewLevel(3, null)).toBe('diagram');
    expect(defaultReviewLevel(7, null)).toBe('none');
    expect(defaultReviewLevel(21, null)).toBe('none');
    expect(defaultReviewLevel(null, 'diagram')).toBe('diagram');
    expect(defaultReviewLevel(null, null)).toBe('none');
  });
});

describe('personalisation (AC-PERSONAL-01, AC-PRACTICE-02)', () => {
  const defaults = { name: 'a learner', city: 'my city', occupation: 'a student', hobby: 'reading' };

  it('fills only what the learner set, and falls back to the set default for the rest', () => {
    const values = personalValues({ preferredName: 'Lan', cityKey: 'hue', occupationKey: null, hobbyKeys: [] });
    expect(values).toEqual({ name: 'Lan', city: 'Hue' });
    expect(renderPlaceholders('I am {{name}}, {{occupation}}, in {{city}}, I like {{hobby}}.', defaults, values)).toBe(
      'I am Lan, a student, in Hue, I like reading.',
    );
  });

  it('uses the first known hobby and ignores keys that left the list', () => {
    expect(personalValues({ hobbyKeys: ['unknown', 'football', 'music'] }).hobby).toBe('playing football');
  });

  it('never leaves a raw placeholder, and does not expand a value twice', () => {
    expect(renderPlaceholders('{{name}} / {{nope}}', {}, { name: '{{city}}' })).toBe('{{city}} /');
    expect(renderPlaceholders('Hi {{name}}', defaults, personalValues({ preferredName: '' }))).toBe('Hi a learner');
  });

  it('normalises the name and refuses digits, symbols and long names', () => {
    expect(PreferredNameSchema.parse('  Nguyễn   Văn  An ')).toBe('Nguyễn Văn An');
    expect(PreferredNameSchema.parse('Lan\nAn')).toBe('Lan An');
    for (const bad of ['', 'Lan2', '{{city}}', 'a<b>', 'x'.repeat(31)]) {
      expect(PreferredNameSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('lets a profile update clear a field with null and rejects values outside the lists', () => {
    expect(UpdateProfileRequestSchema.parse({ cityKey: null, hobbyKeys: ['cooking', 'cooking'] })).toEqual({ cityKey: null, hobbyKeys: ['cooking'] });
    expect(UpdateProfileRequestSchema.safeParse({ cityKey: 'atlantis' }).success).toBe(false);
    expect(UpdateProfileRequestSchema.safeParse({ hobbyKeys: ['music', 'cooking', 'gym', 'cycling'] }).success).toBe(false);
  });
});

describe('structureIssues (AC-DIAGRAM-01)', () => {
  const node = (i: number, extra: object = {}) => ({ id: `n${i}`, label: `point ${i}`, keywords: ['k'], ...extra });
  const mindMap = (n: number): Structure => ({
    framework: 'mind_map_cue_points',
    framework_version: 1,
    nodes: Array.from({ length: n }, (_, i) => node(i, { point: i })),
  });

  it('accepts a mind map that covers every cue point', () => {
    expect(structureIssues(mindMap(4), 4)).toEqual([]);
  });

  it('rejects a node count outside the framework range', () => {
    expect(structureIssues(mindMap(3), 3)[0]).toMatch(/needs 4-8 nodes/);
    expect(structureIssues(mindMap(9), 9)[0]).toMatch(/needs 4-8 nodes/);
  });

  it('rejects an uncovered cue point, a duplicate id and a point past the end', () => {
    const s = mindMap(4);
    s.nodes[3] = { ...s.nodes[3], point: 0 };
    expect(structureIssues(s, 4)).toContain('cue point or question 4 is not covered by any node');
    s.nodes[1].id = 'n0';
    expect(structureIssues(s, 4)).toContain('duplicate node id "n0"');
    expect(structureIssues(mindMap(4), 3)).toContain('node "n3" points past the 3 cue points or questions');
  });

  it('checks slots of the other frameworks', () => {
    const timeline: Structure = { framework: 'timeline', framework_version: 1, nodes: ['past', 'past', 'present', 'future'].map((slot, i) => node(i, { slot })) };
    expect(structureIssues(timeline)).toEqual([]);
    timeline.nodes[0].slot = 'someday';
    expect(structureIssues(timeline)[0]).toMatch(/needs a slot of: past, present, future/);
    const w: Structure = { framework: 'five_w_one_h', framework_version: 1, nodes: ['who', 'who', 'when', 'why'].map((slot, i) => node(i, { slot })) };
    expect(structureIssues(w)).toContain('five_w_one_h uses each slot once');
    expect(FRAMEWORKS.are.minNodes).toBe(3);
  });
});
