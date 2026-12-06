import type { Diagram } from "@loopedu/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DiagramView } from "@/components/practice/diagram-view";

const node = (over: Partial<Diagram["nodes"][number]> = {}): Diagram["nodes"][number] => ({
  id: "n1",
  label: "what it is",
  keywords: ["gadget", "phone"],
  slot: null,
  sampleText: "I am Minh.",
  hint: null,
  state: "sample",
  ...over,
});
const diagram = (nodes: Diagram["nodes"]): Diagram => ({ framework: { key: "mind_map_cue_points", version: 1, label: "Sơ đồ ý theo gợi ý" }, nodes });
const html = (d: Diagram) => renderToStaticMarkup(<DiagramView diagram={d} />);

describe("DiagramView", () => {
  it("hiện khung, nhãn và từ khóa của từng nhánh, mỗi nhánh có bài mẫu là một nút bàn phím dùng được", () => {
    const out = html(diagram([node(), node({ id: "n2", label: "why it matters", keywords: [], sampleText: null })]));
    expect(out).toContain("Sơ đồ ý theo gợi ý");
    expect(out).toContain("what it is");
    expect(out).toContain("gadget · phone");
    expect(out).toContain('aria-expanded="false"');
    // Nhánh không có đoạn mẫu thì không giả vờ bấm được.
    expect(out.match(/<button/g)).toHaveLength(1);
  });

  it("không hiện đoạn bài mẫu cho tới khi chạm vào nhánh", () => {
    expect(html(diagram([node()]))).not.toContain("I am Minh.");
  });

  it("nhánh đã nói và chưa nói có chữ và icon, không chỉ màu", () => {
    const out = html(diagram([node({ state: "spoken" }), node({ id: "n2", state: "missed", hint: "Say why." })]));
    expect(out).toContain("Đã nói");
    expect(out).toContain("Chưa nói");
    expect(out).toContain("<svg");
  });

  it("khung có vị trí (timeline, 5W1H, ARE) hiện tên vị trí bằng tiếng Việt", () => {
    const out = html({ framework: { key: "timeline", version: 1, label: "Dòng thời gian" }, nodes: [node({ slot: "past" }), node({ id: "n2", slot: "future" })] });
    expect(out).toContain("Quá khứ");
    expect(out).toContain("Tương lai");
  });

  it("xếp một cột trên điện thoại và hai cột từ 600 px", () => {
    expect(html(diagram([node()]))).toContain("grid-cols-1 gap-2 sm:grid-cols-2");
  });
});
