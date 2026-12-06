import { VOICE_POLICY_VERSION } from '@loopedu/shared';
import { createVoiceFixture } from '../../../common/testing/voice-fixture.js';

describe('PrivacyService (PRD 7.7)', () => {
  let f: Awaited<ReturnType<typeof createVoiceFixture>>;
  beforeEach(async () => (f = await createVoiceFixture()));
  afterEach(() => f.close());

  const grant = (userId: string, policyVersion = VOICE_POLICY_VERSION) => f.privacy.record(userId, { action: 'grant', policyVersion });

  it('a learner who never agreed cannot record (AC-VOICE-01)', async () => {
    const u = await f.user('a');
    expect(await f.privacy.eligibility(u)).toMatchObject({ consent: 'missing', canRecord: false });
    await expect(f.privacy.assertCanRecord(u)).rejects.toMatchObject({ response: { code: 'CONSENT_REQUIRED' } });
  });

  it('agreeing opens recording; withdrawing closes it again; each is its own record', async () => {
    const u = await f.user('a');
    expect(await grant(u)).toMatchObject({ consent: 'granted', canRecord: true });
    expect(await f.privacy.record(u, { action: 'revoke', policyVersion: VOICE_POLICY_VERSION })).toMatchObject({ consent: 'revoked', canRecord: false });
    expect(await grant(u)).toMatchObject({ consent: 'granted', canRecord: true });
  });

  it('a new policy version asks everyone again', async () => {
    const u = await f.user('a');
    await f.repoPrivacyAt(u, '2020-01-01');
    expect(await f.privacy.eligibility(u)).toMatchObject({ consent: 'outdated', canRecord: false });
  });

  it('refuses to record agreement to a policy version that is not the current one', async () => {
    const u = await f.user('a');
    await expect(grant(u, '1999-01-01')).rejects.toMatchObject({ response: { code: 'VALIDATION_FAILED' } });
  });

  it('a 14-15 year old also needs the guardian flag, an older learner does not', async () => {
    const year = new Date().getUTCFullYear();
    const u = await f.user('kid');
    f.state.profile = { birthYear: year - 15, guardianConsent: false };
    await grant(u);
    expect(await f.privacy.eligibility(u)).toMatchObject({ guardian: 'missing', canRecord: false });
    await expect(f.privacy.assertCanRecord(u)).rejects.toMatchObject({ response: { code: 'CONSENT_REQUIRED' } });
    f.state.profile = { birthYear: year - 15, guardianConsent: true };
    expect(await f.privacy.eligibility(u)).toMatchObject({ guardian: 'ok', canRecord: true });
    f.state.profile = { birthYear: year - 16, guardianConsent: false };
    expect(await f.privacy.eligibility(u)).toMatchObject({ guardian: 'not_needed', canRecord: true });
  });

  it('a learner with no birth year on file is held back until onboarding is done', async () => {
    const u = await f.user('a');
    f.state.profile = { birthYear: null, guardianConsent: false };
    await grant(u);
    expect((await f.privacy.eligibility(u)).canRecord).toBe(false);
  });
});
