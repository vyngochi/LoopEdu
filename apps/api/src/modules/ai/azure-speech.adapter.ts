import * as sdk from 'microsoft-cognitiveservices-speech-sdk';
import { aggregateAzure, type AzureUtterance } from './azure-results.js';
import { AiProviderError, type SpeechInput, type SpeechOutput } from './ai.types.js';

/** Azure is reached only through this port (AGENTS.md "AI"); tests supply their own implementation. */
export abstract class SpeechAdapter {
  abstract assess(input: SpeechInput): Promise<SpeechOutput>;
}

const TIMEOUT_MS = 60_000;

/**
 * Azure AI Speech, Pronunciation Assessment (tech 7.3). Read-along: scripted against the reference text, with
 * miscue detection. Free: unscripted, en-US, so Azure returns the transcript as well. The WAV goes in as one
 * continuous recognition so a 2-minute answer (several utterances) is covered.
 */
export class AzureSpeechAdapter extends SpeechAdapter {
  assess(input: SpeechInput): Promise<SpeechOutput> {
    const key = process.env.AZURE_SPEECH_KEY;
    const region = process.env.AZURE_SPEECH_REGION;
    if (!key || !region) throw new AiProviderError('Azure Speech is not configured', 'azure', false);

    const speech = sdk.SpeechConfig.fromSubscription(key, region);
    speech.speechRecognitionLanguage = 'en-US';
    speech.outputFormat = sdk.OutputFormat.Detailed;
    const pa = new sdk.PronunciationAssessmentConfig(
      input.mode === 'read_along' ? (input.referenceText ?? '') : '',
      sdk.PronunciationAssessmentGradingSystem.HundredMark,
      sdk.PronunciationAssessmentGranularity.Phoneme,
      input.mode === 'read_along',
    );
    pa.enableProsodyAssessment = true;
    const recognizer = new sdk.SpeechRecognizer(speech, sdk.AudioConfig.fromWavFileInput(input.audio));
    pa.applyTo(recognizer);

    return new Promise<SpeechOutput>((resolve, reject) => {
      const utterances: AzureUtterance[] = [];
      let settled = false;
      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        recognizer.close();
        fn();
      };
      const timer = setTimeout(() => finish(() => reject(new AiProviderError('Azure timed out', 'azure', true))), TIMEOUT_MS);

      recognizer.recognized = (_, e) => {
        const json = e.result.properties.getProperty(sdk.PropertyId.SpeechServiceResponse_JsonResult);
        if (e.result.reason === sdk.ResultReason.RecognizedSpeech && json) utterances.push(JSON.parse(json) as AzureUtterance);
      };
      recognizer.canceled = (_, e) => {
        if (e.reason === sdk.CancellationReason.Error) {
          // 4xx means a bad key or request: another attempt will not help. Anything else is worth retrying.
          const auth = e.errorCode === sdk.CancellationErrorCode.AuthenticationFailure || e.errorCode === sdk.CancellationErrorCode.BadRequestParameters;
          finish(() => reject(new AiProviderError(`Azure: ${e.errorDetails}`, 'azure', !auth)));
        } else {
          done();
        }
      };
      recognizer.sessionStopped = () => done();
      const done = () => finish(() => resolve({ ...aggregateAzure(utterances, input.mode), raw: utterances, provider: `azure-speech-sdk@${region}` }));

      recognizer.startContinuousRecognitionAsync(undefined, (err) => finish(() => reject(new AiProviderError(`Azure: ${err}`, 'azure', true))));
    });
  }
}
