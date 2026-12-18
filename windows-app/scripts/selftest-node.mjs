import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outTest = path.join(os.tmpdir(), 'tndp_fcxpvn_core_test.cjs');

const entryCode = `
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { FileMetaCache, ScanCacheStats, scanLibrary, scanPersonalFolder } from './src/core/scanner';
import { detectHumanVoice } from './src/core/voiceFilter';
import { analyzeAudioProfile, analyzeWavBuffer } from './src/core/audioEar';
import { analyzeMonoSamples } from './src/core/keyDetector';
import {
  composeOfflineMusic,
  composeOfflineVideoSFX,
  harmonicTierOf,
  normalizeDeepSeekKey,
  normalizeOpenAIKey,
  parsePromptIntent,
  resolveAutoStyleFromIntent,
} from './src/core/composer';
import { CHORD_PROGRESSIONS, resolveChordKeyOverride } from './src/core/musicRules';
import { composeFromStemKit, detectStemKits } from './src/core/stemKit';
import {
  composeFromFullTrack,
  computeTrackEnergyLandmarks,
  detectFullMusicTracks,
  isSfxCompatibleWithTheme,
  pickBestFullTrackForPrompt,
} from './src/core/smartTrack';
import { buildFCPXML } from './src/core/fcpxml';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tndp-selftest-'));
try {
  const pack1 = path.join(tmpRoot, 'MainLib', 'FILM SCORE SOUND PACK pt 1', '1. Pads', 'Dark Pad');
  const pack2 = path.join(tmpRoot, 'MainLib', 'FILM SCORE SOUND PACK pt 2', '1. Melodic Hits', 'Big Hit');
  const userDir = path.join(tmpRoot, 'MyCustomSFX');
  fs.mkdirSync(pack1, { recursive: true });
  fs.mkdirSync(pack2, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });

  const writeTestWav = (fp: string, freq: number, sec: number) => {
    const sr = 22050;
    const n = Math.floor(sr * sec);
    const buf = Buffer.alloc(44 + n * 2);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + n * 2, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sr, 24);
    buf.writeUInt32LE(sr * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const v = Math.round(
        12000 * (0.6 * Math.sin(2 * Math.PI * freq * t) + 0.3 * Math.sin(2 * Math.PI * freq * 1.1892 * t) + 0.25 * Math.sin(2 * Math.PI * freq * 1.4983 * t))
      );
      buf.writeInt16LE(Math.max(-32767, Math.min(32767, v)), 44 + i * 2);
    }
    fs.writeFileSync(fp, buf);
  };

  writeTestWav(path.join(pack1, 'Dark Pad (Am).wav'), 220, 8);
  writeTestWav(path.join(pack1, 'Dark Pad (Cm).wav'), 261.63, 8);
  writeTestWav(path.join(pack2, 'Big Hit (Am).wav'), 220, 2.2);
  writeTestWav(path.join(pack2, 'Big Hit (Cm).wav'), 261.63, 2.2);
  writeTestWav(path.join(userDir, 'Fast Cinematic Whoosh.wav'), 330, 1.5);
  writeTestWav(path.join(userDir, 'Suspense Tension Riser.wav'), 240, 3.0);
  writeTestWav(path.join(userDir, 'Dark Piano Loop Am 120bpm.wav'), 220, 6.0);
  writeTestWav(path.join(userDir, 'Crowd Cheering Laughing.wav'), 440, 2.0);

  const metaCache: FileMetaCache = {};
  const stats1: ScanCacheStats = { hits: 0, misses: 0 };
  const mainItems = scanLibrary(path.join(tmpRoot, 'MainLib'), metaCache, stats1);
  const personalItems = scanPersonalFolder(userDir, undefined, metaCache, stats1);
  if (mainItems.length !== 2) throw new Error('Expected 2 main items, got ' + mainItems.length);
  if (personalItems.length !== 4) throw new Error('Expected 4 personal items, got ' + personalItems.length);
  if (stats1.misses < 6) throw new Error('Expected cold scan misses >= 6, got ' + stats1.misses);

  // Second scan with metaCache should have 0 disk header misses!
  const stats2: ScanCacheStats = { hits: 0, misses: 0 };
  const mainItems2 = scanLibrary(path.join(tmpRoot, 'MainLib'), metaCache, stats2);
  const personalItems2 = scanPersonalFolder(userDir, undefined, metaCache, stats2);
  if (stats2.misses !== 0 || stats2.hits < 6) {
    throw new Error('Expected 100% metaCache hits on second scan, got hits=' + stats2.hits + ' misses=' + stats2.misses);
  }
  if (mainItems2.length !== mainItems.length || personalItems2.length !== personalItems.length) {
    throw new Error('Cached scan count mismatch!');
  }

  // Verify Human Voice SFX Classifier (EN + VI + CN + zero false positives!)
  const vocalItem = personalItems.find((x) => x.name.includes('Crowd'));
  if (!vocalItem || !vocalItem.hasHumanVoice) throw new Error('Crowd Cheering Laughing should be tagged hasHumanVoice=true');
  const whooshItem = personalItems.find((x) => x.name.includes('Whoosh'));
  if (!whooshItem || whooshItem.hasHumanVoice) throw new Error('Fast Cinematic Whoosh should NOT be tagged hasHumanVoice');
  const positiveVoices = [
    'Female Laughing Loud',
    'Whispered Ghost Voice',
    'Epic Choir Pad',
    'Tiếng người nói chuyện',
    'Đám đông hò reo',
    'Em bé khóc',
    '人群欢呼声',
    '女声尖叫',
  ];
  for (const s of positiveVoices) {
    if (!detectHumanVoice(s).hasVoice) throw new Error('Expected human voice match for: ' + s);
  }
  const negativeVoices = [
    'Dark Pad',
    'Big Hit',
    'Romance Piano (No Drums)',
    'Command Center Drone',
    'Alto Sax Solo',
    'Bird Call Morning',
    'Wind Howl Ambience',
    'Train Whistle',
  ];
  for (const s of negativeVoices) {
    if (detectHumanVoice(s).hasVoice) throw new Error('Unexpected false positive voice match for: ' + s);
  }
  console.log('✓ [1/6] Single-Pass Scanner + Incremental MetaCache + Human-Voice Filter OK:', mainItems.length, '+', personalItems.length);

  const sr = 11025;
  const mono = new Float32Array(sr * 5);
  for (let i = 0; i < mono.length; i++) {
    const t = i / sr;
    mono[i] = 0.6 * Math.sin(2 * Math.PI * 220 * t) + 0.35 * Math.sin(2 * Math.PI * 261.63 * t) + 0.3 * Math.sin(2 * Math.PI * 329.63 * t);
  }
  const keyRes = analyzeMonoSamples(mono, sr);
  if (keyRes.key.root !== 9) throw new Error('Expected root 9 (A), got ' + keyRes.key.root);
  console.log('✓ [2/6] Temperley Chroma FFT KeyDetector OK:', keyRes.key);

  const allItems = [...mainItems, ...personalItems];
  // Verify Audio Ear WAV profiling
  const earRes = analyzeWavBuffer(fs.readFileSync(path.join(userDir, 'Dark Piano Loop Am 120bpm.wav')), { detectKeyBpm: true });
  if (!earRes || earRes.profile.peakTime <= 0) throw new Error('Audio Ear WAV analysis failed');

  const musicArr = composeOfflineMusic('Intro 20 giây hành động kịch tính, kết bằng cú hit hiện logo', allItems, { preferAdded: true, style: 'cinematic' });
  if (musicArr.lanes.length < 3) throw new Error('Too few music lanes');
  if (!musicArr.lanes.some((l) => l.itemID.startsWith('my:'))) throw new Error('Did not blend user_added items');
  if (!musicArr.lanes.some((l) => (l.reverbSend ?? 0) > 0 || (l.hpfHz ?? 0) > 0)) throw new Error('Auto-Mix DSP params missing');

  // Verify ZERO tonal pitch-detuning!
  const byId = new Map(allItems.map((x) => [x.id, x]));
  for (const lane of musicArr.lanes) {
    const it = byId.get(lane.itemID);
    if (it && it.tonality !== 'atonal' && it.tonality !== 'anyKey' && lane.playbackRate && Math.abs(lane.playbackRate - 1) > 0.005) {
      throw new Error('Tonal loop was detuned via playbackRate: ' + it.name);
    }
  }

  // Verify ZERO overlapping different chordal progressions!
  const chordalLanes = musicArr.lanes.filter((l) => {
    const it = byId.get(l.itemID);
    return it && harmonicTierOf(it) === 'chordal';
  }).sort((a, b) => a.offset - b.offset);
  for (let i = 0; i < chordalLanes.length - 1; i++) {
    const a = chordalLanes[i];
    const b = chordalLanes[i + 1];
    if (a.itemID === b.itemID) continue;
    const itA = byId.get(a.itemID);
    const endA = a.offset + (a.length ?? itA.duration);
    if (endA > b.offset + 0.4) throw new Error('Two different chordal tracks overlapped!');
  }

  const lockedSample = { ...musicArr.lanes[0], locked: true };
  const regenArr = composeOfflineMusic('Intro 20 giây hành động kịch tính', allItems, { preferAdded: true, lockedLanes: [lockedSample] });
  if (!regenArr.lanes.some((l) => l.id === lockedSample.id && l.locked)) throw new Error('Locked lane was not preserved on regenerate');

  // Verify 12-Tone Chord Progression Voice Leading (Common-Tone Relative Key safety!)
  const twelveTonePad = {
    ...mainItems[0],
    tonality: 'unspecified',
    variants: Object.fromEntries(Array.from({ length: 12 }, (_, r) => [r, path.join(pack1, 'Dark Pad (Am).wav')])),
  };
  const epicProg = CHORD_PROGRESSIONS.find((p) => p.id === 'epic_minor');
  const chordRoots = epicProg.steps.map((st) => resolveChordKeyOverride(twelveTonePad, { root: 9, mode: 'minor' }, st));
  if (chordRoots.join(',') !== '9,5,0,7') {
    throw new Error('Expected Am->F->C->G roots [9,5,0,7], got ' + chordRoots.join(','));
  }
  const progArr = composeOfflineMusic('Nhạc điện ảnh 32 giây hùng tráng', [twelveTonePad, ...personalItems], {
    duration: 32,
    forcedKey: { root: 9, mode: 'minor' },
    forcedBPM: 120,
    style: 'cinematic',
    progressionId: 'epic_minor',
  });
  const distinctOverrides = new Set(progArr.lanes.filter((l) => l.itemID === twelveTonePad.id && l.keyOverride != null).map((l) => l.keyOverride));
  if (distinctOverrides.size < 3) throw new Error('Expected 12-tone chord progression to shift across >=3 distinct chords, got ' + distinctOverrides.size);

  // Verify strict per-style SFX policy: emotional & minimal must NOT inject harsh risers/whooshes/hits
  const emoArr = composeOfflineMusic('Nhạc cảm xúc sâu lắng 30 giây', allItems, { duration: 30, style: 'emotional' });
  const minArr = composeOfflineMusic('Nhạc tối giản hiện đại 30 giây', allItems, { duration: 30, style: 'minimal' });
  const isHarshSfx = (itemId: string) => {
    const it = byId.get(itemId);
    if (!it) return false;
    const lc = (it.name + ' ' + it.category).toLowerCase();
    return lc.includes('whoosh') || lc.includes('riser') || lc.includes('hit') || lc.includes('boom');
  };
  if (emoArr.lanes.some((l) => isHarshSfx(l.itemID))) {
    throw new Error('Emotional style unexpectedly injected harsh SFX!');
  }
  if (minArr.lanes.some((l) => isHarshSfx(l.itemID))) {
    throw new Error('Minimal style unexpectedly injected harsh SFX!');
  }

  // Verify excludeItemIds creates genuine variety on regenerate
  const altPad = { ...mainItems[0], id: 'alt-pad-2', name: 'Warm Velvet Pad' };
  const altPad3 = { ...mainItems[0], id: 'alt-pad-3', name: 'Soft Strings Pad' };
  const varietyPool = [...allItems, altPad, altPad3];
  const firstEmo = composeOfflineMusic('Nhạc nhẹ nhàng 25 giây', varietyPool, { duration: 25, style: 'emotional' });
  const usedIds = Array.from(new Set(firstEmo.lanes.map((l) => l.itemID)));
  const secondEmo = composeOfflineMusic('Nhạc nhẹ nhàng 25 giây', varietyPool, { duration: 25, style: 'emotional', excludeItemIds: usedIds });
  const firstSet = new Set(usedIds);
  if (!secondEmo.lanes.some((l) => !firstSet.has(l.itemID))) {
    throw new Error('excludeItemIds did not encourage alternative sound selection!');
  }
  // Verify Prompt-First Brain v5:
  // (a) Default action trailer prompt with "có đoạn trầm lắng ở giữa" must resolve to 'cinematic' (NOT 'emotional'!) and build quiet-middle arc
  const trailerIntent = parsePromptIntent('Intro 30 giây hành động dồn dập, có đoạn trầm lắng ở giữa rồi bùng nổ cao trào, kết bằng cú hit hiện logo');
  if (resolveAutoStyleFromIntent(trailerIntent) !== 'cinematic') {
    throw new Error('Action trailer prompt misrouted to: ' + resolveAutoStyleFromIntent(trailerIntent));
  }
  if (trailerIntent.arcType !== 'quiet_middle_climax') {
    throw new Error('Expected quiet_middle_climax arc, got: ' + trailerIntent.arcType);
  }
  // (b) Negation handling: "không có trống, không cú hit, piano buồn có tiếng mưa, tông Dm 45 giây"
  const negIntent = parsePromptIntent('Nhạc nền 45 giây piano buồn có tiếng mưa rơi, tông Dm, không có trống, không cú hit, dịu dần về cuối');
  if (!negIntent.forbidDrums || !negIntent.forbidHits || negIntent.wantsLogoEnd) {
    throw new Error('Negation parsing failed: ' + JSON.stringify({ forbidDrums: negIntent.forbidDrums, forbidHits: negIntent.forbidHits, wantsLogoEnd: negIntent.wantsLogoEnd }));
  }
  if (!negIntent.requestedInstruments.includes('piano') || !negIntent.requestedTextures.includes('rain')) {
    throw new Error('Failed to extract requested piano/rain from prompt');
  }
  if (!negIntent.explicitKey || negIntent.explicitKey.root !== 2 || negIntent.explicitKey.mode !== 'minor') {
    throw new Error('Failed to parse explicit key Dm: ' + JSON.stringify(negIntent.explicitKey));
  }
  if (negIntent.duration !== 45 || !negIntent.durationExplicit) {
    throw new Error('Failed to parse explicit 45s duration');
  }
  // (c) Verify Composer strictly obeys "không trống, không SFX" + picks Piano & excludes Human-Voice SFX
  const rainItem = { ...personalItems[0], id: 'my:rain-1', name: 'Soft Rain Ambience', category: 'Ambience', hasHumanVoice: false };
  const drumItem = { ...personalItems[0], id: 'my:drum-1', name: 'Heavy War Drums 120bpm', category: 'Drums', bpm: 120, isOneShot: false, hasHumanVoice: false };
  const synthRiff = { ...personalItems[2], id: 'my:synth-1', name: 'Neon Synth Riff Am 120bpm', category: 'Music', hasHumanVoice: false };
  const strictPool = [...allItems, rainItem, drumItem, synthRiff];
  const strictArr = composeOfflineMusic(
    'Nhạc nền 30 giây piano buồn có tiếng mưa rơi, không có trống, không SFX',
    strictPool,
    { duration: 30, style: 'cinematic' }
  );
  const strictById = new Map(strictPool.map((x) => [x.id, x]));
  if (strictArr.lanes.some((l) => l.itemID === drumItem.id)) {
    throw new Error('Composer used drums even though prompt said "không có trống"!');
  }
  if (strictArr.lanes.some((l) => isHarshSfx(l.itemID))) {
    throw new Error('Composer injected SFX even though prompt said "không SFX"!');
  }
  if (strictArr.lanes.some((l) => strictById.get(l.itemID)?.hasHumanVoice)) {
    throw new Error('Composer injected human-voice SFX into instrumental music!');
  }
  if (!strictArr.lanes.some((l) => l.itemID === rainItem.id)) {
    throw new Error('Composer did not include explicitly requested rain ambience!');
  }
  if (!strictArr.lanes.some((l) => (strictById.get(l.itemID)?.name || '').toLowerCase().includes('piano'))) {
    throw new Error('Composer did not prioritize explicitly requested piano!');
  }

  console.log('✓ [3/6] Prompt-First Brain v5 (Instruments + Negations + Arcs + 12-Tone + Variety + Voice-Guard) OK:', progArr.chordProgression);

  // Verify Stem / Construction Kit Detector & Phase-Locked Stem Arranger (v1.4.0)
  const kitDir = path.join(tmpRoot, 'MyStemKits', 'Epic Action Kit 120bpm Am');
  fs.mkdirSync(kitDir, { recursive: true });
  writeTestWav(path.join(kitDir, 'drums.wav'), 110, 16);
  writeTestWav(path.join(kitDir, 'bass.wav'), 110, 16);
  writeTestWav(path.join(kitDir, 'other.wav'), 220, 16);
  writeTestWav(path.join(kitDir, 'vocals.wav'), 330, 16);
  writeTestWav(path.join(kitDir, 'full_mix.wav'), 220, 16);
  const kitItems = scanPersonalFolder(path.join(tmpRoot, 'MyStemKits'));
  const kits = detectStemKits(kitItems);
  if (kits.length !== 1) throw new Error('Expected 1 detected StemKit, got ' + kits.length);
  const kit = kits[0];
  if (!kit.hasDrums || !kit.hasBass || !kit.hasMelody || !kit.hasVocals || kit.bpm !== 120 || kit.key.root !== 9) {
    throw new Error('StemKit metadata mismatch: ' + JSON.stringify({ bpm: kit.bpm, key: kit.key, hasDrums: kit.hasDrums, hasBass: kit.hasBass, hasMelody: kit.hasMelody }));
  }
  if (kit.stems.some((s) => s.item.rawName.toLowerCase().includes('full_mix'))) {
    throw new Error('full_mix should be excluded from playable stems!');
  }
  const stemArr = composeFromStemKit(
    kit,
    'Intro 32 giây hành động dồn dập, có đoạn trầm lắng ở giữa rồi bùng nổ cao trào, kết bằng cú hit hiện logo',
    allItems,
    { duration: 32, style: 'cinematic', includeSfx: true }
  );
  const kitById = new Map(kitItems.map((x) => [x.id, x]));
  if (stemArr.lanes.some((l) => (kitById.get(l.itemID)?.rawName || '').includes('vocals'))) {
    throw new Error('Vocals stem should be muted when prompt does not request vocals!');
  }
  const midSec = stemArr.sections.find((s) => s.energy <= 0.36);
  const drumStemId = kit.stems.find((s) => s.role === 'drums')?.item.id;
  if (midSec && drumStemId) {
    const drumsInBreak = stemArr.lanes.some(
      (l) => l.itemID === drumStemId && l.offset >= midSec.start - 0.1 && l.offset < midSec.end - 0.5
    );
    if (drumsInBreak) throw new Error('Drums stem should be muted during quiet middle breakdown!');
  }
  const phasedLane = stemArr.lanes.find((l) => l.preserveBalance && l.offset >= 4 && (l.trimStart ?? 0) > 0.1);
  if (!phasedLane) throw new Error('Expected phase-locked trimStart on mid-song stem lane!');
  console.log('✓ [3b/6] Stem / Construction Kit Detector & Phase-Locked Arranger OK:', kit.name, 'lanes=', stemArr.lanes.length);

  // Verify Full Background Track Smart Mix v2 (v1.4.2): style + prompt sensitivity + LPF bloom + layering
  const fullTrackMock = {
    ...personalItems[2],
    id: 'my:bgm/Hybrid Trailer - AShamaluevMusic.mp3',
    name: 'Hybrid Trailer - AShamaluevMusic',
    rawName: '01. Hybrid Trailer - AShamaluevMusic',
    pack: 'nhạc nền không bản quyền',
    category: 'Music',
    duration: 130,
    hasHumanVoice: false,
  };
  const romanticMock = {
    ...fullTrackMock,
    id: 'my:bgm/nhac lang man 3.mp3',
    name: 'nhạc lãng mạn 3',
    rawName: 'nhạc lãng mạn 3',
  };
  const travelVlogMock = {
    ...fullTrackMock,
    id: 'my:bgm/Sunny Travel Vlog Flycam.mp3',
    name: 'Sunny Travel Vlog Flycam - Bright Upbeat Nature',
    rawName: 'Sunny Travel Vlog Flycam - Bright Upbeat Nature',
  };
  const modernTechMock = {
    ...fullTrackMock,
    id: 'my:bgm/Modern Tech Future Beat.mp3',
    name: 'Modern Tech Future Beat Electronic',
    rawName: 'Modern Tech Future Beat Electronic',
  };
  const tensionMock = {
    ...fullTrackMock,
    id: 'my:bgm/Dark Tension Thriller Suspense.mp3',
    name: 'Dark Tension Thriller Suspense',
    rawName: 'Dark Tension Thriller Suspense',
  };
  const lyricPopMock = {
    ...fullTrackMock,
    id: 'my:bgm/Alan Walker Lost Control Lyrics ft Sorana.mp3',
    name: 'Alan Walker Lost Control Lyrics ft Sorana',
    rawName: 'Alan Walker Lost Control Lyrics ft Sorana',
  };
  const detectedTracks = detectFullMusicTracks([fullTrackMock, lyricPopMock, ...allItems]);
  if (detectedTracks.length !== 1 || detectedTracks[0].id !== fullTrackMock.id) {
    throw new Error('Expected ONLY clean instrumental full track, got ' + detectedTracks.map((x) => x.name).join(', '));
  }
  const catalog = [romanticMock, travelVlogMock, fullTrackMock, modernTechMock, tensionMock];
  const vlogPrompt = 'Nhạc nền 45 giây tươi sáng, phóng khoáng cho vlog du lịch và cảnh flycam thiên nhiên, mở đầu nhẹ nhàng rồi rộng mở';
  const pickAuto = pickBestFullTrackForPrompt(catalog, vlogPrompt, 'auto');
  const pickModern = pickBestFullTrackForPrompt(catalog, vlogPrompt, 'modern');
  const pickCinematic = pickBestFullTrackForPrompt(catalog, vlogPrompt, 'cinematic');
  const pickTension = pickBestFullTrackForPrompt(catalog, vlogPrompt, 'tension');
  if (pickAuto?.id !== travelVlogMock.id) throw new Error('Expected Travel Vlog track for bright flycam prompt, got ' + pickAuto?.name);
  if (pickModern?.id !== modernTechMock.id) throw new Error('Expected Modern Tech track for modern style, got ' + pickModern?.name);
  if (pickCinematic?.id !== fullTrackMock.id) throw new Error('Expected Trailer track for cinematic style, got ' + pickCinematic?.name);
  if (pickTension?.id !== tensionMock.id) throw new Error('Expected Tension track for tension style, got ' + pickTension?.name);

  // Build synthetic 100s mono track: quiet intro (0..50s), HUGE climax (55..85s)
  const srSmart = 1000;
  const monoTrack = new Float32Array(srSmart * 100);
  for (let i = 0; i < monoTrack.length; i++) {
    const t = i / srSmart;
    const amp = t < 1 ? 0 : t >= 55 && t <= 85 ? 0.9 : 0.2;
    monoTrack[i] = amp * Math.sin(2 * Math.PI * 100 * t);
  }
  const landmarks = computeTrackEnergyLandmarks(monoTrack, srSmart, { root: 9, mode: 'minor' }, 120);
  if (landmarks.climaxTime < 50 || landmarks.climaxTime > 85) {
    throw new Error('Expected climax landmark inside 50..85s, got ' + landmarks.climaxTime);
  }
  const smartCin = composeFromFullTrack(
    fullTrackMock,
    landmarks,
    'Intro 30 giây hành động kịch tính, kết bằng cú hit hiện logo',
    allItems,
    { duration: 30, style: 'cinematic', includeSfx: true }
  );
  const smartMod = composeFromFullTrack(
    modernTechMock,
    landmarks,
    vlogPrompt,
    allItems,
    { duration: 45, style: 'modern', includeSfx: true }
  );
  const smartEmo = composeFromFullTrack(
    travelVlogMock,
    landmarks,
    vlogPrompt,
    allItems,
    { duration: 45, style: 'emotional', includeSfx: true }
  );
  const cinTrackLanes = smartCin.lanes.filter((l) => l.itemID === fullTrackMock.id && !l.reversed);
  const cinGhostLane = smartCin.lanes.find((l) => l.itemID === fullTrackMock.id && l.reversed);
  const modTrackLanes = smartMod.lanes.filter((l) => l.itemID === modernTechMock.id && !l.reversed);
  const emoTrackLanes = smartEmo.lanes.filter((l) => l.itemID === travelVlogMock.id && !l.reversed);
  if (cinTrackLanes.length !== 2 || !cinTrackLanes[1].trimStart || cinTrackLanes[1].trimStart < 45) {
    throw new Error('Expected 2-part Beat-Aligned Intro -> Climax bridge, got ' + JSON.stringify(cinTrackLanes));
  }
  if (!cinGhostLane) {
    throw new Error('Expected reversed Music Ghost Swell lane from the same song leading into Hồi 2!');
  }
  if (Math.abs((cinTrackLanes[1].offset % 2.0)) > 0.05) {
    throw new Error('Expected beat/bar-aligned cut at 120 BPM (multiple of 2.0s), got ' + cinTrackLanes[1].offset);
  }
  if (!(emoTrackLanes[0].lpfHz && emoTrackLanes[0].lpfEndHz && emoTrackLanes[0].lpfEndHz > emoTrackLanes[0].lpfHz)) {
    throw new Error('Expected dynamic LPF opening bloom on Emotional Hồi 1, got ' + JSON.stringify(emoTrackLanes[0]));
  }
  if (emoTrackLanes.length !== 3) {
    throw new Error('Expected 3-Act Bookend Outro (A -> B -> A2) on 45s Emotional vlog, got ' + emoTrackLanes.length);
  }
  const hasBpmEcho = smartCin.lanes.some((l) => (l.pan ?? 0) < -0.2) && smartCin.lanes.some((l) => (l.pan ?? 0) > 0.2);
  if (!hasBpmEcho) {
    throw new Error('Expected BPM Rhythmic Panning Echoes (L/R pan) on Cinematic Smart Mix v3!');
  }
  const hasRevHit = smartCin.lanes.some((l) => l.itemID !== fullTrackMock.id && l.reversed);
  if (!hasRevHit) {
    throw new Error('Expected Reverse+Forward SFX Mirror pass on Cinematic Smart Mix v3!');
  }
  if (smartCin.reverbPreset === smartMod.reverbPreset) {
    throw new Error('Expected Cinematic vs Modern to produce distinct reverb spaces: ' + smartCin.reverbPreset + ' vs ' + smartMod.reverbPreset);
  }
  if (Math.abs(modTrackLanes[1].offset - emoTrackLanes[1].offset) < 2) {
    throw new Error('Expected Modern (28% cut) vs Emotional (42% cut) to have visibly different cut timings!');
  }
  // Verify Theme Guard bans Sci-Fi / Alien SFX & high-harshness SFX from Travel/Vlog/Emotional
  const alienSfxMock = {
    ...personalItems[0],
    id: 'my:sfx/Artlist Original - Sci Fi Risers - Fluttering Alien Transition.wav',
    name: 'Artlist Original - Sci Fi Risers - Fluttering Alien Transition',
    rawName: 'Artlist Original - Sci Fi Risers - Fluttering Alien Transition',
  };
  const harshSfxMock = {
    ...personalItems[0],
    id: 'my:sfx/Harsh Sweep.wav',
    name: 'Gentle Sweep',
    profile: { peakTime: 0.8, brightness: 0.9, bassWeight: 0.1, density: 0.8, energy: 0.9, harshness: 0.85, envelope: 'swell' as const },
  };
  if (isSfxCompatibleWithTheme(alienSfxMock, 'emotional', vlogPrompt.toLowerCase())) {
    throw new Error('Theme Guard MUST reject Sci-Fi Alien SFX from Travel/Vlog Emotional videos!');
  }
  if (isSfxCompatibleWithTheme(harshSfxMock, 'emotional', vlogPrompt.toLowerCase())) {
    throw new Error('Theme Guard MUST reject acoustically harsh SFX (harshness=0.85) from Emotional videos!');
  }
  // Verify Universal Audio Ear returns harshness + beatPhase + introEnergy on full track PCM
  const fullProf = analyzeAudioProfile(monoTrack, srSmart, { isFullTrack: true });
  if (fullProf.harshness == null || fullProf.introEnergy == null || fullProf.climaxTime == null) {
    throw new Error('Universal Audio Ear missing full-track DNA fields: ' + JSON.stringify(fullProf));
  }
  console.log('✓ [3c/6] Smart Mix v3 (Universal Ear + Theme Guard + Beat-Aligned + Ghost Swell + Reverse Mirror + BPM Echo + Bookend) OK · Cin lanes=', smartCin.lanes.length, '· Emo lanes=', smartEmo.lanes.length);

  const videoArr = composeOfflineVideoSFX({
    filePath: 'C:\\\\Videos\\\\demo.mp4',
    fileName: 'demo.mp4',
    duration: 12,
    width: 1920,
    height: 1080,
    fps: 30,
    hasAudio: false,
    audioPeaks: [],
    meanAudioRMS: 0,
    events: [
      { id: 'e1', time: 4.0, kind: 'cut', strength: 0.85, detail: 'Hard cut' },
      { id: 'e2', time: 9.0, kind: 'titleCard', strength: 0.95, detail: 'Logo card' },
    ],
    shots: [
      { id: 's1', index: 1, start: 0, end: 4, viTags: ['ban đêm'], motion: 0.3, brightness: 0.2, summary: 'S1', keyframeTime: 2 },
      { id: 's2', index: 2, start: 4, end: 9, viTags: ['hành động'], motion: 0.7, brightness: 0.5, summary: 'S2', keyframeTime: 6.5 },
      { id: 's3', index: 3, start: 9, end: 12, viTags: ['tiêu đề / logo'], motion: 0.1, brightness: 0.3, summary: 'S3', keyframeTime: 10.5 },
    ],
    filmstrip: [],
    dominantViTags: ['ban đêm'],
    overviewSummary: '3 cảnh · 2 điểm cắt',
  }, allItems, 'sfxAndAmbience', 'balanced', '');
  if (videoArr.lanes.length < 3) throw new Error('Too few video SFX lanes');
  console.log('✓ [4/6] Video AI SFX Frame-Accurate Composer OK:', videoArr.lanes.length, 'lanes');

  const xml = buildFCPXML('TNDP x FCXPVN x Multiplysound Test', [{
    filePath: 'C:\\\\SFX\\\\Fast Cinematic Whoosh.wav',
    name: 'Fast Cinematic Whoosh',
    offset: 3.5,
    length: 1.5,
    fileDuration: 1.5,
    volume: 0.8,
    fadeIn: 0.1,
    fadeOut: 0.3,
  }], 120, {
    filePath: 'C:\\\\Videos\\\\demo.mp4',
    duration: 12,
    width: 1920,
    height: 1080,
    fps: 30,
    hasAudio: true,
    volume: 0.85,
  });
  if (!xml.includes('file:///C:/Videos/demo.mp4') || !xml.includes('TNDP x FCXPVN x Multiplysound')) {
    throw new Error('Windows file:/// URI or brand missing in FCPXML: ' + xml);
  }
  console.log('✓ [5/6] Windows Drive Path FCPXML 1.9 Exporter OK (file:///C:/...)');

  if (normalizeDeepSeekKey('c9b95b1234567890abcdef123456f1b1') !== 'sk-c9b95b1234567890abcdef123456f1b1') throw new Error('DeepSeek key fix failed');
  if (normalizeOpenAIKey('Bearer "sk-proj-AbCdEf1234567890_XyZ987654"') !== 'sk-proj-AbCdEf1234567890_XyZ987654') throw new Error('OpenAI key fix failed');
  console.log('✓ [6/6] ChatGPT & DeepSeek API Key Normalizers OK');
  console.log('ALL 6 WINDOWS CORE SELF-TESTS PASSED!');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
`;

await esbuild.build({
  stdin: {
    contents: entryCode,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  outfile: outTest,
});

const { execFileSync } = await import('child_process');
execFileSync(process.execPath, [outTest], { stdio: 'inherit' });
fs.rmSync(outTest, { force: true });
