export type KeyMode = 'major' | 'minor';

export const PITCH_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
export const PITCH_LONG_NAMES = ['C', 'C#/Db', 'D', 'D#/Eb', 'E', 'F', 'F#/Gb', 'G', 'G#/Ab', 'A', 'A#/Bb', 'B'];
export const PITCH_IS_BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];

export function pitchName(pc: number): string {
  return PITCH_NAMES[((pc % 12) + 12) % 12];
}

export function pitchLongName(pc: number): string {
  return PITCH_LONG_NAMES[((pc % 12) + 12) % 12];
}

export function parsePitchClass(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  const base: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const first = s[0].toUpperCase();
  if (!(first in base)) return null;
  let v = base[first];
  const rest = s.slice(1);
  if (rest.startsWith('#') || rest.startsWith('♯')) v += 1;
  else if (rest.startsWith('b') || rest.startsWith('♭')) v -= 1;
  return ((v % 12) + 12) % 12;
}

export interface MusicalKey {
  root: number;
  mode: KeyMode;
}

export function keyName(k: MusicalKey): string {
  return `${pitchName(k.root)} ${k.mode === 'major' ? 'Major' : 'Minor'}`;
}

export function keyShortName(k: MusicalKey): string {
  return pitchName(k.root) + (k.mode === 'minor' ? 'm' : '');
}

export function relativeKey(k: MusicalKey): MusicalKey {
  return k.mode === 'major'
    ? { root: (k.root + 9) % 12, mode: 'minor' }
    : { root: (k.root + 3) % 12, mode: 'major' };
}

export function dominantKey(k: MusicalKey): MusicalKey {
  return { root: (k.root + 7) % 12, mode: k.mode };
}

export function subdominantKey(k: MusicalKey): MusicalKey {
  return { root: (k.root + 5) % 12, mode: k.mode };
}

export function transposeKey(k: MusicalKey, semis: number): MusicalKey {
  return { root: (((k.root + semis) % 12) + 12) % 12, mode: k.mode };
}

export function camelotCode(k: MusicalKey): string {
  const majorRoot = k.mode === 'major' ? k.root : (k.root + 3) % 12;
  const n = (((majorRoot * 7) % 12) + 7) % 12 + 1;
  return `${n}${k.mode === 'major' ? 'B' : 'A'}`;
}

export type Tonality = 'major' | 'minor' | 'both' | 'unspecified' | 'anyKey' | 'atonal';

export function tonalityLabel(t: Tonality): string {
  switch (t) {
    case 'major': return 'Major';
    case 'minor': return 'Minor';
    case 'both': return 'Major/Minor';
    case 'unspecified': return '12 tông';
    case 'anyKey': return 'Mọi tông';
    case 'atonal': return 'Không tông';
  }
}

export function tonalityColor(t: Tonality): string {
  switch (t) {
    case 'major': return '#FAC254';
    case 'minor': return '#859EFF';
    case 'both': return '#C794FA';
    case 'unspecified': return '#8CD9BF';
    default: return '#8E8E93';
  }
}

export interface AudioProfile {
  /** Exact second of max RMS energy inside the file (for razor-sharp Riser/Whoosh alignment) */
  peakTime: number;
  /** Spectral brightness 0..1 (0 = warm/dark, 1 = crisp/bright) */
  brightness: number;
  /** Low-frequency energy share 0..1 (sub/bass weight < 220 Hz) */
  bassWeight: number;
  /** Rhythmic/transient density 0..1 (0 = smooth drone, 1 = busy groove) */
  density: number;
  /** Normalized loudness/intensity 0..1 */
  energy: number;
  /** Dynamic shape */
  envelope: 'swell' | 'percussive' | 'sustained' | 'evolving';
  /** High-frequency roughness / metallic / sci-fi / glitch harshness 0..1 */
  harshness?: number;
  /** Real detected musical key from PCM (cached by Universal Audio Ear) */
  detectedKey?: MusicalKey;
  /** Real detected BPM from PCM onset grid */
  detectedBpm?: number;
  /** First strong beat / downbeat offset in seconds (for beat-aligned cutting) */
  beatPhase?: number;
  /** Relative energy of the opening 20% (0..1) — distinguishes calm intro vs loud intro */
  introEnergy?: number;
  /** First audible timestamp skipping leading silence (seconds) */
  introStart?: number;
  /** Calmest usable mid/intro pocket timestamp (seconds) */
  quietTime?: number;
  /** Peak energy / climax entry timestamp (seconds) */
  climaxTime?: number;
}

export interface SoundItem {
  id: string;
  name: string;
  rawName: string;
  pack: string;
  categoryID: string;
  category: string;
  subcategory?: string;
  order: number;
  categoryOrder: number;
  tonality: Tonality;
  bpm?: number;
  isOneShot: boolean;
  variants: Record<number, string>; // root (0..11) -> filePath
  singlePath?: string;
  duration: number;
  sampleRate: number;
  profile?: AudioProfile;
  /** True when the SFX/sound contains human voice, speech, vocals, crowd, laugh, breath, etc. */
  hasHumanVoice?: boolean;
  /** Vietnamese human-voice subtype label (e.g., 'Giọng nói / Thoại', 'Đám đông / Khán giả') */
  voiceKind?: string;
}

export interface ResolvedSound {
  path: string;
  root: number | null;
  isRelative: boolean;
  isOverride: boolean;
}

export function availableRoots(item: SoundItem): number[] {
  return Object.keys(item.variants).map(Number).sort((a, b) => a - b);
}

export function anyPath(item: SoundItem): string {
  if (item.singlePath) return item.singlePath;
  const roots = availableRoots(item);
  return roots.length > 0 ? item.variants[roots[0]] : '';
}

export function resolveSound(
  item: SoundItem,
  project: MusicalKey,
  relativeMatch: boolean,
  overrideRoot?: number | null
): ResolvedSound {
  const roots = availableRoots(item);
  if (roots.length === 0) {
    return { path: anyPath(item), root: null, isRelative: false, isOverride: false };
  }
  if (overrideRoot != null && item.variants[overrideRoot]) {
    return { path: item.variants[overrideRoot], root: overrideRoot, isRelative: false, isOverride: true };
  }
  let root = project.root;
  let rel = false;
  if (relativeMatch) {
    if (item.tonality === 'major' && project.mode === 'minor') {
      root = relativeKey(project).root;
      rel = true;
    } else if (item.tonality === 'minor' && project.mode === 'major') {
      root = relativeKey(project).root;
      rel = true;
    }
  }
  if (item.variants[root]) {
    return { path: item.variants[root], root, isRelative: rel, isOverride: false };
  }
  const fallback = roots[0];
  return { path: item.variants[fallback] || anyPath(item), root: fallback, isRelative: false, isOverride: false };
}

export function categoryColor(name: string): string {
  const n = name.toLowerCase();
  if (n.includes('whoosh')) return '#8CCCF2';
  if (n.includes('boom')) return '#FF9459';
  if (n.includes('ambien') || n.includes('foley')) return '#85D994';
  if (n.includes('story loop')) return '#61E0C7';
  if (n.includes('progression')) return '#F59E6B';
  if (n.includes('chptrs')) return '#F2ADE0';
  if (n.includes('pad') || n.includes('drone') || n.includes('texture')) return '#73B3FF';
  if (n.includes('riff') || (n.includes('melod') && !n.includes('hit') && !n.includes('riser') && !n.includes('transition')) || n === 'music') return '#FAB866';
  if (n.includes('rhythm')) return '#8CE699';
  if (n.includes('drum')) return '#FF7A73';
  if (n.includes('hit')) return '#FF619E';
  if (n.includes('riser') || n.includes('swell')) return '#BF8CFF';
  if (n.includes('transition')) return '#59D9D9';
  if (n.includes('click') || n.includes('clock')) return '#D9CC8C';
  return '#EDBD6B';
}

export function packDisplayName(p: string): string {
  const l = p.toLowerCase();
  if (l.endsWith('pt 1')) return 'Vol 1 · Phần 1 (Nhạc nền)';
  if (l.endsWith('pt 2')) return 'Vol 1 · Phần 2 (SFX dựng phim)';
  if (l.includes('vol 3') || l.includes('vol. 3')) return 'Vol 3 · Story Loops & Tonal';
  if (l.includes('chptrs') || l.includes('ambient')) return 'Film Score Collection · Ambient';
  return p;
}

export type ReverbPreset = 'none' | 'room' | 'hall' | 'cavern';
export type ComposeStyle = 'auto' | 'cinematic' | 'modern' | 'emotional' | 'tension' | 'minimal';
export type MixPreset = 'cinema' | 'clean' | 'punchy' | 'raw';

export interface StackLane {
  id: string;
  itemID: string;
  offset: number;
  volume: number;
  muted: boolean;
  locked?: boolean;
  keyOverride?: number | null;
  /** Audio file start offset in seconds (for sample-accurate Stem / Construction Kit synchronization) */
  trimStart?: number | null;
  length?: number | null;
  /** Skip auto-RMS gain inflation when mixing pre-balanced stems from the same song/kit */
  preserveBalance?: boolean;
  fadeIn?: number | null;
  fadeOut?: number | null;
  /** Stereo pan: -1 (left) .. 0 (center) .. +1 (right) */
  pan?: number;
  /** High-pass filter cutoff in Hz (0/undefined = off) */
  hpfHz?: number;
  /** Low-pass filter cutoff in Hz (0/undefined = off) */
  lpfHz?: number;
  /** Optional dynamic LPF sweep target Hz (smoothly ramps from lpfHz -> lpfEndHz over clip duration!) */
  lpfEndHz?: number;
  /** Send amount to master reverb bus (0..1) */
  reverbSend?: number;
  /** Playback rate ratio for BPM sync (default 1.0, atonal drums only) */
  playbackRate?: number;
  /** Automatically duck this lane briefly when Impact/Hit/Boom/Whoosh lanes land */
  duckByImpacts?: boolean;
  /** Play this trimmed clip in reverse (used for Reverse+Forward SFX mirrors & Music Ghost Swells) */
  reversed?: boolean;
  note?: string;
}

export function effectiveLaneLength(lane: StackLane, fileDuration: number): number {
  const rate = lane.playbackRate && lane.playbackRate > 0.25 ? lane.playbackRate : 1;
  const scaledDur = fileDuration / rate;
  if (lane.length != null && lane.length > 0) {
    return Math.min(lane.length, scaledDur);
  }
  return scaledDur;
}

export interface ReferenceAnalysis {
  key: MusicalKey;
  confidence: number;
  candidates: Array<{ key: MusicalKey; score: number }>;
  bpm?: number;
  duration?: number;
  energyCurve?: number[];
  sections?: ArrangementSection[];
  dropTimes?: number[];
}

export interface ArrangementSection {
  id: string;
  name: string;
  start: number;
  end: number;
  energy: number;
  description: string;
}

export interface TokenUsage {
  prompt: number;
  output: number;
  total: number;
}

export interface Arrangement {
  id: string;
  title: string;
  summary: string;
  key: MusicalKey;
  bpm: number;
  duration: number;
  sections: ArrangementSection[];
  lanes: StackLane[];
  engine: string;
  prompt: string;
  reverbPreset?: ReverbPreset;
  chordProgression?: string;
  notice?: string;
  tokenUsage?: TokenUsage;
}

export type ComposeSourceMode = 'allBlend' | 'addedOnly' | 'customPacks';
export type AIEngine = 'auto' | 'chatgpt' | 'deepseek' | 'gemini' | 'offline';
export type VideoSFXMode = 'sfxOnly' | 'sfxAndAmbience' | 'fullScoreAndSFX';
export type VideoSFXDensity = 'subtle' | 'balanced' | 'cinematic';

export type VideoEventKind = 'cut' | 'motionPeak' | 'flash' | 'titleCard' | 'fade' | 'audioPeak';

export interface VideoEvent {
  id: string;
  time: number;
  kind: VideoEventKind;
  strength: number;
  detail: string;
}

export interface VideoShot {
  id: string;
  index: number;
  start: number;
  end: number;
  viTags: string[];
  motion: number;
  brightness: number;
  summary: string;
  keyframeTime: number;
  jpegBase64?: string;
}

export interface VideoThumbnail {
  id: string;
  time: number;
  dataUrl: string;
}

export interface VideoAnalysis {
  filePath: string;
  fileName: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  audioPeaks: number[];
  meanAudioRMS: number;
  detectedMusicKey?: MusicalKey;
  detectedMusicBPM?: number;
  events: VideoEvent[];
  shots: VideoShot[];
  filmstrip: VideoThumbnail[];
  dominantViTags: string[];
  overviewSummary: string;
}

export interface RemotePreset {
  icon: string;
  title: string;
  prompt: string;
}

export interface RemoteSFXRule {
  category: string;
  keywords: string[];
}

export interface RemoteConfig {
  config_version: number;
  updated_at?: string;
  announcement?: string;
  recommended_models?: {
    openai_default?: string;
    openai_models?: string[];
    deepseek_default?: string;
    deepseek_models?: string[];
    gemini_models?: string[];
  };
  extra_composer_presets?: RemotePreset[];
  extra_sfx_rules?: RemoteSFXRule[];
  composer_system_append?: string;
  video_sfx_system_append?: string;
}

export interface ReleaseManifest {
  version: string;
  build?: number;
  published_at?: string;
  notes?: string;
  download_url: string;
  asset_name: string;
  sha256?: string;
  size_bytes?: number;
}

export function formatTime(t: number): string {
  if (!Number.isFinite(t) || t < 0) return '0:00';
  const s = Math.floor(t);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function formatTimePrecise(t: number): string {
  if (!Number.isFinite(t) || t < 0) return '0:00.0';
  const s = Math.floor(t);
  const tenth = Math.floor((t - s) * 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${tenth}`;
}
