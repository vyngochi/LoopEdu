import type { Assessment } from "@loopedu/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConsentDialog } from "@/components/practice/consent-dialog";
import type { Voice } from "@/components/practice/use-voice";
import { VoicePanel, VoiceToggle } from "@/components/practice/voice-panel";
import { VoiceResult } from "@/components/practice/voice-result";

const noop = async () => undefined;
const ID = "11111111-1111-4111-8111-111111111111";

const base: Assessment = {
  id: ID,
  status: "completed",
  mode: "free",
  errorCode: null,
  createdAt: "2026-12-06T00:00:00Z",
  completedAt: "2026-12-06T00:00:30Z",
  practiceSessionId: ID,
  reviewTaskId: null,
  dataDeleted: false,
  playbackUrl: "https://audio.test/a.wav",
  comparison: null,
  charged: true,
  reported: false,
  result: {
    insufficientContent: false,
    transcript: "I like cats",
    words: [
      { text: "I", accuracy: 95, errorType: "none", startMs: 0, endMs: 200, weakPhonemes: [] },
      { text: "like", accuracy: 40, errorType: "mispronunciation", startMs: 200, endMs: 500, weakPhonemes: [] },
    ],
    scores: { pronunciation: 71.4, accuracy: 70, fluency: 80, completeness: null, prosody: null },
    missedWords: [],
    insertedWords: [],
    feedback: {
      rubricVersion: "fb-2026-12",
      disclaimer: "practice_feedback_not_ielts_score",
      criteria: [{ name: "Grammar", strength: "Câu rõ ràng", improvements: [{ issue: "Thiếu mạo từ", evidence: { quote: "I like cats", startMs: 0 }, suggestion: "Thêm a" }] }],
      cuePointsCovered: [true, false],
      nodeCoverage: [],
      trySaying: "I really like cats.",
    },
  },
};

describe("VoiceResult", () => {
  it("hiện ghi chú AI, từ yếu, điểm Azure có chú thích thang và không có band", () => {
    const out = renderToStaticMarkup(<VoiceResult assessment={base} checklist={["why", "when"]} />);
    expect(out).toContain("Phản hồi luyện tập do AI tạo, không phải điểm IELTS hay TOEIC.");
    expect(out).toContain("like, chưa tốt");
    expect(out).toContain("Thang Azure 0–100");
    expect(out).toContain("71");
    expect(out).toContain("Bạn nói: “I like cats” (0.0s)");
    expect(out).toContain("✓ why");
    expect(out).toContain("○ when");
    expect(out).toContain("Đã dùng 1 lượt chấm giọng.");
    // Ghi chú thang Azure có chữ "band" để nói rõ không quy đổi; cấm là "band" kèm số.
    expect(out).not.toMatch(/\bbands?\s*\d/i);
  });

  it("lượt ôn có bảng so sánh với lần trước", () => {
    const cmp = { previousAssessmentId: ID, previousAt: "x", previous: { pronunciation: 60, accuracy: 60, fluency: 70, completeness: null, prosody: null }, delta: { pronunciation: 11, accuracy: 10, fluency: -5 } };
    const out = renderToStaticMarkup(<VoiceResult assessment={{ ...base, comparison: cmp }} />);
    expect(out).toContain("So với lần ôn trước");
    expect(out).toContain("+11");
    expect(out).toContain("-5");
  });

  it("bản ghi quá ít nội dung và lỗi chấm đều nói không tốn lượt", () => {
    const short = { ...base, charged: false, result: { ...base.result!, insufficientContent: true, feedback: null } };
    expect(renderToStaticMarkup(<VoiceResult assessment={short} />)).toContain("không trừ lượt nào");
    const failed = { ...base, status: "failed" as const, errorCode: "SPEECH_FAILED", result: null, charged: false };
    const out = renderToStaticMarkup(<VoiceResult assessment={failed} />);
    expect(out).toContain("Chưa chấm được bản ghi này.");
    expect(out).toContain("Không có lượt chấm nào bị trừ");
  });

  it("dữ liệu đã bị xóa thì không hiện kết quả", () => {
    const out = renderToStaticMarkup(<VoiceResult assessment={{ ...base, dataDeleted: true, result: null }} />);
    expect(out).toContain("Dữ liệu giọng nói đã bị xóa");
  });
});

const voiceWith = (patch: Partial<Voice>) => ({ info: null, wants: false, setEnabled: () => undefined, stage: { kind: "off" }, level: 0, ...patch }) as unknown as Voice;
const usage = (remaining: number) => ({ limit: 10, used: 10 - remaining, remaining, period: "2026-12", resetsOn: "2027-01-01" });
const elig = { policyVersion: "v", consent: "missing", guardian: "not_needed", canRecord: false } as const;

describe("VoiceToggle", () => {
  it("nói số lượt còn lại, khóa khi hết lượt, báo khi dịch vụ không dùng được", () => {
    expect(renderToStaticMarkup(<VoiceToggle voice={voiceWith({ info: { eligibility: elig, usage: usage(7) }, wants: true })} />)).toContain("Còn 7/10 lượt");
    const out = renderToStaticMarkup(<VoiceToggle voice={voiceWith({ info: { eligibility: elig, usage: usage(0) } })} />);
    expect(out).toContain("Đã hết lượt");
    expect(out).toContain("disabled");
    expect(renderToStaticMarkup(<VoiceToggle voice={voiceWith({ info: "unavailable" })} />)).toContain("vẫn luyện không ghi âm");
  });
});

describe("VoicePanel", () => {
  it("bản ghi quá ngắn hoặc im lặng được giải thích, vẫn hoàn thành được phiên", () => {
    const out = renderToStaticMarkup(<VoicePanel voice={voiceWith({ stage: { kind: "problem", code: "SILENT" } })} onSend={() => undefined} checklist={[]} />);
    expect(out).toContain("không nghe thấy tiếng nói");
  });

  it("cho nghe lại và nói rõ gửi chấm tốn lượt", () => {
    const out = renderToStaticMarkup(<VoicePanel voice={voiceWith({ stage: { kind: "review", url: "blob:x", seconds: 12.4 } })} onSend={() => undefined} checklist={[]} />);
    expect(out).toContain("Nghe lại bản ghi (12 giây)");
    expect(out).toContain("Gửi chấm");
    expect(out).toContain("tốn 1 lượt");
  });
});

describe("ConsentDialog", () => {
  it("nêu Azure, OpenAI và 7 ngày; người dưới 16 tuổi chưa có người giám hộ không có nút đồng ý", () => {
    const ok = renderToStaticMarkup(<ConsentDialog open eligibility={elig} onGrant={noop} onClose={() => undefined} />);
    expect(ok).toContain("Azure");
    expect(ok).toContain("OpenAI");
    expect(ok).toContain("7 ngày");
    expect(ok).toContain("Đồng ý và ghi âm");
    const kid = renderToStaticMarkup(<ConsentDialog open eligibility={{ ...elig, guardian: "missing" }} onGrant={noop} onClose={() => undefined} />);
    expect(kid).toContain("người giám hộ");
    expect(kid).not.toContain("Đồng ý và ghi âm");
  });
});
