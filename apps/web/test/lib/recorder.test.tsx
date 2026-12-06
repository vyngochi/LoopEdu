import { MAX_AUDIO_BYTES, WAV_BYTES_PER_SECOND, wavSeconds } from "@loopedu/shared";
import { describe, expect, it } from "vitest";
import { checkRecording, encodeWav, rms, toMono16k } from "@/lib/recorder";

const tone = (seconds: number, rate: number, amp = 0.3) => Float32Array.from({ length: seconds * rate }, (_, i) => Math.sin(i / 20) * amp);

describe("recorder", () => {
  it("hạ 48 kHz về 16 kHz mà giữ đúng thời lượng", () => {
    const out = toMono16k([tone(3, 48_000)], 48_000);
    expect(out.length).toBe(3 * 16_000);
    expect(toMono16k([tone(1, 16_000)], 16_000).length).toBe(16_000);
  });

  it("WAV có header chuẩn và server đọc ra đúng thời lượng", async () => {
    const wav = encodeWav(tone(6, 16_000));
    expect(wav.type).toBe("audio/wav");
    expect(wav.size).toBe(44 + 6 * WAV_BYTES_PER_SECOND);
    expect(wavSeconds(wav.size)).toBe(6);
    const head = new DataView(await wav.slice(0, 44).arrayBuffer());
    expect(String.fromCharCode(...[0, 1, 2, 3].map((i) => head.getUint8(i)))).toBe("RIFF");
    expect(head.getUint32(24, true)).toBe(16_000);
    expect(head.getUint16(22, true)).toBe(1);
    expect(head.getUint16(34, true)).toBe(16);
  });

  it("120 giây vẫn nằm trong giới hạn kích thước", () => {
    expect(44 + 120 * WAV_BYTES_PER_SECOND).toBeLessThan(MAX_AUDIO_BYTES);
  });

  it("từ chối bản ghi quá ngắn hoặc im lặng, nhận bản ghi bình thường", () => {
    expect(checkRecording(tone(3, 16_000))).toBe("TOO_SHORT");
    expect(checkRecording(new Float32Array(6 * 16_000))).toBe("SILENT");
    expect(checkRecording(tone(6, 16_000))).toBeNull();
    expect(rms(new Float32Array(0))).toBe(0);
  });
});
