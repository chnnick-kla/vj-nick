// 16-bit PCM WAV encode/decode. Pure (no DOM, no Node APIs): used by the in-app recorder,
// the replay script and the test fixtures.

/** Mono float PCM (-1..1, clamped) -> 16-bit PCM WAV bytes. */
export function encodeWav(pcm: Float32Array, sampleRate: number): Uint8Array {
  const out = new Uint8Array(44 + pcm.length * 2);
  const v = new DataView(out.buffer);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + pcm.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  str(36, 'data');
  v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, pcm[i])) * 32767), true);
  return out;
}

/** 16-bit PCM WAV bytes (any channel count) -> mono float PCM, channels averaged. */
export function decodeWav(bytes: Uint8Array): { pcm: Float32Array; sampleRate: number } {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(...bytes.subarray(o, o + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('not a WAV file');
  let channels = 0, sampleRate = 0, bits = 0, format = 0;
  for (let p = 12; p + 8 <= bytes.length; ) {
    const id = tag(p), size = v.getUint32(p + 4, true), body = p + 8;
    if (id === 'fmt ') {
      format = v.getUint16(body, true);
      channels = v.getUint16(body + 2, true);
      sampleRate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
    } else if (id === 'data') {
      if (format !== 1 || bits !== 16 || !channels) throw new Error(`unsupported WAV: format ${format}, ${bits}-bit (need 16-bit PCM)`);
      const frames = Math.floor(Math.min(size, bytes.length - body) / (2 * channels));
      const pcm = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < channels; c++) s += v.getInt16(body + (i * channels + c) * 2, true);
        pcm[i] = s / channels / 32768;
      }
      return { pcm, sampleRate };
    }
    p = body + size + (size & 1);
  }
  throw new Error('WAV has no data chunk');
}
