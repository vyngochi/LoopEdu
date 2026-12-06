"use client";

import { AZURE_SCALE_NOTE_VI, FEEDBACK_NOTE_VI, WEAK_WORD_ACCURACY, type Assessment, type AzureScores } from "@loopedu/shared";
import { useRef, useState } from "react";
import { AiFeedbackBanner, Banner, Button, Card, Dialog, TextArea, cx } from "@/components/shared";
import { reportAssessment } from "@/lib/voice";

const FAILURE_VI: Record<string, string> = {
  SPEECH_FAILED: "Chưa chấm được bản ghi này.",
  FEEDBACK_FAILED: "Chưa viết được phản hồi cho bản ghi này.",
  AUDIO_MISSING: "Không tìm thấy file ghi âm.",
  BUDGET_BLOCKED: "Chấm giọng đang tạm dừng.",
  TIMEOUT: "Chấm quá lâu.",
};

const SCORE_LABEL: [keyof AzureScores, string][] = [
  ["pronunciation", "Phát âm"],
  ["accuracy", "Chính xác"],
  ["fluency", "Lưu loát"],
  ["completeness", "Đầy đủ"],
  ["prosody", "Ngữ điệu"],
];

const signed = (n: number) => `${n > 0 ? "+" : ""}${Math.round(n)}`;

/**
 * Kết quả chấm giọng (PRD 7.5): transcript tô từ yếu, điểm Azure thang 0–100, phản hồi theo tiêu chí có trích dẫn,
 * và (ở lượt ôn) so sánh với lần chấm trước. Không có band hay điểm thi ở bất kỳ đâu.
 */
export function VoiceResult({ assessment: a, checklist = [] }: { assessment: Assessment; checklist?: string[] }) {
  const audio = useRef<HTMLAudioElement>(null);
  const stop = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [reported, setReported] = useState(a.reported);
  const [reportFailed, setReportFailed] = useState(false);

  function playWord(startMs: number, endMs: number) {
    const el = audio.current;
    if (!el) return;
    if (stop.current) clearTimeout(stop.current);
    el.currentTime = startMs / 1000;
    void el.play();
    stop.current = setTimeout(() => el.pause(), Math.max(300, endMs - startMs) + 150);
  }

  async function report() {
    setReportFailed(false);
    try {
      await reportAssessment(a.id, reason.trim());
      setReported(true);
      setReportOpen(false);
    } catch {
      setReportFailed(true);
    }
  }

  if (a.status === "failed")
    return (
      <Banner tone="error" title={FAILURE_VI[a.errorCode ?? ""] ?? "Chưa chấm được bản ghi này."}>
        Không có lượt chấm nào bị trừ. Bạn vẫn hoàn thành phiên luyện bình thường.
      </Banner>
    );
  if (a.dataDeleted || !a.result)
    return <Banner title="Dữ liệu giọng nói đã bị xóa">Kết quả chấm của bản ghi này không còn nữa.</Banner>;

  const r = a.result;
  if (r.insufficientContent)
    return (
      <Banner tone="warning" title="Bản ghi quá ít nội dung để phản hồi">
        Mình nghe được quá ít từ nên không viết phản hồi và không trừ lượt nào. Thử nói dài hơn một chút nhé.
      </Banner>
    );

  const weak = (acc: number | null) => acc !== null && acc <= WEAK_WORD_ACCURACY;
  const cmp = a.comparison;

  return (
    <section aria-label="Kết quả chấm giọng" className="flex flex-col gap-4">
      <AiFeedbackBanner />
      <p className="sr-only">{FEEDBACK_NOTE_VI}</p>
      {a.playbackUrl && <audio ref={audio} src={a.playbackUrl} controls className="w-full" />}

      <Card as="section" aria-label="Transcript" className="flex flex-col gap-2">
        <p className="type-overline text-fg-secondary">Bạn đã nói</p>
        <p className="type-reading">
          {r.words.length === 0
            ? r.transcript
            : r.words.map((w, i) =>
                a.playbackUrl ? (
                  <button
                    key={i}
                    type="button"
                    onClick={() => playWord(w.startMs, w.endMs)}
                    aria-label={`${w.text}${weak(w.accuracy) ? ", chưa tốt" : ""}`}
                    className={cx("cursor-pointer rounded-xs px-0.5", weak(w.accuracy) && "bg-warning-bg text-warning-fg underline decoration-dotted")}
                  >
                    {w.text}{" "}
                  </button>
                ) : (
                  <span key={i} className={cx(weak(w.accuracy) && "bg-warning-bg text-warning-fg")}>
                    {w.text}{" "}
                  </span>
                ),
              )}
        </p>
        {r.words.some((w) => weak(w.accuracy)) && <p className="type-caption text-fg-secondary">Từ tô màu là từ chưa tốt. Chạm vào từ để nghe lại đoạn đó.</p>}
      </Card>

      {r.scores && (
        <Card as="section" aria-label="Điểm Azure" className="flex flex-col gap-3">
          <p className="type-overline text-fg-secondary">Điểm phát âm (Azure)</p>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {SCORE_LABEL.map(([k, label]) =>
              r.scores![k] === null ? null : (
                <div key={k}>
                  <dt className="type-caption text-fg-secondary">{label}</dt>
                  <dd className="type-h2 text-heading">{Math.round(r.scores![k]!)}</dd>
                </div>
              ),
            )}
          </dl>
          <p className="type-caption text-fg-secondary">{AZURE_SCALE_NOTE_VI}</p>
        </Card>
      )}

      {(r.missedWords.length > 0 || r.insertedWords.length > 0) && (
        <Card as="section" aria-label="Khác với bài đọc" className="flex flex-col gap-2">
          {r.missedWords.length > 0 && <p className="type-body">Từ bị bỏ sót: <strong>{r.missedWords.join(", ")}</strong></p>}
          {r.insertedWords.length > 0 && <p className="type-body">Từ thêm vào: <strong>{r.insertedWords.join(", ")}</strong></p>}
        </Card>
      )}

      {cmp && (
        <Card as="section" aria-label="So với lần trước" className="flex flex-col gap-2">
          <p className="type-overline text-fg-secondary">So với lần ôn trước</p>
          <table className="type-body w-full text-left">
            <thead>
              <tr className="type-caption text-fg-secondary">
                <th scope="col" className="font-normal">Tiêu chí</th>
                <th scope="col" className="font-normal">Trước</th>
                <th scope="col" className="font-normal">Lần này</th>
                <th scope="col" className="font-normal">Chênh lệch</th>
              </tr>
            </thead>
            <tbody>
              {(["pronunciation", "accuracy", "fluency"] as const).map((k) => (
                <tr key={k}>
                  <th scope="row" className="font-normal">{SCORE_LABEL.find(([x]) => x === k)![1]}</th>
                  <td>{Math.round(cmp.previous[k])}</td>
                  <td>{Math.round(cmp.previous[k] + cmp.delta[k])}</td>
                  <td>{signed(cmp.delta[k])}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {r.feedback && (
        <>
          {r.feedback.criteria.map((c) => (
            <Card as="article" key={c.name} className="flex flex-col gap-2">
              <h3 className="type-title text-heading">{c.name}</h3>
              <p className="type-body">
                <span className="text-fg-secondary">Làm tốt: </span>
                {c.strength}
              </p>
              {c.improvements.map((im, i) => (
                <div key={i} className="flex flex-col gap-1 border-l-2 border-line pl-3">
                  <p className="type-body">{im.issue}</p>
                  <p className="type-caption text-fg-secondary">
                    Bạn nói: &ldquo;{im.evidence.quote}&rdquo;
                    {im.evidence.startMs !== undefined && ` (${(im.evidence.startMs / 1000).toFixed(1)}s)`}
                  </p>
                  <p className="type-body">{im.suggestion}</p>
                </div>
              ))}
            </Card>
          ))}
          {checklist.length > 0 && r.feedback.cuePointsCovered.length > 0 && (
            <Card as="section" aria-label="Các ý đã nói" className="flex flex-col gap-1">
              <p className="type-overline text-fg-secondary">Các ý đã nói</p>
              <ul className="type-body flex flex-col gap-1">
                {checklist.map((c, i) => (
                  <li key={c}>
                    {r.feedback!.cuePointsCovered[i] ? "✓" : "○"} {c}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card as="section" aria-label="Thử nói thế này" className="flex flex-col gap-1">
            <p className="type-overline text-fg-secondary">Thử nói thế này</p>
            <p className="type-reading">{r.feedback.trySaying}</p>
          </Card>
        </>
      )}

      <p className="type-caption text-fg-secondary">{a.charged ? "Đã dùng 1 lượt chấm giọng." : "Lần này không tốn lượt chấm."}</p>
      <div>
        <Button variant="ghost" size="s" disabled={reported} onClick={() => setReportOpen(true)}>
          {reported ? "Đã gửi báo cáo, cảm ơn bạn" : "Phản hồi này sai"}
        </Button>
      </div>
      <Dialog
        open={reportOpen}
        onClose={() => setReportOpen(false)}
        title="Phản hồi này sai ở đâu?"
        description="Giáo viên sẽ xem lại phản hồi này."
        actions={
          <>
            <Button variant="outline" autoFocus onClick={() => setReportOpen(false)}>
              Hủy
            </Button>
            <Button variant="primary" disabled={reason.trim().length < 5} onClick={() => void report()}>
              Gửi báo cáo
            </Button>
          </>
        }
      >
        <TextArea label="Mô tả ngắn" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        {reportFailed && (
          <Banner tone="error" title="Chưa gửi được">
            Thử lại sau vài giây.
          </Banner>
        )}
      </Dialog>
    </section>
  );
}
