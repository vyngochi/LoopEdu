import { Controller, Get } from '@nestjs/common';
import type { BudgetStatus } from '@loopedu/shared';
import { Roles } from '../../common/roles.decorator.js';
import { AiService } from './ai.service.js';

@Controller('admin')
export class AiController {
  constructor(private readonly ai: AiService) {}

  /** Month's AI spend against the budget; "warn" from 80% is the signal to act before the 100% kill switch. */
  @Roles('admin')
  @Get('ai-budget')
  budget(): Promise<BudgetStatus> {
    return this.ai.budget();
  }
}
