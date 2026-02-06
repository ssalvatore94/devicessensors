function writeAscii(buf: Uint8Array, offset: number, s: string) {
  for (let i = 0; i < s.length; i += 1) {
    buf[offset + i] = s.charCodeAt(i);
  }
}

function makeWavPcm16Mono(sampleRateHz: number, pcm: Int16Array): Uint8Array {
  const dataBytes = pcm.length * 2;
  const ab = new ArrayBuffer(44 + dataBytes);
  const buf = new Uint8Array(ab);
  const dv = new DataView(ab);

  writeAscii(buf, 0, 'RIFF');
  dv.setUint32(4, 36 + dataBytes, true);
  writeAscii(buf, 8, 'WAVE');
  writeAscii(buf, 12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);
  dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRateHz, true);
  dv.setUint32(28, sampleRateHz * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  writeAscii(buf, 36, 'data');
  dv.setUint32(40, dataBytes, true);

  let o = 44;
  for (let i = 0; i < pcm.length; i += 1) {
    dv.setInt16(o, pcm[i], true);
    o += 2;
  }
  return new Uint8Array(ab);
}

function parseWavDataOffset(buf: Uint8Array) {
  if (buf.length < 44) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let idx = 12;
  while (idx + 8 <= buf.length) {
    const id = String.fromCharCode(buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]);
    const size = dv.getUint32(idx + 4, true);
    idx += 8;
    if (id === 'data') {
      return { dataOffset: idx, dataSize: size };
    }
    idx += size + (size % 2);
  }
  return null;
}

function computePeak01(buf: Uint8Array) {
  const info = parseWavDataOffset(buf);
  if (!info) return 0;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const end = Math.min(buf.length, info.dataOffset + info.dataSize);
  let peak = 0;
  for (let i = info.dataOffset; i + 1 < end; i += 2) {
    const s = dv.getInt16(i, true);
    const v = Math.abs(s) / 32768;
    if (v > peak) peak = v;
  }
  return peak;
}

function normalizeWavPcm16(buf: Uint8Array, targetPeak: number, maxGain: number) {
  const info = parseWavDataOffset(buf);
  if (!info) return { gainApplied: 1, peakBefore: 0, peakAfter: 0 };
  const peakBefore = computePeak01(buf);
  if (peakBefore <= 1e-6) return { gainApplied: 1, peakBefore, peakAfter: peakBefore };
  const desired = targetPeak / peakBefore;
  const gainApplied = Math.min(maxGain, Math.max(1, desired));
  if (gainApplied < 1.05) return { gainApplied: 1, peakBefore, peakAfter: peakBefore };

  const out = new Uint8Array(buf);
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength);
  const end = Math.min(out.length, info.dataOffset + info.dataSize);
  for (let i = info.dataOffset; i + 1 < end; i += 2) {
    const s = dv.getInt16(i, true);
    const scaled = Math.round(s * gainApplied);
    const clipped = Math.max(-32768, Math.min(32767, scaled));
    dv.setInt16(i, clipped, true);
  }
  const peakAfter = computePeak01(out);
  return { gainApplied, peakBefore, peakAfter };
}

test('normalize aumenta il picco fino al target quando possibile', () => {
  const sampleRateHz = 16000;
  const n = sampleRateHz;
  const pcm = new Int16Array(n);
  const amp = 0.3;
  for (let i = 0; i < n; i += 1) {
    const t = i / sampleRateHz;
    pcm[i] = Math.round(Math.sin(2 * Math.PI * 440 * t) * amp * 32767);
  }
  const wav = makeWavPcm16Mono(sampleRateHz, pcm);
  const before = computePeak01(wav);
  const res = normalizeWavPcm16(wav, 0.9, 4.0);

  expect(before).toBeGreaterThan(0.25);
  expect(res.gainApplied).toBeGreaterThan(1);
  expect(res.peakAfter).toBeGreaterThan(0.85);
  expect(res.peakAfter).toBeLessThanOrEqual(1);
});

test('normalize rispetta maxGain', () => {
  const sampleRateHz = 16000;
  const n = sampleRateHz;
  const pcm = new Int16Array(n);
  const amp = 0.02;
  for (let i = 0; i < n; i += 1) {
    const t = i / sampleRateHz;
    pcm[i] = Math.round(Math.sin(2 * Math.PI * 440 * t) * amp * 32767);
  }
  const wav = makeWavPcm16Mono(sampleRateHz, pcm);
  const res = normalizeWavPcm16(wav, 0.9, 4.0);
  expect(res.gainApplied).toBeCloseTo(4.0, 6);
  expect(res.peakAfter).toBeLessThanOrEqual(0.09);
});
