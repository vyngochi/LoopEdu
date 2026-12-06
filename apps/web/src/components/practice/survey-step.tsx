"use client";

import type { PlayerView, Survey } from "@loopedu/shared";
import { useState } from "react";
import { Banner, Button, Checkbox, Radio } from "@/components/shared";

const USED_SAMPLE = [
  { value: "none", label: "Không dùng" },
  { value: "partial", label: "Xem lại một phần" },
  { value: "mostly", label: "Đọc theo phần lớn" },
] as const;

const SCALE = [1, 2, 3, 4, 5] as const;

/** Mục tiêu tick sau khi nói: ý cần nói của đề Part 2, hoặc từng câu hỏi của Part 1 và TOEIC. */
export const checklistOf = (c: PlayerView["content"]): string[] =>
  c.cuePoints ?? c.questions?.map((q) => (typeof q === "string" ? q : q.text)) ?? [];

type Props = {
  level: "diagram" | "none";
  content: PlayerView["content"];
  /** Lưu loát (từ khóa) hoặc tự tin (không hỗ trợ). */
  onSubmit: (survey: Survey) => Promise<void>;
  failed: string | null;
};

/**
 * Khảo sát 2 câu sau khi nói mà không có bài mẫu (PRD 6). Mức từ khóa hỏi đã dùng bài mẫu đến đâu và độ lưu loát;
 * mức không hỗ trợ hỏi đã nói được những ý nào và độ tự tin. Nộp xong mới thấy bài mẫu để đối chiếu.
 */
export function SurveyStep({ level, content, onSubmit, failed }: Props) {
  const [used, setUsed] = useState<(typeof USED_SAMPLE)[number]["value"] | null>(null);
  const [score, setScore] = useState<number | null>(null);
  const [covered, setCovered] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const items = checklistOf(content);
  const ready = score !== null && (level === "none" || used !== null);
  const scoreLabel = level === "diagram" ? "Bạn thấy mình nói trôi chảy đến mức nào?" : "Bạn tự tin đến mức nào với lần nói này?";
  const ends = level === "diagram" ? ["Rất vấp", "Rất trôi chảy"] : ["Chưa tự tin", "Rất tự tin"];

  async function submit() {
    if (!ready) return;
    setBusy(true);
    try {
      await onSubmit(
        level === "diagram"
          ? { supportLevel: "diagram", usedSample: used!, fluency: score }
          : { supportLevel: "none", coveredPoints: [...covered].sort((a, b) => a - b), confidence: score },
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2 className="type-h2 text-heading">Hai câu hỏi nhanh</h2>
        <p className="type-body text-fg-secondary">Trả lời xong, bài mẫu sẽ hiện ra để bạn đối chiếu.</p>
      </div>

      {level === "diagram" ? (
        <fieldset className="flex flex-col gap-1">
          <legend className="type-label mb-1 text-heading">Bạn có dùng bài mẫu không?</legend>
          {USED_SAMPLE.map((o) => (
            <Radio key={o.value} name="used-sample" label={o.label} checked={used === o.value} onChange={() => setUsed(o.value)} />
          ))}
        </fieldset>
      ) : (
        <fieldset className="flex flex-col gap-1">
          <legend className="type-label mb-1 text-heading">Bạn đã nói được những ý nào?</legend>
          {items.map((item, i) => (
            <Checkbox
              key={i}
              label={item}
              checked={covered.includes(i)}
              onChange={(e) => setCovered((c) => (e.target.checked ? [...c, i] : c.filter((x) => x !== i)))}
            />
          ))}
        </fieldset>
      )}

      <fieldset className="flex flex-col gap-1">
        <legend className="type-label mb-1 text-heading">{scoreLabel}</legend>
        {SCALE.map((n) => (
          <Radio
            key={n}
            name="score"
            label={n === 1 ? `1 · ${ends[0]}` : n === 5 ? `5 · ${ends[1]}` : String(n)}
            checked={score === n}
            onChange={() => setScore(n)}
          />
        ))}
      </fieldset>

      {failed && (
        <Banner tone="error" title="Chưa nộp được khảo sát">
          {failed}
        </Banner>
      )}
      {/* Dính đáy vùng cuộn để nút chính luôn thấy được khi danh sách ý dài (DESIGN.md · nguyên tắc 7). */}
      <div className="sticky bottom-0 -mx-4 border-t border-line bg-surface px-4 py-3">
        <Button variant="primary" size="l" fullWidth disabled={!ready} loading={busy} onClick={() => void submit()}>
          {busy ? "Đang nộp…" : "Nộp và xem bài mẫu"}
        </Button>
      </div>
    </div>
  );
}
