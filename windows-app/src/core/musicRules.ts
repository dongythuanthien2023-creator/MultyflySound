import { ComposeStyle, KeyMode, MusicalKey, pitchName, relativeKey, ReverbPreset, SoundItem } from './models';

/**
 * ============================================================================
 * BỘ QUY TẮC HÒA ÂM · PHỐI KHÍ · THANH NHẠC · MIXING CHÍNH THỐNG
 * (Formal Film-Scoring Harmony, Phrasing, Orchestration & Re-Recording Mixing Rulebook)
 * ============================================================================
 * References:
 * - Harmony & Film Scoring: Modal Mixture, Common-Tone Voice Leading, Diatonic & Epic Progressions
 * - Vocal / Melodic Phrasing: 4-Bar Phrase Breathing, Call & Response, 2-4 kHz Presence Pocket
 * - Re-Recording Mixing: Frequency Slotting (MasterTheScore), dB Hierarchy (-14 LUFS / -1 dBFS ceiling),
 *   3-Plane Acoustic Depth (Front Dry / Mid Punch / Far Wet Hall), Subtractive Mud Carving (300-400 Hz)
 */

export type MixRoleCategory = 'bed' | 'melody' | 'rhythm' | 'drum' | 'transition' | 'riser' | 'impact';

export interface ChordStep {
  /** Roman numeral label (e.g. "i", "VI", "III", "VII") */
  roman: string;
  /** Semitone offset above tonic (0..11) */
  semitones: number;
  /** Chord quality */
  quality: KeyMode;
  /** Harmonic function */
  fn: 'tonic' | 'subdominant' | 'dominant' | 'mediant';
}

export interface ChordProgressionRule {
  id: string;
  name: string;
  viName: string;
  mode: KeyMode;
  recommendedStyles: ComposeStyle[];
  recommendedReverb: ReverbPreset;
  /** Default bars per chord (usually 2 bars per chord -> 8-bar cycle) */
  barsPerChord: number;
  steps: ChordStep[];
  description: string;
}

export const CHORD_PROGRESSIONS: ChordProgressionRule[] = [
  {
    id: 'epic_minor',
    name: 'Epic Film Minor (i – VI – III – VII)',
    viName: 'Điện ảnh Hùng tráng (i – VI – III – VII)',
    mode: 'minor',
    recommendedStyles: ['cinematic', 'auto'],
    recommendedReverb: 'hall',
    barsPerChord: 2,
    steps: [
      { roman: 'i', semitones: 0, quality: 'minor', fn: 'tonic' },
      { roman: 'VI', semitones: 8, quality: 'major', fn: 'subdominant' },
      { roman: 'III', semitones: 3, quality: 'major', fn: 'mediant' },
      { roman: 'VII', semitones: 10, quality: 'major', fn: 'dominant' },
    ],
    description: 'Vòng hòa âm kinh điển nhạc trailer/điện ảnh (Hans Zimmer / Two Steps From Hell): mở trầm rồi bừng sáng rộng mở.',
  },
  {
    id: 'inception_lift',
    name: 'Dorian Cinematic Lift (i – v – VII – iv)',
    viName: 'Dâng trào Sử thi (i – v – VII – iv)',
    mode: 'minor',
    recommendedStyles: ['cinematic', 'modern'],
    recommendedReverb: 'hall',
    barsPerChord: 2,
    steps: [
      { roman: 'i', semitones: 0, quality: 'minor', fn: 'tonic' },
      { roman: 'v', semitones: 7, quality: 'minor', fn: 'dominant' },
      { roman: 'VII', semitones: 10, quality: 'major', fn: 'mediant' },
      { roman: 'iv', semitones: 5, quality: 'minor', fn: 'subdominant' },
    ],
    description: 'Phong cách Inception: 100% diatonic thuận tai, khởi đầu sâu tối rồi mở rộng đầy cảm xúc.',
  },
  {
    id: 'emotional_minor',
    name: 'Emotional Storytelling (i – iv – VI – v)',
    viName: 'Sâu lắng Cảm xúc (i – iv – VI – v)',
    mode: 'minor',
    recommendedStyles: ['emotional', 'minimal'],
    recommendedReverb: 'hall',
    barsPerChord: 2,
    steps: [
      { roman: 'i', semitones: 0, quality: 'minor', fn: 'tonic' },
      { roman: 'iv', semitones: 5, quality: 'minor', fn: 'subdominant' },
      { roman: 'VI', semitones: 8, quality: 'major', fn: 'mediant' },
      { roman: 'v', semitones: 7, quality: 'minor', fn: 'dominant' },
    ],
    description: 'Vòng ballad điện ảnh sâu lắng, thuần điệu thức thứ tự nhiên nên hòa tuyệt đối với mọi giai điệu.',
  },
  {
    id: 'andalusian_drama',
    name: 'Dramatic Descent (i – VII – VI – v)',
    viName: 'Bi tráng Kịch tính (i – VII – VI – v)',
    mode: 'minor',
    recommendedStyles: ['cinematic', 'tension'],
    recommendedReverb: 'cavern',
    barsPerChord: 2,
    steps: [
      { roman: 'i', semitones: 0, quality: 'minor', fn: 'tonic' },
      { roman: 'VII', semitones: 10, quality: 'major', fn: 'mediant' },
      { roman: 'VI', semitones: 8, quality: 'major', fn: 'subdominant' },
      { roman: 'v', semitones: 7, quality: 'minor', fn: 'dominant' },
    ],
    description: 'Bước bass đi xuống liên tục tạo kịch tính mạnh, hợp cảnh hành động và cao trào.',
  },
  {
    id: 'suspense_pedal',
    name: 'Suspense Tension Pedal (i – i – VI – VII)',
    viName: 'Hồi hộp Căng thẳng (i – i – VI – VII)',
    mode: 'minor',
    recommendedStyles: ['tension'],
    recommendedReverb: 'cavern',
    barsPerChord: 2,
    steps: [
      { roman: 'i', semitones: 0, quality: 'minor', fn: 'tonic' },
      { roman: 'i', semitones: 0, quality: 'minor', fn: 'tonic' },
      { roman: 'VI', semitones: 8, quality: 'major', fn: 'subdominant' },
      { roman: 'VII', semitones: 10, quality: 'major', fn: 'dominant' },
    ],
    description: 'Giữ nốt gốc pedal tạo áp lực tâm lý rồi bất ngờ dịch hợp âm sang VI và VII trước điểm nổ.',
  },
  {
    id: 'inspiring_major',
    name: 'Uplifting Cinema Major (I – V – vi – IV)',
    viName: 'Truyền cảm hứng (I – V – vi – IV)',
    mode: 'major',
    recommendedStyles: ['emotional', 'modern', 'minimal', 'auto'],
    recommendedReverb: 'room',
    barsPerChord: 2,
    steps: [
      { roman: 'I', semitones: 0, quality: 'major', fn: 'tonic' },
      { roman: 'V', semitones: 7, quality: 'major', fn: 'dominant' },
      { roman: 'vi', semitones: 9, quality: 'minor', fn: 'mediant' },
      { roman: 'IV', semitones: 5, quality: 'major', fn: 'subdominant' },
    ],
    description: 'Vòng trưởng kinh điển tươi sáng, dễ nghe, lý tưởng cho TVC, vlog du lịch, cưới và phóng sự.',
  },
  {
    id: 'hopeful_lift_major',
    name: 'Hopeful Horizon (IV – I – V – vi)',
    viName: 'Mở rộng Hy vọng (IV – I – V – vi)',
    mode: 'major',
    recommendedStyles: ['cinematic', 'emotional'],
    recommendedReverb: 'hall',
    barsPerChord: 2,
    steps: [
      { roman: 'IV', semitones: 5, quality: 'major', fn: 'subdominant' },
      { roman: 'I', semitones: 0, quality: 'major', fn: 'tonic' },
      { roman: 'V', semitones: 7, quality: 'major', fn: 'dominant' },
      { roman: 'vi', semitones: 9, quality: 'minor', fn: 'mediant' },
    ],
    description: 'Mở đầu bằng hợp âm IV tạo cảm giác bay bổng, phóng khoáng và giàu cảm xúc điện ảnh.',
  },
];

export function selectChordProgression(
  mode: KeyMode,
  style: ComposeStyle,
  preferredId?: string | null
): ChordProgressionRule {
  if (preferredId && preferredId !== 'auto') {
    const exact = CHORD_PROGRESSIONS.find((p) => p.id === preferredId);
    if (exact) return exact;
  }
  const sameMode = CHORD_PROGRESSIONS.filter((p) => p.mode === mode);
  const styleMatch = sameMode.filter((p) => p.recommendedStyles.includes(style));
  const pool = styleMatch.length > 0 ? styleMatch : sameMode.length > 0 ? sameMode : CHORD_PROGRESSIONS;
  return pool[0];
}

export function formatChordProgressionNames(key: MusicalKey, prog: ChordProgressionRule): string {
  return prog.steps
    .map((s) => {
      const root = (key.root + s.semitones) % 12;
      return `${pitchName(root)}${s.quality === 'minor' ? 'm' : ''}`;
    })
    .join(' → ');
}

/**
 * Common-Tone Voice-Leading Resolver for 12-tone Multiply Sound samples:
 * Computes the exact `keyOverride` root (0..11) so a 12-tone sample matches `chordStep`
 * without ever playing a minor sample directly over a major triad root (uses relative key when needed).
 */
export function resolveChordKeyOverride(
  item: SoundItem,
  projectKey: MusicalKey,
  step: ChordStep
): number | null {
  const roots = Object.keys(item.variants).map(Number);
  if (roots.length < 4) return null; // Not a full multi-key instrument
  const chordRoot = (projectKey.root + step.semitones) % 12;
  const chordKey: MusicalKey = { root: chordRoot, mode: step.quality };

  // Unspecified / neutral (single-note drone, sub, melodic hit, riser) or both -> exact chord root!
  if (item.tonality === 'unspecified' || item.tonality === 'both') {
    return item.variants[chordRoot] ? chordRoot : null;
  }
  // Exact quality match (minor sample on minor chord, major sample on major chord) -> exact chord root!
  if ((item.tonality === 'minor' && step.quality === 'minor') || (item.tonality === 'major' && step.quality === 'major')) {
    return item.variants[chordRoot] ? chordRoot : null;
  }
  // Quality differs (e.g. minor pad on major VI chord) -> Common-Tone Voice Leading via Relative Key!
  const relRoot = relativeKey(chordKey).root;
  return item.variants[relRoot] ? relRoot : item.variants[projectKey.root] ? projectKey.root : null;
}

// ============================================================================
// PILLAR 2: VOCAL & MELODIC PHRASING + ORCHESTRATION DENSITY RULES
// ============================================================================

export const PHRASING_AND_ORCHESTRATION_RULES = {
  /** Standard vocal/melodic phrase length before taking a breath */
  phraseBars: 4,
  /** Natural breathing gap (in beats) between consecutive melodic phrases */
  breathBeats: 0.75,
  /** Dramatic silence (negative space, in beats) before a major Climax Hit */
  preDropSilenceBeats: 0.75,
  /** Crossfade overlap (seconds) between consecutive chord changes on 12-tone harmonic beds */
  chordCrossfadeSec: 0.65,
  /** Maximum concurrent musical layers per section so the mix never becomes muddy */
  densityBudget: {
    intro: 3,
    build: 4,
    breakdown: 2,
    climax: 5,
  },
};

// ============================================================================
// PILLAR 3 & 4: STUDIO RE-RECORDING MIXING MATRIX (EQ SLOTTING + dB HIERARCHY + 3D DEPTH)
// ============================================================================

export interface EqBandRule {
  freq: number;
  gainDb: number;
  q: number;
}

export interface RoleMixRule {
  /** Relative target RMS (calibrated to Lead = 0 dB / -14 LUFS video delivery standard) */
  targetRms: number;
  /** Default relative fader volume */
  defaultVolume: number;
  /** High-pass cutoff (Hz) to enforce frequency slotting */
  hpfHz?: number;
  /** Low-pass cutoff (Hz) to tame harshness / set front-to-back depth */
  lpfHz?: number;
  /** Subtractive mud cut (300-400 Hz boxiness clearance) */
  mudCut?: EqBandRule;
  /** Vocal / Lead presence pocket (2-4 kHz): cut on beds & SFX, subtle boost on Lead */
  presenceBand?: EqBandRule;
  /** Reverb send (0..1) controlling front-to-back 3D acoustic depth */
  reverbSend: number;
  /** Stereo width suggestion (0 = mono center, >0 = stereo spread magnitude) */
  panSpread: number;
  /** Acoustic depth plane */
  depthPlane: 'front' | 'mid' | 'far';
  /** Whether this role should gently duck for Impacts & Transitions */
  duckByImpacts: boolean;
}

export const STUDIO_MIXING_MATRIX: Record<MixRoleCategory, RoleMixRule> = {
  // FAR PLANE — Warm atmospheric harmonic bed tucked cleanly behind lead & SFX (-8.5 dB rel)
  bed: {
    targetRms: 0.072,
    defaultVolume: 0.56,
    hpfHz: 165,
    lpfHz: 7200,
    mudCut: { freq: 320, gainDb: -3.2, q: 1.1 },
    presenceBand: { freq: 2600, gainDb: -2.8, q: 1.2 },
    reverbSend: 0.36,
    panSpread: 0.08,
    depthPlane: 'far',
    duckByImpacts: true,
  },
  // FRONT PLANE — Hero Motif / Lead Melody (0 dB anchor, clear 2.8 kHz vocal intelligibility)
  melody: {
    targetRms: 0.124,
    defaultVolume: 0.76,
    hpfHz: 130,
    mudCut: { freq: 290, gainDb: -1.4, q: 1.1 },
    presenceBand: { freq: 2800, gainDb: 1.4, q: 1.0 },
    reverbSend: 0.22,
    panSpread: 0.14,
    depthPlane: 'front',
    duckByImpacts: true,
  },
  // MID PLANE — Rhythmic Ostinato / Pulse (-3.5 dB rel, tight groove)
  rhythm: {
    targetRms: 0.102,
    defaultVolume: 0.68,
    hpfHz: 110,
    lpfHz: 11500,
    mudCut: { freq: 310, gainDb: -2.0, q: 1.1 },
    presenceBand: { freq: 2600, gainDb: -1.2, q: 1.1 },
    reverbSend: 0.14,
    panSpread: 0.18,
    depthPlane: 'mid',
    duckByImpacts: true,
  },
  // FRONT/CENTER PLANE — Cinematic Drums (-1 dB, punchy sub, clear boxy cut at 380 Hz)
  drum: {
    targetRms: 0.138,
    defaultVolume: 0.8,
    hpfHz: 36,
    mudCut: { freq: 380, gainDb: -2.2, q: 1.2 },
    reverbSend: 0.11,
    panSpread: 0,
    depthPlane: 'front',
    duckByImpacts: false,
  },
  // FAR/MID PLANE — Whooshes & Swells (-6.5 dB, smoothed top-end & lush reverb so they NEVER sound raw/harsh!)
  transition: {
    targetRms: 0.082,
    defaultVolume: 0.56,
    hpfHz: 175,
    lpfHz: 9200,
    presenceBand: { freq: 2900, gainDb: -2.2, q: 1.1 },
    reverbSend: 0.4,
    panSpread: 0.28,
    depthPlane: 'far',
    duckByImpacts: false,
  },
  // MID PLANE — Risers (-5 dB, controlled swell sitting inside the hall)
  riser: {
    targetRms: 0.094,
    defaultVolume: 0.7,
    hpfHz: 185,
    lpfHz: 10200,
    presenceBand: { freq: 3000, gainDb: -1.6, q: 1.1 },
    reverbSend: 0.36,
    panSpread: 0,
    depthPlane: 'mid',
    duckByImpacts: false,
  },
  // MID/CENTER PLANE — Impacts, Hits & Booms (+0.5 dB transient authority, softened >12 kHz)
  impact: {
    targetRms: 0.155,
    defaultVolume: 0.82,
    lpfHz: 12000,
    mudCut: { freq: 300, gainDb: -1.6, q: 1.0 },
    reverbSend: 0.3,
    panSpread: 0,
    depthPlane: 'mid',
    duckByImpacts: false,
  },
};

// ============================================================================
// PILLAR 5: STRICT PER-STYLE INSTRUMENTATION & SFX POLICIES
// Ensures each genre sounds genuinely distinct and NEVER inserts jarring/unfitting SFX!
// ============================================================================

export interface StylePolicy {
  style: Exclude<ComposeStyle, 'auto'>;
  viLabel: string;
  bpmRange: [number, number];
  defaultBpm: number;
  defaultMode: KeyMode;
  defaultReverb: ReverbPreset;
  preferKeywords: string[];
  avoidKeywords: string[];
  allowDrums: boolean;
  allowPulse: boolean;
  allowTexture: boolean;
  /** Strictly controls whether SFX are allowed at all in this genre */
  sfx: {
    allowTransitionSwell: boolean;
    /** Only allow soft musical swells, NEVER aggressive whip-pan whooshes */
    softSwellOnly: boolean;
    allowClimaxRiser: boolean;
    allowClimaxHit: boolean;
    maxSfxTotal: number;
  };
}

export const STYLE_POLICIES: Record<Exclude<ComposeStyle, 'auto'>, StylePolicy> = {
  cinematic: {
    style: 'cinematic',
    viLabel: 'Điện ảnh / Trailer',
    bpmRange: [108, 130],
    defaultBpm: 120,
    defaultMode: 'minor',
    defaultReverb: 'hall',
    preferKeywords: ['epic', 'cinematic', 'trailer', 'brass', 'cello', 'string', 'orchestr', 'war', 'horizon', 'eternal', 'battle', 'taiko', 'timpani', 'boom', 'braam', 'impact'],
    avoidKeywords: ['lofi', 'vinyl', 'ukulele', 'chill', 'happy', 'glitch', 'beep'],
    allowDrums: true,
    allowPulse: true,
    allowTexture: false,
    sfx: {
      allowTransitionSwell: false, // Keep middle clean; save SFX power for Climax!
      softSwellOnly: true,
      allowClimaxRiser: true,
      allowClimaxHit: true,
      maxSfxTotal: 3, // 1 Riser + 1 Climax Hit + optional Logo Hit
    },
  },
  modern: {
    style: 'modern',
    viLabel: 'Hiện đại / Công nghệ',
    bpmRange: [112, 128],
    defaultBpm: 118,
    defaultMode: 'minor',
    defaultReverb: 'room',
    preferKeywords: ['synth', 'electronic', 'modern', 'neon', 'digital', 'moog', 'pulse', 'arp', 'groove', 'driving', 'bass', 'kick', 'beat', 'pluck', 'machine', 'tech'],
    avoidKeywords: ['cello', 'violin', 'orchestr', 'church', 'organ', 'ghost', 'horror', 'haunting', 'war', 'taiko', 'somber', 'wedding'],
    allowDrums: true,
    allowPulse: true,
    allowTexture: false,
    sfx: {
      allowTransitionSwell: true,
      softSwellOnly: true,
      allowClimaxRiser: true,
      allowClimaxHit: false, // Clean modern drop without harsh explosion booms
      maxSfxTotal: 2,
    },
  },
  emotional: {
    style: 'emotional',
    viLabel: 'Cảm xúc / Kể chuyện',
    bpmRange: [72, 98],
    defaultBpm: 86,
    defaultMode: 'minor',
    defaultReverb: 'hall',
    preferKeywords: ['piano', 'felt', 'warm', 'gentle', 'melancholy', 'memory', 'somber', 'string', 'cello', 'violin', 'guitar', 'airy', 'ethereal', 'cloud', 'dawn', 'golden', 'beautiful', 'hush', 'intimate', 'ambient', 'chptrs'],
    avoidKeywords: ['boom', 'explosion', 'braam', 'war', 'battle', 'metal', 'glitch', 'horror', 'ghost', 'sinister', 'whoosh', 'whip', 'slam', 'kick', 'drum', 'taiko', 'heavy', 'aggressive'],
    allowDrums: false,
    allowPulse: false,
    allowTexture: true, // Soft rain / gentle ambient air only
    sfx: {
      allowTransitionSwell: false, // ZERO jarring whooshes in emotional music!
      softSwellOnly: true,
      allowClimaxRiser: false,     // Let music swell naturally, no synthetic trailer risers!
      allowClimaxHit: false,       // No sudden harsh hits breaking the emotion!
      maxSfxTotal: 0,
    },
  },
  tension: {
    style: 'tension',
    viLabel: 'Căng thẳng / Kịch tính',
    bpmRange: [82, 110],
    defaultBpm: 98,
    defaultMode: 'minor',
    defaultReverb: 'cavern',
    preferKeywords: ['dark', 'tension', 'suspense', 'eerie', 'ghost', 'haunting', 'hollow', 'clock', 'tick', 'heart', 'sinister', 'fog', 'cold', 'threat', 'sonar', 'pressure', 'tremor', 'low', 'sub', 'drone', 'buried', 'nightmare'],
    avoidKeywords: ['happy', 'bright', 'sunrise', 'dawn', 'golden', 'wedding', 'lofi', 'groove', 'funk', 'dance', 'cheerful'],
    allowDrums: false,
    allowPulse: true,
    allowTexture: true, // Clock ticks / heartbeats!
    sfx: {
      allowTransitionSwell: false,
      softSwellOnly: true,
      allowClimaxRiser: true,
      allowClimaxHit: true, // Single deep tension boom/impact at climax
      maxSfxTotal: 2,
    },
  },
  minimal: {
    style: 'minimal',
    viLabel: 'Tối giản / Nền thoại',
    bpmRange: [90, 112],
    defaultBpm: 100,
    defaultMode: 'major',
    defaultReverb: 'room',
    preferKeywords: ['minimal', 'calm', 'gentle', 'warm', 'light', 'airy', 'piano', 'felt', 'pluck', 'guitar', 'cloud', 'ambient', 'pad', 'soft', 'chill', 'lofi', 'clean'],
    avoidKeywords: ['boom', 'braam', 'explosion', 'war', 'battle', 'horror', 'scream', 'metal', 'whoosh', 'riser', 'impact', 'slam', 'heavy', 'taiko', 'epic', 'trailer'],
    allowDrums: false,
    allowPulse: true,
    allowTexture: false,
    sfx: {
      allowTransitionSwell: false, // ZERO startling SFX over voiceover/vlog!
      softSwellOnly: true,
      allowClimaxRiser: false,
      allowClimaxHit: false,
      maxSfxTotal: 0,
    },
  },
};
