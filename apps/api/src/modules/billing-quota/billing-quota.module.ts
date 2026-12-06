import { Module } from '@nestjs/common';
import { BillingQuotaController } from './billing-quota.controller.js';
import { BillingQuotaRepository } from './billing-quota.repository.js';
import { BillingQuotaService } from './billing-quota.service.js';

@Module({
  controllers: [BillingQuotaController],
  providers: [BillingQuotaService, BillingQuotaRepository],
  exports: [BillingQuotaService],
})
export class BillingQuotaModule {}
