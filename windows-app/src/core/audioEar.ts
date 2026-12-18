import { analyzeMonoSamples } from './keyDetector';
import { ArrangementSection, AudioProfile, MusicalKey } from './models';

/**
 * Universal DSP "Audio Ear" (v1.5) that listens to real PCM samples of BOTH Music Tracks AND SFX:
 * 1) Finds exact `peakTime` (±12ms precision) so Risers & Whooshes align razor-sharp on Beat 1.
 * 2) Extracts acoustic timbre (`brightness`, `bassWeight`, `harshness`, `density`, `energy`, `envelope`).
 * 3) For full music tracks: extracts `detectedKey`, `detectedBpm`, `beatPhase`, `introEnergy`, `quietTime`, `climaxTime`.
 */
export function estimateBeatPhase(
  rmsFrames: Float32Array,
  frameSec: number,
  bpm: number
): number {
  const safeBpm = bpm >= 55 && bpm <= 195 ? bpm : 120;
  const beatSec = 60 / safeBpm;
  const steps = 24;
  let bestPhase = 0;
  let bestScore = -1;

  // Build positive onset flux curve
  const flux = new Float32Array(rmsFrames.length);
  for (let i = 1; i < rmsFrames.length; i++) {
    flux[i] = Math.max(0, rmsFrames[i] - rmsFrames[i - 1]);
  }

  for (let s = 0; s < steps; s++) {
    const phase = (s / steps) * beatSec;
    let score = 0;
    let count = 0;
    for (let t = phase; t < rmsFrames.length * frameSec - frameSec; t += beatSec) {
      const idx = Math.round(t / frameSec);
      if (idx >= 0 && idx < flux.length) {
        // Check a ±1 frame neighborhood for beat transient
        const local = Math.max(
          flux[idx],
          idx > 0 ? flux[idx - 1] * 0.7 : 0,
          idx + 1 < flux.length ? flux[idx + 1] * 0.7 : 0
        );
        score += local;
        count++;
      }
    }
    if (count > 0 && score / count > bestScore) {
      bestScore = score / count;
      bestPhase = phase;
    }
  }
  return Math.round(bestPhase * 1000) / 1000;
}

export function analyzeAudioProfile(
  mono: Float32Array,
  sr: number,
  opts?: { isFullTrack?: boolean }
): AudioProfile {
  const n = mono.length;
  const duration = n / Math.max(1, sr);
  if (n < 64 || sr <= 0) {
    return {
      peakTime: duration * 0.5,
      brightness: 0.5,
      bassWeight: 0.3,
      density: 0.3,
      energy: 0.5,
      harshness: 0.2,
      envelope: 'sustained',
    };
  }

  // 1-pole IIR filters for fast 4-band spectral split (Low < 220 Hz, High > 2200 Hz, Harsh > 4200 Hz)
  const lpAlpha = Math.min(0.99, (2 * Math.PI * 220) / (sr + 2 * Math.PI * 220));
  const hpAlpha = Math.min(0.99, sr / (sr + 2 * Math.PI * 2200));
  const harshAlpha = Math.min(0.99, sr / (sr + 2 * Math.PI * 4200));

  let lpState = 0;
  let hpState = 0;
  let harshState = 0;
  let prevX = 0;
  let totalSq = 0;
  let lowSq = 0;
  let highSq = 0;
  let harshSq = 0;

  // 25ms RMS frames for razor-sharp SFX peakTime (±12.5ms) & beat onset grid
  const frameSec = 0.025;
  const winSize = Math.max(32, Math.floor(sr * frameSec));
  const numFrames = Math.max(1, Math.floor(n / winSize));
  const rmsFrames = new Float32Array(numFrames);
  const harshFrames = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    const start = f * winSize;
    const end = Math.min(n, start + winSize);
    let fSq = 0;
    let fHarshSq = 0;
    for (let i = start; i < end; i++) {
      const x = mono[i];
      fSq += x * x;
      totalSq += x * x;

      lpState += lpAlpha * (x - lpState);
      lowSq += lpState * lpState;

      hpState = hpAlpha * (hpState + x - prevX);
      harshState = harshAlpha * (harshState + x - prevX);
      prevX = x;
      highSq += hpState * hpState;
      harshSq += harshState * harshState;
      fHarshSq += harshState * harshState;
    }
    const len = Math.max(1, end - start);
    rmsFrames[f] = Math.sqrt(fSq / len);
    harshFrames[f] = Math.sqrt(fHarshSq / len);
  }

  // Smooth RMS lightly (3-frame = 75ms) so single DC clicks don't fool peakTime while preserving razor precision
  let maxSmooth = 0;
  let peakFrame = 0;
  let meanRms = 0;
  let fluxSum = 0;
  let harshJitterSum = 0;
  let prevSmooth = 0;

  for (let f = 0; f < numFrames; f++) {
    const prev = f > 0 ? rmsFrames[f - 1] : rmsFrames[f];
    const next = f + 1 < numFrames ? rmsFrames[f + 1] : rmsFrames[f];
    const sm = (prev + rmsFrames[f] * 2 + next) * 0.25;
    meanRms += sm;
    if (sm > maxSmooth) {
      maxSmooth = sm;
      peakFrame = f;
    }
    if (f > 0) {
      if (sm > prevSmooth) fluxSum += sm - prevSmooth;
      harshJitterSum += Math.abs(harshFrames[f] - harshFrames[f - 1]);
    }
    prevSmooth = sm;
  }
  meanRms /= numFrames;

  const peakTime = Math.round(((peakFrame + 0.5) * winSize / sr) * 1000) / 1000;
  const peakRatio = duration > 0 ? peakTime / duration : 0.5;

  const eps = 1e-9;
  const bassWeight = Math.max(0, Math.min(1, Math.sqrt(lowSq / (totalSq + eps))));
  const highRatio = Math.sqrt(highSq / (totalSq + eps));
  const harshRatio = Math.sqrt(harshSq / (totalSq + eps));
  const brightness = Math.max(0, Math.min(1, highRatio * 2.1 + (1 - bassWeight) * 0.28));

  // Harshness combines >4.2kHz energy with rapid high-frequency jitter (sci-fi, alien, glitch, metallic hits)
  const normJitter = harshJitterSum / Math.max(0.004, meanRms * Math.max(1, duration) * 6.5);
  const harshness = Math.max(0, Math.min(1, harshRatio * 1.9 + Math.min(0.45, normJitter * 0.45)));

  // Transient / rhythmic density normalized against mean RMS
  const rawDensity = fluxSum / Math.max(0.005, meanRms * Math.max(1, duration));
  const density = Math.max(0, Math.min(1, rawDensity / 4.2));

  // Normalized loudness / energy (0.24 RMS ~ loud master)
  const energy = Math.max(0, Math.min(1, meanRms / 0.24));

  // Classify dynamic envelope shape
  const startCount = Math.max(1, Math.floor(numFrames * 0.18));
  let startSum = 0;
  for (let i = 0; i < startCount; i++) startSum += rmsFrames[i];
  const startAvg = startSum / startCount;

  const endStart = Math.floor(numFrames * 0.78);
  let endSum = 0;
  for (let i = endStart; i < numFrames; i++) endSum += rmsFrames[i];
  const endAvg = endSum / Math.max(1, numFrames - endStart);

  let envelope: AudioProfile['envelope'] = 'evolving';
  if (peakRatio >= 0.5 && startAvg < maxSmooth * 0.42) {
    envelope = 'swell';
  } else if (peakTime <= Math.min(0.9, duration * 0.28) && endAvg < maxSmooth * 0.35) {
    envelope = 'percussive';
  } else if (density < 0.25 && maxSmooth < meanRms * 1.65) {
    envelope = 'sustained';
  }

  const out: AudioProfile = {
    peakTime: Math.max(0.02, Math.min(duration, peakTime)),
    brightness: Math.round(brightness * 100) / 100,
    bassWeight: Math.round(bassWeight * 100) / 100,
    density: Math.round(density * 100) / 100,
    energy: Math.round(energy * 100) / 100,
    harshness: Math.round(harshness * 100) / 100,
    envelope,
  };

  // Full background track structural & emotional DNA (cached once permanently!)
  if (opts?.isFullTrack || duration >= 38) {
    const introEnergy = Math.max(0, Math.min(1, startAvg / Math.max(0.005, maxSmooth)));
    out.introEnergy = Math.round(introEnergy * 100) / 100;

    // Leading silence skip
    let introStart = 0;
    const silentThresh = maxSmooth * 0.08;
    const maxLead = Math.min(numFrames, Math.floor(12 / frameSec));
    for (let f = 0; f < maxLead; f++) {
      if (rmsFrames[f] >= silentThresh) {
        introStart = Math.max(0, f * frameSec - 0.1);
        break;
      }
    }
    out.introStart = Math.round(introStart * 100) / 100;

    // 0.5s coarse energy curve for climax & quiet pocket landmarks
    const coarseStep = Math.max(1, Math.round(0.5 / frameSec));
    const coarseLen = Math.max(1, Math.floor(numFrames / coarseStep));
    const coarse = new Float32Array(coarseLen);
    let maxCoarse = 0.005;
    for (let c = 0; c < coarseLen; c++) {
      let s = 0;
      const st = c * coarseStep;
      const en = Math.min(numFrames, st + coarseStep);
      for (let k = st; k < en; k++) s += rmsFrames[k];
      coarse[c] = s / Math.max(1, en - st);
      if (coarse[c] > maxCoarse) maxCoarse = coarse[c];
    }
    for (let c = 0; c < coarseLen; c++) coarse[c] /= maxCoarse;

    // Climax landmark (best energetic entrance inside 25%..88%)
    const minC = Math.floor(coarseLen * 0.25);
    const maxC = Math.max(minC + 1, Math.floor(coarseLen * 0.88));
    let bestC = minC;
    let bestCVal = -1;
    for (let c = minC; c < maxC; c++) {
      const prevC = coarse[Math.max(0, c - 4)];
      const val = coarse[c] + Math.max(0, coarse[c] - prevC) * 0.4;
      if (val > bestCVal) {
        bestCVal = val;
        bestC = c;
      }
    }
    out.climaxTime = Math.round(bestC * 0.5 * 100) / 100;

    // Quietest usable pocket inside intro..70%
    let bestQ = Math.min(coarseLen - 1, Math.floor(introStart / 0.5) + 1);
    let bestQVal = Infinity;
    const maxQ = Math.max(bestQ + 1, Math.floor(coarseLen * 0.7));
    for (let c = bestQ; c < maxQ; c++) {
      if (coarse[c] >= 0.1 && coarse[c] < bestQVal) {
        bestQVal = coarse[c];
        bestQ = c;
      }
    }
    out.quietTime = Math.round(bestQ * 0.5 * 100) / 100;

    if (n >= sr * 4) {
      try {
        const ana = analyzeMonoSamples(mono, sr);
        if (ana.confidence >= 0.22) out.detectedKey = ana.key;
        if (ana.bpm && ana.bpm >= 55 && ana.bpm <= 195) {
          out.detectedBpm = ana.bpm;
          out.beatPhase = estimateBeatPhase(rmsFrames, frameSec, ana.bpm);
        }
      } catch {}
    }
  }

  return out;
}

/**
 * Decode PCM directly from uncompressed WAV buffer (8/16/24-bit PCM or 32-bit float)
 * into mono Float32Array at ~11025 Hz for blazing-fast Worker Thread analysis.
 */
export function decodeWavBufferToMono(
  buf: Buffer,
  targetRate = 11025,
  maxSeconds = 36
): { mono: Float32Array; sampleRate: number } | null {
  if (buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;

  let offset = 12;
  let audioFormat = 1;
  let numChannels = 2;
  let sampleRate = 48000;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const sz = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 24 <= buf.length) {
      audioFormat = buf.readUInt16LE(offset + 8);
      numChannels = Math.max(1, buf.readUInt16LE(offset + 10));
      sampleRate = buf.readUInt32LE(offset + 12) || 48000;
      bitsPerSample = buf.readUInt16LE(offset + 22) || 16;
    } else if (id === 'data') {
      dataOffset = offset + 8;
      dataSize = Math.min(sz, buf.length - dataOffset);
      break;
    }
    offset += 8 + sz + (sz % 2);
  }

  // Only handle PCM (1) and IEEE Float (3)
  if (dataOffset < 0 || dataSize < 64 || (audioFormat !== 1 && audioFormat !== 3)) return null;

  const bytesPerSample = Math.floor(bitsPerSample / 8);
  if (bytesPerSample < 1 || bytesPerSample > 4) return null;
  const frameStride = bytesPerSample * numChannels;
  const totalFrames = Math.floor(dataSize / frameStride);
  const maxFrames = Math.min(totalFrames, Math.floor(maxSeconds * sampleRate));
  const factor = Math.max(1, Math.round(sampleRate / targetRate));
  const outLen = Math.floor(maxFrames / factor);
  if (outLen < 64) return null;

  const mono = new Float32Array(outLen);
  const readSample = (pos: number): number => {
    if (audioFormat === 3 && bytesPerSample === 4) {
      return buf.readFloatLE(pos);
    }
    if (bytesPerSample === 2) {
      return buf.readInt16LE(pos) / 32768;
    }
    if (bytesPerSample === 3) {
      let val = buf[pos] | (buf[pos + 1] << 8) | (buf[pos + 2] << 16);
      if (val & 0x800000) val |= ~0xffffff;
      return val / 8388608;
    }
    if (bytesPerSample === 4) {
      return buf.readInt32LE(pos) / 2147483648;
    }
    return (buf[pos] - 128) / 128;
  };

  for (let j = 0; j < outLen; j++) {
    const fIdx = j * factor;
    const base = dataOffset + fIdx * frameStride;
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      sum += readSample(base + ch * bytesPerSample);
    }
    mono[j] = sum / numChannels;
  }

  return { mono, sampleRate: sampleRate / factor };
}

/**
 * Analyze a WAV buffer for both AudioProfile AND optional Key + BPM (for personal folders).
 */
export function analyzeWavBuffer(
  buf: Buffer,
  opts?: { detectKeyBpm?: boolean }
): { profile: AudioProfile; detectedKey?: MusicalKey; detectedBpm?: number } | null {
  const decoded = decodeWavBufferToMono(buf, 11025, opts?.detectKeyBpm ? 40 : 28);
  if (!decoded) return null;
  const profile = analyzeAudioProfile(decoded.mono, decoded.sampleRate);
  let detectedKey: MusicalKey | undefined;
  let detectedBpm: number | undefined;

  if (opts?.detectKeyBpm && decoded.mono.length >= decoded.sampleRate * 3.5) {
    try {
      const ana = analyzeMonoSamples(decoded.mono, decoded.sampleRate);
      if (ana.confidence >= 0.28) detectedKey = ana.key;
      if (ana.bpm && ana.bpm >= 55 && ana.bpm <= 190) detectedBpm = ana.bpm;
    } catch {}
  }

  return { profile, detectedKey, detectedBpm };
}

/**
 * Extract musical sections, energy arc, and major drops from a Reference Track
 * so the Composer can mirror its real emotional flow & dynamics!
 */
export function analyzeReferenceStructure(
  mono: Float32Array,
  sr: number,
  duration: number,
  bpm?: number
): { energyCurve: number[]; sections: ArrangementSection[]; dropTimes: number[] } {
  const buckets = Math.min(64, Math.max(24, Math.round(duration)));
  const curve = new Array<number>(buckets).fill(0);
  const step = Math.max(1, Math.floor(mono.length / buckets));
  let maxRms = 0.0001;

  for (let b = 0; b < buckets; b++) {
    const st = b * step;
    const en = Math.min(mono.length, st + step);
    let sq = 0;
    for (let i = st; i < en; i++) sq += mono[i] * mono[i];
    const r = Math.sqrt(sq / Math.max(1, en - st));
    curve[b] = r;
    if (r > maxRms) maxRms = r;
  }
  const energyCurve = curve.map((v) => Math.round((v / maxRms) * 100) / 100);

  // Detect major positive energy jumps (drops / climax entrances)
  const dropTimes: number[] = [];
  const winSec = duration / buckets;
  let lastDrop = -5;
  for (let b = 2; b < buckets - 1; b++) {
    const prevAvg = (energyCurve[b - 2] + energyCurve[b - 1]) * 0.5;
    const nextAvg = (energyCurve[b] + energyCurve[b + 1]) * 0.5;
    const jump = nextAvg - prevAvg;
    const t = b * winSec;
    if (jump >= 0.2 && nextAvg >= 0.58 && t - lastDrop >= Math.max(3, duration * 0.14)) {
      dropTimes.push(Math.round(t * 10) / 10);
      lastDrop = t;
    }
  }

  // Segment into 3–4 musical sections aligned to bar grid if BPM is known
  const beat = bpm && bpm >= 55 ? 60 / bpm : 0.5;
  const bar = beat * 4;
  const snap = (t: number) => Math.max(0, Math.min(duration, Math.round(t / bar) * bar));

  const cutPoints: number[] = [0];
  for (const d of dropTimes.slice(0, 2)) {
    const s = snap(d);
    if (s > cutPoints[cutPoints.length - 1] + bar && s < duration - bar) {
      cutPoints.push(s);
    }
  }

  // Also detect quietest breakdown dip if track is long enough
  if (cutPoints.length < 3 && duration >= 18) {
    let minE = 1.0;
    let minIdx = -1;
    const lo = Math.floor(buckets * 0.25);
    const hi = Math.floor(buckets * 0.72);
    for (let b = lo; b <= hi; b++) {
      if (energyCurve[b] < minE) {
        minE = energyCurve[b];
        minIdx = b;
      }
    }
    if (minIdx !== -1 && minE < 0.55) {
      const dipT = snap(minIdx * winSec);
      if (dipT > bar && dipT < duration - bar && !cutPoints.some((c) => Math.abs(c - dipT) < bar * 1.5)) {
        cutPoints.push(dipT);
      }
    }
  }

  // Fallback balanced split if track energy is very uniform
  if (cutPoints.length < 2) {
    cutPoints.push(snap(duration * 0.28) || duration * 0.28);
    if (duration >= 20) cutPoints.push(snap(duration * 0.65) || duration * 0.65);
  }
  cutPoints.push(duration);
  cutPoints.sort((a, b) => a - b);

  // Deduplicate closely spaced cut points
  const cleanCuts: number[] = [0];
  for (let i = 1; i < cutPoints.length; i++) {
    if (cutPoints[i] - cleanCuts[cleanCuts.length - 1] >= Math.max(2, duration * 0.12) || i === cutPoints.length - 1) {
      cleanCuts.push(cutPoints[i]);
    }
  }
  if (cleanCuts[cleanCuts.length - 1] !== duration) cleanCuts[cleanCuts.length - 1] = duration;

  const sections: ArrangementSection[] = [];
  for (let i = 0; i < cleanCuts.length - 1; i++) {
    const start = Math.round(cleanCuts[i] * 10) / 10;
    const end = Math.round(cleanCuts[i + 1] * 10) / 10;
    const b0 = Math.max(0, Math.floor((start / duration) * buckets));
    const b1 = Math.min(buckets, Math.max(b0 + 1, Math.ceil((end / duration) * buckets)));
    const avgE = energyCurve.slice(b0, b1).reduce((a, b) => a + b, 0) / Math.max(1, b1 - b0);
    const energy = Math.round(Math.max(0.18, Math.min(0.98, avgE)) * 100) / 100;

    const name =
      i === 0
        ? 'Mở màn (Bài mẫu)'
        : energy >= 0.72
        ? 'Cao trào (Bài mẫu)'
        : energy <= 0.42
        ? 'Khoảng lắng (Bài mẫu)'
        : 'Phát triển (Bài mẫu)';

    sections.push({
      id: `refsec_${i}`,
      name,
      start,
      end,
      energy,
      description: `Năng lượng đo thực tế ${Math.round(energy * 100)}% theo bài tham chiếu`,
    });
  }

  return { energyCurve, sections, dropTimes };
}
