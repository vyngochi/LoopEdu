import type { Metadata } from "next";
import { HomeScreen } from "@/components/home/home-screen";

export const metadata: Metadata = { title: "Trang chủ – LoopEdu" };

export default function HomePage() {
  return <HomeScreen />;
}
