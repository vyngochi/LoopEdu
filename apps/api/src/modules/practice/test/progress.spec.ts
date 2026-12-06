import { and, eq } from 'drizzle-orm';
import { creditLedger, reviewTasks } from '../../../db/schema/index.js';
import { createLearningFixture, part2, toeicRespond } from '../../../common/testing/learning-fixture.js';

let f: Awaited<ReturnType<typeof createLearningFixture>>;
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
const progress = (user: string, when: string) => f.at(when, () => f.practice.progress(user));

/** Starts and finishes one session at `when`. */
async function study(user: string, setId: string, when: string, rating: 'good' | 'not_yet' = 'good', level: 'sample' | 'none' = 'sample') {
  const session = await f.practice.start(user, { questionSetId: setId, supportLevel: level });
  return f.at(when, () => f.practice.complete(user, session.id, { selfRating: rating }));
}

const fresh = async () => {
  const user = await f.user(`user${++n}`);
  const set = await f.publish({ content: part2({ prompt: `Describe item ${n}.` }) });
  return { user, set };
};

describe('streak (PRD 6)', () => {
  it('counts a day only when something was finished, in the learner local date', async () => {
    const { user, set } = await fresh();
    const other = await f.publish({ content: part2({ prompt: 'Another one.' }) });
    await study(user, set.id, '2027-06-01T05:00:00Z');
    // 18:00 UTC on June 1 is 01:00 on June 2 in Vietnam: the second day.
    await study(user, other.id, '2027-06-01T18:00:00Z');
    // Opening a session without finishing it is not studying.
    await f.practice.start(user, { questionSetId: set.id, supportLevel: 'none' });

    expect((await progress(user, '2027-06-02T10:00:00Z')).streak).toEqual({ current: 2, longest: 2, studiedToday: true });
    // Alive until the end of the next day, then gone.
    expect((await progress(user, '2027-06-03T10:00:00Z')).streak).toEqual({ current: 2, longest: 2, studiedToday: false });
    expect((await progress(user, '2027-06-05T10:00:00Z')).streak).toEqual({ current: 0, longest: 2, studiedToday: false });
  });

  it('counts a finished review too, and never another learner\'s days', async () => {
    const { user, set } = await fresh();
    await study(user, set.id, '2027-06-01T05:00:00Z');
    const task = (await f.at('2027-06-04T05:00:00Z', () => f.reviews.listDue(user, 50, 0))).items.find((t) => t.milestoneDays === 3)!;
    await f.at('2027-06-04T05:00:00Z', () => f.reviews.complete(user, task.id, { selfRating: 'good', supportLevel: 'sample' }));

    const p = await progress(user, '2027-06-04T09:00:00Z');
    expect(p.streak).toEqual({ current: 1, longest: 1, studiedToday: true });
    expect((await progress(await f.user('idle'), '2027-06-04T09:00:00Z')).streak).toEqual({ current: 0, longest: 0, studiedToday: false });
  });
});

describe('Home (B11)', () => {
  it('lists due reviews of every track, overdue first, at most five (AC-TRACK-01)', async () => {
    const user = await f.user(`multi${++n}`);
    f.state.profile = { examTrack: 'toeic' };
    const toeic = await f.publish({ examType: 'toeic', sectionCode: 'toeic_respond', content: toeicRespond({ topic: `T${n}` }) });
    const ielts = await f.publish({ content: part2({ prompt: `Track ${n}.` }) });
    await study(user, ielts.id, '2027-06-01T05:00:00Z');
    await study(user, toeic.id, '2027-06-02T05:00:00Z');

    // The learner has switched to TOEIC, yet the IELTS review that came due first is still on top.
    const p = await progress(user, '2027-06-05T05:00:00Z');
    expect(p.due.total).toBe(2);
    expect(p.due.items.map((t) => t.questionSet.examType)).toEqual(['ielts', 'toeic']);
    expect(p.due.items[0].daysOverdue).toBe(1);

    const many = await f.user(`many${++n}`);
    for (let i = 0; i < 7; i++) await study(many, (await f.publish({ content: part2({ prompt: `Many ${n}-${i}.` }) })).id, '2027-06-01T05:00:00Z');
    const m = await progress(many, '2027-06-04T05:00:00Z');
    expect(m.due.total).toBe(7);
    expect(m.due.items).toHaveLength(5);
  });

  it('suggests sets of the chosen track the learner has not finished, their level first, at most three', async () => {
    const user = await f.user(`pick${++n}`);
    f.state.profile = { examTrack: 'ielts', level: 'advanced' };
    const sets = [];
    for (const difficulty of ['beginner', 'advanced', 'intermediate', 'advanced', 'beginner'] as const) {
      sets.push(await f.publish({ content: part2({ prompt: `Pick ${n} ${sets.length}.`, difficulty }) }));
    }
    await f.publish({ examType: 'toeic', sectionCode: 'toeic_respond', content: toeicRespond({ topic: `P${n}` }) });
    await study(user, sets[1].id, '2027-06-01T05:00:00Z');

    const { todaySets } = await progress(user, '2027-06-02T05:00:00Z');
    expect(todaySets.length).toBeLessThanOrEqual(3);
    expect(todaySets.every((s) => s.examType === 'ielts')).toBe(true);
    expect(todaySets.map((s) => s.id)).not.toContain(sets[1].id);
    expect(todaySets[0].difficulty).toBe('advanced');

    f.state.profile = { examTrack: 'toeic', level: 'beginner' };
    expect((await progress(user, '2027-06-02T05:00:00Z')).todaySets.every((s) => s.examType === 'toeic')).toBe(true);
    f.state.profile = {};
    expect((await progress(user, '2027-06-02T05:00:00Z')).todaySets).toEqual([]);
  });

  it('reports the quota left from the ledger, resetting on the first of the month', async () => {
    const user = await f.user(`quota${++n}`);
    expect((await progress(user, '2027-06-30T05:00:00Z')).usage).toEqual({ limit: 10, used: 0, remaining: 10, period: '2027-06', resetsOn: '2027-07-01' });

    await f.db.insert(creditLedger).values([
      { userId: user, period: '2027-06', entryType: 'grant', amount: 10, requestKey: `grant-${user}` },
      { userId: user, period: '2027-06', entryType: 'reserve', amount: -1, requestKey: `r1-${user}` },
      { userId: user, period: '2027-06', entryType: 'reserve', amount: -1, requestKey: `r2-${user}` },
      { userId: user, period: '2027-06', entryType: 'release', amount: 1, requestKey: `r2-release-${user}` },
    ]);
    expect((await progress(user, '2027-06-30T05:00:00Z')).usage).toMatchObject({ used: 1, remaining: 9 });
    // 17:30 UTC on June 30 is already July 1 in Vietnam: a new month, a fresh allowance.
    expect((await progress(user, '2027-06-30T17:30:00Z')).usage).toEqual({ limit: 10, used: 0, remaining: 10, period: '2027-07', resetsOn: '2027-08-01' });
    expect(await f.at('2027-12-31T05:00:00Z', () => f.quota.usageNow(user))).toMatchObject({ period: '2027-12', resetsOn: '2028-01-01' });
  });
});

describe('history', () => {
  it('merges practice and reviews, newest first, with paging and a total', async () => {
    const { user, set } = await fresh();
    await study(user, set.id, '2027-06-01T05:00:00Z');
    const task = (await f.at('2027-06-04T05:00:00Z', () => f.reviews.listDue(user, 50, 0))).items.find((t) => t.milestoneDays === 3)!;
    await f.at('2027-06-04T05:00:00Z', () => f.reviews.complete(user, task.id, { selfRating: 'partial', supportLevel: 'sample' }));
    await study(user, set.id, '2027-06-05T05:00:00Z', 'good', 'none');

    const all = await f.practice.history(user, 20, 0);
    expect(all.total).toBe(3);
    expect(all.items.map((i) => [i.kind, i.milestoneDays])).toEqual([['practice', null], ['review', 3], ['practice', null]]);
    expect(all.items[1]).toMatchObject({ selfRating: 'partial', supportLevel: 'sample', questionSet: { id: set.id } });

    const second = await f.practice.history(user, 1, 1);
    expect(second.items.map((i) => i.id)).toEqual([all.items[1].id]);
    expect(second.total).toBe(3);
    expect((await f.practice.history(await f.user(`nobody${++n}`), 20, 0))).toEqual({ total: 0, items: [] });
  });

  it('shows the latest five on Home', async () => {
    const user = await f.user(`hist${++n}`);
    for (let i = 0; i < 6; i++) await study(user, (await f.publish({ content: part2({ prompt: `Hist ${n}-${i}.` }) })).id, `2027-06-0${i + 1}T05:00:00Z`);
    const p = await progress(user, '2027-06-07T05:00:00Z');
    expect(p.recent).toHaveLength(5);
    expect(p.recent[0].completedAt > p.recent[4].completedAt).toBe(true);
  });
});

describe('"Chưa nhớ" asks for an extra review (AC-REVIEW-05)', () => {
  const extras = (user: string) => f.reviews.completedLocalDates(user, 'UTC').then(() => f.db.select().from(reviewTasks).where(eq(reviewTasks.kind, 'extra')));

  it('creates one for tomorrow and leaves the three milestones alone', async () => {
    const { user, set } = await fresh();
    const done = await study(user, set.id, '2027-06-01T05:00:00Z', 'not_yet', 'none');
    expect(done.extraReview).toEqual({ status: 'created', weeklyLimit: 3 });

    const mine = (await extras(user)).filter((t) => t.sourceRef === done.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ dueOn: '2027-06-02', supportLevel: 'none', completedAt: null });
    const due = await f.at('2027-07-30T05:00:00Z', () => f.reviews.listDue(user, 50, 0));
    expect(due.items.filter((t) => t.kind === 'scheduled').map((t) => t.dueOn)).toEqual(['2027-06-04', '2027-06-08', '2027-06-22']);
  });

  it('asks for nothing after a good rating, and a repeated completion changes nothing', async () => {
    const { user, set } = await fresh();
    const session = await f.practice.start(user, { questionSetId: set.id, supportLevel: 'sample' });
    const first = await f.at('2027-06-01T05:00:00Z', () => f.practice.complete(user, session.id, { selfRating: 'good' }));
    expect(first.extraReview).toEqual({ status: 'not_needed', weeklyLimit: 3 });

    const bad = await f.practice.start(user, { questionSetId: set.id, supportLevel: 'sample' });
    await f.at('2027-06-02T05:00:00Z', () => f.practice.complete(user, bad.id, { selfRating: 'not_yet' }));
    const again = await f.at('2027-06-02T06:00:00Z', () => f.practice.complete(user, bad.id, { selfRating: 'not_yet' }));
    expect(again.extraReview).toBeNull();
    expect((await f.db.select().from(reviewTasks).where(and(eq(reviewTasks.kind, 'extra'), eq(reviewTasks.sourceRef, bad.id))))).toHaveLength(1);
  });

  it('creates one when the same completion arrives in parallel', async () => {
    const { user, set } = await fresh();
    const session = await f.practice.start(user, { questionSetId: set.id, supportLevel: 'sample' });
    await f.at('2027-06-01T05:00:00Z', () => Promise.all(Array.from({ length: 5 }, () => f.practice.complete(user, session.id, { selfRating: 'not_yet' }))));
    expect((await f.db.select().from(reviewTasks).where(and(eq(reviewTasks.kind, 'extra'), eq(reviewTasks.sourceRef, session.id))))).toHaveLength(1);
  });
});

describe('the diagram of a session (AC-DIAGRAM-02)', () => {
  it('opens only after the session is finished, personalised, and only for the owner', async () => {
    const { user, set } = await fresh();
    f.state.profile = { preferredName: 'Minh', cityKey: 'hue' };
    const session = await f.practice.start(user, { questionSetId: set.id, supportLevel: 'sample' });
    await expect(f.practice.diagram(user, session.id)).rejects.toMatchObject(code('CONFLICT'));
    await f.at('2027-06-01T05:00:00Z', () => f.practice.complete(user, session.id, { selfRating: 'good' }));

    const diagram = await f.practice.diagram(user, session.id);
    expect(diagram.framework).toEqual({ key: 'mind_map_cue_points', version: 1, label: 'Sơ đồ ý theo gợi ý' });
    expect(diagram.nodes.map((x) => [x.label, x.state])).toEqual([['what it is', 'sample'], ['when you started', 'sample'], ['how you use it', 'sample'], ['why it matters', 'sample']]);
    // The span cuts the template, then the learner's values fill it in; the default occupation stays.
    expect(diagram.nodes[0].sampleText).toBe('I am Minh, a student in Hue.');
    expect(diagram.nodes[1].sampleText).toBe('I started three years ago.');
    expect(diagram.nodes[3]).toMatchObject({ sampleText: null, hint: 'Say why it matters.' });
    expect(JSON.stringify(diagram)).not.toContain('{{');

    await expect(f.practice.diagram(await f.user(`snoop${++n}`), session.id)).rejects.toMatchObject(code('NOT_FOUND'));
  });

  it('is NOT_FOUND for a set without a diagram, and never part of the player response', async () => {
    const { user } = await fresh();
    const plain = await f.publish({ content: part2({ prompt: 'No diagram here.', structure: undefined }) });
    const session = await f.practice.start(user, { questionSetId: plain.id, supportLevel: 'sample' });
    expect(JSON.stringify(session)).not.toContain('structure');
    await f.at('2027-06-01T05:00:00Z', () => f.practice.complete(user, session.id, { selfRating: 'good' }));
    await expect(f.practice.diagram(user, session.id)).rejects.toMatchObject(code('NOT_FOUND'));
  });
});

describe('sample personalisation (AC-PERSONAL-01, AC-PRACTICE-02)', () => {
  it('uses the profile, falls back to the set default per field, and follows a later change', async () => {
    const { user, set } = await fresh();
    const sample = async () => (await f.practice.start(user, { questionSetId: set.id, supportLevel: 'sample' })).sampleAnswers![0];

    expect(await sample()).toBe('I am Lan, a student in Hanoi. I started three years ago. I use it every day. I love reading.');
    f.state.profile = { preferredName: 'Minh', cityKey: 'da_nang', occupationKey: 'engineer', hobbyKeys: ['cooking', 'music'] };
    expect(await sample()).toBe('I am Minh, an engineer in Da Nang. I started three years ago. I use it every day. I love cooking.');
    f.state.profile = { preferredName: 'Minh', cityKey: null, occupationKey: null, hobbyKeys: [] };
    expect(await sample()).toBe('I am Minh, a student in Hanoi. I started three years ago. I use it every day. I love reading.');
  });
});
