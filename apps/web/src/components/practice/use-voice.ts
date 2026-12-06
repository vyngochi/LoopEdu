"use client";

import { MAX_AUDIO_SECONDS, POLL_INTERVAL_MS, POLL_TIMEOUT_MS, VOICE_POLICY_VERSION, type Assessment, type Usage, type VoiceEligibility } from "@loopedu/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiRequestError } from "@/lib/api";
import { RecorderError, startRecorder, type ActiveRecorder } from "@/lib/recorder";
import { getAssessment, getEligibility, getUsage, setConsent, submitRecording, type VoiceTarget } from "@/lib/voice";

/** Một lần ghi âm của phiên luyện, từ lúc mở micro đến lúc có kết quả chấm. */
export type VoiceStage =
  | { kind: "off" }
  | { kind: "recording" }
  | { kind: "review"; url: string; seconds: number }
  | { kind: "problem"; code: "TOO_SHORT" | "SILENT" | "DENIED" | "UNSUPPORTED" }
  | { kind: "uploading" }
  | { kind: "scoring"; id: string }
  | { kind: "result"; assessment: Assessment }
  | { kind: "error"; message: string; retry: boolean };

export type VoiceInfo = { eligibility: VoiceEligibility; usage: Usage };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function describe(err: unknown): { message: string; retry: boolean } {
  if (err instanceof ApiRequestError) {
    if (err.code === "QUOTA_EXCEEDED") return { message: "Bạn đã dùng hết lượt chấm giọng tháng này. Luyện không ghi âm vẫn dùng được.", retry: false };
    if (err.code === "AI_UNAVAILABLE") return { message: "Chấm giọng đang tạm dừng. Chưa có lượt nào bị trừ, bạn vẫn luyện không ghi âm được.", retry: false };
    if (err.code === "CONSENT_REQUIRED") return { message: "Cần đồng ý xử lý dữ liệu giọng nói trước khi gửi chấm.", retry: false };
  }
  return { message: "Chưa gửi được bản ghi. Chưa có lượt nào bị trừ.", retry: true };
}

/**
 * Điều khiển ghi âm của một phiên luyện: kiểm tra đồng ý và lượt còn lại, mở micro, ghi các bước nói, cho nghe lại,
 * gửi chấm rồi hỏi kết quả mỗi 2 giây (tối đa 90 giây). Khóa idempotency chọn một lần cho mỗi bản ghi nên gửi lại không tốn thêm lượt.
 */
export function useVoice() {
  const [info, setInfo] = useState<VoiceInfo | "unavailable" | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [stage, setStage] = useState<VoiceStage>({ kind: "off" });
  const [level, setLevel] = useState(0);
  const rec = useRef<ActiveRecorder | null>(null);
  const wav = useRef<Blob | null>(null);
  const key = useRef<string | null>(null);
  const created = useRef<string | null>(null);
  const alive = useRef(true);

  const refresh = useCallback(
    () =>
      Promise.all([getEligibility(), getUsage()]).then(
        ([eligibility, usage]) => setInfo({ eligibility, usage }),
        () => setInfo("unavailable"),
      ),
    [],
  );

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => {
      alive.current = false;
      rec.current?.cancel();
    };
  }, [refresh]);

  const ready = info !== null && info !== "unavailable" && info.usage.remaining > 0;
  const wants = enabled && ready;
  const needsConsent = wants && !(info as VoiceInfo).eligibility.canRecord;

  const clear = useCallback(() => {
    rec.current?.cancel();
    rec.current = null;
    wav.current = null;
    key.current = null;
    created.current = null;
    setStage((s) => {
      if (s.kind === "review") URL.revokeObjectURL(s.url);
      return { kind: "off" };
    });
  }, []);

  /** Mở micro trước khi vào phiên. Lỗi micro không chặn phiên: luyện tiếp không ghi âm và báo rõ. */
  const begin = useCallback(async () => {
    clear();
    if (!wants) return;
    try {
      rec.current = await startRecorder({ maxSeconds: MAX_AUDIO_SECONDS, onLevel: setLevel });
      setStage({ kind: "recording" });
    } catch (err) {
      setStage({ kind: "problem", code: err instanceof RecorderError && err.code === "UNSUPPORTED" ? "UNSUPPORTED" : "DENIED" });
    }
  }, [clear, wants]);

  const capture = useCallback((on: boolean) => {
    rec.current?.capture(on);
    if (!on) setLevel(0);
  }, []);

  /** Hết các bước nói: đóng micro và chuyển sang nghe lại. */
  const finish = useCallback(async () => {
    const r = rec.current;
    if (!r) return;
    rec.current = null;
    try {
      const out = await r.stop();
      wav.current = out.blob;
      setStage({ kind: "review", url: URL.createObjectURL(out.blob), seconds: out.seconds });
    } catch (err) {
      setStage({ kind: "problem", code: err instanceof RecorderError && (err.code === "TOO_SHORT" || err.code === "SILENT") ? err.code : "UNSUPPORTED" });
    }
  }, []);

  const poll = useCallback(async (id: string) => {
    setStage({ kind: "scoring", id });
    const until = Date.now() + POLL_TIMEOUT_MS;
    try {
      while (alive.current && Date.now() < until) {
        const a = await getAssessment(id);
        if (a.status === "completed" || a.status === "failed") {
          setStage({ kind: "result", assessment: a });
          void refresh();
          return;
        }
        await sleep(POLL_INTERVAL_MS);
      }
      if (alive.current) setStage({ kind: "error", message: "Chấm lâu hơn dự kiến. Kết quả vẫn được xử lý, thử xem lại sau ít phút.", retry: true });
    } catch (err) {
      setStage({ kind: "error", ...describe(err) });
    }
  }, [refresh]);

  const send = useCallback(
    async (target: VoiceTarget) => {
      if (created.current) return poll(created.current);
      if (!wav.current) return;
      setStage((s) => {
        if (s.kind === "review") URL.revokeObjectURL(s.url);
        return { kind: "uploading" };
      });
      key.current ??= crypto.randomUUID();
      try {
        const a = await submitRecording(wav.current, target, key.current);
        created.current = a.id;
        if (a.status === "completed" || a.status === "failed") setStage({ kind: "result", assessment: a });
        else await poll(a.id);
      } catch (err) {
        setStage({ kind: "error", ...describe(err) });
      }
    },
    [poll],
  );

  const grant = useCallback(async () => {
    setInfo({ ...(info as VoiceInfo), eligibility: await setConsent("grant", VOICE_POLICY_VERSION) });
  }, [info]);

  return { info, enabled, setEnabled, wants, needsConsent, stage, level, begin, capture, finish, send, retryPoll: poll, grant, clear, refresh, hasAudio: () => wav.current !== null };
}
export type Voice = ReturnType<typeof useVoice>;
