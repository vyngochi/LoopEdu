import { AUDIO_MIME, MAX_AUDIO_SECONDS, MIN_AUDIO_SECONDS } from "@loopedu/shared";

// Ghi âm trên trình duyệt thành WAV PCM 16 kHz mono 16-bit: định dạng Azure nhận thẳng và server kiểm tra theo kích thước (PRD 7.1).

const TARGET_RATE = 16_000;
/** Dưới mức này (RMS, thang 0..1) coi là im lặng: không gửi lên, không tốn lượt. */
export const SILENCE_RMS = 0.005;

/** Gộp các khối mẫu rồi hạ tần số về 16 kHz bằng trung bình theo cửa sổ (đủ cho giọng nói; không dùng bộ lọc riêng). */
export function toMono16k(chunks: Float32Array[], inRate: number): Float32Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const all = new Float32Array(total);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  if (inRate === TARGET_RATE) return all;
  const ratio = inRate / TARGET_RATE;
  const out = new Float32Array(Math.floor(total / ratio));
  for (let i = 0; i < out.length; i++) {
    const from = Math.floor(i * ratio);
    const to = Math.min(total, Math.max(from + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = from; j < to; j++) sum += all[j]!;
    out[i] = sum / (to - from);
  }
  return out;
}

export const rms = (s: Float32Array) => {
  if (!s.length) return 0;
  let sum = 0;
  for (const v of s) sum += v * v;
  return Math.sqrt(sum / s.length);
};

/** WAV chuẩn: header 44 byte rồi PCM 16-bit little-endian. */
export function encodeWav(samples: Float32Array): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const text = (o: number, s: string) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, TARGET_RATE, true);
  v.setUint32(28, TARGET_RATE * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, samples.length * 2, true);
  samples.forEach((x, i) => v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, x)) * 0x7fff), true));
  return new Blob([buf], { type: AUDIO_MIME });
}

export type Recording = { blob: Blob; seconds: number };
export type RecordingProblem = "TOO_SHORT" | "SILENT";

/** null nếu dùng được; ngược lại lý do bản ghi bị từ chối trước khi gửi (PRD 7.1: tối thiểu 5 giây, không im lặng). */
export function checkRecording(samples: Float32Array): RecordingProblem | null {
  if (samples.length / TARGET_RATE < MIN_AUDIO_SECONDS) return "TOO_SHORT";
  return rms(samples) < SILENCE_RMS ? "SILENT" : null;
}

export class RecorderError extends Error {
  constructor(
    readonly code: "DENIED" | "UNSUPPORTED" | RecordingProblem,
    message: string,
  ) {
    super(message);
  }
}

// Worklet nằm trong chuỗi để không cần file tĩnh riêng: chỉ chuyển mẫu kênh 0 về luồng chính.
const WORKLET = `registerProcessor("pcm-tap", class extends AudioWorkletProcessor {
  process(inputs) { const ch = inputs[0] && inputs[0][0]; if (ch) this.port.postMessage(ch.slice(0)); return true; }
});`;

export type ActiveRecorder = {
  /** Micro mở suốt phiên nhưng chỉ lấy mẫu khi `on`: bước chuẩn bị không vào bản ghi. */
  capture: (on: boolean) => void;
  /** Dừng và trả bản ghi; ném RecorderError TOO_SHORT / SILENT nếu không dùng được. */
  stop: () => Promise<Recording>;
  /** Bỏ bản ghi, nhả micro. */
  cancel: () => void;
};

/**
 * Mở micro. Bản ghi là phần nối của các đoạn `capture(true)` (mỗi bước nói một đoạn). `onLevel` nhận mức âm 0..1 để vẽ thanh mức; `maxSeconds` (tối đa 120) gọi `onAutoStop`; tự dừng từng bước theo đồng hồ của đề (AC-TOEIC-01) do màn luyện lo.
 * shortcut: cần AudioWorklet (Chrome/Edge/Firefox/Safari 14.1+); máy cũ hơn báo UNSUPPORTED, không có đường lui ScriptProcessor.
 */
export async function startRecorder(opts: { maxSeconds: number; onLevel?: (level: number) => void; onAutoStop?: () => void }): Promise<ActiveRecorder> {
  if (typeof AudioContext === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new RecorderError("UNSUPPORTED", "Trình duyệt này chưa hỗ trợ ghi âm");
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  } catch {
    throw new RecorderError("DENIED", "Chưa cho phép dùng micro");
  }
  const ctx = new AudioContext();
  const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
  const chunks: Float32Array[] = [];
  let finished = false;
  const release = () => {
    finished = true;
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
  };
  try {
    await ctx.audioWorklet.addModule(url);
  } catch {
    release();
    throw new RecorderError("UNSUPPORTED", "Trình duyệt này chưa hỗ trợ ghi âm");
  } finally {
    URL.revokeObjectURL(url);
  }
  const node = new AudioWorkletNode(ctx, "pcm-tap");
  const maxSamples = Math.min(opts.maxSeconds, MAX_AUDIO_SECONDS) * ctx.sampleRate;
  let count = 0;
  let capturing = false;
  node.port.onmessage = (e: MessageEvent<Float32Array>) => {
    if (finished || !capturing) return;
    chunks.push(e.data);
    count += e.data.length;
    opts.onLevel?.(Math.min(1, rms(e.data) * 4));
    if (count >= maxSamples) opts.onAutoStop?.();
  };
  ctx.createMediaStreamSource(stream).connect(node);

  return {
    capture: (on) => (capturing = on),
    cancel: release,
    stop: async () => {
      const rate = ctx.sampleRate;
      release();
      const samples = toMono16k(chunks, rate).subarray(0, MAX_AUDIO_SECONDS * TARGET_RATE);
      const problem = checkRecording(samples);
      if (problem) {
        throw new RecorderError(problem, problem === "TOO_SHORT" ? "Bản ghi quá ngắn" : "Không nghe thấy tiếng nói");
      }
      return { blob: encodeWav(samples), seconds: samples.length / TARGET_RATE };
    },
  };
}
