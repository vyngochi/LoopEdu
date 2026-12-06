import { Injectable } from '@nestjs/common';
import {
  QuestionContentSchema,
  type AssessmentMode,
  type ExamTrack,
  type Diagram,
  type LearnerQuestionContent,
  type PlayerView,
  type SupportLevel,
  type QuestionContent,
  type ListQuestionSetsQuery,
  type QuestionSetDetail,
  type QuestionSetSummary,
  type Topic,
} from '@loopedu/shared';
import { ApiException } from '../../common/api-exception.js';
import { ContentAdminService } from '../content-admin/content-admin.service.js';
import { CatalogRepository } from './catalog.repository.js';
import { buildDiagram, checklistSize, planTiming, renderSamples, type PersonalValues } from './player-view.js';

type Row = Awaited<ReturnType<CatalogRepository['list']>>[number];

export interface VoiceSpec {
  track: ExamTrack;
  mode: AssessmentMode;
  referenceText: string | null;
  prompt: string;
  checklist: string[];
  nodes: { id: string; label: string }[];
}

const toSummary = (r: Row): QuestionSetSummary => ({
  id: r.id,
  topic: { id: r.topicId, slug: r.topicSlug, name: r.topicName },
  examType: r.examType,
  sectionCode: r.sectionCode,
  difficulty: r.difficulty,
  versionId: r.versionId,
  versionNo: r.versionNo,
  // The query only returns these two (see visible() in the repository).
  status: r.status as 'published' | 'pending_review',
});

/** Allow-list projection: sample answers, patterns and structure in content_json are never copied. */
function toLearnerContent(c: QuestionContent): LearnerQuestionContent {
  return {
    prompt: c.prompt,
    cuePoints: c.cue_points,
    questions: c.questions?.map((q) =>
      typeof q === 'string' ? q : { text: q.text, prepSeconds: q.prep_seconds, responseSeconds: q.response_seconds },
    ),
    passage: c.passage,
    infoTable: c.info_table,
    readSeconds: c.read_seconds,
    prepSeconds: c.prep_seconds,
    speakingSeconds: c.speaking_seconds,
    ideaHints: c.idea_hints,
    usefulExpressions: c.useful_expressions,
  };
}

@Injectable()
export class CatalogService {
  constructor(
    private readonly repo: CatalogRepository,
    private readonly blueprints: ContentAdminService,
  ) {}

  /** Topics that have at least one set this learner can open, with the sections available. */
  async listTopics(userId: string, exam?: ListQuestionSetsQuery['exam']): Promise<Topic[]> {
    const byTopic = new Map<string, Topic>();
    for (const r of await this.repo.list(userId, { exam })) {
      const t = byTopic.get(r.topicId) ?? { id: r.topicId, slug: r.topicSlug, name: r.topicName, sections: [] };
      if (!t.sections.includes(r.sectionCode)) t.sections.push(r.sectionCode);
      byTopic.set(r.topicId, t);
    }
    return [...byTopic.values()];
  }

  async listQuestionSets(userId: string, q: ListQuestionSetsQuery): Promise<QuestionSetSummary[]> {
    return (await this.repo.list(userId, { exam: q.exam, section: q.section, topicSlug: q.topic })).map(toSummary);
  }

  /** The version a learner would study now: the current version of a set they may see, else NOT_FOUND. */
  async resolveStartableVersion(userId: string, setId: string): Promise<string> {
    const row = await this.repo.get(userId, setId);
    if (!row) throw new ApiException('NOT_FOUND', 'Question set not found');
    return row.versionId;
  }

  /** A pinned version for a session or review. No visibility check: the caller already proved ownership. */
  async getVersion(versionId: string) {
    const row = await this.repo.getVersion(versionId);
    if (!row) throw new ApiException('NOT_FOUND', 'Question set version not found');
    const raw = QuestionContentSchema.parse(row.contentJson);
    return {
      set: {
        id: row.id,
        topic: { id: row.topicId, slug: row.topicSlug, name: row.topicName },
        examType: row.examType,
        sectionCode: row.sectionCode,
        difficulty: row.difficulty,
        versionNo: row.versionNo,
      },
      content: toLearnerContent(raw),
      raw,
      blueprintId: row.blueprintId,
    };
  }

  /**
   * What the player gets for one pinned version: only the help the support level allows (AC-DIAGRAM-02),
   * the sample with placeholders filled in (AC-PRACTICE-02) and timers from the set or its blueprint.
   */
  async playerView(versionId: string, level: SupportLevel, values: PersonalValues = {}): Promise<PlayerView> {
    const v = await this.getVersion(versionId);
    const { ideaHints, usefulExpressions, ...content } = v.content;
    return {
      questionSet: v.set,
      content: level === 'none' ? content : { ...content, ideaHints, usefulExpressions },
      sampleAnswers: level === 'sample' ? renderSamples(v.raw, values) : null,
      timing: planTiming(v.set.sectionCode, v.raw, await this.blueprints.getBlueprintRules(v.blueprintId)),
    };
  }

  /**
   * The diagram of a pinned version. The caller decides when the learner may see it (only after speaking,
   * AC-DIAGRAM-02); a set without a diagram is NOT_FOUND.
   */
  async diagram(versionId: string, values: PersonalValues = {}): Promise<Diagram> {
    const diagram = buildDiagram((await this.getVersion(versionId)).raw, values);
    if (!diagram) throw new ApiException('NOT_FOUND', 'This set has no diagram');
    return diagram;
  }

  /** The sample of a pinned version for a learner who earned it (survey submitted). */
  async sampleAnswers(versionId: string, values: PersonalValues = {}): Promise<string[]> {
    return renderSamples((await this.getVersion(versionId)).raw, values);
  }

  /** How many cue points or questions a survey checklist has for this version. */
  async checklistSize(versionId: string): Promise<number> {
    return checklistSize((await this.getVersion(versionId)).raw);
  }

  /**
   * What a recording of this version is scored against (PRD 7): read-along with the text the learner was
   * shown, or free speech. Read-along when the sample was visible when recording began (AC-VOICE-11), and
   * always for TOEIC read aloud, where the passage is the text (AC-TOEIC-02). The text is rendered now and
   * snapshotted by the caller, so a later edit cannot change what was scored.
   */
  async voiceSpec(versionId: string, level: SupportLevel, values: PersonalValues = {}): Promise<VoiceSpec> {
    const v = await this.getVersion(versionId);
    const c = v.raw;
    const samples = renderSamples(c, values);
    const reference =
      v.set.sectionCode === 'toeic_read_aloud' ? (c.passage ?? null) : level === 'sample' && samples.length ? samples.join(' ') : null;
    const questions = (c.questions ?? []).map((q) => (typeof q === 'string' ? q : q.text));
    return {
      track: v.set.examType,
      mode: reference ? 'read_along' : 'free',
      referenceText: reference,
      prompt: [c.prompt, ...questions].filter(Boolean).join('\n'),
      checklist: c.cue_points ?? questions,
      nodes: (c.structure?.nodes ?? []).map((n) => ({ id: n.id, label: n.label })),
    };
  }

  /** A draft or another learner's pending set looks the same as a missing one, so ids cannot be probed. */
  async getQuestionSet(userId: string, id: string): Promise<QuestionSetDetail> {
    const row = await this.repo.get(userId, id);
    if (!row) throw new ApiException('NOT_FOUND', 'Question set not found');
    return { ...toSummary(row), content: toLearnerContent(QuestionContentSchema.parse(row.contentJson)) };
  }
}
