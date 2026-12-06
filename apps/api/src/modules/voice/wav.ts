import { WAV_BYTES_PER_SECOND, WAV_HEADER_BYTES } from '@loopedu/shared';

/** The 44-byte header the recorder writes: RIFF/WAVE, PCM, mono, 16 kHz, 16-bit. Returns why it is not, or null. */
export function wavHeaderProblem(h: Buffer): string | null {
  if (h.length < WAV_HEADER_BYTES) return 'file is too short to be a WAV';
  if (h.toString('ascii', 0, 4) !== 'RIFF' || h.toString('ascii', 8, 12) !== 'WAVE') return 'not a WAV file';
  if (h.toString('ascii', 12, 16) !== 'fmt ' || h.toString('ascii', 36, 40) !== 'data') return 'unexpected WAV layout';
  if (h.readUInt16LE(20) !== 1) return 'WAV must be PCM';
  if (h.readUInt16LE(22) !== 1) return 'WAV must be mono';
  if (h.readUInt32LE(24) !== 16_000) return 'WAV must be 16 kHz';
  if (h.readUInt16LE(34) !== 16) return 'WAV must be 16-bit';
  return null;
}

/** A canonical header for `pcmBytes` of audio, for tests and for tools that build a WAV. */
export function wavHeader(pcmBytes: number): Buffer {
  const h = Buffer.alloc(WAV_HEADER_BYTES);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + pcmBytes, 4);
  h.write('WAVEfmt ', 8, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16_000, 24);
  h.writeUInt32LE(WAV_BYTES_PER_SECOND, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(pcmBytes, 40);
  return h;
}
