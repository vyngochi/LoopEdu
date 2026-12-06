import type { Metadata } from "next";
import { HistoryScreen } from "@/components/home/history-screen";

export const metadata: Metadata = { title: "Lịch sử luyện tập – LoopEdu" };

export default function HistoryPage() {
  return <HistoryScreen />;
}
