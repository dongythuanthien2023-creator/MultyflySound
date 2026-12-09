import {
  Arrangement,
  ArrangementSection,
  availableRoots,
  ComposeStyle,
  effectiveLaneLength,
  formatTimePrecise,
  keyName,
  MusicalKey,
  parsePitchClass,
  PITCH_NAMES,
  pitchName,
  ReferenceAnalysis,
  relativeKey,
  ReverbPreset,
  SoundItem,
  StackLane,
  TokenUsage,
  VideoAnalysis,
  VideoEvent,
  VideoSFXDensity,
  VideoSFXMode,
} from './models';
import {
  ChordStep,
  formatChordProgressionNames,
  PHRASING_AND_ORCHESTRATION_RULES,
  resolveChordKeyOverride,
  selectChordProgression,
  STUDIO_MIXING_MATRIX,
  STYLE_POLICIES,
  StylePolicy,
} from './musicRules';

export type SoundRole =
  | 'pad'
  | 'melody'
  | 'rhythm'
  | 'drumLoop'
  | 'drumHit'
  | 'hit'
  | 'riser'
  | 'transition'
  | 'texture';

export function soundRoleOf(it: SoundItem): SoundRole {
  const c = it.category.toLowerCase();
  const s = (it.subcategory || '').toLowerCase();
  const n = it.name.toLowerCase();
  if (s.includes('foley') || c.includes('foley') || c.includes('ambien') || c.includes('chưa phân loại')) return 'texture';
  if (c.includes('boom') || s === 'booms') return 'drumHit';
  if (c.includes('whoosh')) return 'transition';
  if (c === 'music') {
    if (/(pad|drone|ambient|bed|chord|nền)/.test(n)) return 'pad';
    if (it.bpm && /(loop|pulse|arp|groove|beat|ostinato)/.test(n)) return 'rhythm';
    return 'melody';
  }
  if (s === 'fx') return n.includes('riser') ? 'riser' : 'transition';
  if (c.includes('hit')) return 'hit';
  if (c.includes('riser') || c.includes('swell')) {
    if (n.includes('swell') && !n.includes('riser')) return 'transition';
    return 'riser';
  }
  if (c.includes('transition')) return 'transition';
  if (c.includes('click') || c.includes('clock')) return 'texture';
  if (c.includes('drum')) return it.isOneShot ? 'drumHit' : 'drumLoop';
  if (c.includes('rhythm') || c.includes('story loop')) return 'rhythm';
  if (c.includes('pad') || c.includes('drone') || c.includes('texture') || c.includes('progression') || c.includes('chptrs')) return 'pad';
  if (c.includes('riff') || c.includes('melod')) return 'melody';

  if (n.includes('riser') || n.includes('uplifter')) return 'riser';
  if (/(whoosh|swoosh|swish|transition|swell)/.test(n)) return 'transition';
  if (/(boom|braam|explosion|slam)/.test(n)) return 'drumHit';
  if (/(hit|impact|stinger)/.test(n)) return 'hit';
  if (/(click|tick|clock|ambien|rain|wind)/.test(n)) return 'texture';
  if (/(pad|drone|atmos)/.test(n)) return 'pad';
  if (/(drum|taiko|perc)/.test(n)) return it.isOneShot ? 'drumHit' : 'drumLoop';
  if (it.bpm && /(loop|pulse|beat|rhythm)/.test(n)) return 'rhythm';
  return 'melody';
}

export function roleLabel(r: SoundRole): string {
  switch (r) {
    case 'pad': return 'pad/drone (sustained bed)';
    case 'melody': return 'melody/riff';
    case 'rhythm': return 'rhythmic tonal loop';
    case 'drumLoop': return 'drum loop';
    case 'drumHit': return 'drum one-shot';
    case 'hit': return 'melodic hit/impact';
    case 'riser': return 'riser (peak at END of file)';
    case 'transition': return 'transition swell/whoosh';
    case 'texture': return 'texture (clock/heartbeat/ambience)';
  }
}

export function isImpactRole(r: SoundRole): boolean {
  return r === 'hit' || r === 'drumHit';
}

export type HarmonicTier = 'atonal' | 'pedal' | 'pulse' | 'chordal';

/**
 * Classifies a sound's harmonic behavior to prevent "chord soup" (two different chord progressions clashing).
 * Rule: At any moment in time, at most ONE 'chordal' driver may play; 'pedal' (static root drone) & 'atonal' layer cleanly under it.
 */
export function harmonicTierOf(it: SoundItem): HarmonicTier {
  const role = soundRoleOf(it);
  const blob = `${it.name} ${it.category} ${it.subcategory || ''}`.toLowerCase();
  if (it.tonality === 'atonal' || it.tonality === 'anyKey') return 'atonal';
  if (role === 'drumLoop' || role === 'drumHit' || role === 'hit' || role === 'riser' || role === 'transition' || role === 'texture') {
    return 'atonal';
  }
  if (blob.includes('progression') || blob.includes('story loop') || blob.includes('chord')) {
    return 'chordal';
  }
  if (role === 'melody') return 'chordal';
  if (role === 'pad') {
    return 'pedal';
  }
  if (role === 'rhythm') {
    return 'pulse';
  }
  return 'pedal';
}

/**
 * Only pitch-free percussive / atonal loops may safely use playbackRate BPM scaling;
 * tonal loops MUST stay at 1.0x native speed so they NEVER go out of key!
 */
export function canPitchFreeStretch(it: SoundItem): boolean {
  const role = soundRoleOf(it);
  return role === 'drumLoop' && (it.tonality === 'atonal' || it.tonality === 'anyKey');
}

export function riserPeakOf(it: SoundItem): number {
  const pk = it.profile?.peakTime;
  if (pk != null && pk >= it.duration * 0.35 && pk <= it.duration) {
    return pk;
  }
  return it.duration;
}

export function transitionCenterOf(it: SoundItem): number {
  const pk = it.profile?.peakTime;
  if (pk != null && pk >= 0.08 && pk <= it.duration * 0.92) {
    return pk;
  }
  return Math.min(1.15, it.duration * 0.45);
}

export function isBpmCompatible(itemBpm: number | undefined, targetBpm: number): boolean {
  if (!itemBpm) return true;
  if (Math.abs(itemBpm - targetBpm) <= 3) return true;
  if (Math.abs(itemBpm * 2 - targetBpm) <= 4) return true;
  if (Math.abs(itemBpm * 0.5 - targetBpm) <= 3) return true;
  return false;
}

export function freqBandOf(it: SoundItem): 'sub_low' | 'mid_warm' | 'mid_high' | 'full' | 'air' {
  if (it.profile) {
    if (it.profile.bassWeight >= 0.56) return 'sub_low';
    if (it.profile.brightness >= 0.65 && it.profile.bassWeight < 0.25) return 'air';
  }
  const role = soundRoleOf(it);
  const blob = `${it.name} ${it.category}`.toLowerCase();
  if (/(sub|bass|boom|braam|low|808|cello|taiko|kick)/.test(blob)) return 'sub_low';
  if (/(clock|tick|click|shaker|hat|bell|ping|high|airy|sparkle|chime|vinyl)/.test(blob) || role === 'texture') return 'air';
  if (role === 'drumLoop' || role === 'hit') return 'full';
  if (role === 'melody' || role === 'riser' || role === 'transition') return 'mid_high';
  return 'mid_warm';
}

export function computeBpmSyncRate(itemBpm: number | undefined, targetBpm: number, item?: SoundItem): number {
  if (item && !canPitchFreeStretch(item)) return 1.0;
  if (!itemBpm || itemBpm < 45 || targetBpm < 45) return 1.0;
  const direct = targetBpm / itemBpm;
  if (direct >= 0.84 && direct <= 1.2) return Math.round(direct * 1000) / 1000;
  const dbl = targetBpm / (itemBpm * 2);
  if (dbl >= 0.84 && dbl <= 1.2) return Math.round(dbl * 1000) / 1000;
  const half = targetBpm / (itemBpm * 0.5);
  if (half >= 0.84 && half <= 1.2) return Math.round(half * 1000) / 1000;
  return 1.0;
}

const TAG_MAP: Array<[string, string[]]> = [
  ['piano', ['piano', 'warm']], ['felt', ['piano', 'intimate', 'calm']], ['cello', ['cello', 'strings', 'warm']],
  ['violin', ['strings', 'emotional']], ['string', ['strings']], ['guitar', ['guitar', 'organic']],
  ['synth', ['synth', 'electronic', 'modern']], ['moog', ['synth', 'bass', 'electronic']],
  ['arp', ['electronic', 'pulse', 'modern']], ['ostinato', ['pulse', 'tense', 'cinematic']],
  ['bass', ['bass', 'low']], ['sub', ['low', 'bass']], ['low', ['low', 'dark']],
  ['ghost', ['dark', 'eerie']], ['haunting', ['dark', 'eerie']], ['hollow', ['dark', 'eerie']],
  ['tension', ['tense', 'dark']], ['suspense', ['tense', 'dark']], ['dusk', ['dark', 'calm']],
  ['cloud', ['airy', 'bright', 'calm']], ['dawn', ['bright', 'hopeful']], ['sunrise', ['bright', 'hopeful']],
  ['aurora', ['airy', 'bright', 'hopeful']], ['ethereal', ['airy', 'calm', 'bright']], ['airy', ['airy', 'calm']],
  ['brass', ['epic', 'brass']], ['organ', ['epic', 'dark']], ['choir', ['epic', 'emotional']],
  ['boom', ['epic', 'impact', 'low']], ['impact', ['impact']], ['slam', ['impact', 'action']],
  ['war', ['epic', 'action', 'drums']], ['battle', ['epic', 'action']], ['tom', ['drums', 'epic']],
  ['taiko', ['drums', 'epic', 'action']], ['kick', ['drums', 'pulse', 'modern']],
  ['clock', ['clock', 'time', 'tense']], ['tick', ['clock', 'time', 'tense']], ['heart', ['heartbeat', 'tense']],
  ['puls', ['pulse', 'action', 'modern']], ['driving', ['action', 'pulse']], ['groove', ['pulse', 'modern']],
  ['somber', ['sad', 'calm']], ['melancholy', ['sad', 'calm', 'emotional']], ['memory', ['sad', 'emotional']],
  ['warm', ['calm', 'warm']], ['gentle', ['calm', 'minimal']], ['lofi', ['lofi', 'chill', 'warm']],
  ['neon', ['electronic', 'modern', 'synth']], ['glitch', ['electronic', 'modern', 'tense']],
  ['riser', ['rising']], ['whoosh', ['swell', 'action', 'rising']], ['swell', ['swell', 'cinematic']],
  ['braam', ['epic', 'impact', 'low', 'dark']], ['epic', ['epic', 'cinematic']], ['trailer', ['epic', 'action', 'cinematic']],
  ['action', ['action', 'pulse']], ['sad', ['sad', 'calm', 'emotional']], ['dark', ['dark', 'tense']],
  ['horror', ['dark', 'eerie', 'tense']], ['happy', ['bright', 'hopeful']], ['ambient', ['airy', 'calm', 'texture']],
  ['buồn', ['sad', 'calm', 'emotional']], ['kịch tính', ['tense', 'action']], ['hành động', ['action', 'pulse']],
  ['kinh dị', ['dark', 'eerie', 'tense']], ['lãng mạn', ['warm', 'hopeful', 'emotional']],
  ['công nghệ', ['electronic', 'modern', 'minimal']], ['du lịch', ['bright', 'hopeful', 'airy']],
];

export function soundTagsOf(it: SoundItem): string[] {
  const blob = `${it.name} ${it.category} ${it.subcategory || ''}`.toLowerCase();
  const s = new Set<string>();
  for (const [kw, tags] of TAG_MAP) {
    if (blob.includes(kw)) tags.forEach((t) => s.add(t));
  }
  if (it.tonality === 'minor') s.add('dark');
  if (it.tonality === 'major') s.add('bright');
  return Array.from(s).sort();
}

export interface PromptIntent {
  duration: number;
  mode: 'major' | 'minor';
  bpm?: number;
  explicitKey?: MusicalKey;
  action: boolean;
  epic: boolean;
  tense: boolean;
  horror: boolean;
  sad: boolean;
  calm: boolean;
  happy: boolean;
  romantic: boolean;
  modern: boolean;
  minimal: boolean;
  wantsQuietMiddle: boolean;
  wantsBuild: boolean;
  wantsLogoEnd: boolean;
  wantsClock: boolean;
  recommendedReverb: ReverbPreset;
  matched: string[];
}

export function parsePromptIntent(prompt: string): PromptIntent {
  const l = prompt.toLowerCase();
  let duration = 30;
  const secMatch = l.match(/(\d{1,3})\s*(giây|giay|sec|s\b)/);
  const minMatch = l.match(/(\d)\s*(phút|phut|min)/);
  if (secMatch) duration = Math.max(8, Math.min(180, parseInt(secMatch[1], 10)));
  else if (minMatch) duration = Math.max(15, Math.min(180, parseInt(minMatch[1], 10) * 60));

  const bpmM = l.match(/(\d{2,3})\s*bpm/);
  const bpm = bpmM ? parseInt(bpmM[1], 10) : undefined;

  const matched: string[] = [];
  const has = (words: string[], tag: string) => {
    if (words.some((w) => l.includes(w))) {
      matched.push(tag);
      return true;
    }
    return false;
  };

  const action = has(['hành động', 'action', 'rượt đuổi', 'tốc độ', 'thể thao', 'nhanh'], 'hành động');
  const epic = has(['hoành tráng', 'trailer', 'epic', 'hùng tráng', 'bùng nổ', 'điện ảnh', 'cinematic'], 'điện ảnh');
  const tense = has(['kịch tính', 'căng thẳng', 'hồi hộp', 'bí ẩn', 'suspense', 'gay cấn'], 'kịch tính');
  const horror = has(['kinh dị', 'rùng rợn', 'ma quái', 'ám ảnh', 'horror', 'u tối', 'u ám'], 'u ám');
  const sad = has(['buồn', 'sâu lắng', 'tâm trạng', 'cô đơn', 'sad', 'hoài niệm'], 'cảm xúc');
  const calm = has(['trầm lắng', 'nhẹ nhàng', 'êm', 'chill', 'calm', 'du lịch', 'thư giãn'], 'trầm lắng');
  const happy = has(['tươi sáng', 'vui', 'hy vọng', 'truyền cảm hứng', 'inspiring', 'phóng khoáng', 'vlog'], 'tươi sáng');
  const romantic = has(['lãng mạn', 'cưới', 'tình cảm', 'ấm áp', 'wedding'], 'lãng mạn');
  const modern = has(['công nghệ', 'review', 'hiện đại', 'điện tử', 'cyberpunk', 'synth', 'tech', 'gaming'], 'hiện đại');
  const minimal = has(['tối giản', 'gọn gàng', 'không lấn giọng', 'podcast', 'minimal', 'tinh tế'], 'tối giản');
  const wantsQuietMiddle = has(['khoảng trầm', 'trầm lắng ở giữa', 'khoảng lặng', 'chùng xuống', 'breakdown'], 'có đoạn lắng');
  const wantsBuild = has(['tăng dần', 'dồn dập', 'cao trào', 'bùng nổ', 'build'], 'cao trào');
  const wantsLogoEnd = has(['kết bằng', 'hiện logo', 'cú hit', 'jump-scare', 'outro', 'intro'], 'kết bằng hit');
  const wantsClock = has(['đồng hồ', 'tích tắc', 'clock', 'tick', 'đếm ngược'], 'tích tắc');

  const mode: 'major' | 'minor' = (happy || romantic) && !horror && !tense && !sad ? 'major' : 'minor';
  const recommendedReverb: ReverbPreset =
    horror || (epic && !minimal) ? 'cavern' : minimal || modern ? 'room' : 'hall';

  return {
    duration,
    mode,
    bpm,
    action,
    epic,
    tense,
    horror,
    sad,
    calm,
    happy,
    romantic,
    modern,
    minimal,
    wantsQuietMiddle,
    wantsBuild,
    wantsLogoEnd,
    wantsClock,
    recommendedReverb,
    matched,
  };
}

function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function isKeyCompatible(it: SoundItem, cueKey: MusicalKey): boolean {
  const roots = availableRoots(it);
  if (roots.length === 0 || it.tonality === 'atonal' || it.tonality === 'anyKey') return true;
  if (roots.length > 1) return true;
  const onlyRoot = roots[0];
  const targetRoot =
    (it.tonality === 'major' && cueKey.mode === 'minor') || (it.tonality === 'minor' && cueKey.mode === 'major')
      ? relativeKey(cueKey).root
      : cueKey.root;
  return onlyRoot === targetRoot;
}

// MARK: - Studio Finalizer, Beat-Grid Quantizer, Auto-Mixer & Conflict Critic

function roundToStep(value: number, step: number): number {
  if (step <= 0) return value;
  return Math.round(value / step) * step;
}

export function finalizeAndAutoMix(
  inputLanes: StackLane[],
  items: SoundItem[],
  duration: number,
  bpm: number,
  opts?: { style?: ComposeStyle; preserveLocked?: boolean }
): StackLane[] {
  const byID = new Map<string, SoundItem>();
  for (const it of items) byID.set(it.id, it);

  const beat = 60 / Math.max(50, Math.min(200, bpm || 120));
  const minimal = opts?.style === 'minimal';

  // Separate locked lanes (preserved 100% untouched) from fresh lanes
  const lockedLanes = opts?.preserveLocked ? inputLanes.filter((l) => l.locked) : [];
  const mutableInput = opts?.preserveLocked ? inputLanes.filter((l) => !l.locked) : inputLanes;

  const processed: StackLane[] = [];
  let melodyIdx = 0;
  let textureIdx = 0;
  let transIdx = 0;
  let rhythmIdx = 0;

  for (const raw of mutableInput) {
    const it = byID.get(raw.itemID);
    if (!it) continue;
    const role = soundRoleOf(it);
    const band = freqBandOf(it);

    let offset = Math.max(0, raw.offset);
    if (offset >= duration - 0.18) continue;

    // 1. Pitch-safe BPM Sync (ONLY stretch pitch-free atonal drum loops so tonal loops NEVER detune!)
    let rate = 1.0;
    if (canPitchFreeStretch(it) && it.bpm) {
      rate = raw.playbackRate != null ? raw.playbackRate : computeBpmSyncRate(it.bpm, bpm, it);
    }
    if ((role === 'rhythm' || role === 'drumLoop' || (role === 'melody' && it.bpm)) && !it.isOneShot) {
      // Beat-grid quantization for rhythmic loops so tracks lock to the groove
      offset = Math.max(0, roundToStep(offset, beat));
    }

    const scaledDur = it.duration / Math.max(0.5, rate);
    let eff = raw.length != null && raw.length > 0 ? Math.min(raw.length, scaledDur) : scaledDur;
    let fadeOut = raw.fadeOut ?? 0;
    if (offset + eff > duration) {
      eff = duration - offset;
      fadeOut = Math.max(fadeOut, Math.min(2.2, eff * 0.35));
    }
    if (eff < 0.22) continue;

    const fadeIn = raw.fadeIn != null && raw.fadeIn > 0 ? Math.min(raw.fadeIn, eff * 0.5) : null;
    const finalFadeOut = fadeOut > 0 ? Math.min(fadeOut, eff * 0.5) : null;

    // 2. Role-Aware Studio Auto-Mixer Defaults (only applied if not explicitly set)
    let pan = raw.pan;
    let hpfHz = raw.hpfHz;
    let lpfHz = raw.lpfHz;
    let reverbSend = raw.reverbSend;
    let duckByImpacts = raw.duckByImpacts;

    if (role === 'pad') {
      if (hpfHz == null) hpfHz = band === 'sub_low' ? 40 : 115;
      if (lpfHz == null && minimal) lpfHz = 6500;
      if (pan == null) pan = 0;
      if (reverbSend == null) reverbSend = minimal ? 0.16 : 0.28;
      if (duckByImpacts == null) duckByImpacts = true;
    } else if (role === 'melody') {
      if (hpfHz == null) hpfHz = band === 'sub_low' ? 60 : 145;
      if (pan == null) pan = melodyIdx % 2 === 0 ? -0.2 : 0.22;
      if (reverbSend == null) reverbSend = 0.22;
      if (duckByImpacts == null) duckByImpacts = true;
      melodyIdx++;
    } else if (role === 'rhythm') {
      if (hpfHz == null) hpfHz = band === 'sub_low' ? 45 : 95;
      if (pan == null) pan = rhythmIdx % 2 === 0 ? 0.16 : -0.16;
      if (reverbSend == null) reverbSend = 0.12;
      if (duckByImpacts == null) duckByImpacts = true;
      rhythmIdx++;
    } else if (role === 'drumLoop') {
      if (hpfHz == null) hpfHz = 35;
      if (pan == null) pan = 0;
      if (reverbSend == null) reverbSend = 0.08;
      if (duckByImpacts == null) duckByImpacts = false;
    } else if (role === 'hit' || role === 'drumHit') {
      if (pan == null) pan = 0;
      if (reverbSend == null) reverbSend = 0.3;
      if (duckByImpacts == null) duckByImpacts = false;
    } else if (role === 'riser') {
      if (hpfHz == null) hpfHz = 180;
      if (pan == null) pan = 0;
      if (reverbSend == null) reverbSend = 0.34;
      if (duckByImpacts == null) duckByImpacts = false;
    } else if (role === 'transition') {
      if (hpfHz == null) hpfHz = 155;
      if (pan == null) pan = transIdx % 2 === 0 ? -0.28 : 0.28;
      if (reverbSend == null) reverbSend = 0.36;
      if (duckByImpacts == null) duckByImpacts = false;
      transIdx++;
    } else {
      // texture / ambience / clock
      if (hpfHz == null) hpfHz = 240;
      if (pan == null) pan = textureIdx % 2 === 0 ? 0.34 : -0.34;
      if (reverbSend == null) reverbSend = 0.26;
      if (duckByImpacts == null) duckByImpacts = true;
      textureIdx++;
    }

    processed.push({
      ...raw,
      offset: Math.round(offset * 100) / 100,
      volume: Math.max(0.08, Math.min(1.18, raw.volume)),
      length: eff < scaledDur - 0.04 ? Math.round(eff * 100) / 100 : null,
      fadeIn: fadeIn != null ? Math.round(fadeIn * 100) / 100 : null,
      fadeOut: finalFadeOut != null ? Math.round(finalFadeOut * 100) / 100 : null,
      pan: Math.round(Math.max(-1, Math.min(1, pan ?? 0)) * 100) / 100,
      hpfHz: hpfHz && hpfHz >= 25 ? Math.round(hpfHz) : undefined,
      lpfHz: lpfHz && lpfHz <= 18500 ? Math.round(lpfHz) : undefined,
      reverbSend: Math.round(Math.max(0, Math.min(1, reverbSend ?? 0)) * 100) / 100,
      playbackRate: Math.abs(rate - 1) > 0.005 ? rate : undefined,
      duckByImpacts,
    });
  }

  const all = [...lockedLanes, ...processed];

  // 3. Snap Risers using REAL measured peakTime (so climax swell hits the exact Impact beat, ignoring reverb tail!)
  const hitStarts = all
    .filter((l) => {
      const it = byID.get(l.itemID);
      return it ? isImpactRole(soundRoleOf(it)) : false;
    })
    .map((l) => l.offset);

  for (const lane of all) {
    if (lane.locked) continue;
    const it = byID.get(lane.itemID);
    if (!it || soundRoleOf(it) !== 'riser') continue;
    const peak = riserPeakOf(it);
    const curPeakAt = lane.offset + peak;
    let nearest: number | null = null;
    for (const h of hitStarts) {
      if (nearest == null || Math.abs(h - curPeakAt) < Math.abs(nearest - curPeakAt)) nearest = h;
    }
    if (nearest != null && Math.abs(nearest - curPeakAt) <= 3.2 && nearest - peak >= 0) {
      lane.offset = Math.round((nearest - peak) * 100) / 100;
      // Clean handoff: gently fade riser tail right after peak so the Hit owns the impact cleanly
      const handoffLen = Math.min(it.duration, peak + 0.38);
      lane.length = handoffLen < it.duration - 0.05 ? Math.round(handoffLen * 100) / 100 : null;
      lane.fadeOut = 0.35;
    }
  }

  // 4. Single Chord-Driver Harmony Critic: NEVER allow two DIFFERENT chordal progressions/melodies to clash!
  const chordalLanes = all
    .filter((l) => {
      const it = byID.get(l.itemID);
      return it && harmonicTierOf(it) === 'chordal';
    })
    .sort((a, b) => a.offset - b.offset);

  for (let i = 0; i < chordalLanes.length - 1; i++) {
    const a = chordalLanes[i];
    const b = chordalLanes[i + 1];
    if (a.itemID === b.itemID) continue; // Same Motif tiling/echoing is cohesive!
    if (a.locked) continue;
    const itA = byID.get(a.itemID);
    if (!itA) continue;
    const endA = a.offset + effectiveLaneLength(a, itA.duration);
    if (endA > b.offset + 0.35) {
      const trimmed = b.offset - a.offset + 0.15;
      if (trimmed < 0.8) {
        a.length = 0;
      } else {
        a.length = Math.round(trimmed * 100) / 100;
        a.fadeOut = Math.round(Math.min(0.75, trimmed * 0.35) * 100) / 100;
      }
    }
  }

  // 5. Drum Loop Conflict Critic: crossfade cleanly if two drum loops overlap
  const drumLoops = all
    .filter((l) => {
      const it = byID.get(l.itemID);
      return it && soundRoleOf(it) === 'drumLoop';
    })
    .sort((a, b) => a.offset - b.offset);

  for (let i = 0; i < drumLoops.length - 1; i++) {
    const a = drumLoops[i];
    const b = drumLoops[i + 1];
    if (a.locked) continue;
    const itA = byID.get(a.itemID);
    if (!itA) continue;
    const endA = a.offset + effectiveLaneLength(a, itA.duration);
    if (endA > b.offset + 0.8 && b.offset - a.offset >= beat * 2) {
      const trimmed = Math.max(0.5, b.offset - a.offset + 0.25);
      a.length = Math.round(trimmed * 100) / 100;
      a.fadeOut = Math.round(Math.min(0.6, trimmed * 0.35) * 100) / 100;
    }
  }

  return all
    .filter((l) => l.length === undefined || l.length === null || l.length >= 0.22)
    .sort((a, b) => a.offset - b.offset);
}

// MARK: - Acoustic Affinity Scorer (Audio Ear -> Musical Taste)

function acousticAffinity(it: SoundItem, style: ComposeStyle, intent: PromptIntent): number {
  const p = it.profile;
  if (!p) return 0;
  let score = 0;
  if (style === 'emotional' || intent.sad || intent.romantic) {
    score += (1 - Math.abs(p.brightness - 0.35)) * 1.4;
    score += (1 - p.density) * 1.2;
  } else if (style === 'tension' || intent.horror || intent.tense) {
    score += (1 - p.brightness) * 1.6;
    score += p.bassWeight * 1.3;
  } else if (style === 'modern' || intent.action) {
    score += p.brightness * 1.1;
    score += p.density * 1.3;
  } else if (style === 'minimal') {
    score += (1 - p.density) * 1.6;
    score += (1 - p.energy) * 0.8;
  } else {
    score += p.energy * 1.0;
    if (p.envelope === 'evolving' || p.envelope === 'swell') score += 0.7;
  }
  return score;
}

function styleKeywordScore(it: SoundItem, policy: StylePolicy): number {
  const blob = `${it.name} ${it.category} ${it.subcategory || ''}`.toLowerCase();
  let sc = 0;
  for (const kw of policy.preferKeywords) {
    if (blob.includes(kw)) sc += 3.5;
  }
  for (const bad of policy.avoidKeywords) {
    if (blob.includes(bad)) sc -= 7.0;
  }
  return sc;
}

// MARK: - Offline Musical Composer v4 (Distinct Styles + Strict SFX Policy + Real Variety + 12-Tone Harmony)

export function composeOfflineMusic(
  prompt: string,
  items: SoundItem[],
  opts: {
    duration?: number;
    forcedKey?: MusicalKey | null;
    forcedBPM?: number | null;
    preferAdded?: boolean;
    style?: ComposeStyle;
    progressionId?: string | null;
    lockedLanes?: StackLane[];
    excludeItemIds?: string[];
    referenceAnalysis?: ReferenceAnalysis | null;
  }
): Arrangement {
  const intent = parsePromptIntent(prompt);
  const ref = opts.referenceAnalysis || null;
  const D = opts.duration ?? intent.duration;
  const resolvedStyle: Exclude<ComposeStyle, 'auto'> =
    opts.style && opts.style !== 'auto'
      ? opts.style
      : intent.minimal
      ? 'minimal'
      : intent.modern
      ? 'modern'
      : intent.horror || intent.tense
      ? 'tension'
      : intent.sad || intent.romantic || intent.calm
      ? 'emotional'
      : 'cinematic';

  const policy = STYLE_POLICIES[resolvedStyle];
  const explicitStyleChosen = !!(opts.style && opts.style !== 'auto');

  const mode =
    opts.forcedKey?.mode ??
    (ref ? ref.key.mode : explicitStyleChosen ? policy.defaultMode : intent.mode);

  const minorPool = [9, 2, 4, 0, 7, 5];
  const majorPool = [0, 7, 2, 5, 9, 4];
  let key: MusicalKey = opts.forcedKey || (ref ? ref.key : {
    root: mode === 'minor' ? minorPool[Math.floor(Math.random() * minorPool.length)] : majorPool[Math.floor(Math.random() * majorPool.length)],
    mode,
  });

  if (!opts.forcedKey && !ref && (!opts.excludeItemIds || opts.excludeItemIds.length === 0)) {
    const votes = new Map<number, number>();
    for (const it of items) {
      const rts = availableRoots(it);
      if (rts.length === 1) {
        const r = rts[0];
        if ((it.tonality === 'minor' && mode === 'minor') || (it.tonality === 'major' && mode === 'major')) {
          votes.set(r, (votes.get(r) || 0) + 2);
        }
      }
    }
    if (votes.size > 0) {
      const sorted = Array.from(votes.entries()).sort((a, b) => b[1] - a[1]);
      key = { root: sorted[0][0], mode };
    }
  }

  const locked = (opts.lockedLanes || []).map((l) => ({ ...l, locked: true }));
  const lockedIds = new Set(locked.map((l) => l.itemID));
  const recentlyUsed = new Set<string>(opts.excludeItemIds || []);
  const byID = new Map<string, SoundItem>();
  for (const it of items) byID.set(it.id, it);
  const lockedRoles = new Set<SoundRole>(
    locked.map((l) => byID.get(l.itemID)).filter((x): x is SoundItem => !!x).map((it) => soundRoleOf(it))
  );
  const lockedHasChordal = locked.some((l) => {
    const it = byID.get(l.itemID);
    return it ? harmonicTierOf(it) === 'chordal' : false;
  });

  const hasBoth = items.some((i) => i.id.startsWith('my:')) && items.some((i) => !i.id.startsWith('my:'));
  const used = new Set<string>(lockedIds);
  const lanes: StackLane[] = [...locked];

  const targetWantedBPM =
    opts.forcedBPM ??
    (ref?.bpm ? Math.round(ref.bpm) : undefined) ??
    intent.bpm ??
    policy.defaultBpm;

  // STEP A: Pick ONE Hero Musical Motif strongly shaped by StylePolicy (and avoiding previously used motifs on "Bản khác"!)
  let heroMotif: SoundItem | null = null;
  if (!lockedHasChordal) {
    const chordalPool = items.filter(
      (it) => harmonicTierOf(it) === 'chordal' && isKeyCompatible(it, key) && !used.has(it.id) && it.duration >= 2.5
    );
    const freshChordal = chordalPool.filter((it) => !recentlyUsed.has(it.id));
    const activeChordalPool = freshChordal.length > 0 ? freshChordal : chordalPool;
    if (activeChordalPool.length > 0) {
      const ranked = activeChordalPool
        .map((it) => {
          const stScore = styleKeywordScore(it, policy);
          const inBpmRange = it.bpm ? it.bpm >= policy.bpmRange[0] && it.bpm <= policy.bpmRange[1] : true;
          const bpmFit = it.bpm ? (inBpmRange ? 2.8 : -1.8) - Math.abs(it.bpm - targetWantedBPM) / 22 : 0.6;
          const earScore = acousticAffinity(it, resolvedStyle, intent);
          const freshPenalty = recentlyUsed.has(it.id) ? -12.0 : 0;
          let sc = stScore + bpmFit + earScore + freshPenalty + Math.random() * 3.0;
          if (opts.preferAdded !== false && hasBoth && it.id.startsWith('my:')) sc += 1.4;
          return { it, sc };
        })
        .sort((a, b) => b.sc - a.sc);
      const topK = ranked.slice(0, Math.min(5, ranked.length));
      heroMotif = topK[Math.floor(Math.random() * topK.length)].it;
      used.add(heroMotif.id);
    }
  }

  // Lock cue BPM to Hero Motif's native BPM (unless explicitly forced or Reference-Guided)
  const loopBPMs = Array.from(new Set(items.map((i) => i.bpm).filter((b): b is number => !!b))).sort((a, b) => a - b);
  const bpm =
    opts.forcedBPM ??
    (ref?.bpm ? Math.round(ref.bpm) : undefined) ??
    heroMotif?.bpm ??
    (loopBPMs.length > 0
      ? loopBPMs.reduce((prev, curr) => (Math.abs(curr - targetWantedBPM) < Math.abs(prev - targetWantedBPM) ? curr : prev))
      : targetWantedBPM);

  // STEP B: Formal Chord Progression + Style-Specific Musical Form!
  const prog = selectChordProgression(key.mode, resolvedStyle, opts.progressionId);
  const beat = 60 / Math.max(50, bpm);
  const bar = beat * 4;
  const snapBar = (sec: number) => Math.max(0, Math.min(D, Math.round(sec / bar) * bar));
  const chordDur = bar * prog.barsPerChord;

  const chordStepAt = (timeSec: number): ChordStep => {
    if (timeSec >= D - bar * 1.15 && resolvedStyle !== 'tension') {
      return prog.steps[0];
    }
    const idx = Math.floor(Math.max(0, timeSec) / Math.max(0.5, chordDur)) % prog.steps.length;
    return prog.steps[idx];
  };

  // Only drive multi-chord Pad progression if explicitly requested by user OR if no fixed melody/riff is playing underneath!
  // (Avoids harmonic clashes between a fixed melody riff like "Double Cello 2" and a shifting Pad!)
  const explicitChordSelected = !!(opts.progressionId && opts.progressionId !== 'auto');
  const heroIsFixedMelody = !!heroMotif;

  let sections: ArrangementSection[];
  if (ref && ref.sections && ref.sections.length >= 2 && ref.duration && ref.duration > 2) {
    const scale = D / ref.duration;
    sections = ref.sections.map((rs, idx) => {
      const start = idx === 0 ? 0 : snapBar(rs.start * scale);
      const end = idx === ref.sections!.length - 1 ? D : Math.max(start + bar, snapBar(rs.end * scale));
      return {
        id: uid(),
        name: rs.name,
        start,
        end: Math.min(D, end),
        energy: rs.energy,
        description: rs.description,
      };
    });
  } else if (resolvedStyle === 'minimal') {
    // Minimal: clean 2-section underscore (no jarring breaks)
    const s1 = Math.max(bar, snapBar(D * 0.3));
    sections = [
      { id: uid(), name: 'Mở nhẹ nhàng', start: 0, end: s1, energy: 0.3, description: 'Nền sạch, mở ấm áp cho lời thoại' },
      { id: uid(), name: 'Duy trì êm mượt', start: s1, end: D, energy: 0.52, description: 'Giữ nhịp tinh tế 2–3 lớp, không gây giật mình' },
    ];
  } else if (resolvedStyle === 'emotional') {
    // Emotional: flowing 3-act narrative (no harsh hits/whooshes!)
    const s1 = Math.max(bar, snapBar(D * 0.3));
    const s2 = Math.max(s1 + bar, snapBar(D * 0.72));
    sections = [
      { id: uid(), name: 'Mở mộc mạc', start: 0, end: s1, energy: 0.32, description: 'Giai điệu ấm áp, thân mật trên nền Pad êm' },
      { id: uid(), name: 'Nở cảm xúc', start: s1, end: s2, energy: 0.68, description: 'Âm sắc mở rộng, hòa âm sâu lắng' },
      { id: uid(), name: 'Lắng đọng kết', start: s2, end: D, energy: 0.36, description: 'Dịu dần êm ái, giữ trọn dư âm' },
    ];
  } else if (resolvedStyle === 'modern') {
    // Modern: crisp 3-part electronic groove
    const s1 = Math.max(bar, snapBar(D * 0.2));
    const s2 = Math.max(s1 + bar, snapBar(D * 0.62));
    sections = [
      { id: uid(), name: 'Intro gọn', start: 0, end: s1, energy: 0.38, description: 'Mở nhanh hiện đại, giới thiệu màu synth/nhịp' },
      { id: uid(), name: 'Groove chính', start: s1, end: s2, energy: 0.74, description: 'Đều nhịp chắc gọn, không rườm rà' },
      { id: uid(), name: 'Bùng nhịp cuối', start: s2, end: D, energy: 0.88, description: 'Đẩy đủ trống & motif hiện đại' },
    ];
  } else if (resolvedStyle === 'tension') {
    // Tension: 3-part pressure cooker
    const s1 = Math.max(bar, snapBar(D * 0.28));
    const s2 = Math.max(s1 + bar, snapBar(D * 0.72));
    sections = [
      { id: uid(), name: 'Bóng tối tĩnh', start: 0, end: s1, energy: 0.26, description: 'Drone trầm rình rập, không gian tối' },
      { id: uid(), name: 'Nén áp lực', start: s1, end: s2, energy: 0.56, description: 'Nhịp đồng hồ / pulse căng thẳng tăng dần' },
      { id: uid(), name: 'Đỉnh kịch tính', start: s2, end: D, energy: 0.9, description: 'Riser nén đỉnh & cú chốt trầm bất ngờ' },
    ];
  } else if (D >= 22) {
    // Cinematic Trailer: 4-act epic arc
    const s1 = Math.max(bar, snapBar(D * 0.22));
    const s2 = Math.max(s1 + bar, snapBar(D * 0.52));
    const s3 = Math.max(s2 + bar, snapBar(D * 0.7));
    sections = [
      { id: uid(), name: 'Hồi 1 · Mở chủ đề', start: 0, end: s1, energy: 0.34, description: 'Giới thiệu chủ đề chính êm ấm trên nền pedal' },
      { id: uid(), name: 'Hồi 2 · Phát triển', start: s1, end: s2, energy: 0.62, description: 'Mở sáng âm sắc & bồi thêm nhịp đồng tốc' },
      { id: uid(), name: 'Hồi 3 · Khoảng thở', start: s2, end: s3, energy: 0.3, description: 'Rút nhịp tạo khoảng lắng, kéo riser vào đỉnh' },
      { id: uid(), name: 'Hồi 4 · Cao trào', start: s3, end: D, energy: 0.96, description: 'Bùng nổ đầy đủ lớp âm với chủ đề & cú hit chốt' },
    ];
  } else {
    const mid = Math.max(bar, snapBar(D * 0.44));
    sections = [
      { id: uid(), name: 'Mở chủ đề', start: 0, end: mid, energy: 0.38, description: 'Thiết lập không gian & chủ đề chính' },
      { id: uid(), name: 'Cao trào', start: mid, end: D, energy: 0.94, description: 'Bùng nổ nhịp trống & chốt điểm nhấn' },
    ];
  }

  function pick(
    roles: SoundRole[],
    filterOpts?: { maxDur?: number; allowedTiers?: HarmonicTier[]; requireBpmMatch?: boolean; preferSwell?: boolean; softOnly?: boolean }
  ): SoundItem | null {
    let cands = items.filter((it) => {
      if (!roles.includes(soundRoleOf(it))) return false;
      if (!isKeyCompatible(it, key)) return false;
      if (filterOpts?.maxDur && it.duration > filterOpts.maxDur + 0.3) return false;
      if (filterOpts?.allowedTiers && !filterOpts.allowedTiers.includes(harmonicTierOf(it))) return false;
      if (filterOpts?.requireBpmMatch && it.bpm && !canPitchFreeStretch(it) && !isBpmCompatible(it.bpm, bpm)) return false;
      if (filterOpts?.softOnly) {
        const nm = `${it.name} ${it.category}`.toLowerCase();
        if (/(whoosh|whip|slam|crash|metal|glitch|explosion|braam|boom)/.test(nm)) return false;
      }
      return true;
    });
    if (cands.length === 0 && filterOpts?.maxDur && !filterOpts.softOnly) {
      cands = items.filter(
        (it) =>
          roles.includes(soundRoleOf(it)) &&
          isKeyCompatible(it, key) &&
          (!filterOpts.allowedTiers || filterOpts.allowedTiers.includes(harmonicTierOf(it)))
      );
    }
    if (cands.length === 0) return null;
    const fresh = cands.filter((c) => !used.has(c.id));
    const basePool = fresh.length > 0 ? fresh : cands;
    const nonRepeated = basePool.filter((c) => !recentlyUsed.has(c.id));
    const pool = nonRepeated.length > 0 ? nonRepeated : basePool;
    const scored = pool
      .map((it) => {
        const stScore = styleKeywordScore(it, policy);
        const ear = acousticAffinity(it, resolvedStyle, intent);
        const bpmBonus = it.bpm ? (isBpmCompatible(it.bpm, bpm) ? 2.4 : canPitchFreeStretch(it) ? 1.0 : -2.5) : 0;
        const swellBonus = filterOpts?.preferSwell && it.profile?.envelope === 'swell' ? 1.5 : 0;
        const repeatPenalty = recentlyUsed.has(it.id) ? -9.0 : 0;
        let sc = stScore + ear + bpmBonus + swellBonus + repeatPenalty + Math.random() * 3.0;
        if (opts.preferAdded !== false && hasBoth && it.id.startsWith('my:')) sc += 1.2;
        return { it, sc };
      })
      .sort((a, b) => b.sc - a.sc);
    const topK = scored.slice(0, Math.min(4, scored.length));
    const chosen = topK[Math.floor(Math.random() * topK.length)].it;
    used.add(chosen.id);
    return chosen;
  }

  function addLane(
    it: SoundItem,
    offset: number,
    length: number | null,
    volume: number,
    fi: number,
    fo: number,
    note: string,
    extra?: Partial<StackLane>
  ) {
    if (offset >= D - 0.2) return;
    const rate = canPitchFreeStretch(it) && it.bpm ? computeBpmSyncRate(it.bpm, bpm, it) : 1.0;
    const scaledDur = it.duration / rate;
    let eff = length ?? scaledDur;
    if (offset + eff > D) {
      eff = D - offset;
      fo = Math.max(fo, Math.min(2.2, eff * 0.35));
    }
    if (eff < 0.25) return;
    const prefix = it.id.startsWith('my:') && !note.includes(it.pack) ? `[${it.pack}] ` : '';
    lanes.push({
      id: uid(),
      itemID: it.id,
      offset: Math.max(0, Math.round(offset * 100) / 100),
      volume,
      muted: false,
      length: eff < scaledDur - 0.05 ? Math.round(eff * 100) / 100 : null,
      fadeIn: fi > 0 ? Math.min(fi, eff * 0.5) : null,
      fadeOut: fo > 0 ? Math.min(fo, eff * 0.5) : null,
      playbackRate: Math.abs(rate - 1) > 0.005 ? rate : undefined,
      note: prefix + note,
      ...extra,
    });
  }

  function addTiledLoop(
    it: SoundItem,
    fromT: number,
    toT: number,
    volume: number,
    note: string,
    extra?: Partial<StackLane>,
    withVocalBreath = false
  ) {
    const rate = canPitchFreeStretch(it) && it.bpm ? computeBpmSyncRate(it.bpm, bpm, it) : 1.0;
    const scaledDur = it.duration / rate;
    const phraseSpan = bar * PHRASING_AND_ORCHESTRATION_RULES.phraseBars;
    const breathSec = withVocalBreath ? beat * PHRASING_AND_ORCHESTRATION_RULES.breathBeats : 0;
    const step = scaledDur >= bar ? Math.max(bar, Math.floor(scaledDur / bar) * bar) : Math.max(1.5, scaledDur - 0.35);
    let t = fromT;
    let first = true;
    while (t < toT - 0.4) {
      const remaining = toT - t;
      let seg = Math.min(scaledDur, remaining);
      const isLast = t + step >= toT - 0.35;
      const elapsedInSpan = t + seg - fromT;
      const shouldBreathe = withVocalBreath && !isLast && seg >= bar * 2 && elapsedInSpan >= phraseSpan - 0.2;
      if (shouldBreathe && seg > breathSec + 0.8) {
        seg = Math.max(0.6, seg - breathSec);
      }
      addLane(
        it,
        t,
        seg < scaledDur - 0.05 ? seg : null,
        volume,
        first ? Math.min(0.6, seg * 0.25) : 0.14,
        isLast ? Math.min(1.1, seg * 0.35) : shouldBreathe ? Math.min(0.55, seg * 0.25) : 0.14,
        first ? note : `(phát triển tiếp) ${it.name}`,
        { ...extra, playbackRate: Math.abs(rate - 1) > 0.005 ? rate : undefined }
      );
      first = false;
      if (isLast || step < 0.8) break;
      t += step;
    }
  }

  let climaxIdx = sections.length - 1;
  for (let i = 1; i < sections.length; i++) {
    if (sections[i].energy > sections[climaxIdx].energy) climaxIdx = i;
  }
  const climaxSec = sections[climaxIdx];
  const preDropCut =
    policy.sfx.allowClimaxHit && climaxSec.energy >= 0.8 && climaxSec.start >= bar * 2
      ? Math.max(0, climaxSec.start - beat * PHRASING_AND_ORCHESTRATION_RULES.preDropSilenceBeats)
      : null;

  // STEP C: Clean Harmonic Bed (12-Tone Chord Progression when explicitly chosen OR chord-led; smooth Root Pedal under fixed melodies!)
  const pedalDrone = !lockedRoles.has('pad')
    ? pick(['pad'], { allowedTiers: ['pedal', 'atonal'] })
    : null;
  let usedTwelveToneProgression = false;

  if (pedalDrone) {
    const canPlayChords =
      Object.keys(pedalDrone.variants).length >= 6 &&
      (explicitChordSelected || !heroIsFixedMelody);
    const xfade = PHRASING_AND_ORCHESTRATION_RULES.chordCrossfadeSec;
    const bedVol = resolvedStyle === 'minimal' ? 0.44 : STUDIO_MIXING_MATRIX.bed.defaultVolume;

    const fillHarmonicSpan = (spanStart: number, spanEnd: number, isOpening: boolean) => {
      if (canPlayChords) {
        usedTwelveToneProgression = true;
        let t = spanStart;
        let stepNum = 0;
        while (t < spanEnd - 0.5) {
          const ch = chordStepAt(t);
          const nextChange = Math.min(spanEnd, Math.max(t + bar, (Math.floor(t / chordDur) + 1) * chordDur));
          const isLastChord = nextChange >= spanEnd - 0.25;
          const chordLen = Math.min(pedalDrone.duration, nextChange - t + (isLastChord ? 0 : xfade));
          const ov = resolveChordKeyOverride(pedalDrone, key, ch);
          const chordLabel = `${pitchName((key.root + ch.semitones) % 12)}${ch.quality === 'minor' ? 'm' : ''}`;
          addLane(
            pedalDrone,
            t,
            chordLen < pedalDrone.duration - 0.05 ? chordLen : null,
            isOpening && stepNum === 0 ? bedVol * 0.88 : bedVol,
            stepNum === 0 && isOpening ? Math.min(1.6, chordLen * 0.35) : xfade,
            isLastChord ? Math.min(1.8, chordLen * 0.38) : xfade,
            `🎹 Hợp âm ${ch.roman} (${chordLabel}) — ${pedalDrone.name}`,
            {
              keyOverride: ov,
              hpfHz: STUDIO_MIXING_MATRIX.bed.hpfHz,
              lpfHz: isOpening && stepNum === 0 ? 2800 : undefined,
              lpfEndHz: isOpening && stepNum === 0 ? 6800 : undefined,
              reverbSend: STUDIO_MIXING_MATRIX.bed.reverbSend,
              duckByImpacts: true,
            }
          );
          t = nextChange;
          stepNum++;
          if (stepNum > 24) break;
        }
      } else {
        // Pure Smooth Root Pedal (clean 1-2 lanes, zero chord conflict with Hero Motif!)
        let t = spanStart;
        let first = true;
        while (t < spanEnd - 0.5) {
          const seg = Math.min(pedalDrone.duration, spanEnd - t);
          addLane(
            pedalDrone,
            t,
            seg < pedalDrone.duration ? seg : null,
            bedVol,
            first && isOpening ? Math.min(2.2, seg * 0.3) : 1.5,
            Math.min(1.8, seg * 0.35),
            first ? `Nền Pedal êm (${pedalDrone.name}) giữ hòa âm sạch.` : `(nối nền pedal) ${pedalDrone.name}`,
            {
              hpfHz: STUDIO_MIXING_MATRIX.bed.hpfHz,
              lpfHz: first && isOpening ? 2600 : undefined,
              lpfEndHz: first && isOpening ? 6800 : undefined,
              reverbSend: STUDIO_MIXING_MATRIX.bed.reverbSend,
              duckByImpacts: true,
            }
          );
          first = false;
          if (pedalDrone.duration <= 2.5) break;
          t += Math.max(2, pedalDrone.duration - 2);
        }
      }
    };

    const endBeforeDrop = preDropCut ?? D;
    fillHarmonicSpan(0, endBeforeDrop, true);
    if (preDropCut != null && climaxSec.start < D - 1) {
      fillHarmonicSpan(climaxSec.start, D, false);
    }
  }

  // Pick style-compliant Rhythm, Drums, and Texture ONLY if StylePolicy allows them!
  const pulseTrack = policy.allowPulse
    ? pick(['rhythm'], { allowedTiers: ['pulse', 'atonal'], requireBpmMatch: true })
    : null;
  const drumTrack = policy.allowDrums
    ? pick(['drumLoop'], { allowedTiers: ['atonal'], requireBpmMatch: false }) || pick(['drumLoop'], { requireBpmMatch: true })
    : null;
  const textureTrack =
    !lockedRoles.has('texture') && (policy.allowTexture || intent.wantsClock)
      ? pick(['texture'], { allowedTiers: ['atonal', 'pedal'], softOnly: resolvedStyle === 'emotional' })
      : null;

  let sfxCount = 0;

  // STEP D: Compose sections obeying StylePolicy (strict SFX budget — zero out-of-place whooshes/booms!)
  sections.forEach((sec, idx) => {
    const isClimax = idx === climaxIdx && sec.energy >= 0.72;
    const isQuietBreak = idx > 0 && sec.energy <= 0.4;
    const spanEnd = preDropCut != null && idx === climaxIdx - 1 ? preDropCut : sec.end;

    if (heroMotif) {
      if (idx === 0) {
        addTiledLoop(
          heroMotif,
          sec.start,
          spanEnd,
          0.62,
          `🎼 Chủ đề chính (${heroMotif.name}) — mở màn ấm áp & quét mở sáng mượt.`,
          { lpfHz: resolvedStyle === 'modern' ? 4800 : 2600, lpfEndHz: 8200, pan: -0.14 },
          true
        );
      } else if (isQuietBreak) {
        const breathEnd = Math.min(spanEnd, sec.start + Math.max(bar, (spanEnd - sec.start) * 0.72));
        addTiledLoop(
          heroMotif,
          sec.start,
          breathEnd,
          0.5,
          `🎼 Chủ đề chính dịu xuống mượt mà (${resolvedStyle === 'emotional' ? 'lắng đọng kết' : 'khoảng thở'}).`,
          { lpfHz: 8800, lpfEndHz: 2600, pan: -0.16, reverbSend: 0.34 },
          true
        );
      } else if (isClimax) {
        addTiledLoop(
          heroMotif,
          sec.start,
          spanEnd,
          0.78,
          `🎼 Chủ đề chính mở sáng toàn dải dẫn dắt cao trào!`,
          { pan: -0.1, reverbSend: 0.24 },
          true
        );
      } else {
        addTiledLoop(
          heroMotif,
          sec.start,
          spanEnd,
          0.72,
          `🎼 Chủ đề chính phát triển mạch cảm xúc.`,
          { pan: -0.12 },
          true
        );
      }
    }

    if (pulseTrack && !isQuietBreak && sec.energy >= 0.48) {
      addTiledLoop(
        pulseTrack,
        sec.start,
        spanEnd,
        isClimax ? 0.68 : 0.54,
        `${sec.name}: nhịp pulse ${pulseTrack.name} đồng tốc ${bpm} BPM.`,
        { pan: 0.16 }
      );
    }

    if (textureTrack && (resolvedStyle === 'tension' ? idx <= 1 : idx === 0 || isQuietBreak)) {
      addTiledLoop(
        textureTrack,
        sec.start,
        spanEnd,
        resolvedStyle === 'tension' ? 0.46 : 0.3,
        `${sec.name}: kết cấu không gian ${textureTrack.name}.`,
        { pan: 0.3 }
      );
    }

    if (drumTrack && (resolvedStyle === 'modern' ? idx >= 1 && !isQuietBreak : isClimax)) {
      addTiledLoop(
        drumTrack,
        sec.start,
        spanEnd,
        resolvedStyle === 'modern' && !isClimax ? 0.68 : 0.78,
        `${sec.name}: trống ${drumTrack.name} chuẩn nhịp ${bpm} BPM.`,
        { pan: 0 }
      );
    }

    // STRICT SFX POLICY: Only add SFX when the genre explicitly permits it!
    if (idx > 0 && isClimax && sfxCount < policy.sfx.maxSfxTotal) {
      if (policy.sfx.allowClimaxRiser) {
        const r = pick(['riser'], { maxDur: sec.start, preferSwell: true });
        if (r) {
          const peak = riserPeakOf(r);
          if (sec.start >= peak) {
            addLane(
              r,
              sec.start - peak,
              Math.min(r.duration, peak + 0.38),
              0.7,
              Math.min(1.2, peak * 0.35),
              0.35,
              `Riser ${r.name} căn đỉnh thực (${peak.toFixed(1)}s) vào cao trào.`
            );
            sfxCount++;
          }
        }
      }
      if (policy.sfx.allowClimaxHit && sfxCount < policy.sfx.maxSfxTotal) {
        const h = pick(['hit', 'drumHit'], { maxDur: 6 });
        if (h) {
          const chAtHit = chordStepAt(sec.start);
          const hitOv = usedTwelveToneProgression ? resolveChordKeyOverride(h, key, chAtHit) : null;
          addLane(
            h,
            sec.start,
            Math.min(h.duration, 4.5),
            STUDIO_MIXING_MATRIX.impact.defaultVolume,
            0.015,
            1.3,
            `${sec.name}: cú Hit ${h.name} trùng hợp âm ${chAtHit.roman} & Auto-Duck nền.`,
            { keyOverride: hitOv }
          );
          sfxCount++;
        }
      }
    } else if (idx > 0 && policy.sfx.allowTransitionSwell && sfxCount < policy.sfx.maxSfxTotal) {
      const tr = pick(['transition'], { maxDur: 4.5, softOnly: policy.sfx.softSwellOnly });
      if (tr) {
        const center = transitionCenterOf(tr);
        addLane(
          tr,
          Math.max(0, sec.start - center),
          Math.min(tr.duration, 3.2),
          0.46,
          0.22,
          0.95,
          `Swell chuyển đoạn êm sang ${sec.name}.`
        );
        sfxCount++;
      }
    }
  });

  if (intent.wantsLogoEnd && policy.sfx.allowClimaxHit && sfxCount < policy.sfx.maxSfxTotal) {
    const endHit = pick(['hit', 'drumHit'], { maxDur: 5 });
    if (endHit) {
      const pos = Math.max(0, snapBar(D - Math.min(2.2, endHit.duration)) || D - Math.min(2.2, endHit.duration));
      const tonicOv = usedTwelveToneProgression ? resolveChordKeyOverride(endHit, key, prog.steps[0]) : null;
      addLane(
        endHit,
        Math.min(D - 0.5, pos),
        null,
        0.82,
        0.015,
        1.1,
        `Cú chốt ${endHit.name} kết về chủ âm ${prog.steps[0].roman} để hiện Logo/Tiêu đề.`,
        { keyOverride: tonicOv }
      );
      sfxCount++;
    }
  }

  // Blend personal library item ONLY if it fits the style's allowed roles (never force an unfitting SFX!)
  if (opts.preferAdded !== false && hasBoth && !lanes.some((l) => l.itemID.startsWith('my:'))) {
    const allowedBlendRoles: SoundRole[] = ['pad', 'texture'];
    if (policy.allowPulse) allowedBlendRoles.push('rhythm');
    if (policy.allowDrums) allowedBlendRoles.push('drumLoop');
    if (policy.sfx.allowClimaxHit) allowedBlendRoles.push('hit', 'drumHit');
    const addedPool = items.filter(
      (i) =>
        i.id.startsWith('my:') &&
        isKeyCompatible(i, key) &&
        !used.has(i.id) &&
        allowedBlendRoles.includes(soundRoleOf(i)) &&
        harmonicTierOf(i) !== 'chordal' &&
        styleKeywordScore(i, policy) >= 0
    );
    addedPool.slice(0, 1).forEach((cand) => {
      addLane(cand, climaxSec.start, Math.min(cand.duration, 6), 0.68, 0.25, 1.1, `Lớp hòa quyện từ kho riêng ${cand.pack}.`);
    });
  }

  const finalized = finalizeAndAutoMix(lanes, items, D, bpm, { style: resolvedStyle, preserveLocked: locked.length > 0 });
  const chordNames = formatChordProgressionNames(key, prog);
  const motifNote = heroMotif ? ` · Chủ đề: ${heroMotif.name}` : '';
  const refNote = ref ? ' · Bám bài mẫu' : '';
  const chordBadge = usedTwelveToneProgression ? `${chordNames} (${prog.viName})` : `${keyName(key)} · ${policy.viLabel}`;

  return {
    id: uid(),
    title: `${policy.viLabel} – ${pitchName(key.root)}${key.mode === 'minor' ? 'm' : ''}`,
    summary: `${usedTwelveToneProgression ? `Hòa âm ${chordNames} · ` : ''}${policy.viLabel}${motifNote}${refNote} · ${bpm} BPM · ${finalized.length} lớp (${sfxCount === 0 ? 'thuần nhạc không chèn SFX gắt' : `${sfxCount} điểm nhấn SFX`}).`,
    key,
    bpm,
    duration: D,
    sections,
    lanes: finalized,
    reverbPreset: policy.defaultReverb,
    chordProgression: chordBadge,
    engine: ref ? 'Rule Engine v4 · Reference' : `Rule Engine v4 · ${policy.viLabel}`,
    prompt,
  };
}

// MARK: - Video SFX Alignment & Offline Video Composer

export function alignVideoLayer(
  item: SoundItem,
  targetTime: number,
  alignment: string,
  requestedLength: number,
  videoDuration: number
): { offset: number; length: number | null; fadeIn: number | null; fadeOut: number | null } {
  const role = soundRoleOf(item);
  const effReq = requestedLength > 0.15 && requestedLength < item.duration - 0.05 ? requestedLength : item.duration;
  const a = alignment.toLowerCase();

  if (a === 'peak_at_end' || (a === 'auto' && role === 'riser')) {
    const peak = riserPeakOf(item);
    if (targetTime >= peak) {
      return { offset: Math.max(0, targetTime - peak), length: null, fadeIn: Math.min(1.2, peak * 0.25), fadeOut: null };
    }
    return { offset: 0, length: Math.min(item.duration, Math.max(0.8, targetTime)), fadeIn: 0.3, fadeOut: 0.25 };
  }
  if (a === 'center_on_cut' || (a === 'auto' && role === 'transition')) {
    const lead = transitionCenterOf(item);
    const off = Math.max(0, targetTime - lead);
    return { offset: off, length: effReq < item.duration - 0.05 ? effReq : null, fadeIn: 0.08, fadeOut: Math.min(1.2, effReq * 0.35) };
  }
  if (a === 'hit_at_start' || (a === 'auto' && (role === 'hit' || role === 'drumHit'))) {
    const off = Math.max(0, Math.min(Math.max(0, videoDuration - 0.25), targetTime));
    return { offset: off, length: effReq < item.duration - 0.05 ? effReq : null, fadeIn: null, fadeOut: effReq < item.duration - 0.05 ? Math.min(1.2, effReq * 0.35) : null };
  }
  const off = Math.max(0, targetTime);
  return { offset: off, length: effReq < item.duration - 0.05 ? effReq : null, fadeIn: Math.min(1.5, effReq * 0.2), fadeOut: Math.min(2.0, effReq * 0.25) };
}

export function filterPoolForVideoMode(items: SoundItem[], mode: VideoSFXMode): SoundItem[] {
  if (mode === 'sfxOnly') {
    const sfx = items.filter((i) => ['hit', 'drumHit', 'riser', 'transition', 'texture'].includes(soundRoleOf(i)));
    return sfx.length >= 4 ? sfx : items;
  }
  if (mode === 'sfxAndAmbience') {
    const pool = items.filter((i) => ['hit', 'drumHit', 'riser', 'transition', 'texture', 'pad'].includes(soundRoleOf(i)));
    return pool.length >= 4 ? pool : items;
  }
  return items;
}

export function composeOfflineVideoSFX(
  analysis: VideoAnalysis,
  items: SoundItem[],
  mode: VideoSFXMode,
  density: VideoSFXDensity,
  hint: string,
  preferAdded = true
): Arrangement {
  const D = analysis.duration;
  const pool = filterPoolForVideoMode(items, mode);
  const avgLuma = analysis.shots.reduce((s, x) => s + x.brightness, 0) / Math.max(1, analysis.shots.length);
  const avgMotion = analysis.shots.reduce((s, x) => s + x.motion, 0) / Math.max(1, analysis.shots.length);
  const isDark = avgLuma < 0.38;
  const isAction = avgMotion > 0.36;

  const key: MusicalKey = analysis.detectedMusicKey || { root: isDark || isAction ? 9 : 0, mode: isDark || isAction ? 'minor' : 'major' };
  const bpm = analysis.detectedMusicBPM || (isAction ? 120 : 95);
  const hasBoth = pool.some((i) => i.id.startsWith('my:')) && pool.some((i) => !i.id.startsWith('my:'));
  const loudOrig = analysis.hasAudio && analysis.meanAudioRMS > 0.09;

  const used = new Set<string>();
  const lanes: StackLane[] = [];

  function pick(roles: SoundRole[], maxDur?: number): SoundItem | null {
    let cands = pool.filter((i) => roles.includes(soundRoleOf(i)) && isKeyCompatible(i, key) && (!maxDur || i.duration <= maxDur + 0.2));
    if (cands.length === 0 && maxDur) cands = pool.filter((i) => roles.includes(soundRoleOf(i)) && isKeyCompatible(i, key));
    if (cands.length === 0) return null;
    const fresh = cands.filter((c) => !used.has(c.id));
    const working = fresh.length > 0 ? fresh : cands;
    const ranked = working
      .map((it) => ({
        it,
        sc: (preferAdded && hasBoth && it.id.startsWith('my:') ? 2.0 : 0) + Math.random() * 1.5,
      }))
      .sort((a, b) => b.sc - a.sc);
    used.add(ranked[0].it.id);
    return ranked[0].it;
  }

  function placeAligned(it: SoundItem, targetTime: number, alignment: string, maxLen: number | undefined, vol: number, reason: string) {
    const al = alignVideoLayer(it, targetTime, alignment, maxLen ?? it.duration, D);
    if (al.offset >= D - 0.15) return;
    let eff = Math.min(al.length ?? it.duration, D - al.offset);
    if (maxLen) eff = Math.min(eff, maxLen);
    if (eff < 0.2) return;
    const prefix = it.id.startsWith('my:') && !reason.includes(it.pack) ? `[${it.pack}] ` : '';
    lanes.push({
      id: uid(),
      itemID: it.id,
      offset: Math.round(al.offset * 100) / 100,
      volume: vol,
      muted: false,
      length: eff < it.duration - 0.05 ? Math.round(eff * 100) / 100 : null,
      fadeIn: al.fadeIn ? Math.min(al.fadeIn, eff * 0.5) : null,
      fadeOut: al.fadeOut ? Math.min(al.fadeOut, eff * 0.5) : null,
      note: prefix + reason,
    });
  }

  if (mode === 'sfxAndAmbience' || mode === 'fullScoreAndSFX') {
    const bed = pick(['pad', 'texture']);
    if (bed) {
      placeAligned(bed, 0, 'bed', D, loudOrig ? 0.34 : 0.5, `Lớp không gian nền (${bed.name}) theo bối cảnh video.`);
    }
  }

  if (mode === 'fullScoreAndSFX') {
    for (const s of analysis.shots) {
      if (s.end - s.start >= 3.5) {
        const loop = s.motion >= 0.4 ? pick(['drumLoop', 'rhythm']) : pick(['melody']);
        if (loop) {
          placeAligned(loop, s.start, 'bed', s.end - s.start, loudOrig ? 0.42 : 0.65, `Lớp nhạc/nhịp theo năng lượng Cảnh ${s.index}.`);
        }
      }
    }
  }

  const maxEv = density === 'subtle' ? 6 : density === 'balanced' ? 12 : 20;
  const minSpace = density === 'cinematic' ? 0.65 : density === 'balanced' ? 1.1 : 1.7;
  const prio = (e: VideoEvent) =>
    (e.kind === 'titleCard' ? 3 : e.kind === 'flash' ? 2.5 : e.kind === 'cut' ? 1.8 : 1.5) + e.strength;

  const chosenEvents: VideoEvent[] = [];
  for (const ev of [...analysis.events].sort((a, b) => prio(b) - prio(a))) {
    if (chosenEvents.length >= maxEv) break;
    if (!chosenEvents.some((x) => Math.abs(x.time - ev.time) < minSpace)) chosenEvents.push(ev);
  }
  chosenEvents.sort((a, b) => a.time - b.time);

  if (chosenEvents.length === 0 && D >= 3) {
    chosenEvents.push({ id: uid(), time: Math.round(D * 0.5 * 10) / 10, kind: 'motionPeak', strength: 0.75, detail: 'Điểm nhấn giữa video' });
    chosenEvents.push({ id: uid(), time: Math.max(1, D - 1.5), kind: 'cut', strength: 0.85, detail: 'Điểm chốt cuối video' });
  }

  let risers = 0;
  const maxRisers = density === 'subtle' ? 1 : density === 'balanced' ? 2 : 4;

  for (const ev of chosenEvents) {
    if ((ev.kind === 'titleCard' || ev.kind === 'flash' || (ev.kind === 'cut' && ev.strength >= 0.72)) && risers < maxRisers && ev.time >= 1.5) {
      const r = pick(['riser'], Math.min(6, ev.time));
      if (r) {
        placeAligned(r, ev.time, 'peak_at_end', undefined, 0.78, `Riser dâng đỉnh trúng mốc ${formatTimePrecise(ev.time)} (${ev.detail}).`);
        risers++;
      }
    }
    if (ev.kind === 'titleCard' || ev.kind === 'flash') {
      const h = pick(['hit', 'drumHit'], 5.5);
      if (h) placeAligned(h, ev.time, 'hit_at_start', 4.0, 0.9, `Hit/Boom nhấn đúng khung hình tại ${formatTimePrecise(ev.time)}.`);
    } else {
      const tr = pick(['transition', 'drumHit', 'hit'], 4.5);
      if (tr) {
        const align = soundRoleOf(tr) === 'transition' ? 'center_on_cut' : 'hit_at_start';
        placeAligned(tr, ev.time, align, 3.2, 0.74, `SFX khớp chuyển cảnh/chuyển động tại ${formatTimePrecise(ev.time)}.`);
      }
    }
  }

  if (lanes.length === 0 && items.length > 0) {
    analysis.shots.slice(0, 3).forEach((s, i) => {
      placeAligned(items[i % items.length], s.start, 'bed', s.end - s.start, 0.65, `Lớp âm cho Cảnh ${s.index}.`);
    });
  }

  lanes.sort((a, b) => a.offset - b.offset);

  return {
    id: uid(),
    title: `SFX Video · ${analysis.fileName}`,
    summary: `Đã nhận dạng ${analysis.overviewSummary} và đặt ${lanes.length} lớp SFX khớp khung hình.`,
    key,
    bpm,
    duration: D,
    sections: analysis.shots.slice(0, 10).map((s) => ({
      id: s.id,
      name: `Cảnh ${s.index}`,
      start: s.start,
      end: s.end,
      energy: Math.max(0.2, Math.min(1, 0.25 + s.motion * 0.75)),
      description: s.viTags.join(', ') || 'Cảnh quay',
    })),
    lanes,
    engine: 'Offline Video AI',
    prompt: hint || `Phân tích video ${analysis.fileName}`,
  };
}

// MARK: - Smart Role-Balanced Catalog Retrieval & Studio Cloud AI Prompts

function buildCatalog(
  items: SoundItem[],
  maxItems = 260,
  queryOpts?: { prompt?: string; style?: ComposeStyle; targetKey?: MusicalKey | null; targetBpm?: number; preferAdded?: boolean }
): { json: string; map: Map<string, SoundItem> } {
  const intent = queryOpts?.prompt ? parsePromptIntent(queryOpts.prompt) : null;
  const wantTags = new Set<string>();
  if (intent) {
    if (intent.action || intent.epic) ['action', 'epic', 'cinematic', 'impact', 'drums', 'pulse'].forEach((t) => wantTags.add(t));
    if (intent.sad || intent.calm || intent.romantic) ['calm', 'warm', 'emotional', 'piano', 'strings', 'airy'].forEach((t) => wantTags.add(t));
    if (intent.happy) ['bright', 'hopeful', 'warm', 'airy'].forEach((t) => wantTags.add(t));
    if (intent.horror || intent.tense) ['dark', 'eerie', 'tense', 'low', 'clock'].forEach((t) => wantTags.add(t));
    if (intent.modern) ['modern', 'electronic', 'synth', 'pulse'].forEach((t) => wantTags.add(t));
    if (intent.minimal) ['minimal', 'calm', 'warm'].forEach((t) => wantTags.add(t));
  }
  if (queryOpts?.style === 'modern') ['modern', 'electronic', 'synth', 'pulse'].forEach((t) => wantTags.add(t));
  if (queryOpts?.style === 'emotional') ['emotional', 'piano', 'strings', 'warm'].forEach((t) => wantTags.add(t));
  if (queryOpts?.style === 'tension') ['tense', 'dark', 'eerie', 'clock'].forEach((t) => wantTags.add(t));

  let pool: SoundItem[];
  if (items.length <= maxItems) {
    pool = items;
  } else {
    // Score every item across the entire 4,000+ library and fill balanced per-role quotas with diversity jitter
    const scoredByRole = new Map<SoundRole, Array<{ it: SoundItem; sc: number }>>();
    const allRoles: SoundRole[] = ['pad', 'melody', 'rhythm', 'drumLoop', 'hit', 'drumHit', 'riser', 'transition', 'texture'];
    for (const r of allRoles) scoredByRole.set(r, []);

    const targetBpm = queryOpts?.targetBpm ?? intent?.bpm ?? 120;
    for (const it of items) {
      const role = soundRoleOf(it);
      const tags = soundTagsOf(it);
      let sc = Math.random() * 2.2; // Fresh variety every generation!
      for (const tg of tags) {
        if (wantTags.has(tg)) sc += 2.4;
      }
      if (queryOpts?.targetKey && isKeyCompatible(it, queryOpts.targetKey)) sc += 1.6;
      if (it.bpm) {
        const rate = computeBpmSyncRate(it.bpm, targetBpm);
        if (Math.abs(rate - 1) < 0.02) sc += 1.8;
        else if (rate !== 1) sc += 0.9;
      }
      if (queryOpts?.preferAdded && it.id.startsWith('my:')) sc += 1.5;
      scoredByRole.get(role)!.push({ it, sc });
    }

    const quotas: Record<SoundRole, number> = {
      pad: Math.round(maxItems * 0.15),
      melody: Math.round(maxItems * 0.16),
      rhythm: Math.round(maxItems * 0.15),
      drumLoop: Math.round(maxItems * 0.1),
      hit: Math.round(maxItems * 0.1),
      drumHit: Math.round(maxItems * 0.08),
      riser: Math.round(maxItems * 0.09),
      transition: Math.round(maxItems * 0.09),
      texture: Math.round(maxItems * 0.08),
    };

    const chosen: SoundItem[] = [];
    const seen = new Set<string>();
    for (const r of allRoles) {
      const list = scoredByRole.get(r)!.sort((a, b) => b.sc - a.sc);
      // Ensure user_added items get fair representation inside each role
      const added = list.filter((x) => x.it.id.startsWith('my:'));
      const mult = list.filter((x) => !x.it.id.startsWith('my:'));
      const q = quotas[r];
      const addTake = Math.min(added.length, Math.ceil(q * 0.45));
      const multTake = Math.min(mult.length, q - addTake);
      for (const x of [...mult.slice(0, multTake), ...added.slice(0, addTake)]) {
        if (!seen.has(x.it.id)) {
          seen.add(x.it.id);
          chosen.push(x.it);
        }
      }
    }
    // Top up remaining slots with highest scoring unused items
    if (chosen.length < maxItems) {
      const leftovers = allRoles
        .flatMap((r) => scoredByRole.get(r)!)
        .filter((x) => !seen.has(x.it.id))
        .sort((a, b) => b.sc - a.sc);
      for (const x of leftovers.slice(0, maxItems - chosen.length)) {
        chosen.push(x.it);
      }
    }
    pool = chosen;
  }

  const map = new Map<string, SoundItem>();
  const rows = pool.map((it, idx) => {
    const id = `s${idx + 1}`;
    map.set(id, it);
    const roots = availableRoots(it);
    const row: Record<string, unknown> = {
      id,
      name: it.name,
      pack: it.pack,
      source: it.id.startsWith('my:') ? 'user_added' : 'multiply',
      role: roleLabel(soundRoleOf(it)),
      harmonic_tier: harmonicTierOf(it),
      band: freqBandOf(it),
      tonality: it.tonality,
      duration: Math.round(it.duration * 10) / 10,
      tags: soundTagsOf(it),
    };
    if (it.profile) {
      row.peak_time = it.profile.peakTime;
      row.brightness = it.profile.brightness;
      row.bass = it.profile.bassWeight;
      row.density = it.profile.density;
    }
    if (roots.length === 1) {
      row.fixed_key = `${pitchName(roots[0])} ${it.tonality === 'minor' ? 'minor' : 'major'}`;
    }
    if (it.bpm) row.bpm = it.bpm;
    if (it.isOneShot) row.one_shot = true;
    return row;
  });
  return { json: JSON.stringify(rows), map };
}

function stripCodeFences(raw: string): string {
  let s = raw.trim();
  if (s.startsWith('```')) {
    const nl = s.indexOf('\n');
    if (nl !== -1) s = s.slice(nl + 1);
    const end = s.lastIndexOf('```');
    if (end !== -1) s = s.slice(0, end);
  }
  const b1 = s.indexOf('{');
  const b2 = s.lastIndexOf('}');
  if (b1 !== -1 && b2 > b1) s = s.slice(b1, b2 + 1);
  return s;
}

const MUSIC_SYSTEM_PROMPT = `You are a world-class film composer & re-recording mixing engineer inside TNDP x FCXPVN x Multiplysound.
You craft expressive, dynamic, studio-mixed film cues by layering pre-recorded sounds from the user's libraries ("multiply" 12-key packs + "user_added" personal folders).

COMPOSITION & CREATIVITY CRAFT:
1. BAR-GRID ARCHITECTURE (4/4): Pick ONE musical key (key_root + key_mode) and ONE bpm. Align major section changes, rhythmic loops, and climax drops to exact 4/4 bars (1 bar = 4 * 60 / bpm seconds).
2. DYNAMIC CONTRAST & BREATH: Great film music is NEVER flat! Build a vivid emotional arc: sparse atmospheric Intro -> developing Motif -> optional Breakdown/Quiet Breath (drop drums & pads 1 beat before a huge Hit!) -> soaring Climax -> resonant Outro/Tag.
3. FREQUENCY & ROLE SEPARATION: Check each sound's "band" (sub_low, mid_warm, mid_high, full, air). NEVER stack two busy melodies or two sub_low bass/drum loops simultaneously without separating them. Use pan (-0.4 to +0.4) to place counter-melodies & textures left/right while keeping bass, drums, and big hits centered (pan: 0).
4. STUDIO DSP MIX PARAMS per layer:
   - "pan": -0.5..+0.5 (0 for drums/bass/hits; +/-0.2..0.35 for melodies, transitions, textures)
   - "hpf_hz": high-pass cutoff (e.g. 120–240 Hz on pads/melodies/risers/textures so they never muddy the bass; 0 for sub/drums/booms)
   - "lpf_hz": optional low-pass cutoff (e.g. 4000–7500 Hz to make intro pads warm and intimate)
   - "reverb_send": 0.05..0.45 (glues disparate library samples into one cohesive acoustic room)
   - "duck_by_impacts": true on beds/melodies so Hits & Booms punch through cleanly
5. RISERS & TRANSITIONS: Risers peak at the VERY END of the file! Place risers so start + duration == exact Hit/Climax bar start, and NEVER trim risers.
6. MULTI-LIBRARY & LOCKED TRACKS: Actively weave "user_added" and "multiply" packs when both exist. If LOCKED_TRACKS are provided, DO NOT duplicate them; instead arrange fresh complementary layers that harmonize and interact creatively around those locked tracks!
7. Use 7–15 thoughtfully placed layers. Write title, summary, sections, and layer reasons in vivid VIETNAMESE.

Return ONLY valid JSON:
{"title":"...","summary":"...","key_root":"A","key_mode":"minor","bpm":120,"duration":30,"reverb_preset":"room|hall|cavern","sections":[{"name":"Mở màn","start":0,"end":8,"energy":0.35,"description":"..."}],"layers":[{"sound_id":"s1","start":0,"length":16,"volume":0.55,"fade_in":1.5,"fade_out":2.0,"pan":-0.2,"hpf_hz":130,"lpf_hz":0,"reverb_send":0.28,"duck_by_impacts":true,"reason":"..."}]}`;

const VIDEO_SYSTEM_PROMPT = `You are an award-winning film sound designer inside TNDP x FCXPVN x Multiplysound. Analyze the video shots, keyframes, and exact cut/motion/flash/title timestamps, and place frame-accurate SFX layers.
Alignment rules for each layer:
- "hit_at_start": Hits, Booms, Clicks start RIGHT ON target_time.
- "peak_at_end": Risers end RIGHT ON target_time (app computes offset = target_time - duration).
- "center_on_cut": Whooshes, Transitions sweep across target_time.
- "bed": Ambience, Drones, Music start at target_time for length seconds.
Actively blend "user_added" and "multiply" packs when both exist. Write title, summary, sections, and reasons in vivid VIETNAMESE citing exact timestamps.
Return ONLY valid JSON:
{"title":"...","summary":"...","key_root":"A","key_mode":"minor","bpm":120,"sections":[{"name":"Cảnh 1","start":0,"end":4.0,"energy":0.4,"description":"..."}],"layers":[{"sound_id":"s1","target_time":4.0,"alignment":"center_on_cut","length":2.0,"volume":0.75,"fade_in":0.1,"fade_out":0.5,"reason":"..."}]}`;

export function normalizeDeepSeekKey(raw: string, baseURL = ''): string {
  const s = raw.trim().replace(/^["'`]|["'`]$/g, '').replace(/^bearer\s+/i, '').trim();
  const m = s.match(/sk-[A-Za-z0-9_-]{20,}/);
  if (m) return m[0];
  const isOfficial = !baseURL.trim() || baseURL.toLowerCase().includes('api.deepseek.com');
  if (isOfficial && /^[0-9a-fA-F]{32}$/.test(s)) return `sk-${s.toLowerCase()}`;
  return s;
}

export function normalizeOpenAIKey(raw: string): string {
  const s = raw.trim().replace(/^["'`]|["'`]$/g, '').replace(/^bearer\s+/i, '').trim();
  for (const re of [/sk-proj-[A-Za-z0-9_-]{20,}/, /sk-svcacct-[A-Za-z0-9_-]{20,}/, /sk-[A-Za-z0-9_-]{20,}/]) {
    const m = s.match(re);
    if (m) return m[0];
  }
  return s;
}

export async function callOpenAIChat(opts: {
  apiKey: string;
  model: string;
  baseURL?: string;
  system: string;
  userText: string;
  visionImages?: Array<{ label: string; base64: string }>;
}): Promise<{ text: string; usage?: TokenUsage }> {
  const key = normalizeOpenAIKey(opts.apiKey);
  let base = (opts.baseURL || '').trim() || (key.startsWith('sk-or-') ? 'https://openrouter.ai/api/v1' : 'https://api.openai.com/v1');
  base = base.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
  if (base.toLowerCase() === 'https://api.openai.com') base += '/v1';

  const shortModel = opts.model.toLowerCase().split('/').pop() || '';
  const isReasoning = /^(o1|o3|o4|gpt-5|gpt-6)/.test(shortModel);

  const userContent: unknown =
    opts.visionImages && opts.visionImages.length > 0
      ? [
          { type: 'text', text: 'VIDEO KEYFRAMES:' },
          ...opts.visionImages.flatMap((img) => [
            { type: 'text', text: img.label },
            { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${img.base64}`, detail: 'low' } },
          ]),
          { type: 'text', text: opts.userText },
        ]
      : opts.userText;

  const makeBody = (compatFallback: boolean) => {
    const b: Record<string, unknown> = {
      model: opts.model,
      messages: [
        { role: isReasoning && !compatFallback ? 'developer' : 'system', content: opts.system },
        { role: 'user', content: compatFallback ? opts.userText : userContent },
      ],
    };
    if (!compatFallback) {
      b.response_format = { type: 'json_object' };
      b.max_completion_tokens = isReasoning ? 16384 : 8192;
      if (isReasoning) b.reasoning_effort = 'low';
      else b.temperature = 0.85;
    } else {
      b.max_tokens = 8192;
    }
    return b;
  };

  let resp = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(makeBody(false)),
  });
  if (resp.status === 400 || resp.status === 422) {
    resp = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(makeBody(true)),
    });
  }
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(json?.error?.message || `OpenAI HTTP ${resp.status}`);
  }
  const text = json?.choices?.[0]?.message?.content || '';
  if (!text.trim()) throw new Error('Phản hồi ChatGPT rỗng');
  const u = json?.usage;
  return {
    text,
    usage: u ? { prompt: u.prompt_tokens || 0, output: u.completion_tokens || 0, total: u.total_tokens || 0 } : undefined,
  };
}

export async function callDeepSeekChat(opts: {
  apiKey: string;
  model: string;
  baseURL?: string;
  thinking?: boolean;
  system: string;
  userText: string;
}): Promise<{ text: string; usage?: TokenUsage }> {
  const key = normalizeDeepSeekKey(opts.apiKey, opts.baseURL);
  let base = (opts.baseURL || '').trim() || (key.startsWith('sk-or-') ? 'https://openrouter.ai/api/v1' : 'https://api.deepseek.com');
  base = base.replace(/\/+$/, '').replace(/\/(v1\/)?chat\/completions$/i, '');

  const isV4 = opts.model.toLowerCase().includes('flash') || opts.model.toLowerCase().includes('v4');
  const body: Record<string, unknown> = {
    model: opts.model,
    messages: [
      { role: 'system', content: opts.system },
      { role: 'user', content: opts.userText },
    ],
    response_format: { type: 'json_object' },
    max_tokens: isV4 ? 16384 : 8192,
  };
  if (isV4) body.thinking = { type: opts.thinking ? 'enabled' : 'disabled' };
  if (!opts.thinking && !opts.model.includes('reasoner')) body.temperature = 0.9;

  let resp = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (resp.status === 404 && !base.endsWith('/v1')) {
    resp = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  if (resp.status === 400 || resp.status === 422) {
    delete body.thinking;
    delete body.response_format;
    resp = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(json?.error?.message || `DeepSeek HTTP ${resp.status}`);
  }
  const text = json?.choices?.[0]?.message?.content || '';
  if (!text.trim()) throw new Error('Phản hồi DeepSeek rỗng');
  const u = json?.usage;
  return {
    text,
    usage: u ? { prompt: u.prompt_tokens || 0, output: u.completion_tokens || 0, total: u.total_tokens || 0 } : undefined,
  };
}

export async function callGeminiChat(opts: {
  apiKey: string;
  model: string;
  system: string;
  userText: string;
  visionImages?: Array<{ label: string; base64: string }>;
}): Promise<{ text: string; usage?: TokenUsage }> {
  const key = opts.apiKey.trim();
  const model = opts.model || 'gemini-2.5-flash';
  const parts: Array<Record<string, unknown>> = [];
  if (opts.visionImages && opts.visionImages.length > 0) {
    for (const img of opts.visionImages) {
      parts.push({ text: img.label });
      parts.push({ inlineData: { mimeType: 'image/jpeg', data: img.base64 } });
    }
  }
  parts.push({ text: opts.userText });

  const resp = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: opts.system }] },
        contents: [{ role: 'user', parts }],
        generationConfig: { temperature: 0.9, responseMimeType: 'application/json' },
      }),
    }
  );
  const json = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(json?.error?.message || `Gemini HTTP ${resp.status}`);
  }
  const candParts: Array<{ text?: string; thought?: boolean }> = json?.candidates?.[0]?.content?.parts || [];
  const text = candParts
    .filter((p) => !p.thought)
    .map((p) => p.text || '')
    .join('');
  if (!text.trim()) throw new Error('Phản hồi Gemini rỗng');
  const u = json?.usageMetadata;
  return {
    text,
    usage: u
      ? {
          prompt: u.promptTokenCount || 0,
          output: u.candidatesTokenCount || 0,
          total: u.totalTokenCount || 0,
        }
      : undefined,
  };
}

export async function composeCloudMusic(opts: {
  provider: 'openai' | 'deepseek' | 'gemini';
  apiKey: string;
  model: string;
  baseURL?: string;
  thinking?: boolean;
  prompt: string;
  duration: number;
  forcedKey?: MusicalKey | null;
  forcedBPM?: number | null;
  style?: ComposeStyle;
  lockedLanes?: StackLane[];
  referenceAnalysis?: ReferenceAnalysis | null;
  preferAdded: boolean;
  systemAppend?: string;
  items: SoundItem[];
}): Promise<Arrangement> {
  const { json: catJSON, map } = buildCatalog(opts.items, 260, {
    prompt: opts.prompt,
    style: opts.style,
    targetKey: opts.forcedKey,
    targetBpm: opts.forcedBPM ?? undefined,
    preferAdded: opts.preferAdded,
  });
  const addedPacks = Array.from(new Set(opts.items.filter((i) => i.id.startsWith('my:')).map((i) => i.pack)));
  const hasMult = opts.items.some((i) => !i.id.startsWith('my:'));

  const styleDirections: Record<ComposeStyle, string> = {
    auto: '',
    cinematic: 'STYLE: Cinematic Trailer/Film Score — dramatic contrast, pre-drop breath, huge climax impact, lush Hall/Cavern reverb.',
    modern: 'STYLE: Modern Electronic/Tech Groove — tight rhythmic pulse, clean transient punch, crisp Room reverb, minimal mud.',
    emotional: 'STYLE: Emotional Storytelling — intimate piano/strings/warm pads, spacious phrasing, gentle rises, expressive reverb.',
    tension: 'STYLE: Dark Suspense/Thriller — eerie drones, ticking/clock textures, slow tension build, deep sub-impacts.',
    minimal: 'STYLE: Minimal Clean Underscore — restrained 5–8 layers, voice-over friendly (keep mid-high uncluttered), warm LPF on pads.',
  };

  let constraints = `Target duration: ${Math.round(opts.duration)} seconds.`;
  if (opts.forcedKey) constraints += ` Key MUST be ${pitchName(opts.forcedKey.root)} ${opts.forcedKey.mode}.`;
  if (opts.forcedBPM) constraints += ` BPM MUST be ${opts.forcedBPM}.`;
  if (opts.style && opts.style !== 'auto') constraints += ` ${styleDirections[opts.style]}`;
  if (opts.referenceAnalysis?.sections && opts.referenceAnalysis.sections.length >= 2) {
    const refSec = opts.referenceAnalysis.sections
      .map((s) => `${s.name} [${s.start}s-${s.end}s energy=${Math.round(s.energy * 100)}%]`)
      .join(', ');
    constraints += ` REFERENCE TRACK ARC TO MIRROR: key=${keyName(opts.referenceAnalysis.key)}, bpm=${opts.referenceAnalysis.bpm ?? 120}, sections=[${refSec}].`;
  }
  constraints += ` HARMONY RULE (CRITICAL): NEVER overlap two DIFFERENT "harmonic_tier": "chordal" items at the same time — develop ONE Hero Motif across sections supported by "pedal" drones and "atonal" drums/SFX!`;
  if (addedPacks.length > 0 && hasMult && opts.preferAdded) {
    constraints += ` MULTI-LIBRARY BLEND (MANDATORY): Weave 2–5 layers from user_added packs [${addedPacks.join(', ')}] together with multiply packs!`;
  }

  let lockedBlock = '';
  const locked = (opts.lockedLanes || []).map((l) => ({ ...l, locked: true }));
  if (locked.length > 0) {
    const byID = new Map(opts.items.map((i) => [i.id, i]));
    const summary = locked
      .map((l) => {
        const it = byID.get(l.itemID);
        return `- [${formatTimePrecise(l.offset)}] ${it?.name || l.itemID} (role=${it ? soundRoleOf(it) : 'unknown'}, dur=${it ? it.duration.toFixed(1) : '?'}s)`;
      })
      .join('\n');
    lockedBlock = `\n\nLOCKED_TRACKS (ALREADY IN TIMELINE — KEEP THESE, DO NOT REPEAT THEM; COMPOSE COMPLEMENTARY LAYERS AROUND THEM):\n${summary}`;
  }

  const userText = `USER DESCRIPTION:\n"""${opts.prompt}"""\n\nCONSTRAINTS: ${constraints}${lockedBlock}\n\nSOUND CATALOG (JSON):\n${catJSON}`;
  const system = opts.systemAppend ? `${MUSIC_SYSTEM_PROMPT}\n\n${opts.systemAppend}` : MUSIC_SYSTEM_PROMPT;

  const res =
    opts.provider === 'openai'
      ? await callOpenAIChat({ apiKey: opts.apiKey, model: opts.model, baseURL: opts.baseURL, system, userText })
      : opts.provider === 'deepseek'
      ? await callDeepSeekChat({ apiKey: opts.apiKey, model: opts.model, baseURL: opts.baseURL, thinking: opts.thinking, system, userText })
      : await callGeminiChat({ apiKey: opts.apiKey, model: opts.model, system, userText });

  const plan = JSON.parse(stripCodeFences(res.text));
  const root = parsePitchClass(String(plan.key_root || 'A')) ?? 9;
  const key: MusicalKey = opts.forcedKey || {
    root,
    mode: String(plan.key_mode || 'minor').toLowerCase().startsWith('maj') ? 'major' : 'minor',
  };
  const bpm = opts.forcedBPM || Number(plan.bpm) || 120;
  const D = opts.duration;

  const rawLanes: StackLane[] = [...locked];
  for (const l of plan.layers || []) {
    const it = map.get(String(l.sound_id || l.id || ''));
    if (!it) continue;
    const start = Math.max(0, Number(l.start ?? l.offset ?? 0));
    if (start >= D - 0.2) continue;
    const rate = canPitchFreeStretch(it) && it.bpm ? computeBpmSyncRate(it.bpm, bpm, it) : 1.0;
    const scaledDur = it.duration / rate;
    let eff = Number(l.length ?? scaledDur) || scaledDur;
    eff = Math.min(eff, scaledDur, D - start);
    if (eff < 0.25) continue;
    rawLanes.push({
      id: uid(),
      itemID: it.id,
      offset: Math.round(start * 100) / 100,
      volume: Math.max(0.1, Math.min(1.15, Number(l.volume ?? 0.75))),
      muted: false,
      length: eff < scaledDur - 0.05 ? Math.round(eff * 100) / 100 : null,
      fadeIn: Number(l.fade_in) > 0 ? Math.min(Number(l.fade_in), eff * 0.5) : null,
      fadeOut: Number(l.fade_out) > 0 ? Math.min(Number(l.fade_out), eff * 0.5) : null,
      pan: l.pan != null && Number.isFinite(Number(l.pan)) ? Math.max(-1, Math.min(1, Number(l.pan))) : undefined,
      hpfHz: Number(l.hpf_hz) >= 25 ? Number(l.hpf_hz) : undefined,
      lpfHz: Number(l.lpf_hz) >= 300 && Number(l.lpf_hz) <= 18500 ? Number(l.lpf_hz) : undefined,
      reverbSend: l.reverb_send != null && Number.isFinite(Number(l.reverb_send)) ? Math.max(0, Math.min(1, Number(l.reverb_send))) : undefined,
      duckByImpacts: typeof l.duck_by_impacts === 'boolean' ? l.duck_by_impacts : undefined,
      playbackRate: Math.abs(rate - 1) > 0.005 ? rate : undefined,
      note: String(l.reason || l.note || ''),
    });
  }
  if (rawLanes.length === 0) throw new Error('AI không trả về lớp âm thanh hợp lệ');

  const lanes = finalizeAndAutoMix(rawLanes, opts.items, D, bpm, {
    style: opts.style,
    preserveLocked: locked.length > 0,
  });

  const rawRev = String(plan.reverb_preset || '').toLowerCase();
  const reverbPreset: ReverbPreset =
    rawRev === 'none' || rawRev === 'room' || rawRev === 'hall' || rawRev === 'cavern'
      ? (rawRev as ReverbPreset)
      : parsePromptIntent(opts.prompt).recommendedReverb;

  const enginePrefix = opts.provider === 'openai' ? 'ChatGPT' : opts.provider === 'deepseek' ? 'DeepSeek' : 'Gemini';
  return {
    id: uid(),
    title: String(plan.title || 'Bản phối AI'),
    summary: String(plan.summary || ''),
    key,
    bpm,
    duration: D,
    sections: (plan.sections || []).map((s: Record<string, unknown>) => ({
      id: uid(),
      name: String(s.name || 'Đoạn'),
      start: Math.max(0, Number(s.start || 0)),
      end: Math.min(D, Number(s.end || D)),
      energy: Math.max(0, Math.min(1, Number(s.energy ?? 0.5))),
      description: String(s.description || ''),
    })),
    lanes,
    reverbPreset,
    engine: `${enginePrefix} · ${opts.model} · Auto-Mix`,
    prompt: opts.prompt,
    tokenUsage: res.usage,
  };
}

export async function composeCloudVideoSFX(opts: {
  provider: 'openai' | 'deepseek' | 'gemini';
  apiKey: string;
  model: string;
  baseURL?: string;
  thinking?: boolean;
  analysis: VideoAnalysis;
  mode: VideoSFXMode;
  density: VideoSFXDensity;
  hint: string;
  preferAdded: boolean;
  systemAppend?: string;
  items: SoundItem[];
}): Promise<Arrangement> {
  const pool = filterPoolForVideoMode(opts.items, opts.mode);
  const { json: catJSON, map } = buildCatalog(pool, 260, {
    prompt: `${opts.hint || ''} ${(opts.analysis.dominantViTags || []).join(' ')}`,
    targetKey: opts.analysis.detectedMusicKey,
    targetBpm: opts.analysis.detectedMusicBPM,
    preferAdded: opts.preferAdded,
  });
  const a = opts.analysis;

  const reportLines: string[] = [
    `VIDEO: "${a.fileName}" | DURATION: ${a.duration.toFixed(2)}s | ${a.width}x${a.height} @ ${a.fps.toFixed(1)}fps`,
    `MODE: ${opts.mode} | DENSITY: ${opts.density}`,
    `SHOTS (${a.shots.length}):`,
    ...a.shots.map(
      (s) => `- Shot #${s.index} [${s.start.toFixed(2)}s -> ${s.end.toFixed(2)}s]: tags=[${s.viTags.join(', ')}] motion=${Math.round(s.motion * 100)}% luma=${Math.round(s.brightness * 100)}%`
    ),
    `DETECTED SYNC EVENTS (${a.events.length}):`,
    ...a.events.slice(0, 32).map((e) => `- t=${e.time.toFixed(2)}s | ${e.kind} | strength=${Math.round(e.strength * 100)}% | ${e.detail}`),
  ];
  if (opts.hint.trim()) reportLines.push(`USER HINT: """${opts.hint.trim()}"""`);
  reportLines.push(`\nSOUND CATALOG (JSON):\n${catJSON}`);

  const visionImages = a.shots
    .filter((s) => !!s.jpegBase64)
    .slice(0, 8)
    .map((s) => ({
      label: `[Shot #${s.index} at t=${s.keyframeTime.toFixed(2)}s]`,
      base64: s.jpegBase64!,
    }));

  const system = opts.systemAppend ? `${VIDEO_SYSTEM_PROMPT}\n\n${opts.systemAppend}` : VIDEO_SYSTEM_PROMPT;
  const userText = reportLines.join('\n');

  const res =
    opts.provider === 'openai'
      ? await callOpenAIChat({ apiKey: opts.apiKey, model: opts.model, baseURL: opts.baseURL, system, userText, visionImages })
      : opts.provider === 'deepseek'
      ? await callDeepSeekChat({ apiKey: opts.apiKey, model: opts.model, baseURL: opts.baseURL, thinking: opts.thinking, system, userText })
      : await callGeminiChat({ apiKey: opts.apiKey, model: opts.model, system, userText, visionImages });

  const plan = JSON.parse(stripCodeFences(res.text));
  const root = parsePitchClass(String(plan.key_root || 'A')) ?? (a.detectedMusicKey?.root ?? 9);
  const key: MusicalKey = {
    root,
    mode: String(plan.key_mode || 'minor').toLowerCase().startsWith('maj') ? 'major' : 'minor',
  };
  const bpm = Number(plan.bpm) || a.detectedMusicBPM || 120;
  const D = a.duration;

  const lanes: StackLane[] = [];
  for (const l of plan.layers || []) {
    const it = map.get(String(l.sound_id || l.id || ''));
    if (!it) continue;
    const al = alignVideoLayer(
      it,
      Number(l.target_time ?? l.start ?? 0),
      String(l.alignment || 'auto'),
      Number(l.length ?? it.duration),
      D
    );
    if (al.offset >= D - 0.15) continue;
    const eff = Math.min(al.length ?? it.duration, D - al.offset);
    if (eff < 0.2) continue;
    lanes.push({
      id: uid(),
      itemID: it.id,
      offset: Math.round(al.offset * 100) / 100,
      volume: Math.max(0.08, Math.min(1.15, Number(l.volume ?? 0.78))),
      muted: false,
      length: eff < it.duration - 0.05 ? Math.round(eff * 100) / 100 : null,
      fadeIn: Number(l.fade_in) > 0 ? Number(l.fade_in) : al.fadeIn,
      fadeOut: Number(l.fade_out) > 0 ? Number(l.fade_out) : al.fadeOut,
      note: String(l.reason || l.note || ''),
    });
  }
  if (lanes.length === 0) throw new Error('AI không trả về lớp SFX hợp lệ');
  lanes.sort((a, b) => a.offset - b.offset);

  const enginePrefix =
    opts.provider === 'openai'
      ? visionImages.length > 0
        ? 'ChatGPT Vision'
        : 'ChatGPT'
      : opts.provider === 'deepseek'
      ? 'DeepSeek'
      : 'Gemini Vision';

  return {
    id: uid(),
    title: String(plan.title || `SFX Video · ${a.fileName}`),
    summary: String(plan.summary || ''),
    key,
    bpm,
    duration: D,
    sections: (plan.sections || []).map((s: Record<string, unknown>) => ({
      id: uid(),
      name: String(s.name || 'Cảnh'),
      start: Math.max(0, Number(s.start || 0)),
      end: Math.min(D, Number(s.end || D)),
      energy: Math.max(0, Math.min(1, Number(s.energy ?? 0.5))),
      description: String(s.description || ''),
    })),
    lanes,
    engine: `${enginePrefix} · ${opts.model}`,
    prompt: opts.hint || a.fileName,
    tokenUsage: res.usage,
  };
}

export { PITCH_NAMES, effectiveLaneLength };
