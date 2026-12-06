import {
  FRAMEWORKS,
  renderPlaceholders,
  type Diagram,
  type BlueprintRules,
  type PlayerStep,
  type PlayerView,
  type QuestionContent,
  type SectionCode,
} from '@loopedu/shared';

/**
 * Timers per question: what the set declares, else the blueprint it was written under. Resolved here so
 * the player never guesses (Part 1 questions carry no timers of their own).
 */
export function planTiming(section: SectionCode, c: QuestionContent, rules: BlueprintRules): PlayerView['timing'] {
  const rule = rules.sections[section];
  if (!rule) throw new Error(`Blueprint has no rules for ${section}`);
  const step = (prep?: number, speak?: number): PlayerStep => ({
    prepSeconds: prep ?? c.prep_seconds ?? rule.prepSeconds,
    speakSeconds: speak ?? c.speaking_seconds ?? rule.speakSeconds.max,
  });
  const steps = c.questions?.length
    ? c.questions.map((q) => (typeof q === 'string' ? step() : step(q.prep_seconds, q.response_seconds)))
    : [step()];
  return { readSeconds: c.read_seconds ?? rule.readSeconds, steps };
}

export type PersonalValues = Partial<Record<string, string>>;

const templates = (c: QuestionContent): string[] => c.sample_answers ?? (c.sample_answer ? [c.sample_answer] : []);

/**
 * Sample answers with placeholders filled in from the learner's profile, else the set's defaults
 * (AC-PERSONAL-01); empty when the set has none (e.g. TOEIC read aloud).
 */
export function renderSamples(c: QuestionContent, values: PersonalValues = {}): string[] {
  return templates(c).map((s) => renderPlaceholders(s, c.personalization_defaults, values));
}

/** How many things a learner can tick off after speaking: cue points of a Part 2 set, else its questions. */
export const checklistSize = (c: QuestionContent): number => c.cue_points?.length ?? c.questions?.length ?? 0;

/**
 * The diagram of a set: its framework's nodes with the sample sentence each one stands for. Spans index the
 * sample before personalisation, so the slice is cut from the template and then filled in; a cut through a
 * placeholder loses the stray braces instead of showing them.
 */
export function buildDiagram(c: QuestionContent, values: PersonalValues = {}): Diagram | null {
  const s = c.structure;
  if (!s) return null;
  const texts = templates(c);
  return {
    framework: { key: s.framework, version: s.framework_version, label: FRAMEWORKS[s.framework].label },
    nodes: s.nodes.map((n) => {
      const slice = n.sample_span ? texts[n.sample_index ?? 0]?.slice(n.sample_span[0], n.sample_span[1]) : undefined;
      const sampleText = slice ? renderPlaceholders(slice, c.personalization_defaults, values).replace(/[{}]/g, '').trim() : '';
      return {
        id: n.id,
        label: n.label,
        keywords: n.keywords,
        slot: n.slot ?? null,
        sampleText: sampleText || null,
        hint: n.hint ?? null,
        state: 'sample' as const,
      };
    }),
  };
}
