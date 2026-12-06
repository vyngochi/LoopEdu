import type { HistoryItem, SelfRating } from "@loopedu/shared";
import { Tag } from "@/components/shared";
import { SECTION_LABEL } from "@/components/practice/player-state";

const RATING_LABEL: Record<SelfRating, string> = { not_yet: "Chưa nhớ", partial: "Nhớ một phần", good: "Tương đối tốt" };

const kindLabel = (i: HistoryItem) => (i.kind === "practice" ? "Luyện" : i.milestoneDays ? `Ôn D+${i.milestoneDays}` : "Ôn thêm");

const day = (iso: string) => new Date(iso).toLocaleDateString("vi-VN", { day: "2-digit", month: "2-digit" });

/** Một lần đã hoàn thành: đề, dạng câu, loại lượt, tự đánh giá và ngày (theo giờ máy người xem). */
export function HistoryRow({ item }: { item: HistoryItem }) {
  return (
    <li className="flex min-h-14 items-center justify-between gap-3 rounded-md border border-line bg-surface px-4 py-3">
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="type-label truncate text-heading">{item.questionSet.topic.name}</span>
        <span className="type-caption text-fg-secondary">
          {SECTION_LABEL[item.questionSet.sectionCode]}
          {item.selfRating ? ` · ${RATING_LABEL[item.selfRating]}` : ""}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        <Tag tone={item.kind === "practice" ? "brand" : "neutral"}>{kindLabel(item)}</Tag>
        <time dateTime={item.completedAt} className="type-caption text-fg-secondary">
          {day(item.completedAt)}
        </time>
      </span>
    </li>
  );
}
