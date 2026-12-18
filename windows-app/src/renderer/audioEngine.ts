import { analyzeAudioProfile, analyzeReferenceStructure } from '../core/audioEar';
import { analyzeMonoSamples } from '../core/keyDetector';
import { MixRoleCategory, STUDIO_MIXING_MATRIX } from '../core/musicRules';
import { computeTrackEnergyLandmarks, TrackEnergyAnalysis } from '../core/smartTrack';
import {
  AudioProfile,
  formatTimePrecise,
  MixPreset,
  ReferenceAnalysis,
  ReverbPreset,
  VideoAnalysis,
  VideoEvent,
  VideoShot,
  VideoThumbnail,
} from '../core/models';

export type { MixRoleCategory };

export interface MixLaneSpec {
  filePath: string;
  offset: number;
  volume: number;
  trimStart?: number | null;
  length?: number | null;
  preserveBalance?: boolean;
  fadeIn?: number | null;
  fadeOut?: number | null;
  pan?: number;
  hpfHz?: number;
  lpfHz?: number;
  lpfEndHz?: number;
  reverbSend?: number;
  playbackRate?: number;
  duckByImpacts?: boolean;
  isImpact?: boolean;
  mixRole?: MixRoleCategory;
  /** Peak time (seconds) inside clip for smooth ducking on Whoosh/Transition/Riser peaks */
  peakTime?: number;
  /** Play trimmed clip reversed (for Reverse+Forward SFX mirrors & Music Ghost Swells) */
  reversed?: boolean;
}

export interface MixOptions {
  reverbPreset?: ReverbPreset;
  autoDuck?: boolean;
  mixPreset?: MixPreset;
}

/**
 * Measures active (non-silent) RMS loudness of an AudioBuffer so loudly mastered SFX
 * and softer musical stems are automatically leveled into a cohesive studio pocket.
 */
function measureActiveRms(buf: AudioBuffer): number {
  const ch0 = buf.getChannelData(0);
  const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
  const n = ch0.length;
  if (n < 64) return 0.12;

  const stride = Math.max(1, Math.floor(n / 18000));
  const winSamples = Math.max(16, Math.floor((buf.sampleRate * 0.05) / stride));
  const frameRms: number[] = [];
  let sumSq = 0;
  let cnt = 0;

  for (let i = 0; i < n; i += stride) {
    const s = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
    sumSq += s * s;
    cnt++;
    if (cnt >= winSamples) {
      frameRms.push(Math.sqrt(sumSq / cnt));
      sumSq = 0;
      cnt = 0;
    }
  }
  if (cnt > 0) frameRms.push(Math.sqrt(sumSq / cnt));
  if (frameRms.length === 0) return 0.12;

  // Keep top 45% loudest windows (ignores long reverb/silence tails so hits & pads measure fairly)
  frameRms.sort((a, b) => b - a);
  const take = Math.max(1, Math.ceil(frameRms.length * 0.45));
  let avg = 0;
  for (let i = 0; i < take; i++) avg += frameRms[i];
  return Math.max(0.004, avg / take);
}

function computeAutoLevelGain(buf: AudioBuffer, role: MixRoleCategory | undefined, preset: MixPreset): number {
  if (preset === 'raw' || !role) return 1.0;
  const rms = measureActiveRms(buf);
  const target = STUDIO_MIXING_MATRIX[role]?.targetRms ?? 0.12;
  const ratio = target / Math.max(0.008, rms);
  // Smooth clamped auto-gain (prevents boosting quiet noise floors or crushing dynamics)
  const clamped = Math.max(0.28, Math.min(2.15, Math.pow(ratio, 0.82)));
  return preset === 'punchy' && (role === 'impact' || role === 'drum') ? clamped * 1.12 : clamped;
}

interface DuckEvent {
  time: number;
  depth: number;     // gain multiplier at deepest dip (e.g. 0.58 for Hit, 0.78 for Whoosh)
  attack: number;    // seconds
  release: number;   // seconds
}

/**
 * Generates a single unified Float32Array gain curve combining:
 * - Equal-power S-curve Fade In & Fade Out (zero abrupt linear ramps)
 * - Automatic 15ms cosine Anti-Click micro-fades on clip boundaries
 * - Silky cosine Sidechain Ducking around Impacts & Whoosh/Transition peaks
 */
function buildUnifiedGainCurve(
  baseVol: number,
  segAbsStart: number,
  segDur: number,
  clipAbsStart: number,
  clipTotalDur: number,
  fadeIn: number,
  fadeOut: number,
  duckEvents: DuckEvent[]
): Float32Array {
  const steps = Math.max(16, Math.min(1200, Math.ceil(segDur * 55)));
  const curve = new Float32Array(steps);
  const microFade = Math.min(0.018, segDur * 0.15);
  const effFi = Math.max(microFade, fadeIn);
  const effFo = Math.max(microFade, fadeOut);
  const clipAbsEnd = clipAbsStart + clipTotalDur;

  for (let i = 0; i < steps; i++) {
    const frac = i / (steps - 1);
    const tAbs = segAbsStart + frac * segDur;
    const tInClip = tAbs - clipAbsStart;
    const tFromEnd = clipAbsEnd - tAbs;

    // Equal-power sine/cosine fades
    let env = 1.0;
    if (effFi > 0 && tInClip < effFi) {
      const u = Math.max(0, Math.min(1, tInClip / effFi));
      env *= Math.sin(u * Math.PI * 0.5);
    }
    if (effFo > 0 && tFromEnd < effFo) {
      const u = Math.max(0, Math.min(1, tFromEnd / effFo));
      env *= Math.sin(u * Math.PI * 0.5);
    }

    // Apply smooth cosine sidechain ducking
    let duckMult = 1.0;
    for (const ev of duckEvents) {
      const dt = tAbs - ev.time;
      if (dt >= -ev.attack && dt <= ev.release) {
        let amt = 0;
        if (dt < 0) {
          const u = (dt + ev.attack) / Math.max(0.005, ev.attack);
          amt = 0.5 - 0.5 * Math.cos(u * Math.PI);
        } else {
          const u = dt / Math.max(0.02, ev.release);
          amt = 0.5 + 0.5 * Math.cos(u * Math.PI);
        }
        const m = 1 - amt * (1 - ev.depth);
        if (m < duckMult) duckMult = m;
      }
    }

    curve[i] = Math.max(0.0001, baseVol * env * duckMult);
  }
  return curve;
}

function buildReverbIR(ctx: BaseAudioContext, preset: ReverbPreset): AudioBuffer | null {
  if (preset === 'none') return null;
  const sr = ctx.sampleRate;
  const cfg =
    preset === 'room'
      ? { duration: 1.0, decay: 3.2, preDelay: 0.012 }
      : preset === 'cavern'
      ? { duration: 3.4, decay: 2.1, preDelay: 0.036 }
      : { duration: 2.1, decay: 2.6, preDelay: 0.022 }; // 'hall'

  const len = Math.max(1, Math.floor(sr * cfg.duration));
  const preSamples = Math.floor(sr * cfg.preDelay);
  const ir = ctx.createBuffer(2, len, sr);

  // Deterministic PRNG for consistent live preview & offline WAV export
  let seed = preset === 'room' ? 104729 : preset === 'cavern' ? 32452843 : 15485863;
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < len; i++) {
      if (i < preSamples) {
        data[i] = 0;
        continue;
      }
      const norm = (i - preSamples) / Math.max(1, len - preSamples);
      const env = Math.pow(1 - norm, cfg.decay);
      // Gentle progressive damping on reverb tail
      const damp = 0.25 + 0.65 * (1 - norm);
      const noise = nextRand();
      lp = lp + damp * (noise - lp);
      data[i] = lp * env * 0.48;
    }
  }
  return ir;
}

function filePathToMediaUrl(fp: string): string {
  // Custom fcxp:// protocol registered in Electron main process for safe local audio/video streaming on Windows & macOS
  return `fcxp://local?path=${encodeURIComponent(fp)}`;
}

export { filePathToMediaUrl };

interface PeakJob {
  filePath: string;
  buckets: number;
  key: string;
  signal?: AbortSignal;
  resolve: (peaks: number[]) => void;
}

class BrowserAudioEngine {
  private ctx: AudioContext | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  private peaksCache = new Map<string, number[]>();
  private smartTrackCache = new Map<string, TrackEnergyAnalysis>();
  private inFlightDecodes = new Map<string, Promise<AudioBuffer>>();

  // Bounded low-priority queue for waveform peaks so 250 rows never flood IPC/AudioDecoder
  private peakQueue: PeakJob[] = [];
  private activePeakJobs = 0;
  private readonly maxPeakConcurrency = 2;

  // Preview state (strictly serialized via previewToken + active registries to prevent orphan overlapping playback)
  private previewToken = 0;
  private previewAudioEl: HTMLAudioElement | null = null;
  private activePreviewEls = new Set<HTMLAudioElement>();
  private previewSource: AudioBufferSourceNode | null = null;
  private activePreviewNodes = new Set<AudioBufferSourceNode>();
  private previewGain: GainNode | null = null;
  private previewStartedAt = 0;
  private previewOffset = 0;
  private _previewVolume = 0.9;
  public previewPath: string | null = null;
  public previewDuration = 0;
  public isPreviewPlaying = false;
  public loopPreview = false;

  get previewVolume(): number {
    return this._previewVolume;
  }
  set previewVolume(v: number) {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0.9));
    this._previewVolume = clamped;
    if (this.previewAudioEl) {
      this.previewAudioEl.volume = clamped;
    }
    if (this.previewGain) {
      this.previewGain.gain.value = clamped;
    }
  }

  // Reference track state
  private refToken = 0;
  private refAudio: HTMLAudioElement | null = null;
  private activeRefEls = new Set<HTMLAudioElement>();
  public refPath: string | null = null;
  public isRefPlaying = false;
  public refVolume = 0.6;

  // Stack state
  private stackToken = 0;
  private stackSources: AudioBufferSourceNode[] = [];
  private activeStackNodes = new Set<AudioBufferSourceNode>();
  private activeStackAuxNodes: AudioNode[] = [];
  private stackStartedAt = 0;
  private stackFrom = 0;
  private stackDuration = 0;
  private lastLanes: MixLaneSpec[] = [];
  private lastMinDur = 0;
  private lastMixOpts: MixOptions = { reverbPreset: 'hall', autoDuck: true, mixPreset: 'cinema' };
  public isStackPlaying = false;
  public loopStack = false;
  public reverbPreset: ReverbPreset = 'hall';
  public autoDuck = true;
  public mixPreset: MixPreset = 'cinema';

  public onStateChange?: () => void;

  private getContext(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private disposeAudioEl(el: HTMLAudioElement): void {
    el.onloadedmetadata = null;
    el.onended = null;
    el.onerror = null;
    try {
      el.pause();
    } catch {}
    try {
      el.removeAttribute('src');
      el.load();
    } catch {}
  }

  private disposeSourceNode(node: AudioBufferSourceNode): void {
    node.onended = null;
    try {
      node.stop();
    } catch {}
    try {
      node.disconnect();
    } catch {}
  }

  evictPaths(filePaths: string[]): void {
    const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();
    const normSet = new Set(filePaths.map(norm));
    for (const fp of Array.from(this.bufferCache.keys())) {
      if (normSet.has(norm(fp))) this.bufferCache.delete(fp);
    }
    for (const fp of Array.from(this.inFlightDecodes.keys())) {
      if (normSet.has(norm(fp))) this.inFlightDecodes.delete(fp);
    }
    for (const key of Array.from(this.peaksCache.keys())) {
      const fp = key.split('|')[0];
      if (normSet.has(norm(fp))) this.peaksCache.delete(key);
    }
    // Also remove any queued peak-extraction jobs targeting these files so no new file reads start
    for (let i = this.peakQueue.length - 1; i >= 0; i--) {
      if (normSet.has(norm(this.peakQueue[i].filePath))) {
        const [job] = this.peakQueue.splice(i, 1);
        job.resolve([]);
      }
    }
    if (this.previewPath && normSet.has(norm(this.previewPath))) {
      this.stopPreview();
    }
    if (this.refPath && normSet.has(norm(this.refPath))) {
      this.clearReference();
    }
  }

  async decodeFile(filePath: string): Promise<AudioBuffer> {
    if (this.bufferCache.has(filePath)) {
      return this.bufferCache.get(filePath)!;
    }
    const existing = this.inFlightDecodes.get(filePath);
    if (existing) return existing;

    const promise = (async () => {
      const bytes = await window.fcxpAPI.readFileBuffer(filePath);
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const ctx = this.getContext();
      const audioBuf = await ctx.decodeAudioData(ab.slice(0));
      if (this.bufferCache.size > 32) {
        const firstKey = this.bufferCache.keys().next().value;
        if (firstKey) this.bufferCache.delete(firstKey);
      }
      this.bufferCache.set(filePath, audioBuf);
      return audioBuf;
    })();

    this.inFlightDecodes.set(filePath, promise);
    try {
      return await promise;
    } finally {
      this.inFlightDecodes.delete(filePath);
    }
  }

  private computePeaksFromBuffer(buf: AudioBuffer, buckets: number): number[] {
    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
    const out = new Array<number>(buckets).fill(0);
    const step = Math.max(1, Math.floor(ch0.length / buckets));
    let maxVal = 0.0001;
    for (let b = 0; b < buckets; b++) {
      const start = b * step;
      const end = Math.min(ch0.length, start + step);
      const stride = Math.max(1, Math.floor((end - start) / 64));
      let pk = 0;
      for (let i = start; i < end; i += stride) {
        const v = ch1 ? 0.5 * (Math.abs(ch0[i]) + Math.abs(ch1[i])) : Math.abs(ch0[i]);
        if (v > pk) pk = v;
      }
      out[b] = pk;
      if (pk > maxVal) maxVal = pk;
    }
    return out.map((v) => v / maxVal);
  }

  private pumpPeakQueue(): void {
    while (this.activePeakJobs < this.maxPeakConcurrency && this.peakQueue.length > 0) {
      const job = this.peakQueue.shift()!;
      if (job.signal?.aborted) {
        job.resolve([]);
        continue;
      }
      const cached = this.peaksCache.get(job.key);
      if (cached) {
        job.resolve(cached);
        continue;
      }
      this.activePeakJobs++;
      this.decodeFile(job.filePath)
        .then((buf) => {
          const norm = this.computePeaksFromBuffer(buf, job.buckets);
          if (this.peaksCache.size > 2000) {
            const firstKey = this.peaksCache.keys().next().value;
            if (firstKey) this.peaksCache.delete(firstKey);
          }
          this.peaksCache.set(job.key, norm);
          job.resolve(norm);
        })
        .catch(() => {
          const flat = new Array<number>(job.buckets).fill(0.15);
          this.peaksCache.set(job.key, flat);
          job.resolve(flat);
        })
        .finally(() => {
          this.activePeakJobs--;
          this.pumpPeakQueue();
        });
    }
  }

  async getPeaks(filePath: string, buckets = 140, signal?: AbortSignal): Promise<number[]> {
    const key = `${filePath}|${buckets}`;
    const cached = this.peaksCache.get(key);
    if (cached) return cached;
    if (signal?.aborted) return [];

    // Fast path if audio buffer is already decoded in memory
    const memBuf = this.bufferCache.get(filePath);
    if (memBuf) {
      const norm = this.computePeaksFromBuffer(memBuf, buckets);
      this.peaksCache.set(key, norm);
      return norm;
    }

    return new Promise<number[]>((resolve) => {
      const job: PeakJob = { filePath, buckets, key, signal, resolve };
      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            const idx = this.peakQueue.indexOf(job);
            if (idx !== -1) this.peakQueue.splice(idx, 1);
            resolve([]);
          },
          { once: true }
        );
      }
      this.peakQueue.push(job);
      this.pumpPeakQueue();
    });
  }

  private async playPreviewViaBuffer(filePath: string, fromFraction: number, token: number): Promise<void> {
    try {
      const buf = await this.decodeFile(filePath);
      if (token !== this.previewToken) return;

      const ctx = this.getContext();
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.value = this._previewVolume;
      src.connect(gain);
      gain.connect(ctx.destination);

      // Re-check token right before starting
      if (token !== this.previewToken) {
        this.disposeSourceNode(src);
        return;
      }

      const startSec = Math.max(0, Math.min(0.995, fromFraction)) * buf.duration;
      this.previewPath = filePath;
      this.previewDuration = buf.duration;
      this.previewOffset = startSec;
      this.previewStartedAt = ctx.currentTime;
      this.previewSource = src;
      this.previewGain = gain;
      this.activePreviewNodes.add(src);
      this.isPreviewPlaying = true;

      src.onended = () => {
        this.activePreviewNodes.delete(src);
        if (token === this.previewToken && this.previewSource === src) {
          this.previewSource = null;
          if (this.loopPreview && this.previewPath) {
            void this.playPreview(this.previewPath, 0);
          } else {
            this.isPreviewPlaying = false;
            this.onStateChange?.();
          }
        }
      };

      src.start(0, startSec);
      this.onStateChange?.();
    } catch {
      if (token === this.previewToken) {
        this.isPreviewPlaying = false;
        this.onStateChange?.();
      }
    }
  }

  async playPreview(filePath: string, fromFraction = 0): Promise<void> {
    // Immediately invalidate any in-flight preview & silence every active preview element/node
    this.stopPreview(false);
    const token = ++this.previewToken;

    this.previewPath = filePath;
    this.previewDuration = 0;
    this.previewOffset = 0;
    this.isPreviewPlaying = true;
    this.onStateChange?.();

    // If already decoded in memory, use zero-latency AudioBufferSourceNode
    if (this.bufferCache.has(filePath)) {
      await this.playPreviewViaBuffer(filePath, fromFraction, token);
      return;
    }

    // Stream directly over fcxp:// via HTMLAudioElement so playback starts immediately without
    // blocking behind full-file IPC reads or waveform decoding queues.
    const audio = new Audio();
    audio.preload = 'auto';
    audio.volume = this._previewVolume;
    audio.src = filePathToMediaUrl(filePath);
    this.previewAudioEl = audio;
    this.activePreviewEls.add(audio);

    const startPlayback = () => {
      if (token !== this.previewToken) {
        this.activePreviewEls.delete(audio);
        this.disposeAudioEl(audio);
        return;
      }
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        this.previewDuration = audio.duration;
        if (fromFraction > 0) {
          audio.currentTime = Math.max(0, Math.min(0.995, fromFraction)) * audio.duration;
        }
      }
      audio
        .play()
        .then(() => {
          if (token !== this.previewToken) {
            this.activePreviewEls.delete(audio);
            this.disposeAudioEl(audio);
            return;
          }
          this.isPreviewPlaying = true;
          this.onStateChange?.();
        })
        .catch(() => {
          if (token !== this.previewToken) {
            this.activePreviewEls.delete(audio);
            this.disposeAudioEl(audio);
            return;
          }
          // Fallback to WebAudio decode if <audio> playback was rejected/unsupported
          this.activePreviewEls.delete(audio);
          this.disposeAudioEl(audio);
          if (this.previewAudioEl === audio) this.previewAudioEl = null;
          void this.playPreviewViaBuffer(filePath, fromFraction, token);
        });
    };

    audio.onended = () => {
      if (token !== this.previewToken) {
        this.activePreviewEls.delete(audio);
        this.disposeAudioEl(audio);
        return;
      }
      if (this.loopPreview && this.previewPath) {
        audio.currentTime = 0;
        audio.play().catch(() => {});
      } else {
        this.activePreviewEls.delete(audio);
        this.disposeAudioEl(audio);
        if (this.previewAudioEl === audio) this.previewAudioEl = null;
        this.isPreviewPlaying = false;
        this.onStateChange?.();
      }
    };

    audio.onerror = () => {
      this.activePreviewEls.delete(audio);
      this.disposeAudioEl(audio);
      if (this.previewAudioEl === audio) this.previewAudioEl = null;
      if (token === this.previewToken) {
        void this.playPreviewViaBuffer(filePath, fromFraction, token);
      }
    };

    if (fromFraction > 0) {
      audio.onloadedmetadata = () => {
        audio.onloadedmetadata = null;
        startPlayback();
      };
    } else {
      audio.onloadedmetadata = () => {
        if (token === this.previewToken && Number.isFinite(audio.duration) && audio.duration > 0) {
          this.previewDuration = audio.duration;
        }
      };
      startPlayback();
    }
  }

  stopPreview(notify = true): void {
    // Increment token FIRST so any pending async playPreview/decodeFile/play() aborts immediately
    this.previewToken += 1;

    if (this.previewAudioEl) {
      this.activePreviewEls.add(this.previewAudioEl);
      this.previewAudioEl = null;
    }
    for (const el of this.activePreviewEls) {
      this.disposeAudioEl(el);
    }
    this.activePreviewEls.clear();

    if (this.previewSource) {
      this.activePreviewNodes.add(this.previewSource);
      this.previewSource = null;
    }
    for (const node of this.activePreviewNodes) {
      this.disposeSourceNode(node);
    }
    this.activePreviewNodes.clear();
    this.previewGain = null;

    this.isPreviewPlaying = false;
    if (notify) this.onStateChange?.();
  }

  togglePreview(filePath: string): void {
    if (this.isPreviewPlaying && this.previewPath === filePath) {
      this.stopPreview();
    } else {
      void this.playPreview(filePath, 0);
    }
  }

  getPreviewProgress(): number {
    if (!this.isPreviewPlaying) return 0;
    if (this.previewAudioEl) {
      const dur = this.previewAudioEl.duration;
      if (Number.isFinite(dur) && dur > 0) {
        return Math.max(0, Math.min(1, this.previewAudioEl.currentTime / dur));
      }
      return 0;
    }
    if (!this.ctx || this.previewDuration <= 0) return 0;
    const elapsed = this.previewOffset + (this.ctx.currentTime - this.previewStartedAt);
    return Math.max(0, Math.min(1, elapsed / this.previewDuration));
  }

  // Reference track
  async loadAndAnalyzeReference(filePath: string): Promise<ReferenceAnalysis> {
    this.clearReference();
    const token = ++this.refToken;

    const audio = new Audio(filePathToMediaUrl(filePath));
    audio.loop = true;
    audio.volume = this.refVolume;
    this.refAudio = audio;
    this.activeRefEls.add(audio);
    this.refPath = filePath;

    audio
      .play()
      .then(() => {
        if (token !== this.refToken) {
          this.activeRefEls.delete(audio);
          this.disposeAudioEl(audio);
          return;
        }
        this.isRefPlaying = true;
        this.onStateChange?.();
      })
      .catch(() => {});

    const buf = await this.decodeFile(filePath);
    const sr = buf.sampleRate;
    const factor = Math.max(1, Math.round(sr / 11025));
    const outRate = sr / factor;
    const maxFrames = Math.min(buf.length, Math.floor(120 * sr));
    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
    const mono = new Float32Array(Math.floor(maxFrames / factor));
    for (let i = 0, j = 0; j < mono.length && i < maxFrames; i += factor, j++) {
      mono[j] = ch1 ? 0.5 * (ch0[i] + ch1[i]) : ch0[i];
    }
    const keyRes = analyzeMonoSamples(mono, outRate);
    const struct = analyzeReferenceStructure(mono, outRate, buf.duration, keyRes.bpm);
    return {
      ...keyRes,
      duration: buf.duration,
      energyCurve: struct.energyCurve,
      sections: struct.sections,
      dropTimes: struct.dropTimes,
    };
  }

  toggleReference(): void {
    if (!this.refAudio) return;
    if (this.isRefPlaying) {
      this.refAudio.pause();
      this.isRefPlaying = false;
    } else {
      this.refAudio.play().catch(() => {});
      this.isRefPlaying = true;
    }
    this.onStateChange?.();
  }

  setRefVolume(v: number): void {
    this.refVolume = v;
    if (this.refAudio) this.refAudio.volume = v;
  }

  clearReference(): void {
    this.refToken += 1;
    if (this.refAudio) {
      this.activeRefEls.add(this.refAudio);
      this.refAudio = null;
    }
    for (const el of this.activeRefEls) {
      this.disposeAudioEl(el);
    }
    this.activeRefEls.clear();
    this.refPath = null;
    this.isRefPlaying = false;
    this.onStateChange?.();
  }

  // Shared Cinema DSP Mix Graph Builder (identical chain for live preview & 24-bit WAV export)
  // Auto-RMS Leveling -> Per-Lane EQ Carving & Dynamic LPF Sweep -> Stereo Pan -> Equal-Power S-Curve + Smart Ducking
  // -> Shared Pre-Delayed Stereo Reverb Bus -> 3-Stage Cinema Master Bus (Glue Comp -> Tone EQ -> Peak Limiter)
  private scheduleDspMixGraph(
    ctx: BaseAudioContext,
    entries: Array<{ lane: MixLaneSpec; buf: AudioBuffer }>,
    from: number,
    startAt: number,
    minDuration: number,
    mixOpts: MixOptions
  ): { sources: AudioBufferSourceNode[]; auxNodes: AudioNode[]; maxEnd: number } {
    const auxNodes: AudioNode[] = [];
    const sources: AudioBufferSourceNode[] = [];
    const preset: ReverbPreset = mixOpts.reverbPreset ?? this.reverbPreset ?? 'hall';
    const enableDuck = mixOpts.autoDuck ?? this.autoDuck;
    const mixPreset: MixPreset = mixOpts.mixPreset ?? this.mixPreset ?? 'cinema';

    // === 3-STAGE CINEMA MASTER BUS ===
    const masterBus = ctx.createGain();
    masterBus.gain.value = 0.94;
    auxNodes.push(masterBus);

    let masterTail: AudioNode = masterBus;

    if (mixPreset !== 'raw') {
      // Stage 1: Gentle Bus Glue Compressor (melts music & SFX into one cohesive track)
      const glue = ctx.createDynamicsCompressor();
      glue.threshold.value = mixPreset === 'punchy' ? -15 : -13;
      glue.knee.value = 12;
      glue.ratio.value = mixPreset === 'punchy' ? 3.2 : 2.3;
      glue.attack.value = 0.022;
      glue.release.value = 0.18;
      masterTail.connect(glue);
      masterTail = glue;
      auxNodes.push(glue);

      // Stage 2: Subtle Mastering Tone Shaper (warm sub, clean 310Hz mud dip, silky air)
      const lowShelf = ctx.createBiquadFilter();
      lowShelf.type = 'lowshelf';
      lowShelf.frequency.value = 78;
      lowShelf.gain.value = mixPreset === 'punchy' ? 1.8 : mixPreset === 'clean' ? 0.4 : 1.0;

      const mudCut = ctx.createBiquadFilter();
      mudCut.type = 'peaking';
      mudCut.frequency.value = 310;
      mudCut.Q.value = 1.1;
      mudCut.gain.value = mixPreset === 'clean' ? -1.6 : -1.2;

      const airShelf = ctx.createBiquadFilter();
      airShelf.type = 'highshelf';
      airShelf.frequency.value = 9200;
      airShelf.gain.value = mixPreset === 'punchy' ? 1.4 : mixPreset === 'clean' ? 1.2 : 0.9;

      masterTail.connect(lowShelf);
      lowShelf.connect(mudCut);
      mudCut.connect(airShelf);
      masterTail = airShelf;
      auxNodes.push(lowShelf, mudCut, airShelf);
    }

    // Stage 3: True Peak Limiter (zero clipping ceiling)
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -1.0;
    limiter.knee.value = 2;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.0015;
    limiter.release.value = 0.065;
    masterTail.connect(limiter);
    limiter.connect(ctx.destination);
    auxNodes.push(limiter);

    // Master Cinematic Reverb Send Bus (HPF 200Hz + LPF 5.8kHz on wet return so SFX sit inside the room!)
    let reverbInput: GainNode | null = null;
    const anyReverb = preset !== 'none' && entries.some((e) => (e.lane.reverbSend ?? 0) > 0.01);
    if (anyReverb) {
      const ir = buildReverbIR(ctx, preset);
      if (ir) {
        reverbInput = ctx.createGain();
        reverbInput.gain.value = 1.0;
        const revHpf = ctx.createBiquadFilter();
        revHpf.type = 'highpass';
        revHpf.frequency.value = 200;
        const revLpf = ctx.createBiquadFilter();
        revLpf.type = 'lowpass';
        revLpf.frequency.value = 5800;
        const convolver = ctx.createConvolver();
        convolver.buffer = ir;
        const revWet = ctx.createGain();
        revWet.gain.value = preset === 'cavern' ? 0.56 : preset === 'room' ? 0.4 : 0.48;

        reverbInput.connect(revHpf);
        revHpf.connect(revLpf);
        revLpf.connect(convolver);
        convolver.connect(revWet);
        revWet.connect(masterBus);
        auxNodes.push(reverbInput, revHpf, revLpf, convolver, revWet);
      }
    }

    // Build Multi-Source Sidechain Ducking timeline (Impacts duck deeper; Transitions/Whooshes carve a gentle pocket!)
    const duckEvents: DuckEvent[] = [];
    if (enableDuck && mixPreset !== 'raw') {
      for (const { lane, buf } of entries) {
        if (lane.isImpact || lane.mixRole === 'impact') {
          duckEvents.push({
            time: lane.offset,
            depth: mixPreset === 'punchy' ? 0.52 : 0.6,
            attack: 0.025,
            release: 0.52,
          });
        } else if (lane.mixRole === 'transition') {
          const center = lane.offset + (lane.peakTime ?? Math.min(0.9, buf.duration * 0.45));
          duckEvents.push({
            time: center,
            depth: 0.76,
            attack: 0.16,
            release: 0.38,
          });
        }
      }
    }

    let maxEnd = minDuration;

    for (const { lane, buf } of entries) {
      const rate = lane.playbackRate && lane.playbackRate >= 0.5 && lane.playbackRate <= 2.0 ? lane.playbackRate : 1.0;
      const trimStart = lane.trimStart && lane.trimStart > 0 ? Math.min(lane.trimStart, Math.max(0, buf.duration - 0.05)) : 0;
      const availDur = Math.max(0.05, (buf.duration - trimStart) / rate);
      const playLen = lane.length && lane.length > 0 ? Math.min(lane.length, availDur) : availDur;
      const laneEnd = lane.offset + playLen;
      if (laneEnd > maxEnd) maxEnd = laneEnd;
      if (laneEnd <= from + 0.02) continue;

      const rel = lane.offset - from;
      const segAbsStart = rel >= 0 ? lane.offset : from;
      const segDur = rel >= 0 ? playLen : playLen - -rel;
      if (segDur <= 0.02) continue;
      const segCtxStart = rel >= 0 ? startAt + rel : startAt;
      const bufStartSec = trimStart + (rel >= 0 ? 0 : -rel * rate);

      const src = ctx.createBufferSource();
      let effectiveBufStart = bufStartSec;
      if (lane.reversed) {
        const sr = buf.sampleRate;
        const startSample = Math.max(0, Math.min(buf.length - 1, Math.floor(trimStart * sr)));
        const sliceSamples = Math.max(64, Math.min(buf.length - startSample, Math.ceil(playLen * rate * sr)));
        const revBuf = ctx.createBuffer(buf.numberOfChannels, sliceSamples, sr);
        for (let ch = 0; ch < buf.numberOfChannels; ch++) {
          const inp = buf.getChannelData(ch);
          const outp = revBuf.getChannelData(ch);
          for (let i = 0; i < sliceSamples; i++) {
            outp[i] = inp[startSample + sliceSamples - 1 - i];
          }
        }
        src.buffer = revBuf;
        effectiveBufStart = rel >= 0 ? 0 : Math.min(Math.max(0, revBuf.duration - 0.02), -rel * rate);
      } else {
        src.buffer = buf;
      }
      src.playbackRate.value = rate;

      let tail: AudioNode = src;

      // 1. Per-lane High-Pass Filter (preserveBalance tracks/stems keep original mastering & only use explicit overrides)
      const rule = !lane.preserveBalance && lane.mixRole ? STUDIO_MIXING_MATRIX[lane.mixRole] : undefined;
      const effectiveHpf = lane.hpfHz ?? (mixPreset !== 'raw' ? rule?.hpfHz : undefined);
      if (effectiveHpf && effectiveHpf >= 25 && effectiveHpf <= 4000) {
        const hpf = ctx.createBiquadFilter();
        hpf.type = 'highpass';
        hpf.frequency.value = effectiveHpf;
        hpf.Q.value = 0.707;
        tail.connect(hpf);
        tail = hpf;
        auxNodes.push(hpf);
      }

      // 2. Formal Rulebook Spectral Carving EQ (Mud Cut 300-380Hz + Vocal/Lead Clarity Pocket 2.6-3kHz + SFX Silk Roll-off)
      if (mixPreset !== 'raw' && rule) {
        if (rule.mudCut) {
          const mud = ctx.createBiquadFilter();
          mud.type = 'peaking';
          mud.frequency.value = rule.mudCut.freq;
          mud.Q.value = rule.mudCut.q;
          mud.gain.value = rule.mudCut.gainDb;
          tail.connect(mud);
          tail = mud;
          auxNodes.push(mud);
        }
        if (rule.presenceBand) {
          const pres = ctx.createBiquadFilter();
          pres.type = 'peaking';
          pres.frequency.value = rule.presenceBand.freq;
          pres.Q.value = rule.presenceBand.q;
          pres.gain.value = rule.presenceBand.gainDb;
          tail.connect(pres);
          tail = pres;
          auxNodes.push(pres);
        }
        if (rule.lpfHz && lane.lpfHz == null && lane.lpfEndHz == null) {
          const ruleLpf = ctx.createBiquadFilter();
          ruleLpf.type = 'lowpass';
          ruleLpf.frequency.value = rule.lpfHz;
          ruleLpf.Q.value = 0.65;
          tail.connect(ruleLpf);
          tail = ruleLpf;
          auxNodes.push(ruleLpf);
        }
      }

      // 3. Per-lane Low-Pass Filter + Automated LPF Sweep (lpfHz -> lpfEndHz)
      const hasStaticLpf = lane.lpfHz != null && lane.lpfHz >= 300 && lane.lpfHz <= 18500;
      const hasSweepLpf = lane.lpfEndHz != null && lane.lpfEndHz >= 300 && lane.lpfEndHz <= 19500;
      if (hasStaticLpf || hasSweepLpf) {
        const lpf = ctx.createBiquadFilter();
        lpf.type = 'lowpass';
        lpf.Q.value = 0.72;
        const fStart = Math.max(300, Math.min(19500, lane.lpfHz ?? 18000));
        const fEnd = Math.max(300, Math.min(19500, lane.lpfEndHz ?? fStart));
        if (Math.abs(fEnd - fStart) > 80 && segDur > 0.2) {
          // Interpolate starting frequency if seeking mid-clip
          const prog = rel < 0 ? Math.min(0.99, (-rel) / Math.max(0.1, playLen)) : 0;
          const curStart = fStart * Math.pow(fEnd / fStart, prog);
          lpf.frequency.setValueAtTime(curStart, segCtxStart);
          lpf.frequency.exponentialRampToValueAtTime(fEnd, segCtxStart + segDur);
        } else {
          lpf.frequency.value = fStart;
        }
        tail.connect(lpf);
        tail = lpf;
        auxNodes.push(lpf);
      }

      // 4. Stereo Panner
      const panVal = Math.max(-1, Math.min(1, lane.pan ?? 0));
      if (Math.abs(panVal) > 0.01 && typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        panner.pan.value = panVal;
        tail.connect(panner);
        tail = panner;
        auxNodes.push(panner);
      }

      // 5. Auto-RMS Loudness Leveling + Unified Equal-Power S-Curve + Smart Ducking Gain Envelope
      const autoLevel = lane.preserveBalance ? 1.0 : computeAutoLevelGain(buf, lane.mixRole, mixPreset);
      const effectiveVol = Math.max(0.0001, Math.min(1.45, lane.volume * autoLevel));
      const fi = lane.fadeIn && lane.fadeIn > 0 ? Math.min(lane.fadeIn, playLen * 0.5) : 0;
      const fo = lane.fadeOut && lane.fadeOut > 0 ? Math.min(lane.fadeOut, playLen * 0.5) : 0;
      const shouldDuck = enableDuck && !!lane.duckByImpacts && !lane.isImpact && lane.mixRole !== 'impact' && lane.mixRole !== 'transition';

      const gain = ctx.createGain();
      const curve = buildUnifiedGainCurve(
        effectiveVol,
        segAbsStart,
        segDur,
        lane.offset,
        playLen,
        fi,
        fo,
        shouldDuck ? duckEvents : []
      );
      gain.gain.setValueAtTime(curve[0], segCtxStart);
      gain.gain.setValueCurveAtTime(curve, segCtxStart, segDur);

      tail.connect(gain);
      gain.connect(masterBus);
      auxNodes.push(gain);

      // 6. Reverb Send (uses explicit send OR Rulebook 3D Depth plane send so SFX sit INSIDE the music hall!)
      const rawRevSend = lane.reverbSend ?? (mixPreset !== 'raw' ? rule?.reverbSend : 0) ?? 0;
      const revSendAmt = Math.max(0, Math.min(1, rawRevSend));
      if (reverbInput && revSendAmt > 0.01) {
        const sendGain = ctx.createGain();
        sendGain.gain.value = revSendAmt;
        gain.connect(sendGain);
        sendGain.connect(reverbInput);
        auxNodes.push(sendGain);
      }

      src.start(segCtxStart, effectiveBufStart, segDur * rate);
      sources.push(src);
    }

    return { sources, auxNodes, maxEnd };
  }

  // Multi-track Stack playback
  async playStack(lanes: MixLaneSpec[], from = 0, minDuration = 0, mixOpts?: MixOptions): Promise<void> {
    this.stopPreview(false);
    this.stopStack(false);
    if (lanes.length === 0 && minDuration <= 0) return;

    const token = ++this.stackToken;
    const ctx = this.getContext();
    const effectiveOpts: MixOptions = {
      reverbPreset: mixOpts?.reverbPreset ?? this.reverbPreset,
      autoDuck: mixOpts?.autoDuck ?? this.autoDuck,
      mixPreset: mixOpts?.mixPreset ?? this.mixPreset,
    };

    const rawBuffers = await Promise.all(
      lanes.map(async (l) => {
        try {
          return { lane: l, buf: await this.decodeFile(l.filePath) };
        } catch {
          return null;
        }
      })
    );

    // Abort cleanly if stopStack / stopAll / another playStack happened while decoding
    if (token !== this.stackToken) return;

    const entries = rawBuffers.filter((x): x is { lane: MixLaneSpec; buf: AudioBuffer } => x !== null);
    const startAt = ctx.currentTime + 0.05;
    const { sources, auxNodes, maxEnd } = this.scheduleDspMixGraph(ctx, entries, from, startAt, minDuration, effectiveOpts);

    for (const src of sources) {
      src.onended = () => {
        this.activeStackNodes.delete(src);
      };
      this.activeStackNodes.add(src);
      this.stackSources.push(src);
    }
    this.activeStackAuxNodes.push(...auxNodes);

    if (token !== this.stackToken) {
      this.stopStack(false);
      return;
    }

    this.lastLanes = lanes;
    this.lastMinDur = minDuration;
    this.lastMixOpts = effectiveOpts;
    this.stackStartedAt = startAt;
    this.stackFrom = from;
    this.stackDuration = maxEnd;
    this.isStackPlaying = true;
    this.onStateChange?.();
  }

  getStackTime(): number {
    if (!this.isStackPlaying || !this.ctx) return this.stackFrom;
    const t = this.stackFrom + Math.max(0, this.ctx.currentTime - this.stackStartedAt);
    if (t >= this.stackDuration + 0.05) {
      if (this.loopStack) {
        void this.playStack(this.lastLanes, 0, this.lastMinDur, this.lastMixOpts);
        return 0;
      } else {
        this.stopStack();
        return 0;
      }
    }
    return t;
  }

  stopStack(notify = true): void {
    this.stackToken += 1;
    for (const s of this.stackSources) {
      this.activeStackNodes.add(s);
    }
    for (const s of this.activeStackNodes) {
      this.disposeSourceNode(s);
    }
    for (const n of this.activeStackAuxNodes) {
      try {
        n.disconnect();
      } catch {}
    }
    this.activeStackAuxNodes = [];
    this.activeStackNodes.clear();
    this.stackSources = [];
    this.isStackPlaying = false;
    if (notify) this.onStateChange?.();
  }

  stopAll(): void {
    this.stopPreview(false);
    this.stopStack(false);
    if (this.refAudio && this.isRefPlaying) {
      this.refAudio.pause();
      this.isRefPlaying = false;
    }
    this.onStateChange?.();
  }

  /**
   * Universal Audio Ear decoder (v1.5): decodes ANY audio format (WAV/MP3/M4A/FLAC/OGG)
   * without retaining PCM in bufferCache, extracting exact peakTime, harshness, brightness,
   * and (for full music tracks) real Key, BPM, beatPhase, introEnergy, quietTime, and climaxTime.
   */
  async analyzeFileProfile(filePath: string, isFullTrack: boolean): Promise<AudioProfile | null> {
    try {
      const bytes = await window.fcxpAPI.readFileBuffer(filePath);
      if (!bytes || bytes.byteLength < 128) return null;
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const ctx = this.getContext();
      const buf = await ctx.decodeAudioData(ab.slice(0));
      const ch0 = buf.getChannelData(0);
      const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
      const targetSr = 11025;
      const ratio = Math.max(1, Math.floor(buf.sampleRate / targetSr));
      const effSr = buf.sampleRate / ratio;
      const maxSec = isFullTrack ? 180 : 32;
      const maxSamples = Math.min(ch0.length, Math.floor(buf.sampleRate * maxSec));
      const outLen = Math.floor(maxSamples / ratio);
      if (outLen < 64) return null;
      const mono = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const idx = i * ratio;
        mono[i] = ch1 ? 0.5 * (ch0[idx] + ch1[idx]) : ch0[idx];
      }
      return analyzeAudioProfile(mono, effSr, { isFullTrack });
    } catch {
      return null;
    }
  }

  async analyzeTrackForSmartCut(filePath: string): Promise<TrackEnergyAnalysis> {
    const cached = this.smartTrackCache.get(filePath);
    if (cached) return cached;
    const buf = await this.decodeFile(filePath);
    const ch0 = buf.getChannelData(0);
    const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
    const targetSr = 11025;
    const ratio = Math.max(1, Math.floor(buf.sampleRate / targetSr));
    const effSr = buf.sampleRate / ratio;
    const outLen = Math.floor(ch0.length / ratio);
    const mono = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const idx = i * ratio;
      mono[i] = ch1 ? 0.5 * (ch0[idx] + ch1[idx]) : ch0[idx];
    }
    const keyRes = analyzeMonoSamples(mono, effSr);
    const analysis = computeTrackEnergyLandmarks(mono, effSr, keyRes.key, keyRes.bpm ?? 120);
    this.smartTrackCache.set(filePath, analysis);
    return analysis;
  }

  /** Renders a single reversed/processed lane into a standalone 24-bit WAV for FCPXML sidecar export */
  async renderSingleLaneWavBytes(lane: MixLaneSpec, sampleRate = 48000): Promise<Uint8Array> {
    const solo: MixLaneSpec = {
      ...lane,
      offset: 0,
      volume: 1.0,
      duckByImpacts: false,
    };
    return this.renderMixToWavBytes([solo], sampleRate, {
      reverbPreset: lane.reverbSend && lane.reverbSend > 0.25 ? this.reverbPreset : 'none',
      autoDuck: false,
      mixPreset: 'raw',
    });
  }

  // Offline 24-bit / 48 kHz WAV Mix Renderer with full DSP Chain (EQ + Pan + Ducking + Reverb + Peak Limiter)
  async renderMixToWavBytes(lanes: MixLaneSpec[], sampleRate = 48000, mixOpts?: MixOptions): Promise<Uint8Array> {
    const decoded = await Promise.all(
      lanes.map(async (l) => ({ lane: l, buf: await this.decodeFile(l.filePath) }))
    );
    const preset: ReverbPreset = mixOpts?.reverbPreset ?? this.reverbPreset ?? 'hall';
    const reverbTail = preset === 'none' ? 0.25 : preset === 'room' ? 1.0 : preset === 'cavern' ? 2.6 : 1.8;

    let totalSec = 0.5;
    for (const { lane, buf } of decoded) {
      const rate = lane.playbackRate && lane.playbackRate >= 0.5 && lane.playbackRate <= 2.0 ? lane.playbackRate : 1.0;
      const trimStart = lane.trimStart && lane.trimStart > 0 ? Math.min(lane.trimStart, Math.max(0, buf.duration - 0.05)) : 0;
      const availDur = Math.max(0.05, (buf.duration - trimStart) / rate);
      const len = lane.length && lane.length > 0 ? Math.min(lane.length, availDur) : availDur;
      totalSec = Math.max(totalSec, lane.offset + len + reverbTail);
    }
    const totalFrames = Math.max(1, Math.ceil(totalSec * sampleRate));
    const offline = new OfflineAudioContext(2, totalFrames, sampleRate);

    this.scheduleDspMixGraph(offline, decoded, 0, 0, 0, {
      reverbPreset: preset,
      autoDuck: mixOpts?.autoDuck ?? this.autoDuck,
      mixPreset: mixOpts?.mixPreset ?? this.mixPreset,
    });

    const rendered = await offline.startRendering();
    return encodeWav24Bit(rendered);
  }
}

function encodeWav24Bit(buffer: AudioBuffer): Uint8Array {
  const numChannels = 2;
  const sampleRate = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = 3; // 24-bit PCM
  const dataSize = numFrames * numChannels * bytesPerSample;
  const out = new Uint8Array(44 + dataSize);
  const view = new DataView(out.buffer);

  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 24, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const L = buffer.getChannelData(0);
  const R = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : L;

  let ptr = 44;
  for (let i = 0; i < numFrames; i++) {
    for (const sample of [L[i], R[i]]) {
      const clamped = Math.max(-1, Math.min(1, sample));
      let intVal = Math.round(clamped * 8388607);
      if (intVal < 0) intVal += 16777216;
      out[ptr] = intVal & 0xff;
      out[ptr + 1] = (intVal >> 8) & 0xff;
      out[ptr + 2] = (intVal >> 16) & 0xff;
      ptr += 3;
    }
  }
  return out;
}

export const audioEngine = new BrowserAudioEngine();

// MARK: - Video Recognition Engine (HTML5 Video + Offscreen Canvas Cut/Motion/Flash/Filmstrip + Audio Envelope)

export async function analyzeVideoFile(
  filePath: string,
  onProgress?: (msg: string, prog: number) => void
): Promise<VideoAnalysis> {
  onProgress?.('Đang đọc thông số video…', 0.05);
  const fileName = filePath.split(/[/\\]/).pop() || 'video.mp4';
  const video = document.createElement('video');
  video.src = filePathToMediaUrl(filePath);
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error('Không thể giải mã định dạng video này.'));
  });

  const duration = Math.max(0.2, video.duration);
  const width = video.videoWidth || 1920;
  const height = video.videoHeight || 1080;
  const fps = 30;

  const seekTo = (t: number) =>
    new Promise<void>((resolve) => {
      const clamped = Math.max(0, Math.min(duration - 0.02, t));
      if (Math.abs(video.currentTime - clamped) < 0.005 && video.readyState >= 2) {
        resolve();
        return;
      }
      const done = () => {
        video.removeEventListener('seeked', done);
        resolve();
      };
      video.addEventListener('seeked', done);
      video.currentTime = clamped;
    });

  // 1. Dense frame sampling for Hard Cuts, Motion Peaks & Flashes
  onProgress?.('Đang quét khung hình, phát hiện điểm cắt & chuyển động…', 0.15);
  const cw = 160;
  const ch = 90;
  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;

  const sampleCount = Math.min(180, Math.max(24, Math.round(duration * 5)));
  const step = duration / sampleCount;

  interface Metric {
    time: number;
    histDiff: number;
    motion: number;
    luma: number;
    lumaDelta: number;
    edgeContrast: number;
  }

  const metrics: Metric[] = [];
  let prevHist: Float32Array | null = null;
  let prevGrid: Float32Array | null = null;
  let prevLuma: number | null = null;

  for (let s = 0; s < sampleCount; s++) {
    const t = Math.min(duration - 0.03, s * step);
    await seekTo(t);
    ctx.drawImage(video, 0, 0, cw, ch);
    const img = ctx.getImageData(0, 0, cw, ch).data;

    const hist = new Float32Array(48);
    const gxN = 16;
    const gyN = 9;
    const grid = new Float32Array(gxN * gyN);
    const gridCnt = new Uint16Array(gxN * gyN);
    let lumaSum = 0;
    let centerEdges = 0;
    let pxCount = 0;

    for (let y = 0; y < ch; y += 2) {
      const gy = Math.min(gyN - 1, Math.floor((y * gyN) / ch));
      for (let x = 0; x < cw; x += 2) {
        const idx = (y * cw + x) * 4;
        const r = img[idx];
        const g = img[idx + 1];
        const b = img[idx + 2];
        hist[r >> 4] += 1;
        hist[16 + (g >> 4)] += 1;
        hist[32 + (b >> 4)] += 1;

        const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        const cell = gy * gxN + Math.min(gxN - 1, Math.floor((x * gxN) / cw));
        grid[cell] += l;
        gridCnt[cell] += 1;
        lumaSum += l;
        pxCount++;

        if (x > cw * 0.2 && x < cw * 0.8 && y > ch * 0.2 && y < ch * 0.8 && x + 2 < cw) {
          const r2 = img[idx + 8];
          const l2 = (0.299 * r2 + 0.587 * img[idx + 9] + 0.114 * img[idx + 10]) / 255;
          if (Math.abs(l - l2) > 0.35) centerEdges++;
        }
      }
    }

    for (let i = 0; i < 48; i++) hist[i] /= Math.max(1, pxCount);
    for (let i = 0; i < grid.length; i++) if (gridCnt[i] > 0) grid[i] /= gridCnt[i];
    const luma = lumaSum / Math.max(1, pxCount);

    let histDiff = 0;
    let motion = 0;
    let lumaDelta = 0;
    if (prevHist && prevGrid && prevLuma !== null) {
      for (let i = 0; i < 48; i++) histDiff += Math.abs(hist[i] - prevHist[i]);
      histDiff *= 0.5;
      for (let i = 0; i < grid.length; i++) motion += Math.abs(grid[i] - prevGrid[i]);
      motion /= grid.length;
      lumaDelta = luma - prevLuma;
    }

    prevHist = hist;
    prevGrid = grid;
    prevLuma = luma;
    metrics.push({ time: t, histDiff, motion, luma, lumaDelta, edgeContrast: centerEdges / Math.max(1, pxCount) });

    if (s % 25 === 0) {
      onProgress?.('Đang quét khung hình & phát hiện điểm cắt…', 0.15 + 0.35 * (s / sampleCount));
    }
  }

  // Detect visual events
  const events: VideoEvent[] = [];
  const uid = () => Math.random().toString(36).slice(2, 10);

  if (metrics.length >= 4) {
    const diffs = metrics.slice(1).map((m) => m.histDiff).sort((a, b) => a - b);
    const med = diffs[Math.floor(diffs.length / 2)];
    const devs = diffs.map((d) => Math.abs(d - med)).sort((a, b) => a - b);
    const mad = Math.max(0.025, devs[Math.floor(devs.length / 2)]);
    const cutThresh = Math.max(0.22, Math.min(0.5, med + 3.2 * mad));

    let lastCut = -5;
    const cutIdx = new Set<number>();
    for (let i = 1; i < metrics.length - 1; i++) {
      const m = metrics[i];
      if (m.time < 0.22 || m.time > duration - 0.15) continue;
      const peak = m.histDiff >= metrics[i - 1].histDiff && m.histDiff >= metrics[i + 1].histDiff;
      const jump = m.histDiff >= cutThresh || (m.motion > 0.25 && Math.abs(m.lumaDelta) > 0.24);
      if (peak && jump && m.time - lastCut >= 0.36) {
        const strength = Math.min(1, Math.max(0.3, (m.histDiff - med) / Math.max(0.2, 0.75 - med)));
        events.push({
          id: uid(),
          time: Math.round(m.time * 100) / 100,
          kind: 'cut',
          strength,
          detail: strength > 0.72 ? 'Cắt cảnh mạnh (đổi khung hình lớn)' : 'Chuyển cảnh (hard cut)',
        });
        lastCut = m.time;
        cutIdx.add(i);
      }
    }

    let lastFlash = -5;
    for (let i = 1; i < metrics.length; i++) {
      const m = metrics[i];
      if (Math.abs(m.lumaDelta) >= 0.24 && m.time - lastFlash >= 0.75 && !cutIdx.has(i)) {
        events.push({
          id: uid(),
          time: Math.round(m.time * 100) / 100,
          kind: 'flash',
          strength: Math.min(1, Math.abs(m.lumaDelta) * 2.2),
          detail: m.lumaDelta > 0 ? 'Chớp sáng mạnh trên khung hình' : 'Sập tối đột ngột (impact drop)',
        });
        lastFlash = m.time;
      }
    }

    const cleanMot = metrics.map((m, i) => (cutIdx.has(i) ? (i > 0 ? metrics[i - 1].motion : 0) : m.motion));
    const meanMot = cleanMot.reduce((a, b) => a + b, 0) / Math.max(1, cleanMot.length);
    const motThresh = Math.max(0.065, meanMot * 1.65);
    let lastMot = -5;
    for (let i = 1; i < cleanMot.length - 1; i++) {
      const v = cleanMot[i];
      const t = metrics[i].time;
      if (v >= motThresh && v >= cleanMot[i - 1] && v >= cleanMot[i + 1] && t - lastMot >= 1.25) {
        if (!events.some((e) => e.kind === 'cut' && Math.abs(e.time - t) < 0.28)) {
          events.push({
            id: uid(),
            time: Math.round(t * 100) / 100,
            kind: 'motionPeak',
            strength: Math.min(1, v * 5),
            detail: 'Chuyển động nhanh / lia máy mạnh',
          });
          lastMot = t;
        }
      }
    }
  }

  // 2. Filmstrip & Shot Thumbnails
  onProgress?.('Đang tạo dải phim (filmstrip) & phân tích cảnh quay…', 0.6);
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = 320;
  thumbCanvas.height = 180;
  const tCtx = thumbCanvas.getContext('2d')!;

  const stripCount = Math.min(16, Math.max(8, Math.round(duration / 2)));
  const filmstrip: VideoThumbnail[] = [];
  for (let i = 0; i < stripCount; i++) {
    const t = Math.min(duration - 0.04, ((i + 0.5) * duration) / stripCount);
    await seekTo(t);
    tCtx.drawImage(video, 0, 0, 320, 180);
    filmstrip.push({ id: uid(), time: t, dataUrl: thumbCanvas.toDataURL('image/jpeg', 0.6) });
  }

  const cutTimes = events.filter((e) => e.kind === 'cut').map((e) => e.time).sort((a, b) => a - b);
  const bounds = [0];
  for (const c of cutTimes) {
    if (c - bounds[bounds.length - 1] >= 0.45 && duration - c >= 0.35) bounds.push(c);
  }
  bounds.push(duration);

  const shots: VideoShot[] = [];
  const tagFreq = new Map<string, number>();

  for (let i = 0; i < Math.min(20, bounds.length - 1); i++) {
    const sStart = bounds[i];
    const sEnd = bounds[i + 1];
    const mid = (sStart + sEnd) * 0.5;
    const slice = metrics.filter((m) => m.time >= sStart && m.time <= sEnd);
    const avgMot = slice.length > 0 ? Math.min(1, (slice.reduce((a, b) => a + b.motion, 0) / slice.length) * 5.5) : 0.2;
    const avgLum = slice.length > 0 ? slice.reduce((a, b) => a + b.luma, 0) / slice.length : 0.45;
    const avgEdge = slice.length > 0 ? slice.reduce((a, b) => a + b.edgeContrast, 0) / slice.length : 0;

    const viTags: string[] = [];
    if (avgLum < 0.22) viTags.push('tối / ban đêm');
    else if (avgLum > 0.68) viTags.push('sáng rực');
    else viTags.push('ánh sáng vừa');

    if (avgMot > 0.55) viTags.push('hành động nhanh');
    else if (avgMot < 0.14) viTags.push('khung hình tĩnh');

    // High sharp contrast on low-motion dark/solid background at intro/outro -> Title/Logo card!
    if (avgEdge > 0.045 && avgMot < 0.16 && (sStart < duration * 0.2 || sEnd > duration * 0.78)) {
      viTags.push('tiêu đề / logo');
      if (!events.some((e) => e.kind === 'titleCard' && Math.abs(e.time - sStart) < 1.2)) {
        events.push({
          id: uid(),
          time: Math.round(sStart * 100) / 100,
          kind: 'titleCard',
          strength: 0.9,
          detail: 'Khung hình tiêu đề / Logo nổi bật',
        });
      }
    }

    viTags.forEach((tg) => tagFreq.set(tg, (tagFreq.get(tg) || 0) + 1));

    await seekTo(mid);
    tCtx.drawImage(video, 0, 0, 320, 180);
    const dataUrl = thumbCanvas.toDataURL('image/jpeg', 0.62);
    const jpegBase64 = dataUrl.split(',')[1] || '';

    shots.push({
      id: uid(),
      index: i + 1,
      start: sStart,
      end: sEnd,
      viTags,
      motion: avgMot,
      brightness: avgLum,
      summary: `Cảnh ${i + 1} (${formatTimePrecise(sStart)}–${formatTimePrecise(sEnd)}): ${viTags.join(', ')}`,
      keyframeTime: mid,
      jpegBase64,
    });
  }

  // 3. Original Video Audio Envelope & Key Detection
  onProgress?.('Đang phân tích sóng âm gốc của video…', 0.85);
  let hasAudio = false;
  let audioPeaks: number[] = [];
  let meanAudioRMS = 0;
  let detectedMusicKey = undefined;
  let detectedMusicBPM = undefined;

  try {
    const audioBuf = await audioEngine.decodeFile(filePath);
    if (audioBuf && audioBuf.length > 100) {
      const ch0 = audioBuf.getChannelData(0);
      const bucketN = 200;
      const bStep = Math.max(1, Math.floor(ch0.length / bucketN));
      const pks = new Array<number>(bucketN).fill(0);
      let maxP = 0;
      let sumSq = 0;
      let cnt = 0;
      for (let b = 0; b < bucketN; b++) {
        const st = b * bStep;
        const en = Math.min(ch0.length, st + bStep);
        let pk = 0;
        for (let k = st; k < en; k += 8) {
          const v = Math.abs(ch0[k]);
          if (v > pk) pk = v;
          sumSq += ch0[k] * ch0[k];
          cnt++;
        }
        pks[b] = pk;
        if (pk > maxP) maxP = pk;
      }
      meanAudioRMS = cnt > 0 ? Math.sqrt(sumSq / cnt) : 0;
      if (maxP > 0.002) {
        hasAudio = true;
        audioPeaks = pks.map((v) => v / maxP);
        if (meanAudioRMS > 0.01 && audioBuf.duration >= 3.5) {
          const factor = Math.max(1, Math.round(audioBuf.sampleRate / 11025));
          const maxS = Math.min(ch0.length, Math.floor(45 * audioBuf.sampleRate));
          const mono = new Float32Array(Math.floor(maxS / factor));
          for (let i = 0, j = 0; j < mono.length; i += factor, j++) mono[j] = ch0[i];
          const ana = analyzeMonoSamples(mono, audioBuf.sampleRate / factor);
          if (ana.confidence >= 0.24) detectedMusicKey = ana.key;
          if (ana.bpm) detectedMusicBPM = ana.bpm;
        }
      }
    }
  } catch {
    hasAudio = false;
  }

  events.sort((a, b) => a.time - b.time);
  const dominantViTags = Array.from(tagFreq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map((x) => x[0]);

  const cutN = events.filter((e) => e.kind === 'cut').length;
  const motN = events.filter((e) => e.kind === 'motionPeak').length;
  const overviewParts = [`${shots.length} cảnh quay`, `${cutN} điểm cắt`];
  if (motN > 0) overviewParts.push(`${motN} chuyển động mạnh`);
  if (dominantViTags.length > 0) overviewParts.push(dominantViTags.slice(0, 2).join(', '));

  video.src = '';
  onProgress?.('Hoàn tất nhận dạng video!', 1.0);

  return {
    filePath,
    fileName,
    duration,
    width,
    height,
    fps,
    hasAudio,
    audioPeaks,
    meanAudioRMS,
    detectedMusicKey,
    detectedMusicBPM,
    events,
    shots,
    filmstrip,
    dominantViTags,
    overviewSummary: overviewParts.join(' · '),
  };
}
