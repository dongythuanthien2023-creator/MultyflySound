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
import { estimateBeatPhase } from './audioEar';
import { STUDIO_MIXING_MATRIX, STYLE_POLICIES } from './musicRules';
import { classifySoundVoice } from './voiceFilter';

export interface TrackEnergyAnalysis {
  duration: number;
  key: MusicalKey;
  bpm: number;
  /** First strong beat / downbeat offset in seconds (for beat-aligned cutting) */
  beatPhase: number;
  /** Opening 20% relative energy 0..1 (detects tracks that start loud vs genuinely gentle) */
  introEnergy: number;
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

// Hard Theme Guard: SFX textures that NEVER belong in natural/travel/vlog/emotional/minimal videos
const HARSH_SCIFI_HORROR_RX =
  /(sci[\s-]?fi|alien|ufo|laser|cyber|robot|glitch|stutter|interference|horror|monster|zombie|scream|demon|gun|weapon|metal|clang|industrial|braam|distortion|static|radio|error|alarm|siren|zapp?|phaser|space\s*ship|plasma|digital\s*noise|bitcrush|scratch|shatter|explosion|bomb|punch|slap)/i;

const HORROR_MONSTER_RX = /(horror|monster|zombie|scream|demon|ghost|scary|eerie|creepy)/i;

function uid(): string {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}

/**
 * Snaps any timestamp `t` to the nearest musical beat or bar grid point derived from `beatPhase` & `bpm`.
 */
export function snapTimeToBeatGrid(
  t: number,
  bpm: number,
  beatPhase: number,
  beatsPerGrid = 4,
  minT = 0,
  maxT = Infinity
): number {
  const safeBpm = bpm >= 55 && bpm <= 195 ? bpm : 120;
  const grid = (60 / safeBpm) * Math.max(1, beatsPerGrid);
  const k = Math.round((t - beatPhase) / grid);
  let snapped = beatPhase + k * grid;
  if (snapped < minT) snapped += Math.ceil((minT - snapped) / grid) * grid;
  if (snapped > maxT) snapped -= Math.ceil((snapped - maxT) / grid) * grid;
  return Math.round(Math.max(minT, Math.min(maxT, snapped)) * 1000) / 1000;
}

/**
 * Theme/Palette Compatibility Filter (Nhóm A):
 * Blocks mismatched textures like "Sci Fi Risers - Fluttering Alien" from Travel/Nature/Emotional/Minimal videos
 * using BOTH keyword rules AND real measured Audio Ear `harshness`!
 */
export function isSfxCompatibleWithTheme(
  sfx: SoundItem,
  resolvedStyle: Exclude<ComposeStyle, 'auto'>,
  promptLc: string
): boolean {
  const blob = `${sfx.name} ${sfx.rawName || ''} ${sfx.category} ${sfx.subcategory || ''}`;
  const wantsSciFi = /(sci[\s-]?fi|viễn\s*tưởng|robot|alien|cyber|vũ\s*trụ|không\s*gian\s*ảo|glitch|công\s*nghệ\s*cao)/i.test(promptLc);
  const wantsHorror = /(kinh\s*dị|horror|ma|rùng\s*rợn|ám\s*ảnh|jump\s*scare|creepy)/i.test(promptLc);

  if (resolvedStyle === 'emotional' || resolvedStyle === 'minimal') {
    if (!wantsSciFi && !wantsHorror && HARSH_SCIFI_HORROR_RX.test(blob)) return false;
    // Also reject acoustically harsh / metallic / noisy SFX measured by Universal Audio Ear
    if (sfx.profile?.harshness != null && sfx.profile.harshness > 0.64) return false;
    return true;
  }

  if (resolvedStyle === 'modern') {
    if (!wantsHorror && HORROR_MONSTER_RX.test(blob)) return false;
    if (!wantsSciFi && /(alien|ufo|monster|braam|explosion|gun|weapon)/i.test(blob)) return false;
    return true;
  }

  if (resolvedStyle === 'cinematic') {
    if (!wantsSciFi && /(alien|ufo|laser|glitch|8bit|arcade|comedy|cartoon)/i.test(blob)) return false;
    if (!wantsHorror && /(zombie|scream|demon)/i.test(blob)) return false;
    return true;
  }

  // tension
  if (!wantsSciFi && /(alien|ufo|arcade|comedy|cartoon|happy|cheerful|bright\s*chime)/i.test(blob)) return false;
  return true;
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

/**
 * Selects the best-fitting background music track by fusing:
 * 1) Real acoustic DNA cached by Universal Audio Ear (`detectedKey`, `brightness`, `bassWeight`, `introEnergy`, `density`, `detectedBpm`)
 * 2) Strong Style discrimination + Vietnamese/English prompt context!
 */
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
  const wantsSoftOpen = /(mở\s*đầu\s*nhẹ|mở\s*êm|nhẹ\s*nhàng\s*rồi|êm\s*dịu|từ\s*từ\s*mở)/i.test(promptLc);

  const scored = pool
    .map((t) => {
      const fp = anyPath(t);
      const blob = `${t.name} ${t.rawName || ''} ${t.pack} ${t.category} ${fp}`.toLowerCase();
      const prof = t.profile;
      let sc = Math.random() * 1.4;

      if (/(nhạc\s*nền|background|music|bgm|soundtrack|score|trailer|instrumental|không\s*lời|không\s*bản\s*quyền)/i.test(blob)) {
        sc += 1.6;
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
          if (/(happy|upbeat|bright|inspiring|uplifting|travel|vlog|summer|adventure|nature|hope|sky|sun|freedom|acoustic|indie|du\s*lịch|tươi\s*sáng|truyền\s*cảm\s*hứng|phóng\s*khoáng)/.test(blob)) sc += styleBoost + 1.0;
          if (/(\bsad\b|buồn|\bdark\b|horror|tragic|cry|melancholy|lãng\s*mạn)/.test(blob)) sc -= 7.0;
        } else {
          if (/(\bsad\b|emotional|piano|strings|violin|cello|romantic|wedding|warm|memory|story|buồn|cảm\s*xúc|lãng\s*mạn|tình\s*cảm|sâu\s*lắng)/.test(blob)) sc += styleBoost;
          if (/(trap|dubstep|metal|\bedm\b|cyber|action|horror|comedy)/.test(blob)) sc -= 8.0;
        }
      }

      // 2. Real Acoustic DNA Scoring (from Universal Audio Ear cache — works even on vague filenames!)
      if (prof) {
        const wantsBrightMajor = intent.happy || wantsTravelVlog || intent.mode === 'major';
        const wantsDarkMinor = intent.horror || intent.tense || intent.sad || resolvedStyle === 'tension' || intent.mode === 'minor';

        if (prof.detectedKey) {
          if (wantsBrightMajor && !wantsDarkMinor) {
            sc += prof.detectedKey.mode === 'major' ? 5.5 : -3.0;
          } else if (wantsDarkMinor) {
            sc += prof.detectedKey.mode === 'minor' ? 5.5 : -3.5;
          }
        }

        if (wantsSoftOpen && prof.introEnergy != null) {
          // Strongly favor tracks that ACTUALLY start gently, penalize wall-of-sound openings!
          if (prof.introEnergy <= 0.45) sc += 6.5;
          else if (prof.introEnergy >= 0.72) sc -= 4.5;
        }

        if (resolvedStyle === 'tension' || intent.horror || intent.tense) {
          if (prof.brightness <= 0.42) sc += 4.0;
          if (prof.bassWeight >= 0.48) sc += 3.0;
        } else if (wantsBrightMajor) {
          if (prof.brightness >= 0.44 && (prof.harshness ?? 0.2) < 0.65) sc += 4.0;
        }

        if (resolvedStyle === 'minimal' || intent.calm) {
          if (prof.density <= 0.42 && prof.energy <= 0.62) sc += 5.0;
          else if (prof.density >= 0.72) sc -= 4.0;
        } else if (resolvedStyle === 'modern' || resolvedStyle === 'cinematic') {
          if (prof.energy >= 0.5) sc += 2.5;
        }
      }

      // 3. Direct Prompt Context Boosts
      const ctxWeight = explicitStyle && explicitStyle !== 'emotional' ? 6.0 : 10.0;
      if (wantsTravelVlog) {
        if (/(travel|vlog|tropical|summer|nature|flycam|inspiring|uplifting|happy|upbeat|adventure|road|\bsun\b|\bsky\b|freedom|du\s*lịch|tươi\s*sáng|\bvui\b)/.test(blob)) sc += ctxWeight;
      }
      if (wantsFoodLife) {
        if (/(chill|lofi|jazz|cafe|coffee|bossa|acoustic|cooking|food|warm|lounge|ẩm\s*thực|nhẹ\s*nhàng)/.test(blob)) sc += ctxWeight;
      }
      if (intent.sad && !intent.happy) {
        if (/(\bsad\b|buồn|piano|melancholy|lonely|tears|emotional|sâu\s*lắng)/.test(blob)) sc += 8.0;
      }
      if (intent.romantic) {
        if (/(romantic|lãng\s*mạn|wedding|love|tình\s*cảm)/.test(blob)) sc += 8.0;
      }

      for (const req of intent.requestedInstruments) {
        if (blob.includes(req)) sc += 7.0;
      }

      const effBpm = prof?.detectedBpm || t.bpm;
      if (intent.bpm && effBpm) {
        sc += Math.max(-3, 3.5 - Math.abs(effBpm - intent.bpm) / 16);
      }
      return { t, sc };
    })
    .sort((a, b) => b.sc - a.sc);

  const bestSc = scored[0].sc;
  const closeTop = scored.filter((x) => x.sc >= bestSc - 2.2).slice(0, 3);
  return closeTop[Math.floor(Math.random() * closeTop.length)].t;
}

/**
 * Pure PCM analyzer that locates Intro start, Quiet pocket, Climax drop, Intro Energy, and Beat Phase inside any full music track.
 */
export function computeTrackEnergyLandmarks(
  mono: Float32Array,
  sampleRate: number,
  key: MusicalKey,
  bpm: number
): TrackEnergyAnalysis {
  const safeSr = Math.max(1, sampleRate);
  const duration = mono.length / safeSr;
  const safeBpm = bpm >= 55 && bpm <= 195 ? bpm : 120;

  // Fine 25ms RMS frames for accurate beatPhase detection
  const fineSec = 0.025;
  const fineWin = Math.max(16, Math.floor(safeSr * fineSec));
  const fineLen = Math.max(1, Math.floor(mono.length / fineWin));
  const fineRms = new Float32Array(fineLen);
  for (let f = 0; f < fineLen; f++) {
    const st = f * fineWin;
    const en = Math.min(mono.length, st + fineWin);
    const stride = Math.max(1, Math.floor((en - st) / 64));
    let sq = 0;
    let cnt = 0;
    for (let i = st; i < en; i += stride) {
      sq += mono[i] * mono[i];
      cnt++;
    }
    fineRms[f] = Math.sqrt(sq / Math.max(1, cnt));
  }
  const beatPhase = estimateBeatPhase(fineRms, fineSec, safeBpm);

  // Coarse 0.5s RMS curve for macro structure (intro / quiet pocket / climax)
  const stepSec = 0.5;
  const winSamples = Math.max(64, Math.floor(safeSr * stepSec));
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
      introStart = Math.max(0, i * stepSec - 0.12);
      break;
    }
  }

  const introEndIdx = Math.max(2, Math.floor(smooth.length * 0.2));
  let introSum = 0;
  for (let i = 0; i < introEndIdx; i++) introSum += smooth[i];
  const introEnergy = Math.round(Math.min(1, introSum / introEndIdx) * 100) / 100;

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
  const rawClimax = bestClimaxIdx * stepSec;
  const climaxTime = snapTimeToBeatGrid(rawClimax, safeBpm, beatPhase, 2, 0, Math.max(0, duration - 2));

  let bestQuietIdx = Math.min(smooth.length - 1, Math.floor(introStart / stepSec) + 2);
  let bestQuietVal = Infinity;
  const maxQuietIdx = Math.max(bestQuietIdx + 1, Math.floor(smooth.length * 0.7));
  for (let i = bestQuietIdx; i < maxQuietIdx; i++) {
    if (smooth[i] >= 0.12 && smooth[i] < bestQuietVal) {
      bestQuietVal = smooth[i];
      bestQuietIdx = i;
    }
  }
  const rawQuiet = bestQuietIdx * stepSec;
  const quietTime = snapTimeToBeatGrid(rawQuiet, safeBpm, beatPhase, 2, introStart, Math.max(introStart, duration - 4));

  return {
    duration,
    key,
    bpm: safeBpm,
    beatPhase,
    introEnergy,
    curve,
    stepSec,
    introStart: Math.round(introStart * 100) / 100,
    climaxTime: Math.round(climaxTime * 100) / 100,
    quietTime: Math.round(quietTime * 100) / 100,
  };
}

/**
 * Smart Mix Engine v3 (Beat-Aligned + Theme-Locked + Multi-Pass Sound Design):
 * - Snaps cuts & entrances to real Beat/Bar boundaries (`beatPhase` + `bpm`) with Reverb-Wash seams (no double-drum clashing!).
 * - Picks the track's genuine quiet pocket when prompt asks for soft opening on a loud-starting track.
 * - Uses Universal Audio Ear true `peakTime` + Theme Guard (bans Sci-Fi/Alien/Horror SFX from natural/emotional videos!).
 * - Applies 4 Multi-Pass film-scoring techniques:
 *   1) Music Ghost Swell (reversed high-reverb slice of the SAME song leading seamlessly into Hồi 2!)
 *   2) Reverse + Forward SFX Mirror (same clean SFX reversed into Beat 1, then forward at Beat 1!)
 *   3) BPM Rhythmic Panning Echo (2 decaying L/R-panned LPF echo passes locked to +1 & +2 beats!)
 *   4) Bookend Outro `A → B → A'` (reuses gentle opening motif as Hồi 3 closing act for rounded film endings!)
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
  const bpm = analysis.bpm || track.profile?.detectedBpm || track.bpm || 120;
  const beatPhase = analysis.beatPhase ?? track.profile?.beatPhase ?? 0;
  const beatSec = 60 / Math.max(55, Math.min(195, bpm));
  const barSec = beatSec * 4;
  const allowSfx = opts.includeSfx !== false && !intent.forbidSfx && resolvedStyle !== 'minimal';

  const wantsSoftOpen = /(mở\s*đầu\s*nhẹ|nhẹ\s*nhàng\s*rồi\s*rộng|rộng\s*mở|mở\s*êm|tăng\s*dần|bùng\s*nổ|từ\s*từ)/i.test(promptLc);
  const wantsSoftEnd = /(dịu\s*dần|nhẹ\s*nhàng|lắng\s*đọng|mở\s*đầu\s*nhẹ\s*nhàng\s*rồi\s*rộng|cảm\s*xúc|kết\s*êm|du\s*lịch|flycam)/i.test(promptLc);
  const wantsNatureAir = /(thiên\s*nhiên|flycam|du\s*lịch|rừng|biển|gió|mưa|nature|wind|rain|ocean|travel)/i.test(promptLc);

  const lanes: StackLane[] = [];
  const sections: ArrangementSection[] = [];
  const layerNoteParts: string[] = [];

  const splitRatio =
    resolvedStyle === 'modern'
      ? 0.28
      : resolvedStyle === 'cinematic'
      ? 0.38
      : resolvedStyle === 'tension'
      ? 0.48
      : 0.42;

  // Smart Quiet-Pocket Intro (Nhóm D): if user wants gentle intro but 0:00 blasts loud, pick the calmest pocket!
  const useQuietIntro =
    wantsSoftOpen &&
    analysis.introEnergy > 0.62 &&
    analysis.quietTime > analysis.introStart + 3 &&
    analysis.climaxTime - analysis.quietTime >= Math.min(8, D * 0.25);

  const part1Start = useQuietIntro
    ? snapTimeToBeatGrid(analysis.quietTime, bpm, beatPhase, 4, analysis.introStart, Math.max(analysis.introStart, songDur - 10))
    : snapTimeToBeatGrid(analysis.introStart, bpm, beatPhase, 2, 0, Math.max(0, songDur - 10));

  // Bookend Outro A -> B -> A' (Multi-Pass #4) for Emotional / Fade-out / Soft-Ending requests >= 30s
  const useBookendOutro =
    D >= 30 &&
    !intent.wantsLogoEnd &&
    intent.arcType !== 'start_strong' &&
    resolvedStyle !== 'minimal' &&
    resolvedStyle !== 'cinematic' &&
    (resolvedStyle === 'emotional' || intent.arcType === 'fade_out' || wantsSoftEnd);

  const outroBarsDur = useBookendOutro ? Math.min(7.5, Math.max(4.5, Math.round(barSec * 2 * 100) / 100)) : 0;
  const mainBodyEnd = useBookendOutro ? Math.round((D - outroBarsDur) * 100) / 100 : D;

  // Smart Continuous Mode: if song fits close to D AND already peaks naturally inside the target window, don't force a jump-cut!
  const naturalClimaxRel = analysis.climaxTime - part1Start;
  const canPlayContinuously =
    !useQuietIntro &&
    songDur <= D + 18 &&
    naturalClimaxRel >= D * 0.24 &&
    naturalClimaxRel <= mainBodyEnd - 5 &&
    intent.arcType !== 'start_strong';

  const wantsTwoPartBridge =
    !canPlayContinuously &&
    songDur >= D + 8 &&
    D >= 16 &&
    intent.arcType !== 'flat_underscore' &&
    intent.arcType !== 'start_strong' &&
    resolvedStyle !== 'minimal' &&
    analysis.climaxTime >= part1Start + Math.min(8, D * splitRatio) + 2;

  let climaxTransitionTime: number | null = null;
  let climaxSourceTime = analysis.climaxTime;
  let introEndTime = snapTimeToBeatGrid(D * splitRatio, bpm, 0, 4, 4, Math.max(6, mainBodyEnd - 6));

  // Dynamic LPF opening bloom per style
  const introLpfStart =
    resolvedStyle === 'tension'
      ? 2200
      : resolvedStyle === 'cinematic'
      ? 3200
      : resolvedStyle === 'emotional' && wantsSoftOpen
      ? 3400
      : resolvedStyle === 'modern'
      ? 5400
      : undefined;
  const introLpfEnd = introLpfStart ? (resolvedStyle === 'tension' ? 5800 : 16500) : undefined;

  if (intent.arcType === 'start_strong') {
    const startAt = snapTimeToBeatGrid(Math.max(0, Math.min(songDur - D, analysis.climaxTime - beatSec * 2)), bpm, beatPhase, 2, 0, Math.max(0, songDur - 6));
    const len = Math.min(D, songDur - startAt);
    introEndTime = Math.round(len * 0.45 * 10) / 10;
    climaxSourceTime = startAt;
    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: 0,
      trimStart: Math.round(startAt * 100) / 100,
      length: Math.round(len * 100) / 100,
      volume: 0.92,
      muted: false,
      preserveBalance: true,
      fadeIn: 0.25,
      fadeOut: Math.min(2.2, len * 0.2),
      duckByImpacts: allowSfx,
      note: `🎧 [${policy.viLabel}] Bắt thẳng vào phách 1 cao trào (${Math.round(startAt)}s) theo yêu cầu mạnh từ đầu.`,
    });
    sections.push(
      { id: uid(), name: 'Bùng nổ từ đầu', start: 0, end: Math.round(len * 0.6), energy: 0.9, description: `Vào thẳng đoạn năng lượng cao nhất (${Math.round(startAt)}s)` },
      { id: uid(), name: 'Duy trì & Chốt', start: Math.round(len * 0.6), end: len, energy: 0.94, description: 'Giữ nhịp mạnh mẽ & chốt mượt cuối video' }
    );
  } else if (wantsTwoPartBridge) {
    // Beat-Aligned Cut: exact bar duration for Hồi 1 so Beat 1 of Hồi 2 lands on-grid!
    const targetSplit = mainBodyEnd * splitRatio;
    const barsInPart1 = Math.max(2, Math.round(targetSplit / barSec));
    const splitT = Math.round(Math.max(4, Math.min(mainBodyEnd - 5, barsInPart1 * barSec)) * 100) / 100;
    introEndTime = splitT;

    // Clean Reverb-Wash Seam (short 0.45–0.65s tail instead of muddy 1.5s double-drum clash!)
    const seamFadeOut = Math.min(0.65, beatSec * 1.1);
    const seamFadeIn = Math.min(0.32, beatSec * 0.55);
    const part1Len = Math.min(splitT + seamFadeOut * 0.45, songDur - part1Start);

    const part2Needed = mainBodyEnd - splitT;
    const rawPart2Start = Math.max(
      part1Start + splitT + 2,
      Math.min(songDur - part2Needed, analysis.climaxTime)
    );
    const part2Start = snapTimeToBeatGrid(rawPart2Start, bpm, beatPhase, 4, part1Start + 4, Math.max(part1Start + 4, songDur - Math.min(part2Needed, 6)));
    const part2Len = Math.min(part2Needed + (useBookendOutro ? 0.35 : 0), Math.max(2, songDur - part2Start));

    climaxTransitionTime = splitT;
    climaxSourceTime = part2Start;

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
      fadeOut: Math.round(seamFadeOut * 100) / 100,
      lpfHz: introLpfStart,
      lpfEndHz: introLpfEnd,
      reverbSend: resolvedStyle === 'emotional' || resolvedStyle === 'cinematic' ? 0.24 : 0.14,
      duckByImpacts: allowSfx,
      note: useQuietIntro
        ? `🎧 Hồi 1 · Chọn đoạn êm thật sự (${Math.round(part1Start)}s) & lọc mở sáng đúng ${barsInPart1} ô nhịp.`
        : introLpfStart
        ? `🎧 Hồi 1 · Mở ấm đúng nhịp (${barsInPart1} ô nhịp) & quét mở sáng (${introLpfStart}→${introLpfEnd}Hz).`
        : `🎧 Hồi 1 · Đoạn Mở êm đúng nhịp (${Math.round(part1Start)}s · ${barsInPart1} ô nhịp).`,
    });

    const closingLpf = !useBookendOutro && (resolvedStyle === 'emotional' || intent.arcType === 'fade_out') ? 16000 : undefined;
    const closingLpfEnd = !useBookendOutro && (resolvedStyle === 'emotional' || intent.arcType === 'fade_out') ? 4800 : undefined;

    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: splitT,
      trimStart: Math.round(part2Start * 100) / 100,
      length: Math.round(part2Len * 100) / 100,
      volume: 0.94,
      muted: false,
      preserveBalance: true,
      fadeIn: Math.round(seamFadeIn * 100) / 100,
      fadeOut: useBookendOutro ? Math.min(0.85, beatSec * 1.4) : Math.min(2.6, part2Len * 0.22),
      lpfHz: closingLpf,
      lpfEndHz: closingLpfEnd,
      reverbSend: resolvedStyle === 'cinematic' ? 0.15 : resolvedStyle === 'tension' ? 0.18 : 0.08,
      duckByImpacts: allowSfx,
      note: `🎧 Hồi 2 · Bắt đúng phách 1 Cao trào (${Math.round(part2Start)}s trong bài gốc) — khớp lưới ${bpm} BPM.`,
    });

    sections.push(
      {
        id: uid(),
        name: resolvedStyle === 'modern' ? 'Hồi 1 · Intro đúng nhịp' : resolvedStyle === 'tension' ? 'Hồi 1 · Nén áp lực tối' : 'Hồi 1 · Mở nhẹ nhàng',
        start: 0,
        end: splitT,
        energy: resolvedStyle === 'modern' ? 0.5 : 0.36,
        description: useQuietIntro ? `Chọn đoạn êm thật (${Math.round(part1Start)}s), lọc mở sáng khớp ${barsInPart1} ô nhịp` : `Khớp ${barsInPart1} ô nhịp (${bpm} BPM), quét mở sáng mượt`,
      },
      {
        id: uid(),
        name: resolvedStyle === 'emotional' ? 'Hồi 2 · Rộng mở cảm xúc' : resolvedStyle === 'modern' ? 'Hồi 2 · Groove hiện đại' : 'Hồi 2 · Cao trào bùng nổ',
        start: splitT,
        end: mainBodyEnd,
        energy: resolvedStyle === 'emotional' ? 0.84 : 0.95,
        description: `Nối đúng phách 1 sang Cao trào (${Math.round(part2Start)}s) bằng cầu vang mượt`,
      }
    );
  } else {
    // Smart Continuous Mode (NO jump-cut needed! Zero seam risk!)
    const startAt =
      intent.arcType === 'flat_underscore' || resolvedStyle === 'minimal'
        ? Math.min(Math.max(0, songDur - mainBodyEnd), analysis.quietTime)
        : Math.min(Math.max(0, songDur - mainBodyEnd), part1Start);
    const len = Math.min(mainBodyEnd, songDur - startAt);
    const naturalClimax = analysis.climaxTime - startAt;
    if (naturalClimax >= 4 && naturalClimax <= len - 4 && resolvedStyle !== 'minimal') {
      climaxTransitionTime = Math.round(naturalClimax * 100) / 100;
      climaxSourceTime = analysis.climaxTime;
      introEndTime = climaxTransitionTime;
    }

    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: 0,
      trimStart: startAt > 0.05 ? Math.round(startAt * 100) / 100 : null,
      length: Math.round((len + (useBookendOutro ? 0.3 : 0)) * 100) / 100,
      volume: resolvedStyle === 'minimal' ? 0.76 : 0.91,
      muted: false,
      preserveBalance: true,
      fadeIn: 0.6,
      fadeOut: useBookendOutro ? Math.min(0.85, beatSec * 1.4) : Math.min(2.6, len * 0.22),
      lpfHz: resolvedStyle === 'minimal' ? 9200 : introLpfStart,
      lpfEndHz: resolvedStyle === 'minimal' ? 9200 : introLpfEnd,
      reverbSend: resolvedStyle === 'emotional' ? 0.14 : 0.08,
      duckByImpacts: allowSfx,
      note:
        resolvedStyle === 'minimal'
          ? `🎧 [Tối giản] Phát liền mạch êm gọn không lấn lời thoại (LPF 9.2kHz).`
          : `🎧 [${policy.viLabel}] Phát liền mạch 100% không vết cắt + mở sáng âm sắc & cầu vang cao trào.`,
    });
    const mid = climaxTransitionTime ?? Math.round(len * 0.45);
    sections.push(
      { id: uid(), name: 'Hồi 1 · Mở liền mạch', start: 0, end: mid, energy: 0.42, description: 'Giữ nguyên mạch gốc mượt mà, mở sáng dần' },
      { id: uid(), name: resolvedStyle === 'minimal' ? 'Duy trì nền gọn' : 'Hồi 2 · Rộng mở cao trào', start: mid, end: mainBodyEnd, energy: resolvedStyle === 'minimal' ? 0.48 : 0.85, description: 'Bùng sáng đúng điểm cao trào tự nhiên của bài' }
    );
  }

  // MULTI-PASS #4: Bookend Outro (A -> B -> A') — reuses the gentle opening motif of the SAME track as a rounded Hồi 3!
  if (useBookendOutro && outroBarsDur >= 4 && songDur - part1Start >= outroBarsDur) {
    lanes.push({
      id: uid(),
      itemID: track.id,
      offset: mainBodyEnd,
      trimStart: part1Start > 0.05 ? Math.round(part1Start * 100) / 100 : null,
      length: Math.round(outroBarsDur * 100) / 100,
      volume: 0.74,
      muted: false,
      preserveBalance: true,
      fadeIn: Math.min(0.75, beatSec * 1.2),
      fadeOut: Math.min(2.4, outroBarsDur * 0.42),
      lpfHz: 12000,
      lpfEndHz: 3600,
      reverbSend: 0.28,
      duckByImpacts: false,
      note: `🔁 Hồi 3 · Lắng kết (Bookend A→B→A') — gọi lại mô-típ mở êm & khép ấm dần (12k→3.6kHz).`,
    });
    sections.push({
      id: uid(),
      name: 'Hồi 3 · Lắng kết',
      start: mainBodyEnd,
      end: D,
      energy: 0.34,
      description: 'Gọi lại mô-típ mở êm (A→B→A\') & khép ấm tròn trịa',
    });
    layerNoteParts.push('hồi kết Bookend A→B→A\'');
  }

  // MULTI-PASS #1: Music Ghost Swell (100% same-key, same-timbre reversed reverb wash of the SAME song!)
  if (climaxTransitionTime != null && climaxTransitionTime >= 2.6 && resolvedStyle !== 'minimal') {
    const ghostDur = Math.round(Math.min(2.6, Math.max(1.6, beatSec * 3.5)) * 100) / 100;
    const ghostSrcStart = Math.min(Math.max(0, songDur - ghostDur - 0.5), climaxSourceTime);
    if (songDur - ghostSrcStart >= ghostDur) {
      lanes.push({
        id: uid(),
        itemID: track.id,
        offset: Math.max(0, Math.round((climaxTransitionTime - ghostDur + 0.08) * 100) / 100),
        trimStart: Math.round(ghostSrcStart * 100) / 100,
        length: ghostDur,
        volume: resolvedStyle === 'emotional' ? 0.44 : 0.38,
        muted: false,
        preserveBalance: true,
        reversed: true,
        fadeIn: Math.round(ghostDur * 0.65 * 100) / 100,
        fadeOut: 0.14,
        hpfHz: 260,
        lpfHz: 2600,
        lpfEndHz: 8200,
        reverbSend: 0.72,
        duckByImpacts: false,
        note: `🌊 Cầu vang đảo ngược từ chính bài nhạc (Ghost Swell) — hút mượt 100% đồng tông vào phách 1 Hồi 2.`,
      });
      layerNoteParts.push('cầu vang Ghost Swell đồng bài');
    }
  }

  // Theme-Locked SFX & Multi-Pass Mirror / Rhythmic Echo Layers
  if (allowSfx && sfxPool.length > 0) {
    const cleanSfxPool = sfxPool.filter(
      (it) =>
        it.id !== track.id &&
        !classifySoundVoice(it).hasVoice &&
        isSfxCompatibleWithTheme(it, resolvedStyle, promptLc)
    );
    const keyMatches = (it: SoundItem) => {
      const rts = availableRoots(it);
      return rts.length === 0 || rts.length > 1 || rts[0] === key.root;
    };

    // Helper: true waveform peak time from Universal Audio Ear (falls back to heuristics only if unindexed)
    const truePeakOf = (it: SoundItem): number => {
      if (it.profile?.peakTime != null && it.profile.peakTime > 0.02 && it.profile.peakTime < it.duration) {
        return it.profile.peakTime;
      }
      return soundRoleOf(it) === 'riser' ? riserPeakOf(it) : transitionCenterOf(it);
    };

    // LAYER A: Subtle Atmospheric Underlay (theme-locked, fades smoothly ACROSS the climax transition instead of chopping!)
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
        pickAtmo(/(wind|breeze|nature|forest|ocean|bird|sky|gió|biển|thiên\s*nhiên|ambient|atmos)/i, ['texture', 'pad']) ||
        cleanSfxPool.find(
          (it) =>
            soundRoleOf(it) === 'pad' &&
            keyMatches(it) &&
            (it.profile?.density ?? 0.3) <= 0.45 &&
            /(air|cloud|warm|light|ethereal|aurora|dawn|ambient|soft)/i.test(it.name)
        );
      atmoLabel = 'Không gian thiên nhiên nhẹ (flycam / cảm xúc)';
    } else if (resolvedStyle === 'cinematic') {
      atmoItem = cleanSfxPool.find((it) => soundRoleOf(it) === 'pad' && keyMatches(it) && /(drone|sub|cinematic|epic|low|atmos)/i.test(it.name));
      atmoLabel = 'Lớp Drone điện ảnh đồng tông mở đầu';
    }

    if (atmoItem && introEndTime >= 4) {
      // Bleed gently 2.2s past introEndTime so atmosphere breathes across the transition instead of cutting dead!
      const atmoLen = Math.min(atmoItem.duration, introEndTime + 2.2);
      lanes.push({
        id: uid(),
        itemID: atmoItem.id,
        offset: 0,
        length: Math.round(atmoLen * 100) / 100,
        volume: resolvedStyle === 'tension' ? 0.32 : 0.22,
        muted: false,
        fadeIn: Math.min(1.8, atmoLen * 0.3),
        fadeOut: Math.min(2.8, atmoLen * 0.38),
        hpfHz: 240,
        lpfHz: 5600,
        pan: 0.22,
        reverbSend: 0.46,
        duckByImpacts: true,
        note: `🌫 ${atmoLabel} (${atmoItem.name}) — trộn nền êm & vuốt dài qua điểm chuyển.`,
      });
      layerNoteParts.push('lớp không gian nền');
    }

    // LAYER B — MULTI-PASS #2 & #3: Reverse+Forward SFX Mirror & BPM Rhythmic Echo right on Beat 1 of Hồi 2!
    if (climaxTransitionTime != null) {
      if (resolvedStyle === 'emotional') {
        // Emotional / Travel / Flycam: clean tonal swell or gentle hit mirrored (Reverse -> Soft Forward)
        const softCandidates = cleanSfxPool.filter(
          (it) =>
            (soundRoleOf(it) === 'transition' || soundRoleOf(it) === 'hit' || soundRoleOf(it) === 'riser') &&
            keyMatches(it) &&
            it.duration >= 0.7 &&
            it.duration <= Math.min(4.8, climaxTransitionTime! + 0.4)
        );
        if (softCandidates.length > 0) {
          // Prefer smooth low-harshness sounds
          softCandidates.sort((a, b) => (a.profile?.harshness ?? 0.3) - (b.profile?.harshness ?? 0.3));
          const sw = softCandidates[Math.floor(Math.random() * Math.min(3, softCandidates.length))];
          const role = soundRoleOf(sw);
          if (role === 'hit') {
            // Multi-Pass Reverse+Forward Mirror on ONE clean tonal hit!
            const revLen = Math.round(Math.min(sw.duration, 1.8) * 100) / 100;
            lanes.push({
              id: uid(),
              itemID: sw.id,
              offset: Math.max(0, Math.round((climaxTransitionTime - revLen) * 100) / 100),
              length: revLen,
              volume: 0.34,
              muted: false,
              reversed: true,
              fadeIn: Math.round(revLen * 0.55 * 100) / 100,
              fadeOut: 0.06,
              hpfHz: 220,
              lpfHz: 6400,
              reverbSend: 0.52,
              note: `⏪ Lượt 1 (Đảo ngược) ${sw.name} — hút hơi đồng chất vào phách 1.`,
            });
            lanes.push({
              id: uid(),
              itemID: sw.id,
              offset: climaxTransitionTime,
              length: Math.round(Math.min(sw.duration, 2.6) * 100) / 100,
              volume: 0.4,
              muted: false,
              fadeIn: 0.02,
              fadeOut: 1.1,
              hpfHz: 180,
              lpfHz: 7600,
              reverbSend: 0.48,
              note: `⏩ Lượt 2 (Xuôi) ${sw.name} — bung mở êm cùng 1 chất liệu âm.`,
            });
            layerNoteParts.push('gương SFX Đảo ngược→Xuôi');
          } else {
            // True-Peak aligned Swell + gentle BPM callback echo
            const peak = truePeakOf(sw);
            const off = Math.max(0, Math.round((climaxTransitionTime - peak) * 100) / 100);
            lanes.push({
              id: uid(),
              itemID: sw.id,
              offset: off,
              length: Math.round(Math.min(sw.duration, peak + 1.2) * 100) / 100,
              volume: 0.42,
              muted: false,
              fadeIn: Math.min(0.65, peak * 0.4),
              fadeOut: 0.95,
              hpfHz: 200,
              lpfHz: 7800,
              reverbSend: 0.45,
              note: `🌬 Swell khớp đỉnh thật (${sw.name} · peak ${peak.toFixed(2)}s) đón đúng phách 1 Hồi 2.`,
            });
            layerNoteParts.push('swell khớp đỉnh thật');
          }
        }
      } else {
        // Cinematic / Tension / Modern:
        // Pick ONE signature Impact/Hit SFX and use it across MULTIPLE PASSES:
        // Pass 1 (Reversed swell-in) + Pass 2 (Forward impact on Beat 1) + Pass 3-4 (BPM Panning Echoes!)
        const sigHits = !intent.forbidHits
          ? cleanSfxPool.filter(
              (it) => (soundRoleOf(it) === 'hit' || soundRoleOf(it) === 'drumHit') && keyMatches(it) && it.duration >= 0.6 && it.duration <= 6
            )
          : [];
        const sigHit = sigHits.length > 0 ? sigHits[Math.floor(Math.random() * Math.min(4, sigHits.length))] : null;

        // Optional True-Peak Riser (only if not forbidden)
        if (!intent.forbidRisers) {
          const risers = cleanSfxPool.filter(
            (it) => soundRoleOf(it) === 'riser' && keyMatches(it) && it.duration <= climaxTransitionTime! + 0.4
          );
          if (risers.length > 0) {
            const r = risers[Math.floor(Math.random() * Math.min(4, risers.length))];
            const peak = truePeakOf(r);
            if (climaxTransitionTime >= peak) {
              lanes.push({
                id: uid(),
                itemID: r.id,
                offset: Math.max(0, Math.round((climaxTransitionTime - peak) * 100) / 100),
                length: Math.round(Math.min(r.duration, peak + 0.25) * 100) / 100,
                volume: resolvedStyle === 'modern' ? 0.5 : 0.6,
                muted: false,
                fadeIn: Math.min(0.9, peak * 0.35),
                fadeOut: 0.22,
                hpfHz: 190,
                reverbSend: 0.36,
                note: `📈 Riser khớp đỉnh sóng âm thật (${r.name} · peak ${peak.toFixed(2)}s) rơi đúng phách 1.`,
              });
              layerNoteParts.push('riser khớp đỉnh thật');
            }
          }
        }

        if (sigHit) {
          // Multi-Pass #2A: Reversed suction pass of the SAME hit right into Beat 1
          const revDur = Math.round(Math.min(sigHit.duration, Math.max(0.8, beatSec * 2)) * 100) / 100;
          if (climaxTransitionTime >= revDur) {
            lanes.push({
              id: uid(),
              itemID: sigHit.id,
              offset: Math.max(0, Math.round((climaxTransitionTime - revDur) * 100) / 100),
              length: revDur,
              volume: resolvedStyle === 'modern' ? 0.34 : 0.44,
              muted: false,
              reversed: true,
              fadeIn: Math.round(revDur * 0.5 * 100) / 100,
              fadeOut: 0.04,
              hpfHz: 240,
              lpfHz: 6800,
              reverbSend: 0.45,
              note: `⏪ Lượt 1 (Đảo ngược) ${sigHit.name} — hút lực đồng chất trước cú rơi.`,
            });
          }

          // Multi-Pass #2B: Forward landing on exact Beat 1
          const hitVol = resolvedStyle === 'modern' ? 0.56 : STUDIO_MIXING_MATRIX.impact.defaultVolume * 0.86;
          lanes.push({
            id: uid(),
            itemID: sigHit.id,
            offset: climaxTransitionTime,
            length: Math.round(Math.min(sigHit.duration, 3.6) * 100) / 100,
            volume: hitVol,
            muted: false,
            fadeIn: 0.015,
            fadeOut: 1.0,
            reverbSend: 0.32,
            note: `💥 Lượt 2 (Xuôi) ${sigHit.name} — rơi đúng phách 1 Hồi 2 đồng tông ${pitchName(key.root)}.`,
          });

          // Multi-Pass #3: BPM Rhythmic Panning Echoes (+1 beat Left, +2 beats Right, progressively darker LPF!)
          const echoStep = Math.round(beatSec * 100) / 100;
          if (climaxTransitionTime + echoStep * 2 < mainBodyEnd - 1) {
            lanes.push({
              id: uid(),
              itemID: sigHit.id,
              offset: Math.round((climaxTransitionTime + echoStep) * 100) / 100,
              length: Math.round(Math.min(sigHit.duration, 1.8) * 100) / 100,
              volume: Math.round(hitVol * 0.44 * 100) / 100,
              muted: false,
              fadeIn: 0.02,
              fadeOut: 0.75,
              hpfHz: 260,
              lpfHz: 3400,
              pan: -0.38,
              reverbSend: 0.56,
              note: `🔊 Lượt 3 (Vọng nhịp -Trái · +1 phách) ${sigHit.name} — tạo chiều sâu theo ${bpm} BPM.`,
            });
            lanes.push({
              id: uid(),
              itemID: sigHit.id,
              offset: Math.round((climaxTransitionTime + echoStep * 2) * 100) / 100,
              length: Math.round(Math.min(sigHit.duration, 1.5) * 100) / 100,
              volume: Math.round(hitVol * 0.22 * 100) / 100,
              muted: false,
              fadeIn: 0.02,
              fadeOut: 0.65,
              hpfHz: 320,
              lpfHz: 1800,
              pan: 0.42,
              reverbSend: 0.68,
              note: `🔊 Lượt 4 (Vọng nhịp -Phải · +2 phách) ${sigHit.name} — tan mờ dần trong không gian.`,
            });
            layerNoteParts.push('gương SFX Đảo ngược→Xuôi + vọng nhịp BPM');
          } else {
            layerNoteParts.push('gương SFX Đảo ngược→Xuôi');
          }
        }
      }
    }

    // LAYER C: Logo Reveal / Ending Hit (with Reverse lead-in when Cinematic or requested!)
    if ((intent.wantsLogoEnd || resolvedStyle === 'cinematic') && !intent.forbidHits && resolvedStyle !== 'emotional') {
      const endHits = cleanSfxPool.filter(
        (it) => (soundRoleOf(it) === 'hit' || soundRoleOf(it) === 'drumHit') && keyMatches(it) && it.duration <= 5
      );
      if (endHits.length > 0) {
        const h = endHits[Math.floor(Math.random() * Math.min(4, endHits.length))];
        const pos = Math.round(Math.max(0, Math.min(D - 0.5, D - Math.min(2.0, h.duration))) * 100) / 100;
        const revLead = Math.round(Math.min(h.duration, 1.2) * 100) / 100;
        if (pos >= revLead + 2) {
          lanes.push({
            id: uid(),
            itemID: h.id,
            offset: Math.round((pos - revLead) * 100) / 100,
            length: revLead,
            volume: 0.36,
            muted: false,
            reversed: true,
            fadeIn: Math.round(revLead * 0.55 * 100) / 100,
            fadeOut: 0.04,
            hpfHz: 240,
            lpfHz: 6000,
            reverbSend: 0.45,
            note: `⏪ Hút ngược đón Logo (${h.name}) cuối video.`,
          });
        }
        lanes.push({
          id: uid(),
          itemID: h.id,
          offset: pos,
          length: Math.round(Math.min(h.duration, 2.4) * 100) / 100,
          volume: 0.78,
          muted: false,
          fadeIn: 0.015,
          fadeOut: 1.0,
          reverbSend: 0.34,
          note: `🎯 Cú Hit chốt Logo (${h.name}) đồng tông ${pitchName(key.root)} cuối video.`,
        });
        layerNoteParts.push('hit chốt Logo Đảo ngược→Xuôi');
      }
    }
  }

  lanes.sort((a, b) => a.offset - b.offset);

  const reverbPreset: ReverbPreset = policy.defaultReverb;
  const designSummary = layerNoteParts.length > 0 ? ` + ${layerNoteParts.join(', ')}` : '';

  return {
    id: uid(),
    title: `🎧 ${track.name}`,
    summary: `Phong cách ${policy.viLabel} · Khớp nhịp ${bpm} BPM từ "${track.name}" (${keyName(key)} · ${Math.round(D)}s${designSummary}).`,
    key,
    bpm,
    duration: D,
    sections,
    lanes,
    reverbPreset,
    chordProgression: `${policy.viLabel} · ${keyName(key)}`,
    engine: `Smart Mix v3 · ${policy.viLabel}`,
    prompt,
  };
}
