import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SurveyStep, checklistOf } from "@/components/practice/survey-step";

const noop = async () => undefined;

describe("checklistOf", () => {
  it("dùng ý cần nói của Part 2, nếu không thì từng câu hỏi (Part 1, TOEIC)", () => {
    expect(checklistOf({ cuePoints: ["what it is", "why it matters"] })).toEqual(["what it is", "why it matters"]);
    expect(checklistOf({ questions: ["Do you use a laptop?", { text: "Where is it?", prepSeconds: 3, responseSeconds: 15 }] })).toEqual(["Do you use a laptop?", "Where is it?"]);
    expect(checklistOf({ prompt: "Read this." })).toEqual([]);
  });
});

describe("SurveyStep", () => {
  it("mức từ khóa hỏi đã dùng bài mẫu đến đâu và độ lưu loát, không có checklist", () => {
    const out = renderToStaticMarkup(<SurveyStep level="diagram" content={{ cuePoints: ["what it is"] }} onSubmit={noop} failed={null} />);
    expect(out).toContain("Bạn có dùng bài mẫu không?");
    expect(out).toContain("trôi chảy");
    expect(out).not.toContain("Bạn đã nói được những ý nào?");
    expect(out).toContain("disabled");
  });

  it("mức không hỗ trợ hỏi các ý đã nói và độ tự tin", () => {
    const out = renderToStaticMarkup(<SurveyStep level="none" content={{ cuePoints: ["what it is", "why it matters"] }} onSubmit={noop} failed={null} />);
    expect(out).toContain("Bạn đã nói được những ý nào?");
    expect(out).toContain("what it is");
    expect(out).toContain("why it matters");
    expect(out).toContain("tự tin");
    expect(out).not.toContain("Bạn có dùng bài mẫu không?");
  });

  it("không để lộ bài mẫu và báo lỗi khi nộp không được", () => {
    const out = renderToStaticMarkup(<SurveyStep level="none" content={{ cuePoints: ["a"] }} onSubmit={noop} failed="Thử lại sau vài giây." />);
    expect(out).toContain("Chưa nộp được khảo sát");
    expect(out).toContain("Thử lại sau vài giây.");
    expect(out).toContain("Nộp và xem bài mẫu");
  });
});
