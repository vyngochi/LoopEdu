// Planning prices (PRD 15.1); real rates differ by region and model, so each can be overridden in the environment.
const num = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return process.env[name] && Number.isFinite(n) && n >= 0 ? n : fallback;
};

/** Azure Pronunciation Assessment: per hour of audio. */
export const azureCostUsd = (audioSeconds: number) => (audioSeconds / 3600) * num('AZURE_COST_PER_AUDIO_HOUR_USD', 1);

/** OpenAI: per million tokens. */
export const openAiCostUsd = (tokensIn: number, tokensOut: number) =>
  (tokensIn / 1e6) * num('OPENAI_INPUT_USD_PER_M', 0.5) + (tokensOut / 1e6) * num('OPENAI_OUTPUT_USD_PER_M', 2.5);
