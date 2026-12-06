import { Injectable } from '@nestjs/common';
import {
  GUARDIAN_AGE_MAX,
  MIN_AGE,
  VOICE_CONSENT_TYPE,
  VOICE_POLICY_VERSION,
  type ConsentRequest,
  type VoiceEligibility,
} from '@loopedu/shared';
import { ApiException } from '../../common/api-exception.js';
import { AuthService } from '../auth/auth.service.js';
import { PrivacyRepository } from './privacy.repository.js';

@Injectable()
export class PrivacyService {
  constructor(
    private readonly repo: PrivacyRepository,
    private readonly auth: AuthService,
  ) {}

  /**
   * Whether this learner may record now (PRD 7.7): consent for the current policy version, and for learners
   * aged 14–15 the guardian flag an admin sets. Anyone younger cannot hold an account at all.
   */
  async eligibility(userId: string, now = new Date()): Promise<VoiceEligibility> {
    const [last, me] = await Promise.all([this.repo.latest(userId, VOICE_CONSENT_TYPE), this.auth.me(userId)]);
    const consent: VoiceEligibility['consent'] = !last ? 'missing' : last.revokedAt ? 'revoked' : last.policyVersion === VOICE_POLICY_VERSION ? 'granted' : 'outdated';

    const { birthYear, guardianConsent } = me.profile;
    // A learner who never gave a birth year has not finished onboarding: treated as needing the guardian flag.
    const age = birthYear === null ? null : now.getUTCFullYear() - birthYear;
    const needsGuardian = age === null || (age >= MIN_AGE && age <= GUARDIAN_AGE_MAX);
    const guardian: VoiceEligibility['guardian'] = !needsGuardian ? 'not_needed' : guardianConsent ? 'ok' : 'missing';

    return { policyVersion: VOICE_POLICY_VERSION, consent, guardian, canRecord: consent === 'granted' && guardian !== 'missing' };
  }

  /** Grants or withdraws. A grant must name the version the learner actually read. */
  async record(userId: string, req: ConsentRequest): Promise<VoiceEligibility> {
    if (req.action === 'grant' && req.policyVersion !== VOICE_POLICY_VERSION) {
      throw new ApiException('VALIDATION_FAILED', 'The privacy policy changed. Please read the new version and agree again.');
    }
    await this.repo.append(userId, VOICE_CONSENT_TYPE, req.policyVersion, req.action, new Date());
    return this.eligibility(userId);
  }

  /** Gate of the upload URL (AC-VOICE-01): no valid consent, no recording. */
  async assertCanRecord(userId: string): Promise<void> {
    const e = await this.eligibility(userId);
    if (e.canRecord) return;
    throw new ApiException(
      'CONSENT_REQUIRED',
      e.guardian === 'missing' && e.consent === 'granted'
        ? 'A parent or guardian must agree before you can record. Please ask your teacher or LoopEdu support.'
        : 'Please agree to the voice recording policy before you record.',
    );
  }
}
