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
import { STUDIO_MIXING_MATRIX } from './musicRules';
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
 * Discovers complete instrumental background music tracks (>= 40s) across the user's library
 * (automatically filters out SFX one-shots, ambience loops, vocal/lyric pop songs, and individual stem fragments).
 */
export function detectFullMusicTracks(items: SoundItem[], stemItemIds?: Set<string>): SoundItem[] {
  const out: SoundItem[] = [];

  for (const it of items) {
    if (stemItemIds && stemItemIds.has(it.id)) continue;
    // Skip 12-key SFX bundles
    if (Object.keys(it.variants || {}).length >= 2) continue;
    // Complete background music tracks are >= 40s (up to 15 min)
    if (it.duration < 40 || it.duration > 900) continue;
    const fp = anyPath(it);
    if (!fp) continue;

    // Skip factory Multiply Sound drone/pad beds (those aren't full rhythm+melody songs)
    const packLc = it.pack.toLowerCase();
    if (!it.id.startsWith('my:') && (packLc.includes('film score sound pack') || packLc.includes('chptrs'))) {
      continue;
    }

    const blob = `${it.name} ${it.rawName || ''} ${it.category} ${it.subcategory || ''} ${fp}`;
    // Skip ambience-only recordings
    if (AMBIENCE_ONLY_RX.test(blob)) continue;
    // Skip songs with lyrics / vocals
    if (LYRIC_SONG_RX.test(blob)) continue;
    if (classifySoundVoice(it).hasVoice) continue;

    // Skip obvious SFX-only folders if somehow a long SFX exists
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
  const resolvedStyle = style && style !== 'auto' ? style : resolveAutoStyleFromIntent(intent);
  const excluded = new Set(excludeTrackIds);
  const fresh = tracks.filter((t) => !excluded.has(t.id));
  const pool = fresh.length > 0 ? fresh : tracks;

  const scored = pool
    .map((t) => {
      const fp = anyPath(t);
      const blob = `${t.name} ${t.rawName || ''} ${t.pack} ${t.category} ${fp}`.toLowerCase();
      let sc = Math.random() * 2.0;

      // Boost tracks from explicitly named background music folders
      if (/(nhạc\s*nền|background|music|bgm|soundtrack|score|trailer|instrumental|không\s*lời|không\s*bản\s*quyền)/i.test(blob)) {
        sc += 2.5;
      }

      if (resolvedStyle === 'cinematic' || intent.epic || intent.action) {
        if (/(epic|trailer|cinematic|hybrid|action|hero|war|battle|orchestr|dramatic|power|hành\s*động|hùng\s*tráng|điện\s*ảnh)/.test(blob)) sc += 8.0;
        if (/(lullaby|sleep|meditation|spa|chill\s*lofi)/.test(blob)) sc -= 5.0;
      }
      if (resolvedStyle === 'emotional' || intent.sad || intent.romantic) {
        if (/(sad|emotional|piano|strings|violin|cello|romantic|wedding|inspiring|hope|warm|memory|story|buồn|cảm\s*xúc|lãng\s*mạn|nhẹ\s*nhàng|tình\s*cảm)/.test(blob)) sc += 8.0;
        if (/(trap|dubstep|metal|hardcore|aggressive|phonk)/.test(blob)) sc -= 6.0;
      }
      if (resolvedStyle === 'modern' || intent.modern) {
        if (/(tech|modern|corporate|future|electronic|synth|cyber|upbeat|fashion|review|product|vlog|hip\s*hop|beat|edm|công\s*nghệ|hiện\s*đại)/.test(blob)) sc += 8.0;
      }
      if (resolvedStyle === 'tension' || intent.horror || intent.tense) {
        if (/(dark|tension|suspense|thriller|horror|mystery|crime|detective|eerie|scary|kịch\s*tính|căng\s*thẳng|kinh\s*dị|bí\s*ẩn)/.test(blob)) sc += 8.0;
        if (/(happy|funny|comedy|wedding|vlog|summer)/.test(blob)) sc -= 6.0;
      }
      if (resolvedStyle === 'minimal' || intent.minimal) {
        if (/(minimal|ambient|corporate|soft|calm|podcast|lofi|chill|clean|light|nhẹ|êm|tối\s*giản)/.test(blob)) sc += 7.0;
      }
      if (intent.happy) {
        if (/(happy|upbeat|bright|inspiring|uplifting|travel|summer|vlog|fun|positive|vui|tươi\s*sáng|du\s*lịch|truyền\s*cảm\s*hứng)/.test(blob)) sc += 8.0;
      }

      for (const req of intent.requestedInstruments) {
        if (blob.includes(req)) sc += 6.0;
      }

      if (intent.bpm && t.bpm) {
        sc += Math.max(-3, 3 - Math.abs(t.bpm - intent.bpm) / 18);
      }
      return { t, sc };
    })
    .sort((a, b) => b.sc - a.sc);

  const bestSc = scored[0].sc;
  const closeTop = scored.filter((x) => x.sc >= bestSc - 3.0).slice(0, 4);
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

  // Smooth curve over 2s window (4 steps) to find musical sections, not single drum spikes
  const smooth = curve.map((_, i) => {
    let s = 0;
    let c = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(curve.length - 1, i + 2); k++) {
      s += curve[k];
      c++;
    }
    return s / Math.max(1, c);
  });

  // 1. Intro start: first frame above 8% energy (skips dead silence at 0:00)
  let introStart = 0;
  for (let i = 0; i < Math.min(curve.length, 24); i++) {
    if (curve[i] >= 0.08) {
      introStart = Math.max(0, i * stepSec - 0.15);
      break;
    }
  }

  // 2. Climax peak: highest sustained 4-second energy window between 25% and 88% of song
  const minClimaxIdx = Math.floor(smooth.length * 0.25);
  const maxClimaxIdx = Math.max(minClimaxIdx + 1, Math.floor(smooth.length * 0.88));
  let bestClimaxIdx = minClimaxIdx;
  let bestClimaxVal = -1;
  for (let i = minClimaxIdx; i < maxClimaxIdx; i++) {
    // Reward both high energy AND a jump up from 2s earlier (true drop!)
    const prevVal = smooth[Math.max(0, i - 4)];
    const dropBonus = Math.max(0, smooth[i] - prevVal) * 0.35;
    const val = smooth[i] + dropBonus;
    if (val > bestClimaxVal) {
      bestClimaxVal = val;
      bestClimaxIdx = i;
    }
  }
  const climaxTime = bestClimaxIdx * stepSec;

  // 3. Quiet pocket: calmest audible window in the first 70% of song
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
 * Smart Cut Full-Track Arranger:
 * Uses ONE real complete background music track, cuts & crossfades its own Intro + Climax
 * to fit exact video duration `D` seamlessly, and optionally adds key-matched 12-tone SFX accents!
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
  const style = opts.style && opts.style !== 'auto' ? opts.style : resolveAutoStyleFromIntent(intent);
  const D = Math.max(8, Math.min(180, opts.duration ?? intent.duration));
  const songDur = Math.max(10, analysis.duration || track.duration);
  const key = analysis.key;
  const bpm = analysis.bpm || track.bpm || 120;
  const allowSfx = opts.includeSfx !== false && !intent.forbidSfx && style !== 'minimal';

  const lanes: StackLane[] = [];
  const sections: ArrangementSection[] = [];
  let sfxCount = 0;

  // Decide cut strategy based on user's requested arc & song length
  const wantsTwoPartBridge =
    songDur >= D + 14 &&
    D >= 18 &&
    intent.arcType !== 'flat_underscore' &&
    intent.arcType !== 'start_strong' &&
    intent.arcType !== 'fade_out' &&
    style !== 'minimal' &&
    analysis.climaxTime >= analysis.introStart + Math.min(14, D * 0.45) + 4;

  let climaxTransitionTime: number | null = null;

  if (intent.arcType === 'start_strong') {
    // Jump straight into the song's high-energy section!
    const startAt = Math.max(0, Math.min(songDur - D, analysis.climaxTime - 2.0));
    const len = Math.min(D, songDur - startAt);
    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: 0,
      trimStart: Math.round(startAt * 100) / 100,
      length: Math.round(len * 100) / 100,
      volume: 0.9,
      muted: false,
      preserveBalance: true,
      fadeIn: 0.35,
      fadeOut: Math.min(2.2, len * 0.2),
      duckByImpacts: allowSfx,
      note: `🎧 Nhạc nền gốc (${track.name}) — cắt thẳng vào đoạn cao trào (${Math.round(startAt)}s) theo yêu cầu mạnh từ đầu.`,
    });
    sections.push(
      { id: uid(), name: 'Bùng nổ từ đầu', start: 0, end: Math.round(len * 0.6), energy: 0.88, description: `Chạy liền mạch từ đoạn cao trào (${Math.round(startAt)}s) của bài gốc` },
      { id: uid(), name: 'Giữ nhịp & Chốt', start: Math.round(len * 0.6), end: len, energy: 0.92, description: 'Giữ trọn giai điệu & fade-out mượt cuối video' }
    );
  } else if (wantsTwoPartBridge) {
    // Smart Hollywood Music Edit: Real Intro (Part 1) -> Smooth Crossfade + Riser/Swell -> Real Climax Drop (Part 2)!
    const splitT = Math.round(D * (intent.wantsQuietMiddle ? 0.46 : 0.42) * 10) / 10;
    const xfade = 1.4;
    const part1Start = analysis.introStart;
    const part1Len = Math.min(splitT + xfade, songDur - part1Start);

    // Pick climax window so it lands cleanly on the song's real peak!
    const part2Needed = D - splitT;
    const part2Start = Math.max(
      part1Start + splitT + 2,
      Math.min(songDur - part2Needed, analysis.climaxTime - 1.5)
    );
    const part2Len = Math.min(part2Needed, Math.max(2, songDur - part2Start));

    climaxTransitionTime = splitT;

    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: 0,
      trimStart: part1Start > 0.05 ? Math.round(part1Start * 100) / 100 : null,
      length: Math.round(part1Len * 100) / 100,
      volume: 0.86,
      muted: false,
      preserveBalance: true,
      fadeIn: 0.5,
      fadeOut: xfade,
      duckByImpacts: allowSfx,
      note: `🎧 Đoạn Mở êm của "${track.name}" (từ ${Math.round(part1Start)}s trong bài gốc).`,
    });

    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: splitT,
      trimStart: Math.round(part2Start * 100) / 100,
      length: Math.round(part2Len * 100) / 100,
      volume: 0.92,
      muted: false,
      preserveBalance: true,
      fadeIn: xfade,
      fadeOut: Math.min(2.4, part2Len * 0.22),
      duckByImpacts: allowSfx,
      note: `🎧 Nối mượt sang đoạn Cao trào đỉnh nhất (${Math.round(part2Start)}s trong bài gốc).`,
    });

    sections.push(
      { id: uid(), name: 'Hồi 1 · Mở nhạc nền', start: 0, end: splitT, energy: 0.42, description: `Đoạn mở êm tự nhiên của bài gốc (${Math.round(part1Start)}s)` },
      { id: uid(), name: 'Hồi 2 · Cao trào bùng nổ', start: splitT, end: D, energy: 0.94, description: `Nối mượt sang điệp khúc/đỉnh năng lượng (${Math.round(part2Start)}s) của bài gốc` }
    );
  } else {
    // Clean single uninterrupted slice of the real track (ideal for Emotional, Minimal, Fade-Out, or when Climax is already near the start)
    const startAt =
      intent.arcType === 'flat_underscore' || style === 'minimal'
        ? Math.min(Math.max(0, songDur - D), analysis.quietTime)
        : Math.min(Math.max(0, songDur - D), analysis.introStart);
    const len = Math.min(D, songDur - startAt);
    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: 0,
      trimStart: startAt > 0.05 ? Math.round(startAt * 100) / 100 : null,
      length: Math.round(len * 100) / 100,
      volume: style === 'minimal' ? 0.78 : 0.9,
      muted: false,
      preserveBalance: true,
      fadeIn: 0.6,
      fadeOut: Math.min(2.5, len * 0.22),
      duckByImpacts: allowSfx,
      note: `🎧 Nhạc nền hoàn chỉnh "${track.name}" — phát liền mạch chuẩn gốc, fade-out êm.`,
    });
    const mid = Math.round(len * 0.5);
    sections.push(
      { id: uid(), name: 'Mở & Dẫn dắt', start: 0, end: mid, energy: 0.48, description: 'Giai điệu gốc liền mạch tự nhiên' },
      { id: uid(), name: 'Phát triển & Kết êm', start: mid, end: len, energy: style === 'minimal' ? 0.48 : 0.74, description: 'Giữ trọn mạch cảm xúc & dịu dần cuối bài' }
    );
  }

  // Optional 12-Tone SFX Accents (ONLY clean bridge Riser/Swell at cut point + optional Logo End Hit!)
  if (allowSfx && sfxPool.length > 0) {
    const keyMatches = (it: SoundItem) => {
      const rts = availableRoots(it);
      return rts.length === 0 || rts.length > 1 || rts[0] === key.root;
    };

    if (climaxTransitionTime != null && style !== 'emotional') {
      if (!intent.forbidRisers) {
        const risers = sfxPool.filter(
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
              volume: 0.62,
              muted: false,
              fadeIn: Math.min(1.0, peak * 0.35),
              fadeOut: 0.35,
              hpfHz: 185,
              reverbSend: 0.34,
              note: `SFX Riser 12 tông (${r.name}) kéo mượt qua điểm chuyển sang Cao trào.`,
            });
            sfxCount++;
          }
        }
      }

      if (!intent.forbidHits && (style === 'cinematic' || style === 'tension' || intent.epic || intent.action)) {
        const hits = sfxPool.filter(
          (it) => (soundRoleOf(it) === 'hit' || soundRoleOf(it) === 'drumHit') && keyMatches(it) && it.duration <= 6
        );
        if (hits.length > 0) {
          const h = hits[Math.floor(Math.random() * Math.min(4, hits.length))];
          lanes.push({
            id: uid(),
            itemID: h.id,
            offset: climaxTransitionTime,
            length: Math.round(Math.min(h.duration, 4.0) * 100) / 100,
            volume: STUDIO_MIXING_MATRIX.impact.defaultVolume * 0.9,
            muted: false,
            fadeIn: 0.015,
            fadeOut: 1.2,
            reverbSend: 0.28,
            note: `SFX Hit đồng tông (${pitchName(key.root)}) chốt ngay điểm bùng nổ Cao trào.`,
          });
          sfxCount++;
        }
      } else {
        // Soft swell bridge for Modern/Emotional
        const swells = sfxPool.filter(
          (it) =>
            soundRoleOf(it) === 'transition' &&
            keyMatches(it) &&
            it.duration <= 4.5 &&
            !/(whip|slam|crash|metal|explosion)/i.test(it.name)
        );
        if (swells.length > 0) {
          const sw = swells[Math.floor(Math.random() * Math.min(4, swells.length))];
          const center = transitionCenterOf(sw);
          lanes.push({
            id: uid(),
            itemID: sw.id,
            offset: Math.max(0, Math.round((climaxTransitionTime - center) * 100) / 100),
            length: Math.round(Math.min(sw.duration, 3.0) * 100) / 100,
            volume: 0.45,
            muted: false,
            fadeIn: 0.2,
            fadeOut: 0.85,
            hpfHz: 180,
            reverbSend: 0.38,
            note: `Swell chuyển đoạn êm (${sw.name}) nối liền 2 hồi nhạc.`,
          });
          sfxCount++;
        }
      }
    }

    if (intent.wantsLogoEnd && !intent.forbidHits) {
      const endHits = sfxPool.filter(
        (it) => (soundRoleOf(it) === 'hit' || soundRoleOf(it) === 'drumHit') && keyMatches(it) && it.duration <= 5
      );
      if (endHits.length > 0) {
        const h = endHits[Math.floor(Math.random() * Math.min(4, endHits.length))];
        const pos = Math.max(0, Math.min(D - 0.5, D - Math.min(2.0, h.duration)));
        lanes.push({
          id: uid(),
          itemID: h.id,
          offset: Math.round(pos * 100) / 100,
          volume: 0.78,
          muted: false,
          fadeIn: 0.015,
          fadeOut: 1.0,
          reverbSend: 0.3,
          note: `SFX Hit chốt Logo (${h.name}) đồng tông ${pitchName(key.root)} cuối video.`,
        });
        sfxCount++;
      }
    }
  }

  lanes.sort((a, b) => a.offset - b.offset);

  const reverbPreset: ReverbPreset = style === 'minimal' || style === 'modern' ? 'room' : 'hall';

  return {
    id: uid(),
    title: `🎧 ${track.name}`,
    summary: `Cắt dựng thông minh từ bài nhạc nền gốc "${track.name}" (${keyName(key)} · ${bpm} BPM · dài ${Math.round(D)}s${
      climaxTransitionTime != null ? ` · nối êm Mở màn → Cao trào tại ${Math.round(climaxTransitionTime)}s` : ' · chạy liền mạch'
    }${sfxCount > 0 ? ` + ${sfxCount} điểm nhấn SFX đồng tông` : ''}).`,
    key,
    bpm,
    duration: D,
    sections,
    lanes,
    reverbPreset,
    chordProgression: `Nhạc nền gốc hoàn chỉnh · ${keyName(key)}`,
    engine: 'Smart Cut v1 (Nhạc nền + Auto SFX)',
    prompt,
  };
}
