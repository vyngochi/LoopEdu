"use client";

import type { Diagram, DiagramNode } from "@loopedu/shared";
import { useState } from "react";
import { AlertIcon, CheckIcon, Card, Tag, cx } from "@/components/shared";

const SLOT_LABEL: Record<string, string> = {
  past: "Quá khứ",
  present: "Hiện tại",
  future: "Tương lai",
  who: "Ai",
  what: "Cái gì",
  when: "Khi nào",
  where: "Ở đâu",
  why: "Vì sao",
  how: "Như thế nào",
  answer: "Trả lời",
  reason: "Lý do",
  example: "Ví dụ",
};

// Trạng thái nhánh luôn có chữ và icon, không chỉ dựa vào màu (DESIGN.md · nguyên tắc 3).
const STATE: Record<DiagramNode["state"], { label: string; card: string; tag: "success" | "warning" | null }> = {
  sample: { label: "", card: "border-line bg-surface", tag: null },
  spoken: { label: "Đã nói", card: "border-primary bg-selected", tag: "success" },
  missed: { label: "Chưa nói", card: "border-dashed border-line bg-subtle text-fg-secondary", tag: "warning" },
};

function Node({ node }: { node: DiagramNode }) {
  const [open, setOpen] = useState(false);
  const st = STATE[node.state];
  const detail = node.state === "missed" && node.hint ? node.hint : node.sampleText;
  const canOpen = Boolean(detail);
  const body = (
    <>
      <span className="flex flex-wrap items-center gap-2">
        {node.slot && <Tag tone="neutral">{SLOT_LABEL[node.slot] ?? node.slot}</Tag>}
        <span className="type-label text-heading">{node.label}</span>
        {st.tag && (
          <Tag tone={st.tag} icon={node.state === "spoken" ? <CheckIcon /> : <AlertIcon />}>
            {st.label}
          </Tag>
        )}
      </span>
      {node.keywords.length > 0 && <span className="type-caption text-fg-secondary">{node.keywords.join(" · ")}</span>}
    </>
  );
  const box = cx("flex min-h-11 w-full flex-col gap-1 rounded-md border-[1.5px] px-4 py-3 text-left", st.card);

  return (
    <li className="flex flex-col gap-1.5">
      {canOpen ? (
        <button type="button" aria-expanded={open} className={box} onClick={() => setOpen((o) => !o)}>
          {body}
        </button>
      ) : (
        <div className={box}>{body}</div>
      )}
      {open && detail && <p className="type-reading rounded-md bg-subtle px-4 py-3">{detail}</p>}
    </li>
  );
}

/**
 * Sơ đồ cấu trúc của đề (PRD 6). Dưới 600 px các nhánh xếp dọc một cột; từ 600 px chia hai cột. Chạm một nhánh để
 * xem đoạn bài mẫu tương ứng (hoặc gợi ý nếu nhánh chưa nói). Mỗi nhánh là nút gốc nên dùng được bằng bàn phím.
 */
export function DiagramView({ diagram }: { diagram: Diagram }) {
  return (
    <Card as="section" aria-label="Sơ đồ ý" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <p className="type-overline text-fg-secondary">Sơ đồ ý · {diagram.framework.label}</p>
        <p className="type-caption text-fg-secondary">Chạm vào một ý để xem đoạn bài mẫu tương ứng.</p>
      </div>
      <ol className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {diagram.nodes.map((n) => (
          <Node key={n.id} node={n} />
        ))}
      </ol>
    </Card>
  );
}
