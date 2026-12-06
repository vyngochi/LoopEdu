"use client";

import { MIN_AUDIO_SECONDS } from "@loopedu/shared";
import { Banner, Button, RecordButton, Switch } from "@/components/shared";
import type { Voice } from "./use-voice";
import { VoiceResult } from "./voice-result";

const PROBLEM_VI = {
  TOO_SHORT: `Bản ghi ngắn hơn ${MIN_AUDIO_SECONDS} giây nên chưa gửi chấm được. Bạn vẫn hoàn thành phiên luyện bình thường.`,
  SILENT: "Mình không nghe thấy tiếng nói trong bản ghi. Kiểm tra micro rồi luyện lại nhé.",
  DENIED: "Chưa cho phép dùng micro nên phiên này luyện không ghi âm.",
  UNSUPPORTED: "Trình duyệt này chưa ghi âm được nên phiên này luyện không ghi âm.",
} as const;

/** Công tắc ở màn chọn mức hỗ trợ: ghi âm và nhận phản hồi AI, kèm số lượt còn lại trong tháng. */
export function VoiceToggle({ voice }: { voice: Voice }) {
  const { info } = voice;
  if (info === null) return null;
  if (info === "unavailable")
    return <p className="type-caption text-fg-secondary">Chấm giọng tạm thời chưa dùng được. Bạn vẫn luyện không ghi âm.</p>;
  const left = info.usage.remaining;
  return (
    <Switch
      label="Ghi âm và nhận phản hồi AI"
      description={
        left > 0
          ? `Còn ${left}/${info.usage.limit} lượt chấm giọng tháng này. Chỉ tốn lượt khi chấm xong.`
          : `Đã hết lượt chấm giọng tháng này, làm mới ngày ${info.usage.resetsOn}. Luyện không ghi âm vẫn dùng được.`
      }
      checked={voice.wants}
      disabled={left === 0}
      onChange={(e) => voice.setEnabled(e.target.checked)}
    />
  );
}

/** Trong lúc nói: nút ghi âm và thanh mức. Chỉ là chỉ báo, đồng hồ của đề vẫn điều khiển các bước. */
export function RecordingIndicator({ voice, speaking }: { voice: Voice; speaking: boolean }) {
  if (voice.stage.kind !== "recording") return null;
  return (
    <div className="flex items-center gap-3" aria-live="polite">
      <RecordButton state={speaking ? "recording" : "ready"} level={voice.level} disabled aria-label={speaking ? "Đang ghi âm" : "Micro sẵn sàng"} />
      <span className="type-caption text-fg-secondary">{speaking ? "Đang ghi âm…" : "Ghi âm sẽ bắt đầu khi bạn vào bước nói"}</span>
    </div>
  );
}

/** Sau khi nói xong: nghe lại, gửi chấm, xem kết quả. Phần nào cũng cho phép bỏ qua và hoàn thành phiên. */
export function VoicePanel({ voice, onSend, checklist }: { voice: Voice; onSend: () => void; checklist: string[] }) {
  const s = voice.stage;
  switch (s.kind) {
    case "off":
    case "recording":
      return null;
    case "problem":
      return <Banner tone="warning" title="Chưa có bản ghi">{PROBLEM_VI[s.code]}</Banner>;
    case "review":
      return (
        <section aria-label="Bản ghi của bạn" className="flex flex-col gap-3">
          <p className="type-title text-heading">Nghe lại bản ghi ({Math.round(s.seconds)} giây)</p>
          <audio src={s.url} controls className="w-full" />
          <p className="type-caption text-fg-secondary">Gửi chấm sẽ tốn 1 lượt nếu chấm xong. Không muốn gửi thì bấm &ldquo;Luyện lại&rdquo; hoặc hoàn thành luôn.</p>
          <Button variant="secondary" onClick={onSend}>Gửi chấm</Button>
        </section>
      );
    case "uploading":
    case "scoring":
      return (
        <Banner title={s.kind === "uploading" ? "Đang gửi bản ghi…" : "Đang chấm bản ghi…"}>Thường mất dưới một phút. Bạn có thể hoàn thành phiên luyện trong lúc chờ.</Banner>
      );
    case "error":
      return (
        <Banner
          tone="error"
          title="Chưa chấm được bản ghi"
          action={s.retry && <Button variant="outline" size="s" onClick={onSend}>Thử lại</Button>}
        >
          {s.message}
        </Banner>
      );
    case "result":
      return <VoiceResult assessment={s.assessment} checklist={checklist} />;
  }
}
