import {
  Arrangement,
  ArrangementSection,
  anyPath,
  availableRoots,
  ComposeStyle,
  keyName,
  MusicalKey,
  parsePitchClass,
  pitchName,
  ReverbPreset,
  SoundItem,
  StackLane,
} from './models';
import {
  parsePromptIntent,
  PromptIntent,
  riserPeakOf,
  soundRoleOf,
} from './composer';
import { PHRASING_AND_ORCHESTRATION_RULES, STUDIO_MIXING_MATRIX } from './musicRules';

export type StemRole = 'drums' | 'bass' | 'melody' | 'pad' | 'vocals' | 'fx' | 'full';

export interface StemEntry {
  item: SoundItem;
  role: StemRole;
  viRoleLabel: string;
}

export interface StemKit {
  id: string;
  name: string;
  folderPath: string;
  pack: string;
  duration: number;
  bpm: number;
  key: MusicalKey;
  stems: StemEntry[];
  fullMixItem?: SoundItem;
  hasDrums: boolean;
  hasBass: boolean;
  hasMelody: boolean;
  hasPad: boolean;
  hasVocals: boolean;
}

const ROLE_LABELS_VI: Record<StemRole, string> = {
  drums: 'Trống / Nhịp',
  bass: 'Bass trầm',
  melody: 'Giai điệu chính',
  pad: 'Nền hòa âm / Pad',
  vocals: 'Giọng hát / Vocal',
  fx: 'Hiệu ứng Kit',
  full: 'Bản Full Mix',
};

function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

function parentDirOf(fp: string): string {
  const norm = fp.replace(/\\/g, '/');
  const idx = norm.lastIndexOf('/');
  return idx > 0 ? norm.slice(0, idx) : '';
}

function folderBaseName(dir: string): string {
  const norm = dir.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = norm.lastIndexOf('/');
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

export function classifyStemRole(rawName: string): StemRole {
  const l = ` ${rawName.toLowerCase().replace(/[_\-.]+/g, ' ')} `;
  if (/\b(full\s*mix|fullmix|full\s*track|master|mixdown|demo|preview|complete\s*mix|original)\b/.test(l)) {
    return 'full';
  }
  if (/\b(no\s*drums|drumless|instrumental|inst|minus\s*one)\b/.test(l)) {
    return 'melody';
  }
  if (/\b(vocal|vocals|voice|vox|choir|choral|sing|singer|acapella|lyric|giọng\s*hát)\b/.test(l)) {
    return 'vocals';
  }
  if (/\b(drum|drums|perc|percussion|kick|snare|hat|hihat|hi\s*hat|top\s*loop|beat|taiko|tom|clap|shaker|cymbal|timpani|trống)\b/.test(l)) {
    return 'drums';
  }
  if (/\b(bass|bassline|sub|808|low\s*end|reese|contrabass|double\s*bass)\b/.test(l)) {
    return 'bass';
  }
  if (/\b(riser|whoosh|sweep|fx|sfx|impact|hit|boom|transition|downlifter|uplifter|noise\s*sweep)\b/.test(l)) {
    return 'fx';
  }
  if (/\b(pad|pads|string|strings|atmos|atmosphere|ambient|chord|chords|drone|texture|harmony|bed|organ|warm|choir\s*pad|swell)\b/.test(l)) {
    return 'pad';
  }
  // Demucs / UVR5 exports "other.wav" for melodic/harmonic instruments!
  if (/\b(other|melody|lead|piano|keys|key|guitar|violin|cello|brass|horn|arp|pluck|synth|flute|bell|riff|solo|theme|main|music|acoustic|electric)\b/.test(l)) {
    return 'melody';
  }
  return 'melody';
}

function parseKeyFromFolderName(name: string): MusicalKey | null {
  const m = name.match(/(?:^|[\s_\-([.])([A-G][#b♯♭]?)\s*(m|min|minor|maj|major)(?=$|[\s_\-)\].])/i);
  if (!m) return null;
  const root = parsePitchClass(m[1]);
  if (root === null) return null;
  const mode: 'major' | 'minor' = m[2].toLowerCase().startsWith('maj') ? 'major' : 'minor';
  return { root, mode };
}

function parseBpmFromText(text: string): number | null {
  const m = text.match(/\b(\d{2,3})\s*bpm\b/i);
  if (!m) return null;
  const v = parseInt(m[1], 10);
  return v >= 55 && v <= 190 ? v : null;
}

/**
 * Automatically discovers synchronized Stem Kits / Construction Kits across the user's library
 * (supports UVR5 / Demucs 4-stem exports, Epidemic Sound / Artlist stems, Ghosthack / Cymatics Construction Kits).
 */
export function detectStemKits(items: SoundItem[]): StemKit[] {
  const byDir = new Map<string, SoundItem[]>();

  for (const it of items) {
    // Skip 12-tone multi-key SFX bundles (those are single SFX pitched in 12 keys, not song stems)
    if (Object.keys(it.variants || {}).length >= 2) continue;
    const fp = anyPath(it);
    if (!fp) continue;
    if (it.duration < 3.5) continue;

    // Skip standard Multiply Sound factory folders (only scan personal folders or explicit stem/kit folders)
    const packLc = it.pack.toLowerCase();
    const isFactoryMultiply =
      !it.id.startsWith('my:') &&
      (packLc.includes('film score sound pack') || packLc.includes('multiply') || packLc.includes('chptrs'));
    if (isFactoryMultiply) continue;

    const dir = parentDirOf(fp);
    if (!dir) continue;
    const dirKey = dir.toLowerCase();
    if (!byDir.has(dirKey)) byDir.set(dirKey, []);
    byDir.get(dirKey)!.push(it);
  }

  const kits: StemKit[] = [];

  for (const [dirKey, group] of byDir.entries()) {
    if (group.length < 2 || group.length > 24) continue;

    const firstPath = anyPath(group[0]);
    const rawDir = parentDirOf(firstPath);
    const folderName = folderBaseName(rawDir) || group[0].pack;
    const folderHint = `${folderName} ${group[0].pack}`.toLowerCase();
    const isNamedKit = /(stem|kit|construction|multitrack|uvr|demucs|htdemucs|mdx|separated|song|track|cue)/i.test(folderHint);

    const classified: StemEntry[] = group.map((item) => {
      const role = classifyStemRole(item.rawName || item.name);
      return { item, role, viRoleLabel: ROLE_LABELS_VI[role] };
    });

    const fullMixItem = classified.find((c) => c.role === 'full')?.item;
    const playable = classified.filter((c) => c.role !== 'full');
    if (playable.length < 2) continue;

    // Check duration synchronization: true stems of the same song/loop share very similar lengths
    const musicalStems = playable.filter((c) => c.role !== 'fx');
    const refPool = musicalStems.length >= 2 ? musicalStems : playable;
    const durs = refPool.map((c) => c.item.duration).sort((a, b) => a - b);
    const medianDur = durs[Math.floor(durs.length / 2)];
    const syncedCount = refPool.filter((c) => {
      const diff = Math.abs(c.item.duration - medianDur);
      return diff <= Math.max(1.8, medianDur * 0.14);
    }).length;

    const distinctMusicalRoles = new Set(musicalStems.map((c) => c.role));
    const hasCoreStemMix =
      (distinctMusicalRoles.has('drums') && (distinctMusicalRoles.has('melody') || distinctMusicalRoles.has('bass') || distinctMusicalRoles.has('pad'))) ||
      (distinctMusicalRoles.has('bass') && (distinctMusicalRoles.has('melody') || distinctMusicalRoles.has('pad'))) ||
      (distinctMusicalRoles.has('melody') && distinctMusicalRoles.has('pad'));

    // Require BOTH synced lengths (or explicit kit naming) AND >= 2 distinct musical roles
    const isSyncedStemSet = syncedCount >= 2 && (hasCoreStemMix || (isNamedKit && distinctMusicalRoles.size >= 2));
    if (!isSyncedStemSet) continue;

    // Extract BPM & Key from folder name or any stem inside the kit
    let bpm = parseBpmFromText(folderName) ?? 0;
    if (!bpm) {
      for (const s of playable) {
        if (s.item.bpm) {
          bpm = s.item.bpm;
          break;
        }
        const b = parseBpmFromText(s.item.rawName || s.item.name);
        if (b) {
          bpm = b;
          break;
        }
      }
    }
    if (!bpm) bpm = 120;

    let key: MusicalKey | null = parseKeyFromFolderName(folderName);
    if (!key) {
      for (const s of playable) {
        const k = parseKeyFromFolderName(s.item.rawName || s.item.name);
        if (k) {
          key = k;
          break;
        }
        const rts = availableRoots(s.item);
        if (rts.length === 1 && (s.item.tonality === 'major' || s.item.tonality === 'minor')) {
          key = { root: rts[0], mode: s.item.tonality };
          break;
        }
      }
    }
    if (!key) key = { root: 9, mode: 'minor' };

    kits.push({
      id: dirKey,
      name: folderName.replace(/^\d+[\s._-]+/, '').trim() || folderName,
      folderPath: rawDir,
      pack: group[0].pack,
      duration: Math.round(medianDur * 100) / 100,
      bpm,
      key,
      stems: playable,
      fullMixItem,
      hasDrums: distinctMusicalRoles.has('drums'),
      hasBass: distinctMusicalRoles.has('bass'),
      hasMelody: distinctMusicalRoles.has('melody'),
      hasPad: distinctMusicalRoles.has('pad'),
      hasVocals: distinctMusicalRoles.has('vocals'),
    });
  }

  return kits.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export function pickBestStemKitForPrompt(kits: StemKit[], prompt: string, style: ComposeStyle, excludeKitIds: string[] = []): StemKit | null {
  if (kits.length === 0) return null;
  const intent = parsePromptIntent(prompt);
  const excluded = new Set(excludeKitIds);
  const fresh = kits.filter((k) => !excluded.has(k.id));
  const pool = fresh.length > 0 ? fresh : kits;

  const scored = pool
    .map((k) => {
      const blob = `${k.name} ${k.pack} ${k.stems.map((s) => s.item.name).join(' ')}`.toLowerCase();
      let sc = Math.random() * 1.5;
      if (intent.explicitKey && k.key.root === intent.explicitKey.root && k.key.mode === intent.explicitKey.mode) sc += 8;
      else if (intent.modeExplicit && k.key.mode === intent.mode) sc += 3.5;

      if (intent.bpm) sc += Math.max(-3, 3 - Math.abs(k.bpm - intent.bpm) / 15);
      if ((intent.epic || style === 'cinematic') && /(epic|cinematic|trailer|orchestr|hero|war|action|drama)/.test(blob)) sc += 5;
      if ((intent.sad || intent.romantic || style === 'emotional') && /(sad|emotional|piano|ambient|warm|soft|love|story|chill|gentle)/.test(blob)) sc += 5;
      if ((intent.modern || style === 'modern') && /(modern|tech|synth|electronic|cyber|future|pop|beat|hip|trap|edm|corporate)/.test(blob)) sc += 5;
      if ((intent.horror || intent.tense || style === 'tension') && /(dark|tension|suspense|horror|thriller|mystery|eerie|crime)/.test(blob)) sc += 5;
      if (intent.happy && /(happy|upbeat|bright|inspiring|uplifting|travel|vlog|fun|sunny)/.test(blob)) sc += 5;

      for (const req of intent.requestedInstruments) {
        if (blob.includes(req)) sc += 4;
      }
      if (k.hasDrums && !intent.forbidDrums) sc += 1.0;
      if (k.hasMelody) sc += 1.2;
      if (k.hasBass) sc += 0.8;
      return { k, sc };
    })
    .sort((a, b) => b.sc - a.sc);

  return scored[0].k;
}

function buildStemSections(D: number, bar: number, intent: PromptIntent, style: ComposeStyle): ArrangementSection[] {
  const snapBar = (sec: number) => Math.max(0, Math.min(D, Math.round(sec / bar) * bar));

  if (intent.arcType === 'flat_underscore' || style === 'minimal') {
    const s1 = Math.max(bar, snapBar(D * 0.25));
    return [
      { id: uid(), name: 'Mở nền nhẹ', start: 0, end: s1, energy: 0.35, description: 'Giữ lớp giai điệu/nền êm, chưa bật trống' },
      { id: uid(), name: 'Nền ổn định', start: s1, end: D, energy: 0.52, description: 'Giữ nhịp nhẹ nhàng đồng bộ, không lấn lời thoại' },
    ];
  }
  if (intent.arcType === 'start_strong') {
    if (intent.wantsQuietMiddle && D >= 18) {
      const s1 = Math.max(bar, snapBar(D * 0.34));
      const s2 = Math.max(s1 + bar, snapBar(D * 0.62));
      return [
        { id: uid(), name: 'Mở mạnh đầy đủ', start: 0, end: s1, energy: 0.84, description: 'Vào thẳng đủ Trống + Bass + Giai điệu khớp nhịp' },
        { id: uid(), name: 'Trầm lắng ở giữa', start: s1, end: s2, energy: 0.3, description: 'Tắt Trống & Bass tạo khoảng nghỉ tương phản' },
        { id: uid(), name: 'Bùng nổ cao trào', start: s2, end: D, energy: 0.96, description: 'Bật lại toàn bộ Stems + cú chốt cao trào' },
      ];
    }
    const s1 = Math.max(bar, snapBar(D * 0.55));
    return [
      { id: uid(), name: 'Mở mạnh từ đầu', start: 0, end: s1, energy: 0.82, description: 'Bật đầy đủ Stems ngay từ nhịp đầu tiên' },
      { id: uid(), name: 'Cao trào kết', start: s1, end: D, energy: 0.96, description: 'Giữ trọn lực đẩy & điểm nhấn chốt' },
    ];
  }
  if (intent.arcType === 'fade_out' || style === 'emotional') {
    const s1 = Math.max(bar, snapBar(D * 0.28));
    const s2 = Math.max(s1 + bar, snapBar(D * 0.72));
    return [
      { id: uid(), name: 'Mở mộc mạc', start: 0, end: s1, energy: 0.36, description: 'Chỉ giữ Giai điệu & Nền hòa âm ấm áp' },
      { id: uid(), name: 'Nở cảm xúc', start: s1, end: s2, energy: 0.78, description: 'Bồi thêm Bass & Nhịp đồng bộ đẩy cảm xúc lên cao' },
      { id: uid(), name: 'Lắng đọng dịu dần', start: s2, end: D, energy: 0.3, description: 'Rút Trống & Bass, dịu dần mượt mà về cuối' },
    ];
  }
  if ((intent.arcType === 'quiet_middle_climax' || intent.wantsQuietMiddle) && D >= 18) {
    const s1 = Math.max(bar, snapBar(D * 0.28));
    const s2 = Math.max(s1 + bar, snapBar(D * 0.58));
    return [
      { id: uid(), name: 'Hồi 1 · Mở chủ đề', start: 0, end: s1, energy: intent.action ? 0.72 : 0.48, description: 'Giới thiệu Giai điệu & Bass/Nền đồng bộ' },
      { id: uid(), name: 'Hồi 2 · Trầm lắng giữa', start: s1, end: s2, energy: 0.28, description: 'Tắt hẳn Trống & Bass tạo khoảng thở tương phản' },
      { id: uid(), name: 'Hồi 3 · Bùng nổ cao trào', start: s2, end: D, energy: 0.96, description: 'Bung toàn bộ Stems đồng pha + điểm nhấn cao trào' },
    ];
  }
  if (D >= 22) {
    const s1 = Math.max(bar, snapBar(D * 0.22));
    const s2 = Math.max(s1 + bar, snapBar(D * 0.52));
    const s3 = Math.max(s2 + bar, snapBar(D * 0.7));
    return [
      { id: uid(), name: 'Hồi 1 · Mở màn', start: 0, end: s1, energy: 0.38, description: 'Chỉ bật Giai điệu / Pad mở không gian sạch' },
      { id: uid(), name: 'Hồi 2 · Phát triển', start: s1, end: s2, energy: 0.68, description: 'Đưa Bass & Nhịp vào khớp phách 100%' },
      { id: uid(), name: 'Hồi 3 · Khoảng thở', start: s2, end: s3, energy: 0.3, description: 'Rút Trống tạo khoảng lắng trước khi bùng nổ' },
      { id: uid(), name: 'Hồi 4 · Cao trào', start: s3, end: D, energy: 0.96, description: 'Bật đủ toàn bộ Stems + Riser/Hit khớp tông' },
    ];
  }
  const mid = Math.max(bar, snapBar(D * 0.4));
  return [
    { id: uid(), name: 'Mở chủ đề', start: 0, end: mid, energy: 0.42, description: 'Giai điệu & Nền đồng bộ không trống' },
    { id: uid(), name: 'Cao trào', start: mid, end: D, energy: 0.95, description: 'Bật đủ toàn bộ Stems đồng pha' },
  ];
}

/**
 * Zero-Chaos Stem Arranger:
 * All musical stems come from ONE synchronized StemKit and stay 100% sample-phase-locked via `trimStart`!
 * Dynamically mutes/unmutes Drums, Bass, Pad, and Melody per section (Intro -> Build -> Breakdown -> Climax),
 * and optionally layers matching-key 12-tone Multiply Sound Riser/Hit accents on climax/logo transitions.
 */
export function composeFromStemKit(
  kit: StemKit,
  prompt: string,
  sfxPool: SoundItem[],
  opts: {
    duration?: number;
    style?: ComposeStyle;
    includeSfx?: boolean;
  } = {}
): Arrangement {
  const intent = parsePromptIntent(prompt);
  const style = opts.style && opts.style !== 'auto' ? opts.style : 'cinematic';
  const D = Math.max(8, Math.min(180, opts.duration ?? intent.duration));
  const bpm = kit.bpm || 120;
  const key = kit.key;
  const beat = 60 / Math.max(55, bpm);
  const bar = beat * 4;

  const sections = buildStemSections(D, bar, intent, style);
  let climaxIdx = sections.length - 1;
  for (let i = 1; i < sections.length; i++) {
    if (sections[i].energy > sections[climaxIdx].energy) climaxIdx = i;
  }
  const climaxSec = sections[climaxIdx];
  const allowSfx = opts.includeSfx !== false && !intent.forbidSfx && style !== 'minimal' && style !== 'emotional';
  const preDropCut =
    allowSfx && !intent.forbidHits && climaxSec.energy >= 0.85 && climaxSec.start >= bar * 2
      ? Math.max(0, climaxSec.start - beat * PHRASING_AND_ORCHESTRATION_RULES.preDropSilenceBeats)
      : null;

  // Bar-aligned loop cycle length for short Construction Kit loops (or full file length for long UVR5 song stems)
  const rawLoop = Math.max(2, kit.duration);
  const barsInKit = rawLoop / bar;
  const snappedKitCycle =
    rawLoop < D - 0.5 && barsInKit >= 2 && Math.abs(barsInKit - Math.round(barsInKit)) <= 0.12
      ? Math.round(barsInKit) * bar
      : rawLoop;

  const lanes: StackLane[] = [];

  /**
   * Emits phase-locked segments of a stem across timeline [fromT, toT],
   * automatically computing `trimStart = t % snappedKitCycle` so every stem is 100% locked in time!
   */
  const addPhaseLockedStem = (
    entry: StemEntry,
    fromT: number,
    toT: number,
    volume: number,
    note: string,
    extra?: Partial<StackLane>
  ) => {
    const fileDur = Math.max(0.5, entry.item.duration);
    const cycle = Math.min(fileDur, snappedKitCycle);
    let t = fromT;
    let first = true;
    let guard = 0;

    while (t < toT - 0.12 && guard < 32) {
      guard++;
      const trimStart = cycle > 0.5 ? t % cycle : 0;
      const roomInFile = Math.max(0.1, cycle - trimStart);
      const segLen = Math.min(toT - t, roomInFile);
      if (segLen < 0.15) break;
      const isLast = t + segLen >= toT - 0.08;
      const isEndOfSong = t + segLen >= D - 0.08;

      lanes.push({
        id: uid(),
        itemID: entry.item.id,
        offset: Math.round(t * 1000) / 1000,
        trimStart: trimStart > 0.01 ? Math.round(trimStart * 1000) / 1000 : null,
        length: Math.round(segLen * 1000) / 1000,
        volume,
        muted: false,
        preserveBalance: true,
        fadeIn: first ? Math.min(fromT === 0 ? 0.35 : 0.28, segLen * 0.35) : 0.03,
        fadeOut: isEndOfSong ? Math.min(1.6, segLen * 0.4) : isLast ? Math.min(0.38, segLen * 0.35) : 0.03,
        duckByImpacts: allowSfx && entry.role !== 'drums',
        note: first ? note : `(tiếp nối đồng pha) ${entry.item.name}`,
        ...extra,
      });

      first = false;
      t += segLen;
    }
  };

  // Determine which stems are active in each section (merging contiguous identical states for smooth uninterrupted playback!)
  const usableStems = kit.stems.filter((s) => {
    if (s.role === 'vocals' && !intent.wantsVocals) return false;
    if (s.role === 'drums' && intent.forbidDrums) return false;
    if (s.role === 'fx' && intent.forbidSfx) return false;
    return true;
  });

  // Fallback if all stems got filtered out (e.g. kit only had drums + vocals and user forbade drums)
  const activeKitStems = usableStems.length > 0 ? usableStems : kit.stems.filter((s) => s.role !== 'full');

  const stemActiveInSection = (
    role: StemRole,
    sec: ArrangementSection,
    idx: number
  ): { active: boolean; vol: number; lpfHz?: number; lpfEndHz?: number; reason: string } => {
    const isClimax = idx === climaxIdx && sec.energy >= 0.72;
    const isQuietBreak = idx > 0 && sec.energy <= 0.36;
    const isIntro = idx === 0 && sec.energy < 0.65;

    if (role === 'drums') {
      if (isIntro || isQuietBreak) return { active: false, vol: 0, reason: '' };
      if (sec.energy >= 0.62) {
        return {
          active: true,
          vol: isClimax ? 0.92 : 0.8,
          reason: `${sec.name}: bật Trống đồng pha 100% (${bpm} BPM).`,
        };
      }
      return { active: false, vol: 0, reason: '' };
    }

    if (role === 'bass') {
      if (isQuietBreak) return { active: false, vol: 0, reason: '' };
      if (isIntro && sec.energy < 0.44 && (kit.hasMelody || kit.hasPad)) {
        return { active: false, vol: 0, reason: '' };
      }
      return {
        active: true,
        vol: isClimax ? 0.9 : 0.8,
        reason: `${sec.name}: nền Bass khóa nhịp đồng pha.`,
      };
    }

    if (role === 'pad') {
      return {
        active: true,
        vol: isQuietBreak ? 0.76 : isClimax ? 0.88 : 0.8,
        lpfHz: isIntro ? 3800 : isQuietBreak ? 6800 : undefined,
        lpfEndHz: isIntro ? 11000 : isQuietBreak ? 3200 : undefined,
        reason: `${sec.name}: hòa âm Pad liền mạch của bài gốc.`,
      };
    }

    if (role === 'vocals') {
      if (isIntro && sec.energy < 0.4) return { active: false, vol: 0, reason: '' };
      return {
        active: true,
        vol: isClimax ? 0.88 : 0.74,
        reason: `${sec.name}: lớp Vocal của bộ Stems.`,
      };
    }

    if (role === 'fx') {
      if (isClimax) return { active: true, vol: 0.75, reason: `${sec.name}: hiệu ứng gốc của bộ Kit.` };
      return { active: false, vol: 0, reason: '' };
    }

    // Melody / Other (main musical backbone — plays throughout with expressive dynamics!)
    return {
      active: true,
      vol: isQuietBreak ? 0.74 : isClimax ? 0.94 : 0.84,
      lpfHz: isIntro ? 4200 : isQuietBreak ? 8400 : undefined,
      lpfEndHz: isIntro ? 14000 : isQuietBreak ? 3000 : undefined,
      reason: isQuietBreak
        ? `${sec.name}: giữ giai điệu chính dịu ấm trong khoảng lắng.`
        : isClimax
        ? `${sec.name}: giai điệu chính mở toàn dải bùng nổ cao trào.`
        : `${sec.name}: giai điệu chính đồng pha 100% từ Bộ Stems.`,
    };
  };

  for (const entry of activeKitStems) {
    sections.forEach((sec, idx) => {
      const state = stemActiveInSection(entry.role, sec, idx);
      if (!state.active) return;
      const spanEnd = preDropCut != null && idx === climaxIdx - 1 ? preDropCut : sec.end;
      if (spanEnd - sec.start < 0.25) return;
      addPhaseLockedStem(entry, sec.start, spanEnd, state.vol, state.reason, {
        lpfHz: state.lpfHz,
        lpfEndHz: state.lpfEndHz,
      });
    });
  }

  // Optional 12-Tone Multiply Sound SFX Accents (ONLY clean Riser + Climax Hit + Logo End Hit in the EXACT key!)
  let sfxCount = 0;
  if (allowSfx && sfxPool.length > 0 && climaxIdx > 0 && climaxSec.energy >= 0.78) {
    const keyMatches = (it: SoundItem) => {
      const rts = availableRoots(it);
      return rts.length === 0 || rts.length > 1 || rts[0] === key.root;
    };

    if (!intent.forbidRisers) {
      const risers = sfxPool.filter((it) => soundRoleOf(it) === 'riser' && keyMatches(it) && it.duration <= climaxSec.start + 0.5);
      if (risers.length > 0) {
        const r = risers[Math.floor(Math.random() * Math.min(4, risers.length))];
        const peak = riserPeakOf(r);
        if (climaxSec.start >= peak) {
          lanes.push({
            id: uid(),
            itemID: r.id,
            offset: Math.max(0, Math.round((climaxSec.start - peak) * 100) / 100),
            length: Math.round(Math.min(r.duration, peak + 0.35) * 100) / 100,
            volume: 0.66,
            muted: false,
            fadeIn: Math.min(1.0, peak * 0.35),
            fadeOut: 0.32,
            hpfHz: 185,
            reverbSend: 0.34,
            note: `SFX Riser 12 tông (${r.name}) kéo đúng đỉnh vào ${climaxSec.name}.`,
          });
          sfxCount++;
        }
      }
    }

    if (!intent.forbidHits) {
      const hits = sfxPool.filter((it) => (soundRoleOf(it) === 'hit' || soundRoleOf(it) === 'drumHit') && keyMatches(it) && it.duration <= 6);
      if (hits.length > 0) {
        const h = hits[Math.floor(Math.random() * Math.min(4, hits.length))];
        lanes.push({
          id: uid(),
          itemID: h.id,
          offset: Math.round(climaxSec.start * 100) / 100,
          length: Math.round(Math.min(h.duration, 4.2) * 100) / 100,
          volume: STUDIO_MIXING_MATRIX.impact.defaultVolume,
          muted: false,
          fadeIn: 0.015,
          fadeOut: 1.2,
          reverbSend: 0.28,
          note: `SFX Hit 12 tông (${h.name}) đồng tông ${pitchName(key.root)} chốt điểm nổ cao trào.`,
        });
        sfxCount++;
      }
    }
  }

  if (allowSfx && intent.wantsLogoEnd && !intent.forbidHits && sfxPool.length > 0) {
    const endHits = sfxPool.filter((it) => (soundRoleOf(it) === 'hit' || soundRoleOf(it) === 'drumHit') && it.duration <= 5);
    if (endHits.length > 0) {
      const h = endHits[Math.floor(Math.random() * Math.min(4, endHits.length))];
      const pos = Math.max(0, Math.min(D - 0.5, D - Math.min(2.0, h.duration)));
      lanes.push({
        id: uid(),
        itemID: h.id,
        offset: Math.round(pos * 100) / 100,
        volume: 0.8,
        muted: false,
        fadeIn: 0.015,
        fadeOut: 1.0,
        reverbSend: 0.3,
        note: `SFX Hit chốt Logo (${h.name}) ở cuối bài.`,
      });
      sfxCount++;
    }
  }

  lanes.sort((a, b) => a.offset - b.offset);

  const reverbPreset: ReverbPreset = style === 'minimal' || style === 'modern' ? 'room' : 'hall';
  const rolesText = Array.from(new Set(activeKitStems.map((s) => s.viRoleLabel))).join(' + ');

  return {
    id: uid(),
    title: `🎼 Stems: ${kit.name}`,
    summary: `Dựng đồng pha 100% từ Bộ Stems "${kit.name}" (${rolesText}) · ${keyName(key)} · ${bpm} BPM${sfxCount > 0 ? ` + ${sfxCount} điểm nhấn SFX 12 tông` : ' · thuần nhạc sạch'}.`,
    key,
    bpm,
    duration: D,
    sections,
    lanes,
    reverbPreset,
    chordProgression: `Bộ Stems đồng pha · ${activeKitStems.length} lớp gốc`,
    engine: 'Stem Arranger v1 (Khớp nhịp 100%)',
    prompt,
  };
}
