"use client";

import { AUDIO_RETENTION_DAYS, type VoiceEligibility } from "@loopedu/shared";
import { useState } from "react";
import { Banner, Button, Dialog } from "@/components/shared";

/** Nội dung chính sách giọng nói (PRD 7.7). Đổi chữ thì tăng VOICE_POLICY_VERSION trong @loopedu/shared. */
export const VOICE_POLICY_VI = [
  "Bản ghi giọng của bạn được gửi tới Microsoft Azure Speech để chấm phát âm và chuyển thành văn bản.",
  "Văn bản đó (không kèm file âm thanh) được gửi tới OpenAI để viết phản hồi luyện tập.",
  `File âm thanh được lưu riêng tư, chỉ bạn nghe lại được, và tự xóa sau ${AUDIO_RETENTION_DAYS} ngày.`,
  "Bạn có thể xóa toàn bộ dữ liệu giọng nói hoặc rút lại đồng ý bất cứ lúc nào trong Thiết lập.",
  "Dữ liệu này không dùng để huấn luyện mô hình và không bán cho ai.",
];

type Props = { open: boolean; eligibility: VoiceEligibility; onGrant: () => Promise<void>; onClose: () => void };

/** Hộp thoại đồng ý xử lý giọng nói, hiện trước lần ghi âm đầu tiên hoặc khi chính sách đổi (AC-VOICE-04). */
export function ConsentDialog({ open, eligibility, onGrant, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const guardian = eligibility.guardian === "missing";

  async function grant() {
    setBusy(true);
    setFailed(false);
    try {
      await onGrant();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Cho phép xử lý giọng nói của bạn"
      description={eligibility.consent === "outdated" ? "Chính sách giọng nói đã đổi. Bạn cần đồng ý lại trước khi ghi âm." : undefined}
      actions={
        <>
          <Button variant="outline" autoFocus onClick={onClose}>
            Luyện không ghi âm
          </Button>
          {!guardian && (
            <Button variant="primary" loading={busy} onClick={() => void grant()}>
              Đồng ý và ghi âm
            </Button>
          )}
        </>
      }
    >
      <ul className="type-body flex list-disc flex-col gap-2 pl-5 text-fg-secondary">
        {VOICE_POLICY_VI.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      {guardian && (
        <Banner tone="warning" title="Cần người giám hộ đồng ý">
          Tài khoản của bạn dưới 16 tuổi nên cần người giám hộ đồng ý trước khi ghi âm. Bạn vẫn luyện không ghi âm được.
        </Banner>
      )}
      {failed && (
        <Banner tone="error" title="Chưa lưu được lựa chọn">
          Thử lại sau vài giây.
        </Banner>
      )}
    </Dialog>
  );
}
