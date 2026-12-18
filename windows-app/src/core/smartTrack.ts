import {
  Arrangement,
  ArrangementSection,
  anyPath,
  availableRoots,
  ComposeStyle,
  keyName,
  MusicalKey,
  pitchName,
  ReverbPreset,
  SoundItem,
  StackLane,
} from './models';
import {
  parsePromptIntent,
  PromptIntent,
  resolveAutoStyleFromIntent,
  riserPeakOf,
  soundRoleOf,
  transitionCenterOf,
} from './composer';
import { STUDIO_MIXING_MATRIX, STYLE_POLICIES } from './musicRules';
import { classifySoundVoice } from './voiceFilter';

export interface TrackEnergyAnalysis {
  duration: number;
  key: MusicalKey;
  bpm: number;
  /** RMS energy sampled every `stepSec` seconds (normalized 0..1) */
  curve: number[];
  stepSec: number;
  /** First moment with audible music (skips leading dead silence) */
  introStart: number;
  /** Best high-energy climax / drop timestamp in seconds */
  climaxTime: number;
  /** Calmest mid-track quiet pocket timestamp (for breakdowns / soft intros) */
  quietTime: number;
}

const LYRIC_SONG_RX =
  /(vietsub|lyrics?|karaoke|\bfeat\.?\b|\bft\.?\s|official\s*(mv|video|audio)|music\s*video|acapella|vocal\s*mix|nhạc\s*có\s*lời|ca\s*sĩ)/i;

const AMBIENCE_ONLY_RX =
  /(room\s*tone|rain\s*ambien|wind\s*ambien|ocean\s*wave|forest\s*ambien|city\s*ambien|crowd\s*walla|white\s*noise|pink\s*noise|fireplace|tiếng\s*mưa|tiếng\s*gió|tiếng\s*biển|âm\s*thanh\s*môi\s*trường)/i;

function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

/**
 * Discovers complete instrumental background music tracks (>= 40s) across the active library pool
 * (automatically filters out SFX one-shots, ambience loops, vocal/lyric pop songs, and individual stem fragments).
 */
export function detectFullMusicTracks(items: SoundItem[], stemItemIds?: Set<string>): SoundItem[] {
  const out: SoundItem[] = [];

  for (const it of items) {
    if (stemItemIds && stemItemIds.has(it.id)) continue;
    if (Object.keys(it.variants || {}).length >= 2) continue;
    if (it.duration < 40 || it.duration > 900) continue;
    const fp = anyPath(it);
    if (!fp) continue;

    const packLc = it.pack.toLowerCase();
    if (!it.id.startsWith('my:') && (packLc.includes('film score sound pack') || packLc.includes('chptrs'))) {
      continue;
    }

    const blob = `${it.name} ${it.rawName || ''} ${it.category} ${it.subcategory || ''} ${fp}`;
    if (AMBIENCE_ONLY_RX.test(blob)) continue;
    if (LYRIC_SONG_RX.test(blob)) continue;
    if (classifySoundVoice(it).hasVoice) continue;

    const catLc = it.category.toLowerCase();
    if (['whooshes', 'hits', 'booms', 'risers', 'transitions', 'clicks', 'ambience'].includes(catLc)) {
      continue;
    }

    out.push(it);
  }

  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

export function pickBestFullTrackForPrompt(
  tracks: SoundItem[],
  prompt: string,
  style: ComposeStyle,
  excludeTrackIds: string[] = []
): SoundItem | null {
  if (tracks.length === 0) return null;
  const intent = parsePromptIntent(prompt);
  const explicitStyle = style && style !== 'auto' ? style : null;
  const resolvedStyle = explicitStyle ?? resolveAutoStyleFromIntent(intent);
  const promptLc = prompt.toLowerCase();
  const excluded = new Set(excludeTrackIds);
  const fresh = tracks.filter((t) => !excluded.has(t.id));
  const pool = fresh.length > 0 ? fresh : tracks;

  const wantsTravelVlog = /(du\s*lịch|travel|vlog|flycam|thiên\s*nhiên|nature|tươi\s*sáng|phóng\s*khoáng|summer|beach|adventure|khám\s*phá)/i.test(promptLc);
  const wantsFoodLife = /(ẩm\s*thực|nấu\s*ăn|food|cooking|cafe|coffee|lifestyle|chill|jazz|bossa|lofi)/i.test(promptLc);

  const scored = pool
    .map((t) => {
      const fp = anyPath(t);
      const blob = `${t.name} ${t.rawName || ''} ${t.pack} ${t.category} ${fp}`.toLowerCase();
      let sc = Math.random() * 1.6;

      if (/(nhạc\s*nền|background|music|bgm|soundtrack|score|trailer|instrumental|không\s*lời|không\s*bản\s*quyền)/i.test(blob)) {
        sc += 1.8;
      }

      // 1. Strong Style Discrimination (explicit Style button gets priority so switching Style visibly changes genre!)
      const styleBoost = explicitStyle ? 18.0 : 13.5;
      if (resolvedStyle === 'cinematic') {
        if (/(\bepic\b|trailer|cinematic|hybrid|action|\bhero\b|\bwar\b|battle|orchestr|dramatic|power|sử\s*thi|hành\s*động|hùng\s*tráng|điện\s*ảnh)/.test(blob)) sc += styleBoost;
        if (/(lãng\s*mạn|romantic|lullaby|sleep|spa|vlog|happy|indie\s*pop|ukulele|comedy|funny)/.test(blob)) sc -= 8.0;
      } else if (resolvedStyle === 'modern') {
        if (/(tech|modern|corporate|future|electronic|synth|cyber|fashion|review|product|hip\s*hop|\bbeat\b|\bedm\b|\bhouse\b|groove|\bsport\b|energy|công\s*nghệ|hiện\s*đại|năng\s*động)/.test(blob)) sc += styleBoost;
        if (/(lãng\s*mạn|romantic|\bsad\b|buồn|piano\s*solo|orchestr|classical|wedding|lullaby|horror)/.test(blob)) sc -= 8.5;
      } else if (resolvedStyle === 'tension') {
        if (/(\bdark\b|tension|suspense|thriller|horror|mystery|crime|detective|eerie|scary|dramatic|chase|kịch\s*tính|căng\s*thẳng|kinh\s*dị|bí\s*ẩn|hồi\s*hộp)/.test(blob)) sc += styleBoost;
        if (/(happy|upbeat|vlog|summer|wedding|lãng\s*mạn|romantic|funny|comedy|cheerful|tươi\s*sáng)/.test(blob)) sc -= 10.0;
      } else if (resolvedStyle === 'minimal') {
        if (/(minimal|ambient|corporate|soft|calm|podcast|lofi|chill|clean|light|acoustic|nhẹ|êm|tối\s*giản|không\s*lời)/.test(blob)) sc += styleBoost - 2.0;
        if (/(trailer|epic|dubstep|rock|metal|trap|aggressive|action|horror)/.test(blob)) sc -= 8.0;
      } else if (resolvedStyle === 'emotional') {
        if (intent.happy || wantsTravelVlog) {
          // Bright/inspiring/travel emotional — prefer uplifting/inspiring/vlog/travel, NOT sad/romantic-slow!
          if (/(happy|upbeat|bright|inspiring|uplifting|travel|vlog|summer|adventure|nature|hope|sky|sun|freedom|acoustic|indie|du\s*lịch|tươi\s*sáng|truyền\s*cảm\s*hứng|phóng\s*khoáng)/.test(blob)) sc += styleBoost + 1.0;
          if (/(\bsad\b|buồn|\bdark\b|horror|tragic|cry|melancholy|lãng\s*mạn)/.test(blob)) sc -= 7.0;
        } else {
          if (/(\bsad\b|emotional|piano|strings|violin|cello|romantic|wedding|warm|memory|story|buồn|cảm\s*xúc|lãng\s*mạn|tình\s*cảm|sâu\s*lắng)/.test(blob)) sc += styleBoost;
          if (/(trap|dubstep|metal|\bedm\b|cyber|action|horror|comedy)/.test(blob)) sc -= 8.0;
        }
      }

      // 2. Direct Prompt Context Boosts (balanced so explicit style switches still override cleanly)
      const ctxWeight = explicitStyle && explicitStyle !== 'emotional' ? 6.0 : 10.0;
      if (wantsTravelVlog) {
        if (/(travel|vlog|tropical|summer|nature|flycam|inspiring|uplifting|happy|upbeat|adventure|road|\bsun\b|\bsky\b|freedom|du\s*lịch|tươi\s*sáng|\bvui\b)/.test(blob)) sc += ctxWeight;
      }
      if (wantsFoodLife) {
        if (/(chill|lofi|jazz|cafe|coffee|bossa|acoustic|cooking|food|warm|lounge|ẩm\s*thực|nhẹ\s*nhàng)/.test(blob)) sc += ctxWeight;
      }
      if (intent.sad && !intent.happy) {
        if (/(sad|buồn|piano|melancholy|lonely|tears|emotional|sâu\s*lắng)/.test(blob)) sc += 8.0;
      }
      if (intent.romantic) {
        if (/(romantic|lãng\s*mạn|wedding|love|tình\s*cảm)/.test(blob)) sc += 8.0;
      }

      for (const req of intent.requestedInstruments) {
        if (blob.includes(req)) sc += 7.0;
      }

      if (intent.bpm && t.bpm) {
        sc += Math.max(-3, 3 - Math.abs(t.bpm - intent.bpm) / 18);
      }
      return { t, sc };
    })
    .sort((a, b) => b.sc - a.sc);

  const bestSc = scored[0].sc;
  const closeTop = scored.filter((x) => x.sc >= bestSc - 2.8).slice(0, 4);
  return closeTop[Math.floor(Math.random() * closeTop.length)].t;
}

/**
 * Pure PCM analyzer that locates Intro start, Quiet pocket, and Climax drop inside any full music track.
 */
export function computeTrackEnergyLandmarks(
  mono: Float32Array,
  sampleRate: number,
  key: MusicalKey,
  bpm: number
): TrackEnergyAnalysis {
  const duration = mono.length / Math.max(1, sampleRate);
  const stepSec = 0.5;
  const winSamples = Math.max(256, Math.floor(sampleRate * stepSec));
  const raw: number[] = [];

  for (let start = 0; start < mono.length; start += winSamples) {
    const end = Math.min(mono.length, start + winSamples);
    let sumSq = 0;
    const stride = Math.max(1, Math.floor((end - start) / 400));
    let cnt = 0;
    for (let i = start; i < end; i += stride) {
      const v = mono[i];
      sumSq += v * v;
      cnt++;
    }
    raw.push(Math.sqrt(sumSq / Math.max(1, cnt)));
  }

  const maxRms = Math.max(0.005, ...raw);
  const curve = raw.map((v) => Math.min(1, v / maxRms));

  const smooth = curve.map((_, i) => {
    let s = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(curve.length - 1, i + 2); k++) {
      s += curve[k];
      c++;
    }
    return s / Math.max(1, c);
  });

  let introStart = 0;
  for (let i = 0; i < Math.min(curve.length, 24); i++) {
    if (curve[i] >= 0.08) {
      introStart = Math.max(0, i * stepSec - 0.15);
      break;
    }
  }

  const minClimaxIdx = Math.floor(smooth.length * 0.25);
  const maxClimaxIdx = Math.max(minClimaxIdx + 1, Math.floor(smooth.length * 0.88));
  let bestClimaxIdx = minClimaxIdx;
  let bestClimaxVal = -1;
  for (let i = minClimaxIdx; i < maxClimaxIdx; i++) {
    const prevVal = smooth[Math.max(0, i - 4)];
    const dropBonus = Math.max(0, smooth[i] - prevVal) * 0.35;
    const val = smooth[i] + dropBonus;
    if (val > bestClimaxVal) {
      bestClimaxVal = val;
      bestClimaxIdx = i;
    }
  }
  const climaxTime = bestClimaxIdx * stepSec;

  let bestQuietIdx = Math.min(smooth.length - 1, Math.floor(introStart / stepSec) + 2);
  let bestQuietVal = Infinity;
  const maxQuietIdx = Math.max(bestQuietIdx + 1, Math.floor(smooth.length * 0.7));
  for (let i = bestQuietIdx; i < maxQuietIdx; i++) {
    if (smooth[i] >= 0.12 && smooth[i] < bestQuietVal) {
      bestQuietVal = smooth[i];
      bestQuietIdx = i;
    }
  }
  const quietTime = bestQuietIdx * stepSec;

  return {
    duration,
    key,
    bpm: bpm || 120,
    curve,
    stepSec,
    introStart: Math.round(introStart * 100) / 100,
    climaxTime: Math.round(climaxTime * 100) / 100,
    quietTime: Math.round(quietTime * 100) / 100,
  };
}

/**
 * Smart Cut & Creative Mix Engine v2:
 * Takes a real complete background music track, shapes it dynamically to the user's chosen Style & Prompt
 * (LPF opening bloom, style-distinct cut arcs, key-matched Drone/Atmosphere underlay, and musical Riser/Swell/Hit accents)!
 */
export function composeFromFullTrack(
  track: SoundItem,
  analysis: TrackEnergyAnalysis,
  prompt: string,
  sfxPool: SoundItem[],
  opts: {
    duration?: number;
    style?: ComposeStyle;
    includeSfx?: boolean;
  } = {}
): Arrangement {
  const intent: PromptIntent = parsePromptIntent(prompt);
  const resolvedStyle = opts.style && opts.style !== 'auto' ? opts.style : resolveAutoStyleFromIntent(intent);
  const policy = STYLE_POLICIES[resolvedStyle];
  const promptLc = prompt.toLowerCase();
  const D = Math.max(8, Math.min(180, opts.duration ?? intent.duration));
  const songDur = Math.max(10, analysis.duration || track.duration);
  const key = analysis.key;
  const bpm = analysis.bpm || track.bpm || 120;
  const allowSfx = opts.includeSfx !== false && !intent.forbidSfx && resolvedStyle !== 'minimal';

  const wantsSoftOpen = /(mở\s*đầu\s*nhẹ|nhẹ\s*nhàng\s*rồi\s*rộng|rộng\s*mở|mở\s*êm|tăng\s*dần|bùng\s*nổ)/i.test(promptLc);
  const wantsNatureAir = /(thiên\s*nhiên|flycam|du\s*lịch|rừng|biển|gió|mưa|nature|wind|rain|ocean|travel)/i.test(promptLc);

  const lanes: StackLane[] = [];
  const sections: ArrangementSection[] = [];
  let sfxCount = 0;
  let layerNoteParts: string[] = [];

  // Style-specific split ratio so each genre feels rhythmically different!
  const splitRatio =
    resolvedStyle === 'modern'
      ? 0.28
      : resolvedStyle === 'cinematic'
      ? 0.38
      : resolvedStyle === 'tension'
      ? 0.48
      : 0.42;

  const wantsTwoPartBridge =
    songDur >= D + 10 &&
    D >= 16 &&
    intent.arcType !== 'flat_underscore' &&
    intent.arcType !== 'start_strong' &&
    resolvedStyle !== 'minimal' &&
    analysis.climaxTime >= analysis.introStart + Math.min(10, D * splitRatio) + 3;

  let climaxTransitionTime: number | null = null;
  let introEndTime = Math.round(D * splitRatio * 10) / 10;

  // Dynamic LPF opening bloom & closing fade per style
  const introLpfStart =
    resolvedStyle === 'tension'
      ? 2200
      : resolvedStyle === 'cinematic'
      ? 3000
      : resolvedStyle === 'emotional' && wantsSoftOpen
      ? 3200
      : resolvedStyle === 'modern'
      ? 5200
      : undefined;
  const introLpfEnd = introLpfStart ? (resolvedStyle === 'tension' ? 5600 : 15500) : undefined;

  if (intent.arcType === 'start_strong') {
    const startAt = Math.max(0, Math.min(songDur - D, analysis.climaxTime - 1.5));
    const len = Math.min(D, songDur - startAt);
    introEndTime = Math.round(len * 0.45 * 10) / 10;
    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: 0,
      trimStart: Math.round(startAt * 100) / 100,
      length: Math.round(len * 100) / 100,
      volume: 0.92,
      muted: false,
      preserveBalance: true,
      fadeIn: 0.3,
      fadeOut: Math.min(2.2, len * 0.2),
      duckByImpacts: allowSfx,
      note: `🎧 [${policy.viLabel}] Bắt thẳng vào cao trào (${Math.round(startAt)}s) theo yêu cầu mạnh từ đầu.`,
    });
    sections.push(
      { id: uid(), name: 'Bùng nổ từ đầu', start: 0, end: Math.round(len * 0.6), energy: 0.9, description: `Vào thẳng đoạn năng lượng cao nhất (${Math.round(startAt)}s) của bài` },
      { id: uid(), name: 'Duy trì & Chốt', start: Math.round(len * 0.6), end: len, energy: 0.94, description: 'Giữ nhịp mạnh mẽ & fade-out mượt cuối video' }
    );
  } else if (wantsTwoPartBridge) {
    const splitT = Math.round(D * splitRatio * 10) / 10;
    introEndTime = splitT;
    const xfade = resolvedStyle === 'modern' ? 0.9 : 1.5;
    const part1Start = analysis.introStart;
    const part1Len = Math.min(splitT + xfade, songDur - part1Start);

    const part2Needed = D - splitT;
    const part2Start = Math.max(
      part1Start + splitT + 2,
      Math.min(songDur - part2Needed, analysis.climaxTime - (resolvedStyle === 'modern' ? 0.8 : 1.5))
    );
    const part2Len = Math.min(part2Needed, Math.max(2, songDur - part2Start));

    climaxTransitionTime = splitT;

    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: 0,
      trimStart: part1Start > 0.05 ? Math.round(part1Start * 100) / 100 : null,
      length: Math.round(part1Len * 100) / 100,
      volume: resolvedStyle === 'tension' ? 0.8 : 0.84,
      muted: false,
      preserveBalance: true,
      fadeIn: 0.55,
      fadeOut: xfade,
      lpfHz: introLpfStart,
      lpfEndHz: introLpfEnd,
      reverbSend: resolvedStyle === 'emotional' || resolvedStyle === 'cinematic' ? 0.16 : 0.08,
      duckByImpacts: allowSfx,
      note: introLpfStart
        ? `🎧 Hồi 1 · Mở ấm (${Math.round(part1Start)}s) & quét mở sáng dần (${introLpfStart}→${introLpfEnd}Hz).`
        : `🎧 Hồi 1 · Đoạn Mở êm của "${track.name}" (từ ${Math.round(part1Start)}s).`,
    });

    // Optional soft fade-out ending tail for Emotional / Fade-out requests
    const closingLpf = resolvedStyle === 'emotional' || intent.arcType === 'fade_out' ? 16000 : undefined;
    const closingLpfEnd = resolvedStyle === 'emotional' || intent.arcType === 'fade_out' ? 4600 : undefined;

    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: splitT,
      trimStart: Math.round(part2Start * 100) / 100,
      length: Math.round(part2Len * 100) / 100,
      volume: 0.94,
      muted: false,
      preserveBalance: true,
      fadeIn: xfade,
      fadeOut: Math.min(2.6, part2Len * 0.22),
      lpfHz: closingLpf,
      lpfEndHz: closingLpfEnd,
      reverbSend: resolvedStyle === 'cinematic' ? 0.14 : resolvedStyle === 'tension' ? 0.18 : 0.06,
      duckByImpacts: allowSfx,
      note: `🎧 Hồi 2 · Mở rộng sang Cao trào đỉnh nhất (${Math.round(part2Start)}s trong bài gốc).`,
    });

    sections.push(
      {
        id: uid(),
        name: resolvedStyle === 'modern' ? 'Intro gọn sắc nét' : resolvedStyle === 'tension' ? 'Nén áp lực tối' : 'Hồi 1 · Mở nhẹ nhàng',
        start: 0,
        end: splitT,
        energy: resolvedStyle === 'modern' ? 0.5 : 0.38,
        description: introLpfStart ? 'Mở ấm áp, lọc mở sáng dần tạo cảm giác rộng mở' : `Đoạn mở tự nhiên của bài gốc (${Math.round(part1Start)}s)`,
      },
      {
        id: uid(),
        name: resolvedStyle === 'emotional' ? 'Hồi 2 · Rộng mở cảm xúc' : resolvedStyle === 'modern' ? 'Hồi 2 · Groove hiện đại' : 'Hồi 2 · Cao trào bùng nổ',
        start: splitT,
        end: D,
        energy: resolvedStyle === 'emotional' ? 0.82 : 0.95,
        description: `Nối mượt sang điệp khúc/đỉnh năng lượng (${Math.round(part2Start)}s) của bài gốc`,
      }
    );
  } else {
    // Continuous slice (used for Minimal, or when song is close to target duration D)
    const startAt =
      intent.arcType === 'flat_underscore' || resolvedStyle === 'minimal'
        ? Math.min(Math.max(0, songDur - D), analysis.quietTime)
        : Math.min(Math.max(0, songDur - D), analysis.introStart);
    const len = Math.min(D, songDur - startAt);
    const naturalClimax = analysis.climaxTime - startAt;
    if (naturalClimax >= 4 && naturalClimax <= len - 5 && resolvedStyle !== 'minimal') {
      climaxTransitionTime = Math.round(naturalClimax * 10) / 10;
      introEndTime = climaxTransitionTime;
    }

    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: 0,
      trimStart: startAt > 0.05 ? Math.round(startAt * 100) / 100 : null,
      length: Math.round(len * 100) / 100,
      volume: resolvedStyle === 'minimal' ? 0.76 : 0.9,
      muted: false,
      preserveBalance: true,
      fadeIn: 0.65,
      fadeOut: Math.min(2.6, len * 0.22),
      lpfHz: resolvedStyle === 'minimal' ? 9200 : introLpfStart,
      lpfEndHz: resolvedStyle === 'minimal' ? 9200 : introLpfEnd,
      duckByImpacts: allowSfx,
      note:
        resolvedStyle === 'minimal'
          ? `🎧 [Tối giản] Phát êm gọn không lấn lời thoại (LPF mềm 9.2kHz).`
          : `🎧 [${policy.viLabel}] Phát liền mạch bài gốc kết hợp lọc mở sáng & điểm nhấn SFX.`,
    });
    const mid = climaxTransitionTime ?? Math.round(len * 0.45);
    sections.push(
      { id: uid(), name: 'Hồi 1 · Mở nhạc nền', start: 0, end: mid, energy: 0.44, description: 'Mở êm áp từ bài gốc' },
      { id: uid(), name: resolvedStyle === 'minimal' ? 'Duy trì nền gọn' : 'Hồi 2 · Cao trào & Kết', start: mid, end: len, energy: resolvedStyle === 'minimal' ? 0.48 : 0.84, description: 'Giữ trọn mạch cảm xúc & fade-out mượt' }
    );
  }

  // Creative Multi-Layer Sound Design & Atmospheric Blending (respecting prompt & chosen Style!)
  if (allowSfx && sfxPool.length > 0) {
    const cleanSfxPool = sfxPool.filter((it) => it.id !== track.id && !classifySoundVoice(it).hasVoice);
    const keyMatches = (it: SoundItem) => {
      const rts = availableRoots(it);
      return rts.length === 0 || rts.length > 1 || rts[0] === key.root;
    };

    // LAYER A: Subtle Prompt/Style Atmospheric Underlay in Hồi 1 (NEVER clashes with rhythm — pure atmosphere/texture!)
    const pickAtmo = (rx: RegExp, roles: string[]) =>
      cleanSfxPool.find((it) => roles.includes(soundRoleOf(it)) && rx.test(`${it.name} ${it.category} ${it.subcategory || ''}`) && it.duration >= 3);

    let atmoItem: SoundItem | undefined;
    let atmoLabel = '';
    if (intent.requestedTextures.includes('rain')) {
      atmoItem = pickAtmo(/(rain|storm|drizzle|mưa)/i, ['texture', 'pad']);
      atmoLabel = 'Tiếng mưa nền theo mô tả';
    } else if (intent.requestedTextures.includes('clock') || resolvedStyle === 'tension') {
      atmoItem =
        pickAtmo(/(clock|tick|đồng\s*hồ)/i, ['texture']) ||
        cleanSfxPool.find((it) => soundRoleOf(it) === 'pad' && keyMatches(it) && /(dark|drone|sub|tension|eerie|low)/i.test(it.name));
      atmoLabel = resolvedStyle === 'tension' ? 'Lớp không gian căng thẳng đồng tông' : 'Nhịp đồng hồ theo mô tả';
    } else if (wantsNatureAir || resolvedStyle === 'emotional') {
      atmoItem =
        pickAtmo(/(wind|breeze|air|nature|forest|ocean|bird|sky|gió|biển|thiên\s*nhiên|ambient|atmos)/i, ['texture', 'pad']) ||
        cleanSfxPool.find((it) => soundRoleOf(it) === 'pad' && keyMatches(it) && /(air|cloud|warm|light|ethereal|aurora|dawn|ambient)/i.test(it.name));
      atmoLabel = 'Không gian rộng mở tự nhiên (flycam / cảm xúc)';
    } else if (resolvedStyle === 'cinematic') {
      atmoItem = cleanSfxPool.find((it) => soundRoleOf(it) === 'pad' && keyMatches(it) && /(drone|sub|cinematic|epic|low|atmos)/i.test(it.name));
      atmoLabel = 'Lớp Drone điện ảnh đồng tông mở đầu';
    }

    if (atmoItem && introEndTime >= 4) {
      const atmoLen = Math.min(atmoItem.duration, introEndTime + 1.5);
      lanes.push({
        id: uid(),
        itemID: atmoItem.id,
        offset: 0,
        length: Math.round(atmoLen * 100) / 100,
        volume: resolvedStyle === 'tension' ? 0.36 : 0.28,
        muted: false,
        fadeIn: Math.min(1.6, atmoLen * 0.3),
        fadeOut: Math.min(2.2, atmoLen * 0.35),
        hpfHz: 220,
        lpfHz: 6800,
        pan: 0.24,
        reverbSend: 0.42,
        duckByImpacts: true,
        note: `🌫 ${atmoLabel} (${atmoItem.name}) — trộn nền nhẹ tạo chiều sâu.`,
      });
      sfxCount++;
      layerNoteParts.push('lớp không gian nền');
    }

    // LAYER B: Bridge Transition / Climax Build right at the Hồi 1 -> Hồi 2 reveal!
    if (climaxTransitionTime != null) {
      if (resolvedStyle === 'emotional') {
        // Emotional / Travel / Flycam: soft airy swell opening wide (NO harsh explosions!)
        const softSwells = cleanSfxPool.filter(
          (it) =>
            (soundRoleOf(it) === 'transition' || soundRoleOf(it) === 'riser') &&
            keyMatches(it) &&
            it.duration <= Math.min(5.0, climaxTransitionTime! + 0.5) &&
            !/(whip|slam|crash|metal|explosion|glitch|gun|punch|braam)/i.test(it.name)
        );
        if (softSwells.length > 0) {
          const sw = softSwells[Math.floor(Math.random() * Math.min(4, softSwells.length))];
          const center = soundRoleOf(sw) === 'riser' ? riserPeakOf(sw) : transitionCenterOf(sw);
          lanes.push({
            id: uid(),
            itemID: sw.id,
            offset: Math.max(0, Math.round((climaxTransitionTime - center) * 100) / 100),
            length: Math.round(Math.min(sw.duration, center + 1.1) * 100) / 100,
            volume: 0.44,
            muted: false,
            fadeIn: Math.min(0.8, center * 0.35),
            fadeOut: 0.9,
            hpfHz: 190,
            lpfHz: 8800,
            reverbSend: 0.42,
            note: `🌬 Swell mở rộng êm (${sw.name}) đẩy mượt từ đoạn nhẹ sang đoạn rộng mở.`,
          });
          sfxCount++;
          layerNoteParts.push('swell mở rộng');
        }
      } else {
        // Cinematic / Modern / Tension: Riser + Style-matched Impact/Swoosh!
        if (!intent.forbidRisers) {
          const risers = cleanSfxPool.filter(
            (it) => soundRoleOf(it) === 'riser' && keyMatches(it) && it.duration <= climaxTransitionTime! + 0.5
          );
          if (risers.length > 0) {
            const r = risers[Math.floor(Math.random() * Math.min(4, risers.length))];
            const peak = riserPeakOf(r);
            if (climaxTransitionTime >= peak) {
              lanes.push({
                id: uid(),
                itemID: r.id,
                offset: Math.max(0, Math.round((climaxTransitionTime - peak) * 100) / 100),
                length: Math.round(Math.min(r.duration, peak + 0.35) * 100) / 100,
                volume: resolvedStyle === 'modern' ? 0.54 : 0.64,
                muted: false,
                fadeIn: Math.min(1.0, peak * 0.35),
                fadeOut: 0.35,
                hpfHz: 185,
                reverbSend: 0.34,
                note: `📈 Riser đồng tông (${r.name}) kéo căng đúng điểm chuyển sang Hồi 2.`,
              });
              sfxCount++;
              layerNoteParts.push('riser dẫn đỉnh');
            }
          }
        }

        if (!intent.forbidHits && (resolvedStyle === 'cinematic' || resolvedStyle === 'tension')) {
          const hits = cleanSfxPool.filter(
            (it) => (soundRoleOf(it) === 'hit' || soundRoleOf(it) === 'drumHit') && keyMatches(it) && it.duration <= 6
          );
          if (hits.length > 0) {
            const h = hits[Math.floor(Math.random() * Math.min(4, hits.length))];
            lanes.push({
              id: uid(),
              itemID: h.id,
              offset: climaxTransitionTime,
              length: Math.round(Math.min(h.duration, 4.0) * 100) / 100,
              volume: STUDIO_MIXING_MATRIX.impact.defaultVolume * 0.88,
              muted: false,
              fadeIn: 0.015,
              fadeOut: 1.2,
              reverbSend: 0.3,
              note: `💥 Cú Hit đồng tông ${pitchName(key.root)} (${h.name}) bùng nổ ngay điểm rơi Cao trào.`,
            });
            sfxCount++;
            layerNoteParts.push('hit cao trào');
          }
        } else if (resolvedStyle === 'modern') {
          const swells = cleanSfxPool.filter(
            (it) => soundRoleOf(it) === 'transition' && keyMatches(it) && it.duration <= 3.5
          );
          if (swells.length > 0) {
            const sw = swells[Math.floor(Math.random() * Math.min(4, swells.length))];
            const center = transitionCenterOf(sw);
            lanes.push({
              id: uid(),
              itemID: sw.id,
              offset: Math.max(0, Math.round((climaxTransitionTime - center) * 100) / 100),
              length: Math.round(Math.min(sw.duration, 2.6) * 100) / 100,
              volume: 0.48,
              muted: false,
              fadeIn: 0.12,
              fadeOut: 0.65,
              hpfHz: 200,
              reverbSend: 0.25,
              note: `⚡ Chuyển cảnh gọn hiện đại (${sw.name}) bắt thẳng vào Groove chính.`,
            });
            sfxCount++;
            layerNoteParts.push('chuyển đoạn hiện đại');
          }
        }
      }
    }

    // LAYER C: Logo Reveal / Ending Hit (when requested or Cinematic trailer)
    if ((intent.wantsLogoEnd || resolvedStyle === 'cinematic') && !intent.forbidHits && resolvedStyle !== 'emotional') {
      const endHits = cleanSfxPool.filter(
        (it) => (soundRoleOf(it) === 'hit' || soundRoleOf(it) === 'drumHit') && keyMatches(it) && it.duration <= 5
      );
      if (endHits.length > 0) {
        const h = endHits[Math.floor(Math.random() * Math.min(4, endHits.length))];
        const pos = Math.max(0, Math.min(D - 0.5, D - Math.min(2.0, h.duration)));
        lanes.push({
          id: uid(),
          itemID: h.id,
          offset: Math.round(pos * 100) / 100,
          length: Math.round(Math.min(h.duration, 2.4) * 100) / 100,
          volume: 0.78,
          muted: false,
          fadeIn: 0.015,
          fadeOut: 1.0,
          reverbSend: 0.3,
          note: `🎯 Cú Hit chốt Logo (${h.name}) đồng tông ${pitchName(key.root)} cuối video.`,
        });
        sfxCount++;
        layerNoteParts.push('hit chốt cuối');
      }
    }
  }

  lanes.sort((a, b) => a.offset - b.offset);

  const reverbPreset: ReverbPreset = policy.defaultReverb;
  const designSummary = layerNoteParts.length > 0 ? ` + mix ${layerNoteParts.join(', ')}` : '';

  return {
    id: uid(),
    title: `🎧 ${track.name}`,
    summary: `Phong cách ${policy.viLabel} · Dựng & Mix từ "${track.name}" (${keyName(key)} · ${bpm} BPM · ${Math.round(D)}s${designSummary}).`,
    key,
    bpm,
    duration: D,
    sections,
    lanes,
    reverbPreset,
    chordProgression: `${policy.viLabel} · ${keyName(key)}`,
    engine: `Smart Mix v2 · ${policy.viLabel}`,
    prompt,
  };
}
