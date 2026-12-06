import { Module } from '@nestjs/common';
import { AiController } from './ai.controller.js';
import { AiService } from './ai.service.js';
import { AiUsageRepository } from './ai-usage.repository.js';
import { SpeechAdapter, AzureSpeechAdapter } from './azure-speech.adapter.js';
import { FeedbackAdapter, OpenAiFeedbackAdapter } from './openai-feedback.adapter.js';

@Module({
  controllers: [AiController],
  providers: [
    AiService,
    AiUsageRepository,
    { provide: SpeechAdapter, useClass: AzureSpeechAdapter },
    { provide: FeedbackAdapter, useClass: OpenAiFeedbackAdapter },
  ],
  exports: [AiService],
})
export class AiModule {}
