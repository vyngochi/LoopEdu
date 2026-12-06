import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { ConsentRequestSchema, type ConsentRequest, type VoiceEligibility } from '@loopedu/shared';
import { CurrentUser, type AuthUser } from '../../common/current-user.js';
import { PrivacyService } from './privacy.service.js';

@Controller('consents')
export class PrivacyController {
  constructor(private readonly privacy: PrivacyService) {}

  /** Where the learner stands: consent state for the current policy version, and the guardian rule. */
  @Get()
  status(@CurrentUser() user: AuthUser): Promise<VoiceEligibility> {
    return this.privacy.eligibility(user.id);
  }

  @Post()
  @HttpCode(200)
  record(@CurrentUser() user: AuthUser, @Body({ schema: ConsentRequestSchema }) body: ConsentRequest): Promise<VoiceEligibility> {
    return this.privacy.record(user.id, body);
  }
}
