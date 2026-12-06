import { Module } from '@nestjs/common';
import { BillingQuotaModule } from '../billing-quota/billing-quota.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { ReviewModule } from '../review/review.module.js';
import { PracticeController } from './practice.controller.js';
import { ProgressController } from './progress.controller.js';
import { PracticeRepository } from './practice.repository.js';
import { PracticeService } from './practice.service.js';

@Module({
  imports: [BillingQuotaModule, CatalogModule, ReviewModule],
  controllers: [PracticeController, ProgressController],
  providers: [PracticeService, PracticeRepository],
  exports: [PracticeService],
})
export class PracticeModule {}
