import { z } from 'zod';

// Structure diagrams (B27, PRD 6 "Sơ đồ cấu trúc"): a framework from the library, filled with the set's own
// keywords. A diagram is a review aid shown after speaking, never while preparing or speaking (AC-DIAGRAM-02).

export const FRAMEWORK_KEYS = ['mind_map_cue_points', 'timeline', 'five_w_one_h', 'are'] as const;
export const FrameworkKeySchema = z.enum(FRAMEWORK_KEYS);
export type FrameworkKey = z.infer<typeof FrameworkKeySchema>;

/** What a node may be called inside a framework; null when the framework has free-form nodes (mind map). */
type Framework = {
  key: FrameworkKey;
  version: number;
  label: string;
  // Sections it suits, for admins picking one and for the seed.
  partScope: readonly string[];
  minNodes: number;
  maxNodes: number;
  slots: readonly string[] | null;
};

// Node ranges live here and in the `frameworks` table (the seed copies them). The PRD asks 4-8 nodes for a
// diagram; ARE is three steps per answer, so it may go down to 3.
export const FRAMEWORKS: Record<FrameworkKey, Framework> = {
  mind_map_cue_points: {
    key: 'mind_map_cue_points',
    version: 1,
    label: 'Sơ đồ ý theo gợi ý',
    partScope: ['ielts_p2'],
    minNodes: 4,
    maxNodes: 8,
    slots: null,
  },
  timeline: {
    key: 'timeline',
    version: 1,
    label: 'Dòng thời gian',
    partScope: ['ielts_p2'],
    minNodes: 4,
    maxNodes: 8,
    slots: ['past', 'present', 'future'],
  },
  five_w_one_h: {
    key: 'five_w_one_h',
    version: 1,
    label: '5W1H',
    partScope: ['ielts_p2'],
    minNodes: 4,
    maxNodes: 6,
    slots: ['who', 'what', 'when', 'where', 'why', 'how'],
  },
  are: {
    key: 'are',
    version: 1,
    label: 'Trả lời – Lý do – Ví dụ',
    partScope: ['ielts_p1', 'toeic_respond', 'toeic_respond_info', 'toeic_opinion'],
    minNodes: 3,
    maxNodes: 8,
    slots: ['answer', 'reason', 'example'],
  },
};

/** One node as stored in `content_json.structure` (snake_case). */
export const StructureNodeSchema = z.object({
  id: z.string().min(1).max(20),
  label: z.string().min(1).max(60),
  keywords: z.array(z.string().min(1).max(40)).max(6),
  // Position of this node among the framework's slots (timeline, 5W1H, ARE).
  slot: z.string().optional(),
  // Index of the cue point or question the node covers (Part 2 cue points, Part 1 / TOEIC questions).
  point: z.int().min(0).max(49).optional(),
  // [start, end) in the sample answer text before personalisation; `sample_index` picks which sample (default 0).
  sample_span: z.tuple([z.int().min(0), z.int().min(1)]).optional(),
  sample_index: z.int().min(0).max(9).optional(),
  // Shown when a branch was missed (B28).
  hint: z.string().max(120).optional(),
});
export type StructureNode = z.infer<typeof StructureNodeSchema>;

export const StructureSchema = z.object({
  framework: FrameworkKeySchema,
  framework_version: z.int().positive(),
  nodes: z.array(StructureNodeSchema),
});
export type Structure = z.infer<typeof StructureSchema>;

/**
 * Rules the schema cannot say: node count of the framework, unique ids, slots, and that every cue point or
 * question is covered (AC-DIAGRAM-01). Returns a list of problems; empty means valid. `points` is how many
 * cue points or questions the set has; leave it out for a set with none.
 */
export function structureIssues(s: Structure, points = 0): string[] {
  const fw = FRAMEWORKS[s.framework];
  const issues: string[] = [];
  if (s.framework_version !== fw.version) issues.push(`framework_version must be ${fw.version} for ${fw.key}`);
  if (s.nodes.length < fw.minNodes || s.nodes.length > fw.maxNodes) {
    issues.push(`${fw.key} needs ${fw.minNodes}-${fw.maxNodes} nodes, got ${s.nodes.length}`);
  }
  const ids = new Set<string>();
  for (const n of s.nodes) {
    if (ids.has(n.id)) issues.push(`duplicate node id "${n.id}"`);
    ids.add(n.id);
    if (fw.slots && (!n.slot || !fw.slots.includes(n.slot))) issues.push(`node "${n.id}" needs a slot of: ${fw.slots.join(', ')}`);
    if (!fw.slots && n.slot) issues.push(`node "${n.id}" must not have a slot in ${fw.key}`);
    if (n.sample_span && n.sample_span[1] <= n.sample_span[0]) issues.push(`node "${n.id}" has an empty sample_span`);
    if (n.point !== undefined && n.point >= points) issues.push(`node "${n.id}" points past the ${points} cue points or questions`);
  }
  // 5W1H uses each question word once.
  if (s.framework === 'five_w_one_h') {
    const slots = s.nodes.map((n) => n.slot);
    if (new Set(slots).size !== slots.length) issues.push('five_w_one_h uses each slot once');
  }
  for (let i = 0; i < points; i++) {
    if (!s.nodes.some((n) => n.point === i)) issues.push(`cue point or question ${i + 1} is not covered by any node`);
  }
  return issues;
}

// What the learner receives. State is "sample" until a spoken-or-missed mark exists (B28 sets spoken/missed).
export const DiagramNodeSchema = z.object({
  id: z.string(),
  label: z.string(),
  keywords: z.array(z.string()),
  slot: z.string().nullable(),
  // The sentence of the sample this node stands for, personalised; null when the set gave no span.
  sampleText: z.string().nullable(),
  hint: z.string().nullable(),
  state: z.enum(['sample', 'spoken', 'missed']),
});
export type DiagramNode = z.infer<typeof DiagramNodeSchema>;

export const DiagramSchema = z.object({
  framework: z.object({ key: FrameworkKeySchema, version: z.int().positive(), label: z.string() }),
  nodes: z.array(DiagramNodeSchema).min(1),
});
export type Diagram = z.infer<typeof DiagramSchema>;
