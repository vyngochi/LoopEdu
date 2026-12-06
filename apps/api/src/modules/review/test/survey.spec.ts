import { and, eq, getTableColumns } from 'drizzle-orm';
import { learningItems, reviewTasks } from '../../../db/schema/index.js';
import { createLearningFixture, part2 } from '../../../common/testing/learning-fixture.js';

type Fixture = Awaited<ReturnType<typeof createLearningFixture>>;
let f: Fixture;
let n = 0;

beforeAll(async () => {
  f = await createLearningFixture();
}, 60_000);
afterAll(() => f.close());
afterEach(() => {
  vi.useRealTimers();
  f.state.profile = {};
});

const code = (c: string) => ({ response: { code: c } });
const D0 = '2027-06-01T05:00:00Z'; // Tuesday, 12:00 in Vietnam: D+3 is Friday June 4, D+7 is Tuesday June 8.
const D3 = '2027-06-04T05:00:00Z';
const D7 = '2027-06-08T05:00:00Z';

/** A learner who studied a fresh set on June 1; returns who, the set and the task of one milestone. */
async function learnerWithTask(milestone: 3 | 7 | 21 = 3, opts: { rating?: 'good' | 'not_yet' } = {}) {
  const user = await f.user(`learner${++n}`);
  const set = await f.publish({ content: part2({ prompt: `Describe gadget ${n}.` }) });
  const session = await f.practice.start(user, { questionSetId: set.id, supportLevel: 'sample' });
  await f.at(D0, () => f.practice.complete(user, session.id, { selfRating: opts.rating ?? 'good' }));
  const due = await f.at('2027-07-30T05:00:00Z', () => f.reviews.listDue(user, 50, 0));
  const task = due.items.find((t) => t.milestoneDays === milestone)!;
  return { user, set, task };
}

const survey = (user: string, id: string, s: Parameters<Fixture['reviews']['submitSurvey']>[2], when = D3) => f.at(when, () => f.reviews.submitSurvey(user, id, s));
const none = (confidence: number, coveredPoints = [0, 1]) => ({ supportLevel: 'none' as const, coveredPoints, confidence });
const keywords = (fluency: number) => ({ supportLevel: 'diagram' as const, usedSample: 'partial' as const, fluency });
const extrasOf = (user: string) =>
  f.db
    .select(getTableColumns(reviewTasks))
    .from(reviewTasks)
    .innerJoin(learningItems, eq(learningItems.id, reviewTasks.learningItemId))
    .where(and(eq(learningItems.userId, user), eq(reviewTasks.kind, 'extra')));

describe('the sample waits for the survey (AC-REVIEW-04)', () => {
  it('shows no sample text at the keyword and no-support levels, and returns it, personalised, with the survey', async () => {
    const { user, task } = await learnerWithTask(3);
    f.state.profile = { preferredName: 'Minh', cityKey: 'hue', occupationKey: 'student_it', hobbyKeys: ['football'] };

    for (const level of ['diagram', 'none'] as const) {
      const before = await f.at(D3, () => f.reviews.getSession(user, task.id, level));
      expect(before.sampleAnswers).toBeNull();
      expect(JSON.stringify(before)).not.toContain('three years ago');
      expect(before.surveySubmitted).toBe(false);
    }

    const result = await survey(user, task.id, keywords(4));
    expect(result.sampleAnswers).toEqual(['I am Minh, an IT student in Hue. I started three years ago. I use it every day. I love playing football.']);
    expect(result.extraReview.status).toBe('not_needed');
    expect((await f.at(D3, () => f.reviews.getSession(user, task.id, 'diagram'))).surveySubmitted).toBe(true);
  });

  it('starts keywords at D+3, no support at D+7 and D+21', async () => {
    const { user } = await learnerWithTask(3);
    const due = await f.at('2027-07-30T05:00:00Z', () => f.reviews.listDue(user, 50, 0));
    const levels = await Promise.all(due.items.map((t) => f.at('2027-07-30T05:00:00Z', () => f.reviews.getSession(user, t.id, 'none')).then((s) => [s.milestoneDays, s.defaultSupportLevel])));
    expect(levels).toEqual([[3, 'diagram'], [7, 'none'], [21, 'none']]);
  });

  it('cannot finish without the survey of the level used, but the sample level needs none', async () => {
    const { user, task } = await learnerWithTask(3);
    const done = (supportLevel: 'sample' | 'diagram' | 'none') => f.at(D3, () => f.reviews.complete(user, task.id, { selfRating: 'good', supportLevel }));
    await expect(done('none')).rejects.toMatchObject(code('CONFLICT'));
    await survey(user, task.id, keywords(4));
    await expect(done('none')).rejects.toMatchObject(code('CONFLICT')); // the survey was for keywords
    expect((await done('diagram')).selfRating).toBe('good');

    const second = await learnerWithTask(3);
    expect((await f.at(D3, () => f.reviews.complete(second.user, second.task.id, { selfRating: 'good', supportLevel: 'sample' }))).supportLevel).toBe('sample');
  });
});

describe('submitting the survey', () => {
  it('answers a repeat with the same result and refuses a different one', async () => {
    const { user, task } = await learnerWithTask(3);
    const first = await survey(user, task.id, none(4, [1, 0, 1]));
    expect(await survey(user, task.id, none(4, [0, 1]))).toEqual(first); // same points, any order, no duplicates
    await expect(survey(user, task.id, none(5))).rejects.toMatchObject(code('CONFLICT'));
    await expect(survey(user, task.id, keywords(4))).rejects.toMatchObject(code('CONFLICT'));
  });

  it('keeps one survey when the same request arrives in parallel', async () => {
    const { user, task } = await learnerWithTask(3);
    const results = await f.at(D3, () => Promise.all(Array.from({ length: 5 }, () => f.reviews.submitSurvey(user, task.id, none(4)))));
    expect(new Set(results.map((r) => JSON.stringify(r.sampleAnswers))).size).toBe(1);
  });

  it('rejects checklist points past the cue points, other learners, tasks not due and unknown ids', async () => {
    const { user, task } = await learnerWithTask(7);
    await expect(survey(user, task.id, none(4, [0, 4]), D7)).rejects.toMatchObject(code('VALIDATION_FAILED'));
    await expect(survey(await f.user('stranger'), task.id, none(4), D7)).rejects.toMatchObject(code('NOT_FOUND'));
    await expect(survey(user, task.id, none(4), D3)).rejects.toMatchObject(code('CONFLICT'));
    await expect(survey(user, crypto.randomUUID(), none(4), D7)).rejects.toMatchObject(code('NOT_FOUND'));
  });
});

describe('extra reviews (AC-REVIEW-05)', () => {
  it('a low survey score schedules one extra for tomorrow without moving the three milestones', async () => {
    const { user, task } = await learnerWithTask(3);
    const before = (await f.at('2027-07-30T05:00:00Z', () => f.reviews.listDue(user, 50, 0))).items.map((t) => [t.milestoneDays, t.dueOn]);

    const result = await survey(user, task.id, keywords(2));
    expect(result.extraReview).toEqual({ status: 'created', weeklyLimit: 3 });
    const [extra] = await extrasOf(user);
    expect(extra).toMatchObject({ dueOn: '2027-06-05', milestoneDays: null, supportLevel: 'diagram', sourceRef: task.id, completedAt: null });

    const after = (await f.at('2027-07-30T05:00:00Z', () => f.reviews.listDue(user, 50, 0))).items.filter((t) => t.kind === 'scheduled').map((t) => [t.milestoneDays, t.dueOn]);
    expect(after).toEqual(before);
  });

  it('a score of 3 or more asks for nothing', async () => {
    const { user, task } = await learnerWithTask(3);
    expect((await survey(user, task.id, none(3))).extraReview.status).toBe('not_needed');
    expect(await extrasOf(user)).toHaveLength(0);
  });

  it('"Chưa nhớ" schedules one, and a set with an extra waiting gets no second one', async () => {
    const { user, task } = await learnerWithTask(7);
    await survey(user, task.id, none(2), D7); // creates the extra
    const done = await f.at(D7, () => f.reviews.complete(user, task.id, { selfRating: 'not_yet', supportLevel: 'none' }));
    expect(done.extraReview?.status).toBe('already_pending');
    expect(await extrasOf(user)).toHaveLength(1);
  });

  it('repeating the completion does not schedule another', async () => {
    const { user, task } = await learnerWithTask(3);
    const again = () => f.at(D3, () => f.reviews.complete(user, task.id, { selfRating: 'not_yet', supportLevel: 'sample' }));
    expect((await again()).extraReview?.status).toBe('created');
    expect((await again()).extraReview).toBeNull();
    expect(await extrasOf(user)).toHaveLength(1);
  });

  it('stops at the weekly limit and opens again on Monday (local time)', async () => {
    const user = await f.user('busy');
    for (let i = 0; i < 5; i++) {
      const set = await f.publish({ content: part2({ prompt: `Busy ${i}.` }) });
      const session = await f.practice.start(user, { questionSetId: set.id, supportLevel: 'sample' });
      await f.at(D0, () => f.practice.complete(user, session.id, { selfRating: 'good' }));
    }
    const tasks = (await f.at('2027-06-04T05:00:00Z', () => f.reviews.listDue(user, 50, 0))).items;
    // Friday June 4, 12:00 local: three extras fit in this week (Monday May 31 to Sunday June 6).
    const ask = (t: { id: string }, when: string) => survey(user, t.id, keywords(1), when).then((r) => r.extraReview.status);
    const statuses: string[] = [];
    for (const t of tasks.slice(0, 4)) statuses.push(await ask(t, D3));
    expect(statuses).toEqual(['created', 'created', 'created', 'limit_reached']);
    expect(await extrasOf(user)).toHaveLength(3);

    // Monday June 7, 08:00 local (01:00 UTC) is a new week, so the fifth set can have its extra.
    const fifth = (await f.at('2027-06-07T01:00:00Z', () => f.reviews.listDue(user, 50, 0))).items.find((t) => !tasks.slice(0, 4).some((x) => x.id === t.id) && t.milestoneDays === 3);
    expect(fifth).toBeDefined();
    expect(await ask(fifth!, '2027-06-07T01:00:00Z')).toBe('created');
  });

  it('counts the week in the learner timezone, not UTC', async () => {
    // 23:30 UTC on Sunday June 6 is already Monday June 7 in Vietnam, so it belongs to the new week.
    const { user, task } = await learnerWithTask(3);
    await f.at('2027-06-06T23:30:00Z', () => f.reviews.complete(user, task.id, { selfRating: 'not_yet', supportLevel: 'sample' }));
    const [extra] = await extrasOf(user);
    expect(extra.dueOn).toBe('2027-06-08');
  });

  it('keeps the level an extra task starts at, and a finished extra can ask for the next one', async () => {
    const { user, task } = await learnerWithTask(3);
    await survey(user, task.id, keywords(1));
    const extra = (await f.at('2027-06-05T05:00:00Z', () => f.reviews.listDue(user, 50, 0))).items.find((t) => t.kind === 'extra')!;
    const session = await f.at('2027-06-05T05:00:00Z', () => f.reviews.getSession(user, extra.id, 'none'));
    expect(session.defaultSupportLevel).toBe('diagram');

    await survey(user, extra.id, keywords(2), '2027-06-05T05:00:00Z');
    expect((await extrasOf(user)).filter((r) => r.completedAt === null)).toHaveLength(1);
    const done = await f.at('2027-06-05T05:00:00Z', () => f.reviews.complete(user, extra.id, { selfRating: 'not_yet', supportLevel: 'diagram' }));
    expect(done.extraReview?.status).toBe('created');
    expect((await extrasOf(user)).filter((r) => r.completedAt === null).map((r) => r.dueOn)).toEqual(['2027-06-06']);
  });
});

describe('the diagram of a review (AC-DIAGRAM-02)', () => {
  it('opens after the survey, not before, and only for the owner', async () => {
    const { user, task } = await learnerWithTask(3);
    await expect(f.at(D3, () => f.reviews.diagram(user, task.id))).rejects.toMatchObject(code('CONFLICT'));
    await survey(user, task.id, keywords(4));
    const other = await f.user('other');
    const diagram = await f.at(D3, () => f.reviews.diagram(user, task.id));
    expect(diagram.nodes).toHaveLength(4);
    expect(diagram.nodes.every((node) => node.state === 'sample')).toBe(true);
    await expect(f.at(D3, () => f.reviews.diagram(other, task.id))).rejects.toMatchObject(code('NOT_FOUND'));
  });
});
