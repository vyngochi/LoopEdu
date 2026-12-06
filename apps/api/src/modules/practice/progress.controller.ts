import { Controller, Get, Query } from '@nestjs/common';
import { ListHistoryQuerySchema, type HistoryList, type ListHistoryQuery, type Progress } from '@loopedu/shared';
import { CurrentUser, type AuthUser } from '../../common/current-user.js';
import { PracticeService } from './practice.service.js';

/** Home and history of the signed-in learner. */
@Controller('me')
export class ProgressController {
  constructor(private readonly practice: PracticeService) {}

  @Get('progress')
  progress(@CurrentUser() user: AuthUser): Promise<Progress> {
    return this.practice.progress(user.id);
  }

  @Get('history')
  history(@CurrentUser() user: AuthUser, @Query({ schema: ListHistoryQuerySchema }) q: ListHistoryQuery): Promise<HistoryList> {
    return this.practice.history(user.id, q.limit, q.offset);
  }
}
