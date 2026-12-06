import { Controller, Get } from '@nestjs/common';
import type { Usage } from '@loopedu/shared';
import { CurrentUser, type AuthUser } from '../../common/current-user.js';
import { BillingQuotaService } from './billing-quota.service.js';

@Controller('usage')
export class BillingQuotaController {
  constructor(private readonly quota: BillingQuotaService) {}

  @Get()
  usage(@CurrentUser() user: AuthUser): Promise<Usage> {
    return this.quota.usageNow(user.id);
  }
}
