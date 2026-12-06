import { Module } from '@nestjs/common';
import { DEFAULT_EXTRA_REVIEWS_PER_WEEK } from '@loopedu/shared';
import { CatalogModule } from '../catalog/catalog.module.js';
import { ReviewController } from './review.controller.js';
import { ReviewRepository } from './review.repository.js';
import { EXTRA_REVIEW_WEEKLY_LIMIT, ReviewService } from './review.service.js';

@Module({
  imports: [CatalogModule],
  controllers: [ReviewController],
  providers: [
    ReviewService,
    ReviewRepository,
    {
      provide: EXTRA_REVIEW_WEEKLY_LIMIT,
      // Read inside the factory: main.ts loads .env before the app is created.
      useFactory: (): number => {
        const n = Number(process.env.EXTRA_REVIEW_WEEKLY_LIMIT);
        return process.env.EXTRA_REVIEW_WEEKLY_LIMIT && Number.isInteger(n) && n >= 0 ? n : DEFAULT_EXTRA_REVIEWS_PER_WEEK;
      },
    },
  ],
  exports: [ReviewService],
})
export class ReviewModule {}
