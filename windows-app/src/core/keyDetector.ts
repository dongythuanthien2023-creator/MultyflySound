import { MusicalKey, ReferenceAnalysis } from './models';

// Temperley key profiles (identical to KeyDetector.swift)
const T_MAJOR = [0.748, 0.060, 0.488, 0.082, 0.670, 0.460, 0.096, 0.715, 0.104, 0.366, 0.057, 0.400];
const T_MINOR = [0.712, 0.084, 0.474, 0.618, 0.049, 0.460, 0.105, 0.747, 0.404, 0.067, 0.133, 0.330];

class RealFFT {
  private n: number;
  private win: Float32Array;
  private bitRev: Uint32Array;
  private cosTbl: Float32Array;
  private sinTbl: Float32Array;
  private re: Float32Array;
  private im: Float32Array;

  constructor(size: number) {
    this.n = size;
    this.win = new Float32Array(size);
    for (let i = 0; i < size; i++) {
      this.win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
    }
    const bits = Math.round(Math.log2(size));
    this.bitRev = new Uint32Array(size);
    for (let i = 0; i < size; i++) {
      let x = i;
      let y = 0;
      for (let b = 0; b < bits; b++) {
        y = (y << 1) | (x & 1);
        x >>= 1;
      }
      this.bitRev[i] = y;
    }
    this.cosTbl = new Float32Array(size / 2);
    this.sinTbl = new Float32Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      const ang = (-2 * Math.PI * i) / size;
      this.cosTbl[i] = Math.cos(ang);
      this.sinTbl[i] = Math.sin(ang);
    }
    this.re = new Float32Array(size);
    this.im = new Float32Array(size);
  }

  magnitudes(src: Float32Array, offset: number, out: Float32Array): void {
    const n = this.n;
    const re = this.re;
    const im = this.im;
    for (let i = 0; i < n; i++) {
      const j = this.bitRev[i];
      re[j] = src[offset + i] * this.win[i];
      im[j] = 0;
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < half; k++) {
          const tw = k * step;
          const wr = this.cosTbl[tw];
          const wi = this.sinTbl[tw];
          const uR = re[i + k];
          const uI = im[i + k];
          const vIdx = i + k + half;
          const tR = wr * re[vIdx] - wi * im[vIdx];
          const tI = wr * im[vIdx] + wi * re[vIdx];
          re[vIdx] = uR - tR;
          im[vIdx] = uI - tI;
          re[i + k] = uR + tR;
          im[i + k] = uI + tI;
        }
      }
    }
    const halfN = n >> 1;
    for (let k = 0; k < halfN; k++) {
      out[k] = Math.hypot(re[k], im[k]);
    }
  }
}

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] - ma;
    const y = b[i] - mb;
    num += x * y;
    da += x * x;
    db += y * y;
  }
  const d = Math.sqrt(da * db);
  return d > 0 ? num / d : 0;
}

export function computeChroma(mono: Float32Array, sr: number): number[] {
  const n = 8192;
  const hop = 2048;
  const total = new Array<number>(12).fill(0);
  if (mono.length <= n) return total;

  const fft = new RealFFT(n);
  const mags = new Float32Array(n / 2);
  const binPC = new Int16Array(n / 2).fill(-1);
  const binW = new Float32Array(n / 2);

  for (let k = 1; k < n / 2; k++) {
    const f = (k * sr) / n;
    if (f < 60 || f > 2200) continue;
    const midi = 69 + 12 * Math.log2(f / 440);
    const nearest = Math.round(midi);
    const dev = Math.abs(midi - nearest);
    binPC[k] = ((nearest % 12) + 12) % 12;
    binW[k] = Math.max(0, 1 - dev * 1.6);
  }

  for (let start = 0; start + n <= mono.length; start += hop) {
    fft.magnitudes(mono, start, mags);
    const frame = new Array<number>(12).fill(0);
    for (let k = 1; k < n / 2; k++) {
      const pc = binPC[k];
      if (pc >= 0) {
        frame[pc] += Math.sqrt(mags[k]) * binW[k];
      }
    }
    const s = frame.reduce((a, b) => a + b, 0);
    if (s > 1e-6) {
      for (let i = 0; i < 12; i++) total[i] += frame[i] / s;
    }
  }
  const mx = Math.max(...total, 1e-9);
  return total.map((v) => v / mx);
}

export function matchKey(chroma: number[]): {
  key: MusicalKey;
  confidence: number;
  candidates: Array<{ key: MusicalKey; score: number }>;
} {
  const scores: Array<{ key: MusicalKey; score: number }> = [];
  for (let root = 0; root < 12; root++) {
    for (const mode of ['major', 'minor'] as const) {
      const prof = mode === 'major' ? T_MAJOR : T_MINOR;
      const rotated = Array.from({ length: 12 }, (_, i) => prof[((i - root) % 12 + 12) % 12]);
      scores.push({ key: { root, mode }, score: pearson(chroma, rotated) });
    }
  }
  scores.sort((a, b) => b.score - a.score);
  const best = scores[0];
  const second = scores[1].score;
  const conf = Math.max(0, Math.min(1, best.score * 0.7 + (best.score - second) * 3));
  return { key: best.key, confidence: conf, candidates: scores.slice(0, 5) };
}

export function estimateBPM(mono: Float32Array, sr: number): number | undefined {
  const n = 1024;
  const hop = 256;
  if (mono.length <= n * 8) return undefined;

  const fft = new RealFFT(n);
  const mags = new Float32Array(n / 2);
  const prev = new Float32Array(n / 2);
  const env: number[] = [];

  for (let start = 0; start + n <= mono.length; start += hop) {
    fft.magnitudes(mono, start, mags);
    let flux = 0;
    for (let k = 2; k < n / 2; k++) {
      const v = Math.log(1 + 100 * mags[k]);
      const d = v - prev[k];
      if (d > 0) flux += d;
      prev[k] = v;
    }
    env.push(flux);
  }

  const fps = sr / hop;
  const w = Math.max(1, Math.round(fps * 0.5));
  const onset = new Float32Array(env.length);
  let running = 0;
  for (let i = 0; i < env.length; i++) {
    running += env[i];
    if (i >= w) running -= env[i - w];
    const mean = running / Math.min(i + 1, w);
    onset[i] = Math.max(0, env[i] - mean);
  }

  const minLag = Math.round((fps * 60) / 190);
  const maxLag = Math.round((fps * 60) / 65);
  if (maxLag >= onset.length / 2 || minLag <= 1) return undefined;

  let best = 0;
  let bestLag = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let dot = 0;
    for (let i = 0; i < onset.length - lag; i++) {
      dot += onset[i] * onset[i + lag];
    }
    const bpm = (60 * fps) / lag;
    const wgt = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 115) / 0.9, 2));
    const v = dot * wgt;
    if (v > best) {
      best = v;
      bestLag = lag;
    }
  }
  return bestLag > 0 ? Math.round((60 * fps) / bestLag) : undefined;
}

export function analyzeMonoSamples(mono: Float32Array, sr: number): ReferenceAnalysis {
  const chroma = computeChroma(mono, sr);
  const { key, confidence, candidates } = matchKey(chroma);
  const bpm = estimateBPM(mono, sr);
  return { key, confidence, candidates, bpm };
}
