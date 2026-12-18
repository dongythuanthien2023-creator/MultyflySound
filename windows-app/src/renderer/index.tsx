import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AIEngine,
  anyPath,
  Arrangement,
  AudioProfile,
  availableRoots,
  camelotCode,
  categoryColor,
  ComposeSourceMode,
  ComposeStyle,
  dominantKey,
  effectiveLaneLength,
  formatTime,
  formatTimePrecise,
  keyName,
  keyShortName,
  MixPreset,
  MusicalKey,
  packDisplayName,
  PITCH_IS_BLACK,
  PITCH_NAMES,
  pitchName,
  ReferenceAnalysis,
  relativeKey,
  ReleaseManifest,
  RemoteConfig,
  resolveSound,
  ReverbPreset,
  SoundItem,
  StackLane,
  subdominantKey,
  tonalityLabel,
  VideoAnalysis,
  VideoEvent,
  VideoSFXDensity,
  VideoSFXMode,
} from '../core/models';
import {
  composeCloudMusic,
  composeCloudVideoSFX,
  composeOfflineMusic,
  composeOfflineVideoSFX,
  isImpactRole,
  parsePromptIntent,
  soundRoleOf,
} from '../core/composer';
import { CHORD_PROGRESSIONS } from '../core/musicRules';
import { composeFromFullTrack, detectFullMusicTracks, pickBestFullTrackForPrompt } from '../core/smartTrack';
import { composeFromStemKit, detectStemKits, pickBestStemKitForPrompt } from '../core/stemKit';
import { classifySoundVoice } from '../core/voiceFilter';
import { buildFCPXML, FCPXMLClip } from '../core/fcpxml';
import { analyzeVideoFile, audioEngine, filePathToMediaUrl, MixLaneSpec, MixRoleCategory } from './audioEngine';
import { buildSnapshotDemoState } from './demoSnapshot';

interface BootData {
  version: string;
  build: number;
  githubRepo: string;
  dropboxLibraryUrl: string;
  settings: Record<string, unknown>;
  remoteConfig: RemoteConfig;
  keys: {
    hasOpenAI: boolean;
    maskedOpenAI: string;
    hasDeepSeek: boolean;
    maskedDeepSeek: string;
    hasGemini: boolean;
    maskedGemini: string;
  };
}

declare global {
  interface Window {
    fcxpAPI: {
      platform: string;
      getInitialBootData: () => Promise<BootData>;
      saveSettings: (patch: Record<string, unknown>) => Promise<Record<string, unknown>>;
      getSecret: (provider: string) => Promise<string>;
      setSecret: (provider: string, value: string) => Promise<{ hasKey: boolean; masked: string; clean: string }>;
      readClipboard: () => Promise<string>;
      writeClipboard: (text: string) => Promise<void>;
      getCachedLibrary: (
        rootPath: string,
        personalRoots: string[]
      ) => Promise<{ hit: boolean; mainExists: boolean; items: SoundItem[] }>;
      loadAudioEarCache: () => Promise<Record<string, AudioProfile>>;
      saveAudioEarCache: (patch: Record<string, AudioProfile>) => Promise<boolean>;
      scanLibraries: (
        rootPath: string,
        personalRoots: string[],
        opts?: { background?: boolean }
      ) => Promise<{ mainExists: boolean; items: SoundItem[]; superseded?: boolean; unchanged?: boolean }>;
      trashFiles: (
        filePaths: string[],
        opts?: { permanentFallback?: boolean }
      ) => Promise<{ trashed: string[]; failed: Array<{ path: string; error: string }> }>;
      readFileBuffer: (filePath: string) => Promise<Uint8Array>;
      chooseLibraryFolder: () => Promise<string | null>;
      choosePersonalFolders: () => Promise<string[]>;
      chooseArchivesAndExtract: () => Promise<{ dest: string; ok: number; total: number; logs: string[] } | null>;
      chooseReferenceFile: () => Promise<string | null>;
      chooseVideoFile: () => Promise<string | null>;
      saveWavFile: (defaultName: string, bytes: Uint8Array) => Promise<string | null>;
      saveFcpxmlFile: (
        defaultName: string,
        xmlContent: string,
        sidecars?: Array<{ placeholder: string; fileName: string; bytes: Uint8Array }>
      ) => Promise<string | null>;
      exportVideoWithSFX: (opts: {
        videoPath: string;
        defaultName: string;
        wavBytes: Uint8Array | null;
        videoVolume: number;
        videoMuted: boolean;
      }) => Promise<string | null>;
      exportSingleSound: (srcPath: string) => Promise<string | null>;
      exportAllKeys: (name: string, paths: string[]) => Promise<string | null>;
      revealInExplorer: (filePath: string) => Promise<void>;
      openExternal: (url: string) => Promise<void>;
      startNativeDrag: (filePath: string) => void;
      syncRemoteConfig: () => Promise<RemoteConfig>;
      checkForUpdates: () => Promise<{ hasUpdate: boolean; currentVersion: string; release?: ReleaseManifest; noReleasesYet?: boolean }>;
      installUpdate: (downloadUrl: string, assetName: string, sha256?: string) => Promise<boolean>;
      onUpdateProgress: (cb: (prog: { stage: string; percent: number }) => void) => () => void;
      windowControl: (action: 'minimize' | 'maximize' | 'close') => void;
    };
  }
}

type NavView =
  | { kind: 'video' }
  | { kind: 'composer' }
  | { kind: 'stack' }
  | { kind: 'setup' }
  | { kind: 'all' }
  | { kind: 'favorites' }
  | { kind: 'recents' }
  | { kind: 'vocals' }
  | { kind: 'category'; categoryID: string }
  | { kind: 'pack'; pack: string };

const SF_SYMBOL_EMOJI_MAP: Record<string, string> = {
  airplane: '✈️',
  'cpu.fill': '💻',
  cpu: '💻',
  film: '🎬',
  'film.fill': '🎬',
  sparkles: '✨',
  'heart.fill': '❤️',
  heart: '❤️',
  'flame.fill': '🔥',
  flame: '🔥',
  'music.note': '🎵',
  'bolt.fill': '⚡',
  bolt: '⚡',
  'moon.stars.fill': '🌌',
  'sun.max.fill': '🌅',
  'leaf.fill': '🌿',
  'video.fill': '🎥',
  'camera.fill': '📷',
  'waveform': '🎧',
};

function normalizePresetIcon(rawIcon?: string): string {
  const s = (rawIcon || '').trim();
  if (!s) return '🎵';
  const mapped = SF_SYMBOL_EMOJI_MAP[s.toLowerCase()];
  if (mapped) return mapped;
  // If raw string is pure ASCII letters/dots (macOS SF Symbol name), fall back to clean emoji
  if (/^[a-z0-9._-]+$/i.test(s)) return '✨';
  return s;
}

const BUILTIN_PRESETS = [
  { icon: '🎬', title: 'Trailer hành động', prompt: 'Intro 30 giây hành động dồn dập, có đoạn trầm lắng ở giữa rồi bùng nổ cao trào, kết bằng cú hit hiện logo' },
  { icon: '🕵️', title: 'Kịch tính / Hồi hộp', prompt: 'Nhạc nền 40 giây căng thẳng bí ẩn, có tiếng đồng hồ tích tắc và riser tăng dần ở cuối' },
  { icon: '🌌', title: 'Điện ảnh sâu lắng', prompt: 'Bản phối 45 giây trầm lắng cảm xúc, piano và ambient mở rộng không gian' },
  { icon: '🌅', title: 'Truyền cảm hứng', prompt: 'Nhạc mở đầu 30 giây tươi sáng, ấm áp và hy vọng cho video du lịch / phóng sự' },
  { icon: '👻', title: 'Kinh dị u tối', prompt: 'Không gian 35 giây u ám rùng rợn, drone trầm và cú jump-scare ở cuối' },
];

const OPENAI_MODELS = ['gpt-5-mini', 'gpt-5', 'gpt-4.1-mini', 'gpt-4.1', 'gpt-4o', 'o4-mini'];
const DEEPSEEK_MODELS = ['deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'];
const GEMINI_MODELS = ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'];

// ================= SHARED INTERSECTION OBSERVER (1 observer for all rows) =================
const waveformObserverCallbacks = new WeakMap<Element, () => void>();
let sharedWaveformObserver: IntersectionObserver | null = null;

function observeWaveformVisibility(el: Element, onVisible: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') {
    onVisible();
    return () => {};
  }
  if (!sharedWaveformObserver) {
    sharedWaveformObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            const cb = waveformObserverCallbacks.get(entry.target);
            if (cb) {
              waveformObserverCallbacks.delete(entry.target);
              sharedWaveformObserver?.unobserve(entry.target);
              cb();
            }
          }
        }
      },
      { rootMargin: '160px 0px' }
    );
  }
  waveformObserverCallbacks.set(el, onVisible);
  sharedWaveformObserver.observe(el);
  return () => {
    waveformObserverCallbacks.delete(el);
    sharedWaveformObserver?.unobserve(el);
  };
}

// ================= WAVEFORM CANVAS COMPONENT =================
const WaveformCanvas: React.FC<{
  filePath: string;
  synthetic?: number[];
  color: string;
  height?: number;
  progress?: number;
  onScrub?: (frac: number) => void;
}> = ({ filePath, synthetic, color, height = 28, progress = 0, onScrub }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [peaks, setPeaks] = useState<number[]>(synthetic || []);
  const [isVisible, setIsVisible] = useState<boolean>(!!(synthetic && synthetic.length > 0));

  useEffect(() => {
    if (synthetic && synthetic.length > 0) {
      setIsVisible(true);
      return;
    }
    const el = canvasRef.current;
    if (!el) {
      setIsVisible(true);
      return;
    }
    return observeWaveformVisibility(el, () => setIsVisible(true));
  }, [filePath, synthetic]);

  useEffect(() => {
    if (synthetic && synthetic.length > 0) {
      setPeaks(synthetic);
      return;
    }
    if (!filePath || !isVisible) return;
    const controller = new AbortController();
    audioEngine.getPeaks(filePath, 110, controller.signal).then((p) => {
      if (!controller.signal.aborted && p.length > 0) setPeaks(p);
    });
    return () => {
      controller.abort();
    };
  }, [filePath, synthetic, isVisible]);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    const w = c.clientWidth || 180;
    const h = height;
    c.width = Math.floor(w * dpr);
    c.height = Math.floor(h * dpr);
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const bars = peaks.length > 0 ? peaks : Array.from({ length: 64 }, () => 0.16);
    const barW = Math.max(1.5, w / bars.length - 1.1);
    const mid = h / 2;

    for (let i = 0; i < bars.length; i++) {
      const frac = i / bars.length;
      const amp = Math.max(0.08, bars[i]) * (h * 0.44);
      const x = i * (w / bars.length);
      ctx.fillStyle = progress > 0 && frac <= progress ? '#FFFFFF' : color;
      ctx.globalAlpha = progress > 0 && frac <= progress ? 0.95 : 0.76;
      ctx.beginPath();
      ctx.roundRect(x, mid - amp, barW, amp * 2, 1);
      ctx.fill();
    }

    if (progress > 0 && progress < 1) {
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#EDBD6B';
      ctx.fillRect(progress * w - 1, 0, 2, h);
    }
  }, [peaks, color, height, progress]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: '100%', height: `${height}px`, display: 'block', cursor: onScrub ? 'pointer' : 'default' }}
      onClick={(e) => {
        if (!onScrub || !canvasRef.current) return;
        e.stopPropagation();
        const rect = canvasRef.current.getBoundingClientRect();
        const f = Math.max(0, Math.min(0.99, (e.clientX - rect.left) / Math.max(1, rect.width)));
        onScrub(f);
      }}
    />
  );
};

// ================= MAIN APP =================
const App: React.FC = () => {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const isSnapshotMode = params.get('snapshot') === '1';
  const snapshotScenario = params.get('scenario') || 'video';

  const [boot, setBoot] = useState<BootData | null>(null);
  const [rootPath, setRootPath] = useState<string>('');
  const [personalRoots, setPersonalRoots] = useState<string[]>([]);
  const [hiddenPacks, setHiddenPacks] = useState<string[]>([]);
  const [hiddenCategories, setHiddenCategories] = useState<string[]>([]);
  const [hiddenItems, setHiddenItems] = useState<string[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'item'; item: SoundItem; currentPath: string; currentRoot: number | null; allPaths: string[] }
    | { kind: 'category'; categoryID: string; categoryName: string; pack: string; itemCount: number; allPaths: string[] }
    | { kind: 'pack'; pack: string; isPersonal: boolean; itemCount: number; allPaths: string[] }
    | { kind: 'bulk'; itemIds: string[]; itemCount: number; allPaths: string[] }
    | {
        kind: 'forceDelete';
        label: string;
        failed: Array<{ path: string; error: string }>;
        removePersonalPack?: string;
        itemIds: string[];
      }
    | null
  >(null);
  const [isDeleting, setIsDeleting] = useState<boolean>(false);
  const [items, setItems] = useState<SoundItem[]>([]);
  const [mainExists, setMainExists] = useState<boolean>(false);
  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [earProgress, setEarProgress] = useState<{ done: number; total: number; running: boolean }>({ done: 0, total: 0, running: false });
  const earCacheRef = useRef<Record<string, AudioProfile> | null>(null);
  const isComposingRef = useRef<boolean>(false);
  const [syntheticPeaks, setSyntheticPeaks] = useState<Map<string, number[]>>(new Map());

  // Navigation & Filters
  const [nav, setNav] = useState<NavView>(() =>
    isSnapshotMode
      ? snapshotScenario === 'composer'
        ? { kind: 'composer' }
        : snapshotScenario === 'library'
        ? { kind: 'all' }
        : snapshotScenario === 'stack'
        ? { kind: 'stack' }
        : { kind: 'video' }
      : { kind: 'all' }
  );
  const [search, setSearch] = useState<string>('');
  const [tonalityFilter, setTonalityFilter] = useState<'all' | 'major' | 'minor' | 'any'>('all');
  const [voiceFilter, setVoiceFilter] = useState<'all' | 'only' | 'hide'>('all');
  const [bpmFilter, setBpmFilter] = useState<string>('all');
  const [sortMode, setSortMode] = useState<'default' | 'name' | 'short' | 'long'>('default');
  const [visibleLimit, setVisibleLimit] = useState<number>(80);
  const [bulkSelectMode, setBulkSelectMode] = useState<boolean>(false);
  const [selectedBulkIds, setSelectedBulkIds] = useState<Set<string>>(() => new Set());
  const [showInspector, setShowInspector] = useState<boolean>(true);

  // Musical Project State
  const [projectKey, setProjectKey] = useState<MusicalKey>({ root: 9, mode: 'minor' });
  const [relativeMatch, setRelativeMatch] = useState<boolean>(true);
  const [selectedID, setSelectedID] = useState<string | null>(null);
  const [keyOverrides, setKeyOverrides] = useState<Record<string, number | null>>({});
  const [favorites, setFavorites] = useState<string[]>([]);
  const [recents, setRecents] = useState<string[]>([]);

  // Reference Track
  const [refAnalysis, setRefAnalysis] = useState<ReferenceAnalysis | null>(null);
  const [refName, setRefName] = useState<string | null>(null);
  const [useReferenceGuide, setUseReferenceGuide] = useState<boolean>(true);

  // AI Settings
  const [aiEngine, setAiEngine] = useState<AIEngine>('auto');
  const [openAIModel, setOpenAIModel] = useState<string>('gpt-5-mini');
  const [openAIBaseURL, setOpenAIBaseURL] = useState<string>('');
  const [deepSeekModel, setDeepSeekModel] = useState<string>('deepseek-flash');
  const [deepSeekBaseURL, setDeepSeekBaseURL] = useState<string>('');
  const [deepSeekThinking, setDeepSeekThinking] = useState<boolean>(false);
  const [geminiModel, setGeminiModel] = useState<string>('gemini-2.5-flash');
  const [keyState, setKeyState] = useState({
    hasOpenAI: false,
    maskedOpenAI: '',
    hasDeepSeek: false,
    maskedDeepSeek: '',
    hasGemini: false,
    maskedGemini: '',
  });
  const [inlineKeyInput, setInlineKeyInput] = useState<string>('');

  // Multi-library Compose Source
  const [composeSourceMode, setComposeSourceMode] = useState<ComposeSourceMode>('allBlend');
  const [composeDisabledPacks, setComposeDisabledPacks] = useState<string[]>([]);
  const [composeStyle, setComposeStyle] = useState<ComposeStyle>('auto');
  const [chordProgressionId, setChordProgressionId] = useState<string>('auto');
  const [reverbPreset, setReverbPreset] = useState<ReverbPreset>('hall');
  const [mixPreset, setMixPreset] = useState<MixPreset>('cinema');
  const [autoDuck, setAutoDuck] = useState<boolean>(true);
  const [editingMixLaneID, setEditingMixLaneID] = useState<string | null>(null);
  const [showAdvancedMix, setShowAdvancedMix] = useState<boolean>(false);

  // AI Music Composer State
  const [prompt, setPrompt] = useState<string>(
    'Intro 30 giây hành động dồn dập, có đoạn trầm lắng ở giữa rồi bùng nổ cao trào, kết bằng cú hit hiện logo'
  );
  const [composeDuration, setComposeDuration] = useState<number>(30);
  const [lockProjectKey, setLockProjectKey] = useState<boolean>(false);
  const [isComposing, setIsComposing] = useState<boolean>(false);
  const [composerResult, setComposerResult] = useState<Arrangement | null>(null);
  const [composerMode, setComposerMode] = useState<'smartTrack' | 'stems' | 'sfx'>('smartTrack');
  const [selectedFullTrackId, setSelectedFullTrackId] = useState<string>('auto');
  const [smartIncludeSfx, setSmartIncludeSfx] = useState<boolean>(true);
  const [recentFullTrackIds, setRecentFullTrackIds] = useState<string[]>([]);
  const [selectedStemKitId, setSelectedStemKitId] = useState<string>('auto');
  const [stemIncludeSfx, setStemIncludeSfx] = useState<boolean>(true);
  const [recentStemKitIds, setRecentStemKitIds] = useState<string[]>([]);
  const [recentUsedItemIds, setRecentUsedItemIds] = useState<string[]>([]);
  const [prevStackBackup, setPrevStackBackup] = useState<StackLane[] | null>(null);

  // Stack & Video AI SFX Studio State
  const [stack, setStack] = useState<StackLane[]>([]);
  const [stackBPM, setStackBPM] = useState<number>(120);
  const [snapGrid, setSnapGrid] = useState<boolean>(true);
  const [snapVideoCuts, setSnapVideoCuts] = useState<boolean>(true);
  const [pxPerSec, setPxPerSec] = useState<number>(52);
  const [playhead, setPlayhead] = useState<number>(0);

  const [videoAnalysis, setVideoAnalysis] = useState<VideoAnalysis | null>(null);
  const [videoAnalyzeProgress, setVideoAnalyzeProgress] = useState<{ msg: string; prog: number } | null>(null);
  const [videoSFXMode, setVideoSFXMode] = useState<VideoSFXMode>('sfxAndAmbience');
  const [videoSFXDensity, setVideoSFXDensity] = useState<VideoSFXDensity>('balanced');
  const [videoHint, setVideoHint] = useState<string>('');
  const [keepExistingLanes, setKeepExistingLanes] = useState<boolean>(false);
  const [videoResult, setVideoResult] = useState<Arrangement | null>(null);
  const [videoVolume, setVideoVolume] = useState<number>(0.85);
  const [videoMuted, setVideoMuted] = useState<boolean>(false);
  const [isVideoPlaying, setIsVideoPlaying] = useState<boolean>(false);
  const [videoLoop, setVideoLoop] = useState<boolean>(false);
  const [demoHeroFrame, setDemoHeroFrame] = useState<string | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const timelineHeadersRef = useRef<HTMLDivElement | null>(null);

  // Modals & Notifications
  const [showAISettings, setShowAISettings] = useState<boolean>(false);
  const [showUpdateModal, setShowUpdateModal] = useState<boolean>(false);
  const [remoteConfig, setRemoteConfig] = useState<RemoteConfig>({ config_version: 1 });
  const [dismissedAnnouncement, setDismissedAnnouncement] = useState<string>('');
  const [availableUpdate, setAvailableUpdate] = useState<ReleaseManifest | null>(null);
  const [isCheckingUpdate, setIsCheckingUpdate] = useState<boolean>(false);
  const [updateCheckStatus, setUpdateCheckStatus] = useState<{ kind: 'info' | 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [updateProgress, setUpdateProgress] = useState<{ stage: string; percent: number } | null>(null);
  const [extractLogs, setExtractLogs] = useState<string[]>([]);
  const [toast, setToast] = useState<string | null>(null);
  const [, forceAudioTick] = useState<number>(0);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 3400);
  }, []);

  const persist = useCallback((patch: Record<string, unknown>) => {
    window.fcxpAPI?.saveSettings(patch).catch(() => {});
  }, []);

  // Audio Engine reactive listener & playhead animation
  useEffect(() => {
    audioEngine.onStateChange = () => forceAudioTick((n) => n + 1);
    const timer = setInterval(() => {
      if (audioEngine.isPreviewPlaying) {
        forceAudioTick((n) => n + 1);
      }
      if (videoElRef.current && !videoElRef.current.paused) {
        setPlayhead(videoElRef.current.currentTime);
      } else if (audioEngine.isStackPlaying) {
        setPlayhead(audioEngine.getStackTime());
      }
    }, 45);
    return () => clearInterval(timer);
  }, []);

  // Boot & Initial Scan (or Snapshot Demo Mode)
  useEffect(() => {
    if (isSnapshotMode) {
      const demo = buildSnapshotDemoState();
      setBoot({
        version: '1.5.0',
        build: 18,
        githubRepo: 'dongythuanthien2023-creator/MultyflySound',
        dropboxLibraryUrl:
          'https://www.dropbox.com/scl/fo/x7ndrzqnxi4uiz7d2x65d/ANbvfmSrHQKRP1kUSYkmgvk?rlkey=xsv5a65b0ffw4zum3pgpl8to2&st=tgqk1ucd&dl=0',
        settings: {},
        remoteConfig: { config_version: 1 },
        keys: {
          hasOpenAI: true,
          maskedOpenAI: 'sk-proj••••9a4F',
          hasDeepSeek: true,
          maskedDeepSeek: 'sk-c9b9••••f1b1',
          hasGemini: false,
          maskedGemini: '',
        },
      });
      setKeyState({
        hasOpenAI: true,
        maskedOpenAI: 'sk-proj••••9a4F',
        hasDeepSeek: true,
        maskedDeepSeek: 'sk-c9b9••••f1b1',
        hasGemini: false,
        maskedGemini: '',
      });
      setItems(demo.items);
      setMainExists(true);
      setPersonalRoots(demo.personalRoots);
      setSelectedID(demo.items[2].id);
      setSyntheticPeaks(demo.syntheticPeaks);
      setVideoAnalysis(demo.analysis);
      setDemoHeroFrame(demo.heroFrameUrl);
      setStack(demo.stack);
      setVideoResult(demo.arrangement);
      setComposerResult(demo.arrangement);
      setPlayhead(3.8);
      setPxPerSec(46);
      setNav(
        snapshotScenario === 'composer'
          ? { kind: 'composer' }
          : snapshotScenario === 'library'
          ? { kind: 'all' }
          : snapshotScenario === 'stack'
          ? { kind: 'stack' }
          : { kind: 'video' }
      );
      return;
    }

    (async () => {
      const data = await window.fcxpAPI.getInitialBootData();
      setBoot(data);
      setRemoteConfig(data.remoteConfig || { config_version: 1 });
      setKeyState(data.keys);

      const s = data.settings || {};
      const rp = String(s.rootPath || '');
      const prs = Array.isArray(s.personalRoots) ? (s.personalRoots as string[]) : [];
      setRootPath(rp);
      setPersonalRoots(prs);
      if (Array.isArray(s.hiddenPacks)) setHiddenPacks(s.hiddenPacks as string[]);
      if (Array.isArray(s.hiddenCategories)) setHiddenCategories(s.hiddenCategories as string[]);
      if (Array.isArray(s.hiddenItems)) setHiddenItems(s.hiddenItems as string[]);
      if (Array.isArray(s.favorites)) setFavorites(s.favorites as string[]);
      if (Array.isArray(s.recents)) setRecents(s.recents as string[]);
      if (s.projectKey && typeof s.projectKey === 'object') setProjectKey(s.projectKey as MusicalKey);
      if (typeof s.relativeMatch === 'boolean') setRelativeMatch(s.relativeMatch);
      if (typeof s.aiEngine === 'string') setAiEngine(s.aiEngine as AIEngine);
      if (typeof s.openAIModel === 'string') setOpenAIModel(s.openAIModel);
      if (typeof s.openAIBaseURL === 'string') setOpenAIBaseURL(s.openAIBaseURL);
      if (typeof s.deepSeekModel === 'string') setDeepSeekModel(s.deepSeekModel);
      if (typeof s.deepSeekBaseURL === 'string') setDeepSeekBaseURL(s.deepSeekBaseURL);
      if (typeof s.deepSeekThinking === 'boolean') setDeepSeekThinking(s.deepSeekThinking);
      if (typeof s.geminiModel === 'string') setGeminiModel(s.geminiModel);
      if (typeof s.composeSourceMode === 'string') setComposeSourceMode(s.composeSourceMode as ComposeSourceMode);
      if (Array.isArray(s.composeDisabledPacks)) setComposeDisabledPacks(s.composeDisabledPacks as string[]);
      if (typeof s.videoSFXMode === 'string') setVideoSFXMode(s.videoSFXMode as VideoSFXMode);
      if (typeof s.videoSFXDensity === 'string') setVideoSFXDensity(s.videoSFXDensity as VideoSFXDensity);
      if (Array.isArray(s.stack)) setStack(s.stack as StackLane[]);

      // Instant Boot: show cached library immediately (< 50ms), then refresh lazily in background Worker Thread
      let hadCache = false;
      try {
        const cached = await window.fcxpAPI.getCachedLibrary(rp, prs);
        if (cached.hit && cached.items.length > 0) {
          hadCache = true;
          setMainExists(cached.mainExists);
          setItems(cached.items);
          setSelectedID(cached.items[0].id);
          setNav({ kind: 'all' });
        }
      } catch {}

      const runBootScan = async () => {
        setIsScanning(true);
        try {
          const scan = await window.fcxpAPI.scanLibraries(rp, prs, { background: hadCache });
          if (!scan.superseded && !scan.unchanged) {
            setMainExists(scan.mainExists);
            setItems(scan.items);
            if (scan.items.length > 0) {
              if (!hadCache) {
                setSelectedID(scan.items[0].id);
                setNav({ kind: 'all' });
              }
            } else {
              setNav({ kind: 'setup' });
            }
          }
        } finally {
          setIsScanning(false);
        }
      };

      if (hadCache) {
        // Let initial UI paint and first click preview stay 100% responsive before incremental background check
        setTimeout(() => {
          void runBootScan();
        }, 1200);
      } else {
        await runBootScan();
      }

      // Background silent remote_config + OTA check
      window.fcxpAPI
        .syncRemoteConfig()
        .then((rc) => {
          if (rc) setRemoteConfig(rc);
        })
        .catch(() => {});
      window.fcxpAPI
        .checkForUpdates()
        .then((res) => {
          if (res.hasUpdate && res.release) setAvailableUpdate(res.release);
        })
        .catch(() => {});
    })();

    const unsub = window.fcxpAPI?.onUpdateProgress((prog) => setUpdateProgress(prog));
    return () => {
      unsub?.();
    };
  }, [isSnapshotMode, snapshotScenario]);

  useEffect(() => {
    isComposingRef.current = isComposing;
  }, [isComposing]);

  // Universal Background Audio Ear Indexer (v1.5): listens to BOTH Music Tracks & SFX once, caches permanently!
  const itemIdsSignature = useMemo(
    () => (items.length === 0 ? '' : `${items.length}|${items[0]?.id}|${items[items.length - 1]?.id}`),
    [items]
  );

  useEffect(() => {
    if (isSnapshotMode || items.length === 0 || !window.fcxpAPI?.loadAudioEarCache) return;
    let cancelled = false;

    (async () => {
      if (!earCacheRef.current) {
        try {
          earCacheRef.current = (await window.fcxpAPI.loadAudioEarCache()) || {};
        } catch {
          earCacheRef.current = {};
        }
      }
      if (cancelled) return;
      const cache = earCacheRef.current;

      // 1. Immediately hydrate all items with cached Audio Ear profiles (zero latency!)
      let hydratedAny = false;
      const snapshotItems = items.map((it) => {
        const cachedProf = cache[it.id];
        if (cachedProf && (!it.profile || it.profile.harshness == null)) {
          hydratedAny = true;
          return {
            ...it,
            profile: cachedProf,
            bpm: it.bpm ?? cachedProf.detectedBpm,
          };
        }
        return it;
      });
      if (hydratedAny && !cancelled) {
        setItems(snapshotItems);
      }

      // 2. Build prioritized queue: Full Music Tracks first, then unique SFX (1 representative file per SoundItem)
      const needsEar = (it: SoundItem): boolean => {
        const p = cache[it.id] || it.profile;
        const isFull = it.duration >= 40 && Object.keys(it.variants || {}).length < 2;
        if (!p || p.harshness == null) return true;
        if (isFull && (p.beatPhase == null || p.introEnergy == null)) return true;
        return false;
      };

      const queue = snapshotItems
        .filter((it) => !!anyPath(it) && needsEar(it))
        .sort((a, b) => {
          const aFull = a.duration >= 40 && Object.keys(a.variants || {}).length < 2 ? 0 : 1;
          const bFull = b.duration >= 40 && Object.keys(b.variants || {}).length < 2 ? 0 : 1;
          return aFull - bFull;
        });

      const totalCount = snapshotItems.length;
      let doneCount = totalCount - queue.length;
      if (queue.length === 0) {
        setEarProgress({ done: totalCount, total: totalCount, running: false });
        return;
      }

      setEarProgress({ done: doneCount, total: totalCount, running: true });
      let pendingBatch: Record<string, AudioProfile> = {};
      let batchSize = 0;

      const flushBatch = async () => {
        if (batchSize === 0) return;
        const toSave = pendingBatch;
        pendingBatch = {};
        batchSize = 0;
        Object.assign(cache, toSave);
        if (!cancelled) {
          setItems((prev) =>
            prev.map((it) => {
              const np = toSave[it.id];
              return np ? { ...it, profile: np, bpm: it.bpm ?? np.detectedBpm } : it;
            })
          );
          setEarProgress({ done: doneCount, total: totalCount, running: true });
        }
        try {
          await window.fcxpAPI.saveAudioEarCache(toSave);
        } catch {}
      };

      // Give UI 900ms breathing room after load before starting gentle background decoding
      await new Promise((r) => setTimeout(r, 900));

      for (const it of queue) {
        if (cancelled) break;
        // Pause politely while user is composing so CPU stays 100% dedicated to composition
        while (isComposingRef.current && !cancelled) {
          await new Promise((r) => setTimeout(r, 250));
        }
        if (cancelled) break;

        const fp = anyPath(it);
        const isFull = it.duration >= 40 && Object.keys(it.variants || {}).length < 2;
        if (fp) {
          const prof = await audioEngine.analyzeFileProfile(fp, isFull);
          if (prof) {
            pendingBatch[it.id] = prof;
            batchSize++;
          }
        }
        doneCount++;
        if (batchSize >= 18) {
          await flushBatch();
        } else if (doneCount % 8 === 0 && !cancelled) {
          setEarProgress({ done: doneCount, total: totalCount, running: true });
        }
        // Polite 25ms idle yield so clicks, scrolling, and previews remain silky 60fps
        await new Promise((r) => setTimeout(r, 25));
      }

      await flushBatch();
      if (!cancelled) {
        setEarProgress({ done: totalCount, total: totalCount, running: false });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [itemIdsSignature, isSnapshotMode]);

  const rescanAll = useCallback(
    async (nextRoot: string, nextPersonal: string[]) => {
      setIsScanning(true);
      try {
        const scan = await window.fcxpAPI.scanLibraries(nextRoot, nextPersonal);
        if (scan.superseded) return items;
        setMainExists(scan.mainExists);
        setItems(scan.items);
        if (scan.items.length > 0 && !selectedID) setSelectedID(scan.items[0].id);
        return scan.items;
      } finally {
        setIsScanning(false);
      }
    },
    [selectedID, items]
  );

  // Derived Collections (O(1) Set lookups for huge libraries)
  const itemsById = useMemo(() => {
    const m = new Map<string, SoundItem>();
    for (const it of items) m.set(it.id, it);
    return m;
  }, [items]);

  const hiddenPackSet = useMemo(() => new Set(hiddenPacks), [hiddenPacks]);
  const hiddenCategorySet = useMemo(() => new Set(hiddenCategories), [hiddenCategories]);
  const hiddenItemSet = useMemo(() => new Set(hiddenItems), [hiddenItems]);
  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);

  const visibleItems = useMemo(
    () =>
      items.filter(
        (i) => !hiddenPackSet.has(i.pack) && !hiddenCategorySet.has(i.categoryID) && !hiddenItemSet.has(i.id)
      ),
    [items, hiddenPackSet, hiddenCategorySet, hiddenItemSet]
  );

  // Instant Human-Voice SFX Index (uses pre-tagged scanner field or zero-I/O fallback for legacy caches)
  const voiceInfoMap = useMemo(() => {
    const m = new Map<string, { hasVoice: boolean; voiceKind?: string }>();
    for (const it of visibleItems) {
      const info = classifySoundVoice(it);
      if (info.hasVoice) m.set(it.id, info);
    }
    return m;
  }, [visibleItems]);

  const composePool = useMemo(() => {
    if (composeSourceMode === 'addedOnly') {
      const added = visibleItems.filter((i) => i.id.startsWith('my:'));
      return added.length > 0 ? added : visibleItems;
    }
    if (composeSourceMode === 'customPacks') {
      const disabledSet = new Set(composeDisabledPacks);
      const filtered = visibleItems.filter((i) => !disabledSet.has(i.pack));
      return filtered.length > 0 ? filtered : visibleItems;
    }
    return visibleItems;
  }, [visibleItems, composeSourceMode, composeDisabledPacks]);

  // Instant Stem / Construction Kit Auto-Discovery scoped to active Kho nhạc (composePool)
  const stemKits = useMemo(() => detectStemKits(composePool), [composePool]);

  // Complete Instrumental Background Music Tracks (>= 40s, no lyrics/vocals) scoped to active Kho nhạc (composePool)
  const fullMusicTracks = useMemo(() => {
    const stemIds = new Set<string>();
    for (const k of stemKits) {
      for (const s of k.stems) stemIds.add(s.item.id);
      if (k.fullMixItem) stemIds.add(k.fullMixItem.id);
    }
    return detectFullMusicTracks(composePool, stemIds);
  }, [composePool, stemKits]);

  // Keep manually selected track/kit valid whenever Kho nhạc changes
  useEffect(() => {
    if (selectedFullTrackId !== 'auto' && !fullMusicTracks.some((t) => t.id === selectedFullTrackId)) {
      setSelectedFullTrackId('auto');
    }
  }, [fullMusicTracks, selectedFullTrackId]);

  useEffect(() => {
    if (selectedStemKitId !== 'auto' && !stemKits.some((k) => k.id === selectedStemKitId)) {
      setSelectedStemKitId('auto');
    }
  }, [stemKits, selectedStemKitId]);

  const totalTonalFiles = useMemo(
    () => items.reduce((acc, it) => acc + Math.max(1, Object.keys(it.variants).length), 0),
    [items]
  );

  const visibleTonalFiles = useMemo(
    () => visibleItems.reduce((acc, it) => acc + Math.max(1, Object.keys(it.variants).length), 0),
    [visibleItems]
  );

  const packGroups = useMemo(() => {
    const map = new Map<
      string,
      { isPersonal: boolean; categories: Map<string, { id: string; name: string; count: number; order: number }> }
    >();
    for (const it of visibleItems) {
      if (!map.has(it.pack)) {
        map.set(it.pack, { isPersonal: it.id.startsWith('my:'), categories: new Map() });
      }
      const entry = map.get(it.pack)!;
      if (it.id.startsWith('my:')) entry.isPersonal = true;
      const cmap = entry.categories;
      const fileCount = Math.max(1, Object.keys(it.variants).length);
      const cur = cmap.get(it.categoryID);
      if (cur) cur.count += fileCount;
      else cmap.set(it.categoryID, { id: it.categoryID, name: it.category, count: fileCount, order: it.categoryOrder });
    }
    return Array.from(map.entries()).map(([pack, entry]) => ({
      pack,
      isPersonal: entry.isPersonal,
      categories: Array.from(entry.categories.values()).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name)),
    }));
  }, [visibleItems]);

  const allPackNames = useMemo(() => Array.from(new Set(visibleItems.map((i) => i.pack))), [visibleItems]);

  const filteredSounds = useMemo(() => {
    let base = visibleItems;
    if (nav.kind === 'favorites') base = base.filter((i) => favoriteSet.has(i.id));
    else if (nav.kind === 'vocals') base = base.filter((i) => voiceInfoMap.has(i.id));
    else if (nav.kind === 'recents') {
      const idxMap = new Map(recents.map((id, idx) => [id, idx]));
      base = base.filter((i) => idxMap.has(i.id)).sort((a, b) => (idxMap.get(a.id) ?? 0) - (idxMap.get(b.id) ?? 0));
    } else if (nav.kind === 'category') base = base.filter((i) => i.categoryID === nav.categoryID);
    else if (nav.kind === 'pack') base = base.filter((i) => i.pack === nav.pack);

    if (nav.kind !== 'vocals') {
      if (voiceFilter === 'only') base = base.filter((i) => voiceInfoMap.has(i.id));
      else if (voiceFilter === 'hide') base = base.filter((i) => !voiceInfoMap.has(i.id));
    }

    if (tonalityFilter === 'major') base = base.filter((i) => i.tonality === 'major' || i.tonality === 'both' || i.tonality === 'unspecified');
    else if (tonalityFilter === 'minor') base = base.filter((i) => i.tonality === 'minor' || i.tonality === 'both' || i.tonality === 'unspecified');
    else if (tonalityFilter === 'any') base = base.filter((i) => i.tonality === 'atonal' || i.tonality === 'anyKey');

    if (bpmFilter === 'slow') base = base.filter((i) => i.bpm && i.bpm < 100);
    else if (bpmFilter === 'mid') base = base.filter((i) => i.bpm && i.bpm >= 100 && i.bpm <= 125);
    else if (bpmFilter === 'fast') base = base.filter((i) => i.bpm && i.bpm > 125);

    const q = search.trim().toLowerCase();
    if (q) {
      base = base.filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          i.category.toLowerCase().includes(q) ||
          i.pack.toLowerCase().includes(q) ||
          (i.subcategory && i.subcategory.toLowerCase().includes(q)) ||
          (voiceInfoMap.get(i.id)?.voiceKind?.toLowerCase().includes(q) ?? false)
      );
    }

    if (sortMode === 'name') base = [...base].sort((a, b) => a.name.localeCompare(b.name));
    else if (sortMode === 'short') base = [...base].sort((a, b) => a.duration - b.duration);
    else if (sortMode === 'long') base = [...base].sort((a, b) => b.duration - a.duration);

    return base;
  }, [visibleItems, nav, voiceFilter, voiceInfoMap, tonalityFilter, bpmFilter, search, sortMode, favoriteSet, recents]);

  // Reset progressive render window whenever filter/view changes so switching stays instant
  useEffect(() => {
    setVisibleLimit(80);
  }, [nav, voiceFilter, tonalityFilter, bpmFilter, search, sortMode]);

  const selectedItem = useMemo(
    () => (selectedID ? itemsById.get(selectedID) || null : filteredSounds[0] || null),
    [selectedID, itemsById, filteredSounds]
  );

  // Resolve effective active AI provider
  const activeEngineStatus = useMemo(() => {
    if (aiEngine === 'offline') return { provider: 'offline' as const, label: 'Offline', needsKey: null };
    if (aiEngine === 'chatgpt') {
      return { provider: 'openai' as const, label: `ChatGPT · ${openAIModel}`, needsKey: keyState.hasOpenAI ? null : 'openai' as const };
    }
    if (aiEngine === 'deepseek') {
      return { provider: 'deepseek' as const, label: `DeepSeek · ${deepSeekModel}`, needsKey: keyState.hasDeepSeek ? null : 'deepseek' as const };
    }
    if (aiEngine === 'gemini') {
      return { provider: 'gemini' as const, label: `Gemini · ${geminiModel}`, needsKey: keyState.hasGemini ? null : 'gemini' as const };
    }
    // Auto mode: ChatGPT -> DeepSeek -> Gemini -> Offline
    if (keyState.hasOpenAI) return { provider: 'openai' as const, label: `ChatGPT · ${openAIModel}`, needsKey: null };
    if (keyState.hasDeepSeek) return { provider: 'deepseek' as const, label: `DeepSeek · ${deepSeekModel}`, needsKey: null };
    if (keyState.hasGemini) return { provider: 'gemini' as const, label: `Gemini · ${geminiModel}`, needsKey: null };
    return { provider: 'offline' as const, label: 'Offline (Tự động)', needsKey: null };
  }, [aiEngine, openAIModel, deepSeekModel, geminiModel, keyState]);

  // Actions
  const handleSelectAndPreview = (it: SoundItem, autoPlay = true) => {
    setSelectedID(it.id);
    const res = resolveSound(it, projectKey, relativeMatch, keyOverrides[it.id]);
    if (autoPlay && res.path) {
      audioEngine.playPreview(res.path, 0);
      const nextRec = [it.id, ...recents.filter((r) => r !== it.id)].slice(0, 40);
      setRecents(nextRec);
      persist({ recents: nextRec });
    }
  };

  const toggleFavorite = (id: string) => {
    const next = favorites.includes(id) ? favorites.filter((f) => f !== id) : [id, ...favorites];
    setFavorites(next);
    persist({ favorites: next });
  };

  // Library Delete / Hide Helpers
  const collectItemPaths = (it: SoundItem): string[] => {
    const out: string[] = [];
    for (const p of Object.values(it.variants || {})) {
      if (p) out.push(p);
    }
    if (it.singlePath) out.push(it.singlePath);
    return Array.from(new Set(out));
  };

  const openDeleteItemModal = (it: SoundItem) => {
    const res = resolveSound(it, projectKey, relativeMatch, keyOverrides[it.id]);
    setDeleteTarget({
      kind: 'item',
      item: it,
      currentPath: res.path,
      currentRoot: res.root,
      allPaths: collectItemPaths(it),
    });
  };

  const openDeleteCategoryModal = (categoryID: string, categoryName: string, pack: string) => {
    const catItems = items.filter((i) => i.categoryID === categoryID);
    const allPaths = Array.from(new Set(catItems.flatMap(collectItemPaths)));
    setDeleteTarget({
      kind: 'category',
      categoryID,
      categoryName,
      pack,
      itemCount: catItems.length,
      allPaths,
    });
  };

  const openDeletePackModal = (pack: string, isPersonal: boolean) => {
    const packItems = items.filter((i) => i.pack === pack);
    const allPaths = Array.from(new Set(packItems.flatMap(collectItemPaths)));
    setDeleteTarget({
      kind: 'pack',
      pack,
      isPersonal,
      itemCount: packItems.length,
      allPaths,
    });
  };

  const removePersonalRootByPack = async (pack: string) => {
    const baseName = (fp: string) => fp.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || fp;
    const next = personalRoots.filter((p) => baseName(p) !== pack);
    setPersonalRoots(next);
    persist({ personalRoots: next });
    if (nav.kind === 'category' && nav.categoryID.startsWith(`${pack}/`)) setNav({ kind: 'all' });
    if (nav.kind === 'pack' && nav.pack === pack) setNav({ kind: 'all' });
    await rescanAll(rootPath, next);
    showToast(`Đã gỡ thư mục "${pack}" khỏi Kho của tôi`);
  };

  const hideSingleItem = (id: string, name: string) => {
    const next = Array.from(new Set([...hiddenItems, id]));
    setHiddenItems(next);
    persist({ hiddenItems: next });
    if (selectedID === id) setSelectedID(null);
    showToast(`Đã ẩn "${name}" khỏi danh sách (file gốc vẫn giữ nguyên)`);
  };

  const hideBulkItems = (ids: string[]) => {
    if (ids.length === 0) return;
    const next = Array.from(new Set([...hiddenItems, ...ids]));
    setHiddenItems(next);
    persist({ hiddenItems: next });
    if (selectedID && ids.includes(selectedID)) setSelectedID(null);
    setSelectedBulkIds(new Set());
    showToast(`Đã ẩn ${ids.length} SFX khỏi thư viện & AI Soạn nhạc (file gốc vẫn giữ nguyên)`);
  };

  const openBulkDeleteModal = (ids: string[]) => {
    const targets = ids.map((id) => itemsById.get(id)).filter((x): x is SoundItem => !!x);
    if (targets.length === 0) return;
    const allPaths = Array.from(new Set(targets.flatMap(collectItemPaths)));
    setDeleteTarget({
      kind: 'bulk',
      itemIds: targets.map((t) => t.id),
      itemCount: targets.length,
      allPaths,
    });
  };

  const toggleBulkItem = (id: string) => {
    setSelectedBulkIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const hideSingleCategory = (categoryID: string, categoryName: string) => {
    const next = Array.from(new Set([...hiddenCategories, categoryID]));
    setHiddenCategories(next);
    persist({ hiddenCategories: next });
    if (nav.kind === 'category' && nav.categoryID === categoryID) setNav({ kind: 'all' });
    showToast(`Đã ẩn mục "${categoryName}" (file gốc vẫn giữ nguyên)`);
  };

  const hideSinglePack = (pack: string) => {
    const next = Array.from(new Set([...hiddenPacks, pack]));
    setHiddenPacks(next);
    persist({ hiddenPacks: next });
    if (nav.kind === 'category' && nav.categoryID.startsWith(`${pack}/`)) setNav({ kind: 'all' });
    if (nav.kind === 'pack' && nav.pack === pack) setNav({ kind: 'all' });
    showToast(`Đã ẩn album "${packDisplayName(pack)}" (file gốc vẫn giữ nguyên)`);
  };

  const executeTrashPaths = async (
    pathsToDelete: string[],
    label: string,
    removePersonalPack?: string,
    permanentFallback = false
  ) => {
    if (pathsToDelete.length === 0) {
      setDeleteTarget(null);
      return;
    }
    setIsDeleting(true);
    let keepModalOpen = false;
    try {
      audioEngine.evictPaths(pathsToDelete);
      // Give Chromium/Windows 140ms to close any just-stopped audio preview file handle
      await new Promise((r) => setTimeout(r, 140));
      const { trashed, failed } = await window.fcxpAPI.trashFiles(pathsToDelete, { permanentFallback });
      const norm = (p: string) => p.replace(/\\/g, '/').toLowerCase();

      if (trashed.length > 0) {
        const removedSet = new Set(trashed.map(norm));
        const removedItemIds = new Set<string>();

        setItems((prev) => {
          const next: SoundItem[] = [];
          for (const it of prev) {
            const nextVariants: Record<number, string> = {};
            for (const [k, fp] of Object.entries(it.variants || {})) {
              if (!removedSet.has(norm(fp))) {
                nextVariants[Number(k)] = fp;
              }
            }
            const nextSingle = it.singlePath && !removedSet.has(norm(it.singlePath)) ? it.singlePath : undefined;
            if (Object.keys(nextVariants).length > 0 || nextSingle) {
              next.push({ ...it, variants: nextVariants, singlePath: nextSingle });
            } else {
              removedItemIds.add(it.id);
            }
          }
          return next;
        });

        if (removedItemIds.size > 0) {
          if (selectedID && removedItemIds.has(selectedID)) setSelectedID(null);
          const nextFavs = favorites.filter((id) => !removedItemIds.has(id));
          const nextRecs = recents.filter((id) => !removedItemIds.has(id));
          const nextStack = stack.filter((l) => !removedItemIds.has(l.itemID));
          setFavorites(nextFavs);
          setRecents(nextRecs);
          setStack(nextStack);
          persist({ favorites: nextFavs, recents: nextRecs, stack: nextStack });
        }

        if (removePersonalPack && failed.length === 0) {
          const baseName = (fp: string) => fp.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || fp;
          const nextPR = personalRoots.filter((p) => baseName(p) !== removePersonalPack);
          setPersonalRoots(nextPR);
          persist({ personalRoots: nextPR });
        }

        if (failed.length === 0) {
          showToast(
            permanentFallback
              ? `🗑 Đã xóa trực tiếp ${trashed.length} file (${label}) khỏi ổ đĩa`
              : `🗑 Đã chuyển ${trashed.length} file (${label}) vào Thùng rác`
          );
        } else {
          showToast(`Đã xử lý ${trashed.length} file · còn ${failed.length} file Thùng rác Windows từ chối`);
        }
      }

      if (failed.length > 0) {
        if (!permanentFallback) {
          // Find items owning the remaining failed paths so user can alternatively Hide them in 1 click
          const failedNormSet = new Set(failed.map((f) => norm(f.path)));
          const affectedItemIds = items
            .filter((it) => collectItemPaths(it).some((fp) => failedNormSet.has(norm(fp))))
            .map((it) => it.id);
          keepModalOpen = true;
          setDeleteTarget({
            kind: 'forceDelete',
            label,
            failed,
            removePersonalPack,
            itemIds: affectedItemIds,
          });
        } else {
          showToast(`Không thể xóa ${failed.length} file: ${failed[0].error}`);
        }
      }
    } finally {
      setIsDeleting(false);
      if (!keepModalOpen) setDeleteTarget(null);
    }
  };

  const addSoundToStack = (it: SoundItem, atOffset?: number) => {
    const off = atOffset != null ? Math.max(0, Math.round(atOffset * 100) / 100) : 0;
    const next: StackLane[] = [
      ...stack,
      {
        id: Math.random().toString(36).slice(2, 10),
        itemID: it.id,
        offset: off,
        volume: 0.8,
        muted: false,
        keyOverride: keyOverrides[it.id] ?? null,
      },
    ];
    setStack(next);
    persist({ stack: next });
    showToast(`Đã thêm "${it.name}" vào Stack (${formatTimePrecise(off)})`);
  };

  const buildMixSpecs = useCallback(
    (lanes: StackLane[], keyOverride?: MusicalKey): MixLaneSpec[] => {
      const effKey = keyOverride ?? projectKey;
      const out: MixLaneSpec[] = [];
      for (const l of lanes) {
        if (l.muted) continue;
        const it = itemsById.get(l.itemID);
        if (!it) continue;
        const res = resolveSound(it, effKey, relativeMatch, l.keyOverride);
        if (!res.path) continue;
        const role = soundRoleOf(it);
        const mixRole: MixRoleCategory =
          role === 'pad' || role === 'texture'
            ? 'bed'
            : role === 'melody'
            ? 'melody'
            : role === 'rhythm'
            ? 'rhythm'
            : role === 'drumLoop'
            ? 'drum'
            : role === 'riser'
            ? 'riser'
            : role === 'transition'
            ? 'transition'
            : 'impact';
        out.push({
          filePath: res.path,
          offset: l.offset,
          trimStart: l.trimStart,
          volume: l.volume,
          length: l.length,
          preserveBalance: l.preserveBalance,
          fadeIn: l.fadeIn,
          fadeOut: l.fadeOut,
          pan: l.pan,
          hpfHz: l.hpfHz,
          lpfHz: l.lpfHz,
          lpfEndHz: l.lpfEndHz,
          reverbSend: l.reverbSend,
          playbackRate: l.playbackRate,
          duckByImpacts: l.duckByImpacts,
          isImpact: isImpactRole(role),
          mixRole,
          peakTime: it.profile?.peakTime,
          reversed: l.reversed,
        });
      }
      return out;
    },
    [itemsById, projectKey, relativeMatch]
  );

  const toggleLaneLock = (laneId: string) => {
    const nextStack = stack.map((x) => (x.id === laneId ? { ...x, locked: !x.locked } : x));
    setStack(nextStack);
    persist({ stack: nextStack });
    setComposerResult((prev) =>
      prev ? { ...prev, lanes: prev.lanes.map((x) => (x.id === laneId ? { ...x, locked: !x.locked } : x)) } : prev
    );
  };

  const updateLaneMix = (laneId: string, patch: Partial<StackLane>) => {
    setStack((prev) => {
      const next = prev.map((x) => (x.id === laneId ? { ...x, ...patch } : x));
      persist({ stack: next });
      return next;
    });
    setComposerResult((prev) =>
      prev ? { ...prev, lanes: prev.lanes.map((x) => (x.id === laneId ? { ...x, ...patch } : x)) } : prev
    );
  };

  // Synced Video + Stack Playback
  const toggleVideoAndStackPlayback = async () => {
    const v = videoElRef.current;
    if (isVideoPlaying) {
      v?.pause();
      audioEngine.stopStack();
      setIsVideoPlaying(false);
      return;
    }
    const startAt = v ? (v.currentTime >= (videoAnalysis?.duration ?? 0) - 0.1 ? 0 : v.currentTime) : playhead;
    if (v) {
      v.currentTime = startAt;
      v.muted = videoMuted;
      v.volume = videoVolume;
      await v.play().catch(() => {});
    }
    const specs = buildMixSpecs(stack);
    await audioEngine.playStack(specs, startAt, videoAnalysis?.duration ?? 0, { reverbPreset, autoDuck, mixPreset });
    setIsVideoPlaying(true);
  };

  const seekVideoAndPlayhead = (t: number) => {
    const maxD = Math.max(
      videoAnalysis?.duration ?? 0,
      stack.reduce((m, l) => {
        const it = itemsById.get(l.itemID);
        return Math.max(m, l.offset + effectiveLaneLength(l, it?.duration ?? 2));
      }, 10)
    );
    const clamped = Math.max(0, Math.min(maxD, t));
    setPlayhead(clamped);
    if (videoElRef.current) {
      videoElRef.current.currentTime = Math.min(videoElRef.current.duration || clamped, clamped);
    }
    if (isVideoPlaying || audioEngine.isStackPlaying) {
      audioEngine.playStack(buildMixSpecs(stack), clamped, videoAnalysis?.duration ?? 0);
    }
  };

  // Load Video File & Auto-Recognize Cuts/Shots/Audio
  const handleLoadVideoPath = async (fp: string) => {
    audioEngine.stopAll();
    setIsVideoPlaying(false);
    setDemoHeroFrame(null);
    setNav({ kind: 'video' });
    setVideoAnalyzeProgress({ msg: 'Đang khởi tạo bộ nhận dạng video…', prog: 0.04 });
    try {
      const ana = await analyzeVideoFile(fp, (msg, prog) => setVideoAnalyzeProgress({ msg, prog }));
      setVideoAnalysis(ana);
      setPlayhead(0);
      if (ana.detectedMusicKey) {
        setProjectKey(ana.detectedMusicKey);
      }
      if (ana.detectedMusicBPM) {
        setStackBPM(ana.detectedMusicBPM);
      }
      showToast(`Đã nhận dạng video: ${ana.shots.length} cảnh · ${ana.events.filter((e) => e.kind === 'cut').length} điểm cắt`);
    } catch (err) {
      showToast(`Lỗi đọc video: ${(err as Error).message}`);
    } finally {
      setVideoAnalyzeProgress(null);
    }
  };

  // Run AI Video SFX Analysis & Placement
  const handleRunVideoAISFX = async () => {
    if (!videoAnalysis) {
      const picked = await window.fcxpAPI.chooseVideoFile();
      if (picked) await handleLoadVideoPath(picked);
      return;
    }
    if (composePool.length === 0) {
      showToast('Chưa có âm thanh trong thư viện! Hãy chọn hoặc thêm kho SFX trước.');
      return;
    }

    setIsComposing(true);
    setPrevStackBackup(stack);
    const preferAdded = composeSourceMode === 'allBlend';

    try {
      let arr: Arrangement;
      const prov = activeEngineStatus.provider;
      if (prov !== 'offline' && !activeEngineStatus.needsKey) {
        const apiKey = await window.fcxpAPI.getSecret(prov);
        try {
          arr = await composeCloudVideoSFX({
            provider: prov,
            apiKey,
            model: prov === 'openai' ? openAIModel : prov === 'deepseek' ? deepSeekModel : geminiModel,
            baseURL: prov === 'openai' ? openAIBaseURL : prov === 'deepseek' ? deepSeekBaseURL : undefined,
            thinking: deepSeekThinking,
            analysis: videoAnalysis,
            mode: videoSFXMode,
            density: videoSFXDensity,
            hint: videoHint,
            preferAdded,
            systemAppend: remoteConfig.video_sfx_system_append,
            items: composePool,
          });
        } catch (cloudErr) {
          arr = composeOfflineVideoSFX(videoAnalysis, composePool, videoSFXMode, videoSFXDensity, videoHint, preferAdded);
          arr.notice = `AI đám mây bận (${(cloudErr as Error).message}) — đã chuyển sang Offline Video AI.`;
        }
      } else {
        arr = composeOfflineVideoSFX(videoAnalysis, composePool, videoSFXMode, videoSFXDensity, videoHint, preferAdded);
      }

      const nextLanes = keepExistingLanes ? [...stack, ...arr.lanes] : arr.lanes;
      setVideoResult(arr);
      setProjectKey(arr.key);
      setStackBPM(arr.bpm);
      setStack(nextLanes);
      persist({ stack: nextLanes, projectKey: arr.key });
      showToast(`Đã đặt ${arr.lanes.length} lớp SFX khớp khung hình bên dưới Video!`);
    } finally {
      setIsComposing(false);
    }
  };

  // Run AI Music Composer
  const handleRunMusicComposer = async (keepLocked = false) => {
    if (composePool.length === 0) {
      showToast('Chưa có âm thanh trong thư viện! Hãy chọn hoặc thêm kho nhạc/SFX trước.');
      return;
    }
    setIsComposing(true);
    setPrevStackBackup(stack);
    const preferAdded = composeSourceMode === 'allBlend';
    const forcedKey = lockProjectKey ? projectKey : null;
    const lockedLanes = keepLocked ? stack.filter((l) => l.locked) : [];

    try {
      let arr: Arrangement;
      if (composerMode === 'smartTrack') {
        if (fullMusicTracks.length === 0) {
          showToast('Chưa có bài nhạc nền hoàn chỉnh (≥ 40s) trong kho — bấm "📁 Thêm thư mục nhạc nền…" hoặc tải từ Pixabay/Mixkit!');
          return;
        }
        const chosenTrack =
          (selectedFullTrackId !== 'auto' ? fullMusicTracks.find((t) => t.id === selectedFullTrackId) : null) ||
          pickBestFullTrackForPrompt(fullMusicTracks, prompt, composeStyle, recentFullTrackIds) ||
          fullMusicTracks[0];
        const trackPath = anyPath(chosenTrack);
        if (!trackPath) {
          showToast('Không tìm thấy file âm thanh gốc cho bài nhạc đã chọn.');
          return;
        }
        showToast(`🎧 Đang phân tích cấu trúc & cao trào của "${chosenTrack.name}"…`);
        const analysis = await audioEngine.analyzeTrackForSmartCut(trackPath);
        arr = composeFromFullTrack(chosenTrack, analysis, prompt, composePool, {
          duration: composeDuration,
          style: composeStyle,
          includeSfx: smartIncludeSfx,
        });
        setRecentFullTrackIds((prev) => [chosenTrack.id, ...prev.filter((id) => id !== chosenTrack.id)].slice(0, 12));
      } else if (composerMode === 'stems') {
        if (stemKits.length === 0) {
          showToast('Chưa có Bộ Stems nào — bấm "📁 Thêm thư mục Stems…" hoặc chuyển sang "Phối tự do từ kho SFX"!');
          return;
        }
        const kit =
          (selectedStemKitId !== 'auto' ? stemKits.find((k) => k.id === selectedStemKitId) : null) ||
          pickBestStemKitForPrompt(stemKits, prompt, composeStyle, recentStemKitIds) ||
          stemKits[0];
        arr = composeFromStemKit(kit, prompt, composePool, {
          duration: composeDuration,
          style: composeStyle,
          includeSfx: stemIncludeSfx,
        });
        setRecentStemKitIds((prev) => [kit.id, ...prev.filter((id) => id !== kit.id)].slice(0, 6));
      } else {
        const prov = activeEngineStatus.provider;
        if (prov !== 'offline' && !activeEngineStatus.needsKey) {
          const apiKey = await window.fcxpAPI.getSecret(prov);
          try {
            arr = await composeCloudMusic({
              provider: prov,
              apiKey,
              model: prov === 'openai' ? openAIModel : prov === 'deepseek' ? deepSeekModel : geminiModel,
              baseURL: prov === 'openai' ? openAIBaseURL : prov === 'deepseek' ? deepSeekBaseURL : undefined,
              thinking: deepSeekThinking,
              prompt,
              duration: composeDuration,
              forcedKey,
              forcedBPM: lockedLanes.length > 0 ? stackBPM : null,
              style: composeStyle,
              lockedLanes,
              referenceAnalysis: useReferenceGuide ? refAnalysis : null,
              preferAdded,
              systemAppend: remoteConfig.composer_system_append,
              items: composePool,
            });
          } catch (cloudErr) {
            arr = composeOfflineMusic(prompt, composePool, {
              duration: composeDuration,
              forcedKey,
              forcedBPM: lockedLanes.length > 0 ? stackBPM : null,
              style: composeStyle,
              progressionId: chordProgressionId,
              lockedLanes,
              excludeItemIds: recentUsedItemIds,
              referenceAnalysis: useReferenceGuide ? refAnalysis : null,
              preferAdded,
            });
            arr.notice = `AI đám mây gặp lỗi (${(cloudErr as Error).message}) — đã tự động phối bằng Rule Engine v5.`;
          }
        } else {
          arr = composeOfflineMusic(prompt, composePool, {
            duration: composeDuration,
            forcedKey,
            forcedBPM: lockedLanes.length > 0 ? stackBPM : null,
            style: composeStyle,
            progressionId: chordProgressionId,
            lockedLanes,
            excludeItemIds: recentUsedItemIds,
            referenceAnalysis: useReferenceGuide ? refAnalysis : null,
            preferAdded,
          });
        }
      }

      const nextRev = arr.reverbPreset ?? reverbPreset;
      setReverbPreset(nextRev);
      audioEngine.reverbPreset = nextRev;
      setComposerResult(arr);
      setRecentUsedItemIds((prev) => {
        const fresh = arr.lanes.filter((l) => !l.locked).map((l) => l.itemID);
        return Array.from(new Set([...fresh, ...prev])).slice(0, 10);
      });
      setProjectKey(arr.key);
      setStackBPM(arr.bpm);
      setStack(arr.lanes);
      persist({ stack: arr.lanes, projectKey: arr.key });
      await audioEngine.playStack(buildMixSpecs(arr.lanes, arr.key), 0, 0, { reverbPreset: nextRev, autoDuck, mixPreset });
      showToast(
        lockedLanes.length > 0
          ? `🔒 Đã giữ ${lockedLanes.length} lớp & phối lại "${arr.title}" (${arr.lanes.length} lớp)`
          : `✨ Đã phối & Auto-Mix "${arr.title}" (${arr.lanes.length} lớp)`
      );
    } finally {
      setIsComposing(false);
    }
  };

  // Export Handlers (24-bit WAV, FCPXML 1.9, Video MP4 + SFX)
  const handleExportWAV = async (lanesToExport = stack, defaultStem = 'TNDP_FCXPVN_Mix') => {
    const specs = buildMixSpecs(lanesToExport);
    if (specs.length === 0) {
      showToast('Stack đang trống — chưa có lớp âm thanh để xuất WAV.');
      return;
    }
    showToast('Đang render WAV 24-bit / 48 kHz (Auto-RMS + EQ + Reverb + Cinema Glue)…');
    const wavBytes = await audioEngine.renderMixToWavBytes(specs, 48000, { reverbPreset, autoDuck, mixPreset });
    const saved = await window.fcxpAPI.saveWavFile(`${defaultStem}_${keyShortName(projectKey)}.wav`, wavBytes);
    if (saved) showToast('✓ Đã xuất file WAV 24-bit thành công!');
  };

  const handleExportFCPXML = async (lanesToExport = stack, includeVideo = false) => {
    const clips: FCPXMLClip[] = [];
    const sidecars: Array<{ placeholder: string; fileName: string; bytes: Uint8Array }> = [];
    let sidecarIdx = 0;
    const hasReversed = lanesToExport.some((l) => !l.muted && l.reversed);
    if (hasReversed) {
      showToast('Đang render các lớp Đảo ngược (Reverse / Ghost Swell) kèm theo Timeline FCPXML…');
    }

    for (const l of lanesToExport) {
      if (l.muted) continue;
      const it = itemsById.get(l.itemID);
      if (!it) continue;
      const res = resolveSound(it, projectKey, relativeMatch, l.keyOverride);
      if (!res.path) continue;
      const effLen = effectiveLaneLength(l, it.duration);

      if (l.reversed) {
        const spec = buildMixSpecs([l])[0];
        if (spec) {
          try {
            const wavBytes = await audioEngine.renderSingleLaneWavBytes(spec, 48000);
            const placeholder = `__SIDECAR_URI_${sidecarIdx}__`;
            const safeStem = it.name.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 32) || 'fx';
            sidecars.push({
              placeholder,
              fileName: `${String(sidecarIdx + 1).padStart(2, '0')}_REV_${safeStem}.wav`,
              bytes: wavBytes,
            });
            sidecarIdx++;
            clips.push({
              filePath: placeholder,
              name: `${it.name} (Reverse)`,
              offset: l.offset,
              trimStart: 0,
              length: effLen,
              fileDuration: effLen,
              volume: l.volume,
              fadeIn: 0,
              fadeOut: 0,
            });
            continue;
          } catch {}
        }
      }

      clips.push({
        filePath: res.path,
        name: it.name,
        offset: l.offset,
        trimStart: l.trimStart ?? undefined,
        length: effLen,
        fileDuration: it.duration,
        volume: l.volume,
        fadeIn: l.fadeIn ?? 0,
        fadeOut: l.fadeOut ?? 0,
      });
    }
    if (clips.length === 0 && (!includeVideo || !videoAnalysis)) {
      showToast('Chưa có lớp âm thanh nào để xuất FCPXML.');
      return;
    }
    const xml = buildFCPXML(
      videoAnalysis && includeVideo ? `SFX_${videoAnalysis.fileName}` : `TNDP_FCXPVN_${keyShortName(projectKey)}`,
      clips,
      stackBPM,
      includeVideo && videoAnalysis
        ? {
            filePath: videoAnalysis.filePath,
            duration: videoAnalysis.duration,
            width: videoAnalysis.width,
            height: videoAnalysis.height,
            fps: videoAnalysis.fps,
            hasAudio: videoAnalysis.hasAudio && !videoMuted,
            volume: videoMuted ? 0 : videoVolume,
          }
        : undefined
    );
    const saved = await window.fcxpAPI.saveFcpxmlFile(
      'TNDP_x_FCXPVN_Timeline.fcpxml',
      xml,
      sidecars.length > 0 ? sidecars : undefined
    );
    if (saved) {
      showToast(
        sidecars.length > 0
          ? `✓ Đã xuất FCPXML 1.9 + ${sidecars.length} file WAV Đảo ngược kèm theo (mở trực tiếp trong Resolve / Premiere / FCP)!`
          : '✓ Đã xuất Timeline FCPXML 1.9 (mở trực tiếp trong Resolve / Premiere / FCP)!'
      );
    }
  };

  const handleExportVideoWithSFX = async () => {
    if (!videoAnalysis) return;
    const specs = buildMixSpecs(stack);
    showToast('Đang render SFX 24-bit & ghép vào Video MP4…');
    const wavBytes = specs.length > 0 ? await audioEngine.renderMixToWavBytes(specs, 48000, { reverbPreset, autoDuck, mixPreset }) : null;
    const stem = videoAnalysis.fileName.replace(/\.[^.]+$/, '');
    try {
      const out = await window.fcxpAPI.exportVideoWithSFX({
        videoPath: videoAnalysis.filePath,
        defaultName: `${stem}_AI_SFX.mp4`,
        wavBytes,
        videoVolume,
        videoMuted,
      });
      if (out) showToast('✓ Đã xuất Video MP4 kèm toàn bộ SFX!');
    } catch (err) {
      showToast(`Lỗi xuất video: ${(err as Error).message}`);
    }
  };

  const saveApiKeyQuick = async (provider: 'openai' | 'deepseek' | 'gemini', raw: string) => {
    const res = await window.fcxpAPI.setSecret(provider, raw);
    setKeyState((prev) => ({
      ...prev,
      ...(provider === 'openai' ? { hasOpenAI: res.hasKey, maskedOpenAI: res.masked } : {}),
      ...(provider === 'deepseek' ? { hasDeepSeek: res.hasKey, maskedDeepSeek: res.masked } : {}),
      ...(provider === 'gemini' ? { hasGemini: res.hasKey, maskedGemini: res.masked } : {}),
    }));
    setInlineKeyInput('');
    showToast(res.hasKey ? `✓ Đã lưu API Key (${res.masked})` : 'Đã xoá API Key');
  };

  // Interactive Drag/Trim for Stack Lanes (with Magnetic Snap to Video Cuts & BPM Grid)
  const startLaneDrag = (e: React.MouseEvent, lane: StackLane, mode: 'move' | 'trim', fileDur: number) => {
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const origOffset = lane.offset;
    const origLen = effectiveLaneLength(lane, fileDur);
    const beatSec = 60 / Math.max(40, stackBPM);
    const cutPoints = videoAnalysis ? videoAnalysis.events.map((ev) => ev.time) : [];

    const onMove = (ev: MouseEvent) => {
      const dt = (ev.clientX - startX) / pxPerSec;
      if (mode === 'move') {
        let nextOff = Math.max(0, origOffset + dt);
        if (snapVideoCuts && cutPoints.length > 0) {
          const nearCut = cutPoints.find((c) => Math.abs(c - nextOff) <= 0.18);
          if (nearCut != null) nextOff = nearCut;
        } else if (snapGrid) {
          const nearGrid = Math.round(nextOff / beatSec) * beatSec;
          if (Math.abs(nearGrid - nextOff) <= 0.1) nextOff = nearGrid;
        }
        nextOff = Math.round(nextOff * 100) / 100;
        setStack((prev) => prev.map((l) => (l.id === lane.id ? { ...l, offset: nextOff } : l)));
      } else {
        const nextLen = Math.max(0.25, Math.min(fileDur, Math.round((origLen + dt) * 100) / 100));
        setStack((prev) =>
          prev.map((l) => (l.id === lane.id ? { ...l, length: nextLen >= fileDur - 0.04 ? null : nextLen } : l))
        );
      }
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setStack((latest) => {
        persist({ stack: latest });
        return latest;
      });
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Timeline total duration & ticks
  const timelineDuration = useMemo(() => {
    const stackEnd = stack.reduce((m, l) => {
      const it = itemsById.get(l.itemID);
      return Math.max(m, l.offset + effectiveLaneLength(l, it?.duration ?? 3));
    }, 0);
    return Math.max(14, (videoAnalysis?.duration ?? 0) + 1.5, stackEnd + 2);
  }, [stack, itemsById, videoAnalysis]);

  const rulerStep = pxPerSec >= 75 ? 1 : pxPerSec >= 35 ? 2 : 5;
  const rulerTicks = useMemo(() => {
    const out: number[] = [];
    for (let t = 0; t <= timelineDuration; t += rulerStep) out.push(t);
    return out;
  }, [timelineDuration, rulerStep]);

  // Render Synchronized Stack Timeline Component (shared between Video AI SFX bottom dock & full Stack view)
  const renderTimelineDock = (withVideoTracks: boolean) => {
    const stageWidth = Math.max(760, Math.ceil(timelineDuration * pxPerSec));
    return (
      <div className="stack-dock">
        <div className="stack-toolbar">
          <div className="stack-toolbar-group">
            <span style={{ fontWeight: 700, color: 'var(--gold)', display: 'flex', alignItems: 'center', gap: 6 }}>
              🥞 {withVideoTracks ? 'Stack dưới Video' : 'Stack (Xếp lớp đa kênh)'}
            </span>
            <span className="nav-badge gold">{stack.length} lớp</span>
            {!withVideoTracks && (
              <button
                className="btn btn-gold"
                onClick={() => {
                  if (audioEngine.isStackPlaying) audioEngine.stopStack();
                  else audioEngine.playStack(buildMixSpecs(stack), 0);
                }}
              >
                {audioEngine.isStackPlaying ? '■ Dừng' : '▶ Phát Stack'}
              </button>
            )}
            {selectedItem && (
              <button
                className="btn"
                onClick={() => addSoundToStack(selectedItem, playhead)}
                title="Chèn âm thanh đang chọn vào đúng vị trí con trỏ thời gian"
              >
                + Thêm SFX tại {formatTimePrecise(playhead)}
              </button>
            )}
            {withVideoTracks && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                <input type="checkbox" checked={snapVideoCuts} onChange={(e) => setSnapVideoCuts(e.target.checked)} />
                Bắt điểm cắt
              </label>
            )}
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
              <input type="checkbox" checked={snapGrid} onChange={(e) => setSnapGrid(e.target.checked)} />
              Bắt nhịp ({stackBPM} BPM)
            </label>
            <span className="toolbar-divider" />
            <select
              className="select-pill"
              style={{ fontSize: 11, padding: '3px 7px' }}
              value={mixPreset}
              title="Chế độ Master Mix Bus (Auto-RMS + EQ + Glue Compressor)"
              onChange={(e) => {
                const mp = e.target.value as MixPreset;
                setMixPreset(mp);
                audioEngine.mixPreset = mp;
              }}
            >
              <option value="cinema">Mix: Điện ảnh (Mượt)</option>
              <option value="clean">Mix: Trong trẻo</option>
              <option value="punchy">Mix: Mạnh mẽ (Trailer)</option>
              <option value="raw">Mix: Mộc (Tắt Auto-EQ)</option>
            </select>
            <select
              className="select-pill"
              style={{ fontSize: 11, padding: '3px 7px' }}
              value={reverbPreset}
              title="Không gian Reverb tổng (gắn kết các lớp âm thanh)"
              onChange={(e) => {
                const rv = e.target.value as ReverbPreset;
                setReverbPreset(rv);
                audioEngine.reverbPreset = rv;
              }}
            >
              <option value="none">Reverb: Tắt</option>
              <option value="room">Reverb: Room</option>
              <option value="hall">Reverb: Hall</option>
              <option value="cavern">Reverb: Cavern</option>
            </select>
            <label
              style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)', cursor: 'pointer' }}
              title="Tự động hạ nhẹ nhạc nền khi có cú Hit / Boom"
            >
              <input
                type="checkbox"
                checked={autoDuck}
                onChange={(e) => {
                  const v = e.target.checked;
                  setAutoDuck(v);
                  audioEngine.autoDuck = v;
                }}
              />
              Auto-Duck
            </label>
          </div>

          <div className="stack-toolbar-group">
            <button
              className="btn"
              style={{ padding: '4px 8px', fontSize: 11 }}
              onClick={() => {
                const dur = Math.max(8, videoAnalysis?.duration ?? 20);
                setPxPerSec(Math.max(18, Math.min(110, Math.floor(720 / dur))));
              }}
            >
              Vừa khung
            </button>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>🔍</span>
            <input
              type="range"
              min={16}
              max={130}
              value={pxPerSec}
              onChange={(e) => setPxPerSec(Number(e.target.value))}
              style={{ width: 78 }}
            />

            {withVideoTracks && videoAnalysis && (
              <button className="btn btn-cyan" onClick={handleExportVideoWithSFX}>
                🎬 Xuất Video kèm SFX…
              </button>
            )}
            {!withVideoTracks && videoAnalysis && (
              <button className="btn" onClick={() => setNav({ kind: 'video' })}>
                🎬 Xem cùng Video
              </button>
            )}
            <button className="btn" onClick={() => handleExportFCPXML(stack, withVideoTracks)}>
              🎞 FCPXML
            </button>
            <button className="btn" onClick={() => handleExportWAV(stack)}>
              💾 Xuất WAV
            </button>
            {stack.length > 0 && (
              <button
                className="btn"
                style={{ color: 'var(--danger)' }}
                onClick={() => {
                  setPrevStackBackup(stack);
                  setStack([]);
                  persist({ stack: [] });
                }}
              >
                🗑
              </button>
            )}
          </div>
        </div>

        <div className="timeline-split">
          {/* Left Synchronized Headers */}
          <div className="timeline-headers">
            <div className="th-ruler">
              <span>Thời gian</span>
              <span style={{ color: 'var(--gold)', fontWeight: 700 }}>{keyShortName(projectKey)}</span>
            </div>

            {withVideoTracks && (
              <>
                <div className="th-filmstrip">
                  <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--cyan)' }}>🎞 Hình ảnh & Điểm cắt</div>
                  <div style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                    {videoAnalysis
                      ? `${videoAnalysis.shots.length} cảnh · ${videoAnalysis.events.length} mốc AI`
                      : 'Chưa nạp video'}
                  </div>
                </div>
                <div className="th-orig-audio">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--emerald)' }}>🔊 Âm thanh gốc Video</span>
                    <button
                      className={`mute-btn ${videoMuted ? 'muted' : ''}`}
                      onClick={() => {
                        const m = !videoMuted;
                        setVideoMuted(m);
                        if (videoElRef.current) videoElRef.current.muted = m;
                      }}
                    >
                      M
                    </button>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={videoMuted ? 0 : videoVolume}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setVideoVolume(v);
                      setVideoMuted(v === 0);
                      if (videoElRef.current) {
                        videoElRef.current.volume = v;
                        videoElRef.current.muted = v === 0;
                      }
                    }}
                    style={{ width: '100%', height: 4 }}
                  />
                </div>
              </>
            )}

            <div className="th-lanes-scroll" ref={timelineHeadersRef}>
              {stack.map((lane) => {
                const it = itemsById.get(lane.itemID);
                const col = categoryColor(it?.category || '');
                const isEditingMix = editingMixLaneID === lane.id;
                return (
                  <div className={`th-lane ${isEditingMix ? 'mix-open' : ''}`} key={lane.id}>
                    <div className="th-lane-bar" style={{ background: col }} />
                    <div className="th-lane-top">
                      <span className="th-lane-name" title={it?.name || lane.itemID}>
                        {lane.locked ? '🔒 ' : ''}
                        {it?.name || 'Âm thanh'}
                      </span>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                        <button
                          className="mini-action"
                          style={{ width: 18, height: 18, fontSize: 10, color: lane.locked ? 'var(--gold)' : undefined }}
                          title={lane.locked ? 'Đã khoá (giữ khi AI phối lại)' : 'Khoá track này khi AI phối lại'}
                          onClick={() => toggleLaneLock(lane.id)}
                        >
                          {lane.locked ? '🔒' : '🔓'}
                        </button>
                        <button
                          className="mini-action"
                          style={{ width: 18, height: 18, fontSize: 10, color: isEditingMix ? 'var(--cyan)' : undefined }}
                          title="Chỉnh Mix DSP (Pan / HPF / Reverb / Ducking)"
                          onClick={() => setEditingMixLaneID(isEditingMix ? null : lane.id)}
                        >
                          🎚
                        </button>
                        <button
                          className="mini-action"
                          style={{ width: 18, height: 18, fontSize: 11 }}
                          onClick={() => {
                            const next = stack.filter((x) => x.id !== lane.id);
                            setStack(next);
                            persist({ stack: next });
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                    <div className="th-lane-controls">
                      <button
                        className={`mute-btn ${lane.muted ? 'muted' : ''}`}
                        onClick={() => {
                          const next = stack.map((x) => (x.id === lane.id ? { ...x, muted: !x.muted } : x));
                          setStack(next);
                          persist({ stack: next });
                        }}
                      >
                        M
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={1.15}
                        step={0.02}
                        value={lane.volume}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setStack((prev) => prev.map((x) => (x.id === lane.id ? { ...x, volume: v } : x)));
                        }}
                        style={{ flex: 1, height: 4 }}
                      />
                      <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>
                        {lane.offset.toFixed(1)}s
                      </span>
                    </div>
                    {isEditingMix && (
                      <div className="lane-dsp-strip">
                        <label title="Pan trái/phải">
                          <span>Pan {lane.pan ? (lane.pan > 0 ? `R${Math.round(lane.pan * 100)}` : `L${Math.round(-lane.pan * 100)}`) : 'C'}</span>
                          <input
                            type="range"
                            min={-1}
                            max={1}
                            step={0.05}
                            value={lane.pan ?? 0}
                            onChange={(e) => updateLaneMix(lane.id, { pan: Number(e.target.value) })}
                          />
                        </label>
                        <label title="Cắt trầm High-Pass Filter (Hz)">
                          <span>HPF {lane.hpfHz ? `${lane.hpfHz}Hz` : 'Tắt'}</span>
                          <input
                            type="range"
                            min={0}
                            max={400}
                            step={10}
                            value={lane.hpfHz ?? 0}
                            onChange={(e) => {
                              const v = Number(e.target.value);
                              updateLaneMix(lane.id, { hpfHz: v >= 25 ? v : undefined });
                            }}
                          />
                        </label>
                        <label title="Lượng Reverb gửi vào không gian chung">
                          <span>Rev {Math.round((lane.reverbSend ?? 0) * 100)}%</span>
                          <input
                            type="range"
                            min={0}
                            max={0.8}
                            step={0.04}
                            value={lane.reverbSend ?? 0}
                            onChange={(e) => updateLaneMix(lane.id, { reverbSend: Number(e.target.value) })}
                          />
                        </label>
                        <label style={{ flexDirection: 'row', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={!!lane.duckByImpacts}
                            onChange={(e) => updateLaneMix(lane.id, { duckByImpacts: e.target.checked })}
                          />
                          <span>Duck theo Hit</span>
                        </label>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Right Scrollable Multi-Track Canvas */}
          <div
            className="timeline-canvas-scroll"
            onScroll={(e) => {
              if (timelineHeadersRef.current) {
                timelineHeadersRef.current.scrollTop = e.currentTarget.scrollTop;
              }
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              const sid = e.dataTransfer.getData('application/x-fcxp-sound');
              if (sid) {
                const it = itemsById.get(sid);
                if (it) {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const sec = Math.max(0, (e.clientX - rect.left + e.currentTarget.scrollLeft) / pxPerSec);
                  addSoundToStack(it, sec);
                }
              }
            }}
          >
            <div className="timeline-stage" style={{ width: stageWidth }}>
              {/* Playhead vertical cursor */}
              <div className="playhead-line" style={{ left: playhead * pxPerSec }}>
                <div className="playhead-cap" />
              </div>

              {/* Time Ruler */}
              <div
                className="tr-ruler"
                onMouseDown={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  const scrub = (clientX: number) => {
                    const sec = Math.max(0, (clientX - rect.left) / pxPerSec);
                    seekVideoAndPlayhead(sec);
                  };
                  scrub(e.clientX);
                  const mv = (ev: MouseEvent) => scrub(ev.clientX);
                  const up = () => {
                    window.removeEventListener('mousemove', mv);
                    window.removeEventListener('mouseup', up);
                  };
                  window.addEventListener('mousemove', mv);
                  window.addEventListener('mouseup', up);
                }}
              >
                {rulerTicks.map((t) => (
                  <div className="ruler-tick" key={t} style={{ left: t * pxPerSec }}>
                    {formatTime(t)}
                  </div>
                ))}
              </div>

              {/* Video Filmstrip + Cut Markers + Original Audio Envelope */}
              {withVideoTracks && (
                <>
                  <div
                    className="tr-filmstrip"
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      seekVideoAndPlayhead((e.clientX - rect.left) / pxPerSec);
                    }}
                  >
                    {videoAnalysis?.filmstrip.map((th, idx) => {
                      const count = videoAnalysis.filmstrip.length;
                      const segW = (videoAnalysis.duration * pxPerSec) / Math.max(1, count);
                      return (
                        <img
                          key={th.id}
                          src={th.dataUrl}
                          className="film-thumb"
                          style={{ left: idx * segW, width: Math.max(24, segW - 2) }}
                          alt=""
                        />
                      );
                    })}
                    {videoAnalysis?.events.map((ev) => {
                      const col =
                        ev.kind === 'titleCard'
                          ? '#B18CFF'
                          : ev.kind === 'flash'
                          ? '#EDBD6B'
                          : ev.kind === 'motionPeak'
                          ? '#29D19E'
                          : '#59D1FA';
                      const sym =
                        ev.kind === 'titleCard' ? 'Aa' : ev.kind === 'flash' ? '⚡' : ev.kind === 'motionPeak' ? '💨' : '✂';
                      return (
                        <div
                          key={ev.id}
                          className="cut-marker"
                          style={{ left: ev.time * pxPerSec, background: col }}
                          title={`${formatTimePrecise(ev.time)} — ${ev.detail}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            seekVideoAndPlayhead(ev.time);
                          }}
                        >
                          <div className="cut-marker-badge" style={{ background: col }}>
                            {sym}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="tr-orig-audio">
                    {videoAnalysis && videoAnalysis.hasAudio && (
                      <div style={{ width: videoAnalysis.duration * pxPerSec, height: '100%', padding: '4px 0' }}>
                        <WaveformCanvas
                          filePath=""
                          synthetic={videoAnalysis.audioPeaks}
                          color="#29D19E"
                          height={34}
                        />
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* SFX & Music Stack Lanes */}
              {stack.length === 0 ? (
                <div style={{ padding: '26px 20px', color: 'var(--text-muted)', fontSize: 12.5 }}>
                  ✨ Bấm <b>"AI Phân tích & Thêm SFX"</b> phía trên để AI tự đặt các lớp SFX khớp điểm cắt video, hoặc bấm nút <b>+</b> ở Thư viện để xếp lớp vào dòng thời gian này.
                </div>
              ) : (
                stack.map((lane) => {
                  const it = itemsById.get(lane.itemID);
                  if (!it) return null;
                  const col = categoryColor(it.category);
                  const len = effectiveLaneLength(lane, it.duration);
                  const res = resolveSound(it, projectKey, relativeMatch, lane.keyOverride);
                  const clipW = Math.max(26, len * pxPerSec);
                  return (
                    <div className="tr-lane" key={lane.id}>
                      <div
                        className={`lane-clip ${lane.muted ? 'muted' : ''}`}
                        style={{
                          left: lane.offset * pxPerSec,
                          width: clipW,
                          background: `linear-gradient(180deg, ${col}36 0%, ${col}18 100%)`,
                          borderColor: `${col}99`,
                        }}
                        title={lane.note ? `${it.name}\n💡 ${lane.note}` : it.name}
                        onMouseDown={(e) => startLaneDrag(e, lane, 'move', it.duration)}
                        onClick={() => setSelectedID(it.id)}
                      >
                        <div className="lane-clip-label">
                          {lane.reversed ? '⏪ ' : ''}{it.name} {lane.note ? `· ${lane.note}` : ''}
                        </div>
                        <div style={{ position: 'absolute', left: 0, right: 0, bottom: 2, pointerEvents: 'none' }}>
                          <WaveformCanvas
                            filePath={res.path}
                            synthetic={syntheticPeaks.get(it.id)}
                            color={col}
                            height={24}
                          />
                        </div>
                        <div
                          className="lane-trim-handle"
                          title="Kéo cạnh phải để cắt độ dài (trim)"
                          onMouseDown={(e) => startLaneDrag(e, lane, 'trim', it.duration)}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    );
  };

  const intentPreview = useMemo(() => parsePromptIntent(prompt), [prompt]);
  const allPresets = useMemo(
    () => [
      ...BUILTIN_PRESETS,
      ...(remoteConfig.extra_composer_presets || []).map((p) => ({
        ...p,
        icon: normalizePresetIcon(p.icon),
      })),
    ],
    [remoteConfig.extra_composer_presets]
  );

  return (
    <div className="app-shell">
      {/* ================= UNIFIED TITLEBAR ================= */}
      <header className="titlebar">
        <div className="titlebar-left">
          <div className="brand-badge">
            <div className="brand-logo">♪</div>
            <div className="brand-titles">
              <div className="brand-name">TNDP x FCXPVN x Multiplysound</div>
              <div className="brand-sub">
                {isScanning
                  ? 'Đang quét thư viện…'
                  : `${totalTonalFiles.toLocaleString('vi-VN')} file SFX 12 tone (${items.length} bộ âm) · tông dự án ${keyName(projectKey)}`}
              </div>
            </div>
          </div>
        </div>

        {toast && <div className="titlebar-toast">{toast}</div>}

        <div className="titlebar-right">
          {availableUpdate && (
            <button className="ota-pill" onClick={() => setShowUpdateModal(true)}>
              ⬇️ Cập nhật v{availableUpdate.version}
            </button>
          )}

          <div
            className="top-key-pill"
            onClick={() => setNav({ kind: 'all' })}
            title="Tông dự án hiện tại — toàn bộ thư viện 12 tông tự động khớp theo tông này"
          >
            <span>♪ {keyName(projectKey)}</span>
            <span className="top-key-camelot">{camelotCode(projectKey)}</span>
          </div>

          <button
            className="icon-btn"
            title="Dừng toàn bộ âm thanh đang phát"
            onClick={() => {
              audioEngine.stopAll();
              if (videoElRef.current) videoElRef.current.pause();
              setIsVideoPlaying(false);
            }}
          >
            ■
          </button>

          <button
            className={`icon-btn ${showInspector ? 'active' : ''}`}
            title="Ẩn / Hiện bảng Chi tiết & Đàn Piano 12 tông"
            onClick={() => setShowInspector((v) => !v)}
          >
            ◨
          </button>

          <div className="win-controls">
            <button className="win-btn" title="Thu nhỏ" onClick={() => window.fcxpAPI.windowControl('minimize')}>
              —
            </button>
            <button className="win-btn" title="Phóng to / Khôi phục" onClick={() => window.fcxpAPI.windowControl('maximize')}>
              ▢
            </button>
            <button className="win-btn close" title="Đóng ứng dụng" onClick={() => window.fcxpAPI.windowControl('close')}>
              ✕
            </button>
          </div>
        </div>
      </header>

      {/* ================= 3-COLUMN STUDIO WORKSPACE ================= */}
      <div className="workspace">
        {/* LEFT SIDEBAR */}
        <aside className="sidebar">
          <div className="sidebar-search">
            <div className="search-box">
              <span className="search-icon">🔍</span>
              <input
                type="text"
                placeholder="Tìm âm thanh, SFX, nhạc nền…"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  if (nav.kind === 'video' || nav.kind === 'composer' || nav.kind === 'stack' || nav.kind === 'setup') {
                    setNav({ kind: 'all' });
                  }
                }}
              />
              {search && (
                <button className="search-clear" onClick={() => setSearch('')}>
                  ✕
                </button>
              )}
            </div>
          </div>

          <div className="sidebar-scroll">
            <div className="nav-section">
              <div className="nav-header">
                <span>Sáng tác</span>
              </div>
              <button
                className={`nav-item ${nav.kind === 'video' ? 'active-cyan' : ''}`}
                onClick={() => setNav({ kind: 'video' })}
              >
                <span className="nav-item-left">
                  <span>🎬</span>
                  <span className="nav-item-label">Video AI SFX</span>
                </span>
                <span className="nav-badge cyan">AI</span>
              </button>

              <button
                className={`nav-item ${nav.kind === 'composer' ? 'active' : ''}`}
                onClick={() => setNav({ kind: 'composer' })}
              >
                <span className="nav-item-left">
                  <span>✨</span>
                  <span className="nav-item-label">AI Soạn nhạc</span>
                </span>
                <span className="nav-badge gold">AI</span>
              </button>

              <button
                className={`nav-item ${nav.kind === 'stack' ? 'active' : ''}`}
                onClick={() => setNav({ kind: 'stack' })}
              >
                <span className="nav-item-left">
                  <span>🥞</span>
                  <span className="nav-item-label">Stack (xếp lớp)</span>
                </span>
                <span className="nav-badge">{stack.length}</span>
              </button>
            </div>

            <div className="nav-section">
              <div className="nav-header">
                <span>Thư viện</span>
                <button
                  className="nav-header-btn"
                  title="Quét lại thư viện từ ổ đĩa (cập nhật file mới thêm)"
                  disabled={isScanning}
                  onClick={async () => {
                    showToast('Đang quét lại thư viện…');
                    const scanned = await rescanAll(rootPath, personalRoots);
                    showToast(`✓ Đã cập nhật ${scanned.length.toLocaleString('vi-VN')} bộ âm thanh`);
                  }}
                >
                  {isScanning ? '⏳' : '🔄'}
                </button>
              </div>
              <button
                className={`nav-item ${nav.kind === 'all' ? 'active' : ''}`}
                onClick={() => setNav({ kind: 'all' })}
              >
                <span className="nav-item-left">
                  <span>🎵</span>
                  <span className="nav-item-label">Tất cả âm thanh</span>
                </span>
                <span className="nav-badge">{visibleTonalFiles.toLocaleString('vi-VN')}</span>
              </button>
              <button
                className={`nav-item ${nav.kind === 'vocals' ? 'active' : ''}`}
                title="Lọc riêng các SFX có giọng nói, tiếng người, cười/khóc/hét, đám đông, hợp xướng để dễ nghe thử và sàng lọc"
                onClick={() => {
                  setNav({ kind: 'vocals' });
                  setVoiceFilter('all');
                }}
              >
                <span className="nav-item-left">
                  <span>🗣️</span>
                  <span className="nav-item-label">Tiếng người / Vocal</span>
                </span>
                <span className="nav-badge voice">{voiceInfoMap.size.toLocaleString('vi-VN')}</span>
              </button>
              <button
                className={`nav-item ${nav.kind === 'favorites' ? 'active' : ''}`}
                onClick={() => setNav({ kind: 'favorites' })}
              >
                <span className="nav-item-left">
                  <span style={{ color: 'var(--gold)' }}>★</span>
                  <span className="nav-item-label">Yêu thích</span>
                </span>
                <span className="nav-badge">{favorites.length}</span>
              </button>
              <button
                className={`nav-item ${nav.kind === 'recents' ? 'active' : ''}`}
                onClick={() => setNav({ kind: 'recents' })}
              >
                <span className="nav-item-left">
                  <span>🕘</span>
                  <span className="nav-item-label">Nghe gần đây</span>
                </span>
                <span className="nav-badge">{recents.length}</span>
              </button>
            </div>

            {/* Per-Pack Categories */}
            {packGroups
              .filter((g) => !g.isPersonal)
              .map((g) => (
                <div className="nav-section" key={g.pack}>
                  <div className="nav-header">
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {packDisplayName(g.pack)}
                    </span>
                    <div className="nav-header-actions">
                      <button
                        className="nav-header-btn"
                        title="Ẩn album này khỏi danh sách"
                        onClick={() => hideSinglePack(g.pack)}
                      >
                        👁
                      </button>
                      <button
                        className="nav-header-btn danger"
                        title="Xóa album này…"
                        onClick={() => openDeletePackModal(g.pack, false)}
                      >
                        🗑
                      </button>
                    </div>
                  </div>
                  {g.categories.map((cat) => (
                    <div className="nav-cat-row" key={cat.id}>
                      <button
                        className={`nav-item ${nav.kind === 'category' && nav.categoryID === cat.id ? 'active' : ''}`}
                        onClick={() => setNav({ kind: 'category', categoryID: cat.id })}
                      >
                        <span className="nav-item-left">
                          <span className="cat-dot" style={{ background: categoryColor(cat.name) }} />
                          <span className="nav-item-label">{cat.name}</span>
                        </span>
                        <span className="nav-badge">{cat.count}</span>
                      </button>
                      <button
                        className="nav-cat-del"
                        title={`Ẩn / Xóa mục "${cat.name}"`}
                        onClick={(e) => {
                          e.stopPropagation();
                          openDeleteCategoryModal(cat.id, cat.name, g.pack);
                        }}
                      >
                        🗑
                      </button>
                    </div>
                  ))}
                </div>
              ))}

            {/* Kho của tôi (Personal Custom Folders) */}
            <div className="nav-section">
              <div className="nav-header">
                <span>Kho của tôi</span>
              </div>
              {packGroups
                .filter((g) => g.isPersonal)
                .map((g) => (
                  <div key={g.pack} style={{ marginBottom: 4 }}>
                    <div className="nav-header" style={{ paddingTop: 2, color: 'var(--gold)' }}>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        📁 {g.pack}
                      </span>
                      <div className="nav-header-actions">
                        <button
                          className="nav-header-btn"
                          title="Gỡ thư mục này khỏi Kho của tôi (giữ nguyên file gốc)"
                          onClick={() => void removePersonalRootByPack(g.pack)}
                        >
                          ✕
                        </button>
                        <button
                          className="nav-header-btn danger"
                          title="Xóa album / thư mục này…"
                          onClick={() => openDeletePackModal(g.pack, true)}
                        >
                          🗑
                        </button>
                      </div>
                    </div>
                    {g.categories.map((cat) => (
                      <div className="nav-cat-row" key={cat.id}>
                        <button
                          className={`nav-item ${nav.kind === 'category' && nav.categoryID === cat.id ? 'active' : ''}`}
                          onClick={() => setNav({ kind: 'category', categoryID: cat.id })}
                        >
                          <span className="nav-item-left">
                            <span className="cat-dot" style={{ background: categoryColor(cat.name) }} />
                            <span className="nav-item-label">{cat.name}</span>
                          </span>
                          <span className="nav-badge">{cat.count}</span>
                        </button>
                        <button
                          className="nav-cat-del"
                          title={`Ẩn / Xóa mục "${cat.name}"`}
                          onClick={(e) => {
                            e.stopPropagation();
                            openDeleteCategoryModal(cat.id, cat.name, g.pack);
                          }}
                        >
                          🗑
                        </button>
                      </div>
                    ))}
                  </div>
                ))}

              <button
                className="add-folder-btn"
                onClick={async () => {
                  const dirs = await window.fcxpAPI.choosePersonalFolders();
                  if (dirs.length > 0) {
                    const next = Array.from(new Set([...personalRoots, ...dirs]));
                    setPersonalRoots(next);
                    persist({ personalRoots: next });
                    await rescanAll(rootPath, next);
                    showToast(`Đã thêm ${dirs.length} thư mục vào Kho của tôi!`);
                  }
                }}
              >
                <span>＋</span>
                <span>Thêm kho nhạc / SFX…</span>
              </button>
            </div>

            {/* Hidden Packs, Categories & Tracks */}
            {(hiddenPacks.length > 0 || hiddenCategories.length > 0 || hiddenItems.length > 0) && (
              <div className="nav-section">
                <div className="nav-header">
                  <span>Đã ẩn ({hiddenPacks.length + hiddenCategories.length + hiddenItems.length})</span>
                  <button
                    className="nav-header-btn"
                    style={{ color: 'var(--gold)', fontSize: 10.5 }}
                    title="Hiện lại tất cả mục đã ẩn"
                    onClick={() => {
                      setHiddenPacks([]);
                      setHiddenCategories([]);
                      setHiddenItems([]);
                      persist({ hiddenPacks: [], hiddenCategories: [], hiddenItems: [] });
                      showToast('Đã hiện lại toàn bộ album và bài nhạc đã ẩn');
                    }}
                  >
                    Hiện tất
                  </button>
                </div>
                {hiddenPacks.map((hp) => (
                  <div
                    key={`hp:${hp}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '4px 8px',
                      fontSize: 11.5,
                      color: 'var(--text-muted)',
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      📦 {packDisplayName(hp)}
                    </span>
                    <button
                      className="nav-header-btn"
                      style={{ color: 'var(--gold)' }}
                      onClick={() => {
                        const next = hiddenPacks.filter((x) => x !== hp);
                        setHiddenPacks(next);
                        persist({ hiddenPacks: next });
                      }}
                    >
                      Hiện
                    </button>
                  </div>
                ))}
                {hiddenCategories.map((hc) => (
                  <div
                    key={`hc:${hc}`}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '4px 8px',
                      fontSize: 11.5,
                      color: 'var(--text-muted)',
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      📂 {hc.split('/').pop() || hc}
                    </span>
                    <button
                      className="nav-header-btn"
                      style={{ color: 'var(--gold)' }}
                      onClick={() => {
                        const next = hiddenCategories.filter((x) => x !== hc);
                        setHiddenCategories(next);
                        persist({ hiddenCategories: next });
                      }}
                    >
                      Hiện
                    </button>
                  </div>
                ))}
                {hiddenItems.slice(0, 12).map((hi) => {
                  const found = itemsById.get(hi);
                  return (
                    <div
                      key={`hi:${hi}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '4px 8px',
                        fontSize: 11.5,
                        color: 'var(--text-muted)',
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        🎵 {found?.name || hi.split('/').pop() || hi}
                      </span>
                      <button
                        className="nav-header-btn"
                        style={{ color: 'var(--gold)' }}
                        onClick={() => {
                          const next = hiddenItems.filter((x) => x !== hi);
                          setHiddenItems(next);
                          persist({ hiddenItems: next });
                        }}
                      >
                        Hiện
                      </button>
                    </div>
                  );
                })}
                {hiddenItems.length > 12 && (
                  <div style={{ padding: '2px 8px', fontSize: 11, color: 'var(--text-muted)' }}>
                    …và {hiddenItems.length - 12} bài khác
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="sidebar-footer">
            <button
              className="nav-item"
              onClick={async () => {
                const fp = await window.fcxpAPI.chooseReferenceFile();
                if (fp) {
                  showToast('Đang phân tích tông (Key) & nhịp (BPM) bài hát…');
                  const ana = await audioEngine.loadAndAnalyzeReference(fp);
                  setRefAnalysis(ana);
                  setRefName(fp.split(/[/\\]/).pop() || fp);
                  setProjectKey(ana.key);
                  if (ana.bpm) setStackBPM(ana.bpm);
                  persist({ projectKey: ana.key });
                  setNav({ kind: 'all' });
                  showToast(`Đã dò tông: ${keyName(ana.key)} (${Math.round(ana.confidence * 100)}%)`);
                }
              }}
            >
              <span className="nav-item-left">
                <span>🎯</span>
                <span>Dò tông bài hát…</span>
              </span>
            </button>

            <button className={`nav-item ${nav.kind === 'setup' ? 'active' : ''}`} onClick={() => setNav({ kind: 'setup' })}>
              <span className="nav-item-left">
                <span>📦</span>
                <span>Cài đặt & tải thư viện…</span>
              </span>
            </button>

            <button className="nav-item" onClick={() => setShowAISettings(true)}>
              <span className="nav-item-left">
                <span>🤖</span>
                <span>Cài đặt AI (API Key)…</span>
              </span>
            </button>

            <button className="nav-item" onClick={() => setShowUpdateModal(true)}>
              <span className="nav-item-left">
                <span>🔄</span>
                <span>Kiểm tra cập nhật…</span>
              </span>
              <span className="nav-badge">v{boot?.version || '1.5.0'}</span>
            </button>
            {earProgress.running && earProgress.total > 0 && (
              <div
                style={{
                  marginTop: 4,
                  padding: '5px 8px',
                  borderRadius: 7,
                  background: 'rgba(89, 209, 250, 0.08)',
                  border: '1px solid rgba(89, 209, 250, 0.25)',
                  fontSize: 10.5,
                  color: 'var(--cyan)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 6,
                }}
                title="App đang nghe & lưu chỉ mục âm thanh thật (Nhạc nền + SFX) 1 lần duy nhất vào bộ nhớ đệm"
              >
                <span>🎧 Đang nghe kho…</span>
                <span style={{ fontFamily: 'var(--font-mono)' }}>
                  {earProgress.done}/{earProgress.total}
                </span>
              </div>
            )}
          </div>
        </aside>

        {/* ================= CENTER WORKSPACE ================= */}
        <main className="center-pane">
          {remoteConfig.announcement && remoteConfig.announcement !== dismissedAnnouncement && (
            <div className="announcement-bar">
              <span>📣 {remoteConfig.announcement}</span>
              <button
                className="nav-header-btn"
                onClick={() => setDismissedAnnouncement(remoteConfig.announcement || '')}
              >
                ✕
              </button>
            </div>
          )}

          {/* 1. SETUP & LIBRARY DOWNLOAD VIEW */}
          {nav.kind === 'setup' && (
            <div className="setup-wrap">
              <div className="setup-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <h2 style={{ fontSize: 20, fontWeight: 800, color: 'var(--gold)' }}>
                      Thiết lập thư viện TNDP x FCXPVN x Multiplysound
                    </h2>
                    <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 4 }}>
                      Tải bộ thư viện 12 tông chuẩn hoặc kết nối bất kỳ thư mục nhạc nền & SFX nào trên máy tính của bạn.
                    </p>
                  </div>
                  {items.length > 0 && (
                    <button className="btn" onClick={() => setNav({ kind: 'all' })}>
                      ← Quay lại Studio
                    </button>
                  )}
                </div>

                <div className="setup-step" style={{ borderColor: 'var(--gold-border)', background: 'rgba(237,189,107,0.07)' }}>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5, color: 'var(--gold-bright)' }}>
                      1. Tải Kho hơn 4.000+ SFX đủ 12 Tone của Multiply Sound (Dropbox)
                    </div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                      Trọn bộ hơn 4.000+ file SFX & nhạc điện ảnh (Riser, Hit, Transition, Story Loop, Pad/Drone, Boom, Whoosh…) thu âm thật đủ 12 tone (C → B). Tải từ Dropbox rồi giải nén ở bước 2.
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      className="btn btn-gold"
                      onClick={() =>
                        window.fcxpAPI.openExternal(
                          boot?.dropboxLibraryUrl ||
                            'https://www.dropbox.com/scl/fo/x7ndrzqnxi4uiz7d2x65d/ANbvfmSrHQKRP1kUSYkmgvk?rlkey=xsv5a65b0ffw4zum3pgpl8to2&st=tgqk1ucd&dl=0'
                        )
                      }
                    >
                      ⬇️ Tải thư viện (Dropbox)
                    </button>
                    <button
                      className="btn"
                      onClick={() => {
                        window.fcxpAPI.writeClipboard(
                          boot?.dropboxLibraryUrl ||
                            'https://www.dropbox.com/scl/fo/x7ndrzqnxi4uiz7d2x65d/ANbvfmSrHQKRP1kUSYkmgvk?rlkey=xsv5a65b0ffw4zum3pgpl8to2&st=tgqk1ucd&dl=0'
                        );
                        showToast('Đã copy link tải thư viện Dropbox!');
                      }}
                    >
                      Copy link
                    </button>
                  </div>
                </div>

                <div className="setup-step">
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>2. Giải nén tự động các gói âm thanh (.zip)</div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                      Chọn một hoặc nhiều file .zip vừa tải về, ứng dụng sẽ tự giải nén và quét toàn bộ 12 tông nhạc.
                    </div>
                  </div>
                  <button
                    className="btn"
                    onClick={async () => {
                      const res = await window.fcxpAPI.chooseArchivesAndExtract();
                      if (res) {
                        setExtractLogs(res.logs);
                        setRootPath(res.dest);
                        persist({ rootPath: res.dest });
                        const scanned = await rescanAll(res.dest, personalRoots);
                        showToast(`Đã giải nén ${res.ok}/${res.total} gói (${scanned.length} âm thanh)!`);
                        if (scanned.length > 0) setNav({ kind: 'all' });
                      }
                    }}
                  >
                    📦 Chọn file .zip & Giải nén…
                  </button>
                </div>

                <div className="setup-step">
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>3. Chọn thư mục Thư viện gốc đã giải nén</div>
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2, fontFamily: 'var(--font-mono)' }}>
                      Hiện tại: {rootPath || '(Chưa chọn)'} {mainExists ? '✓ Đã kết nối' : ''}
                    </div>
                  </div>
                  <button
                    className="btn"
                    onClick={async () => {
                      const dir = await window.fcxpAPI.chooseLibraryFolder();
                      if (dir) {
                        setRootPath(dir);
                        persist({ rootPath: dir });
                        const scanned = await rescanAll(dir, personalRoots);
                        showToast(`Đã nạp ${scanned.length} âm thanh!`);
                        if (scanned.length > 0) setNav({ kind: 'all' });
                      }
                    }}
                  >
                    📂 Chọn thư mục…
                  </button>
                </div>

                <div className="setup-step">
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 13.5 }}>4. Thêm Kho nhạc / SFX cá nhân bất kỳ</div>
                    <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>
                      App tự động phân loại 11 nhóm (Whoosh, Boom, Hit, Riser, Ambience, Foley…) và phối chung với AI!
                    </div>
                  </div>
                  <button
                    className="btn"
                    onClick={async () => {
                      const dirs = await window.fcxpAPI.choosePersonalFolders();
                      if (dirs.length > 0) {
                        const next = Array.from(new Set([...personalRoots, ...dirs]));
                        setPersonalRoots(next);
                        persist({ personalRoots: next });
                        const scanned = await rescanAll(rootPath, next);
                        if (scanned.length > 0) setNav({ kind: 'all' });
                      }
                    }}
                  >
                    ＋ Thêm kho riêng…
                  </button>
                </div>

                {extractLogs.length > 0 && (
                  <div style={{ background: 'var(--bg-input)', padding: 10, borderRadius: 8, fontSize: 11.5, fontFamily: 'var(--font-mono)' }}>
                    {extractLogs.map((l, idx) => (
                      <div key={idx}>{l}</div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 2. VIDEO AI SFX STUDIO (WITH STACK DIRECTLY BELOW VIDEO!) */}
          {nav.kind === 'video' && (
            <div className="video-studio">
              <div className="video-top-split">
                {/* Top-Left: Video Monitor */}
                <div
                  className="video-monitor-card"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    const f = e.dataTransfer.files?.[0] as (File & { path?: string }) | undefined;
                    if (f?.path) handleLoadVideoPath(f.path);
                  }}
                >
                  <div className="video-stage">
                    {videoAnalysis ? (
                      <>
                        <div className="video-hud-top">
                          <span className="video-hud-pill">
                            <b>{videoAnalysis.fileName}</b>
                            {videoAnalysis.dominantViTags.length > 0 && (
                              <span style={{ color: 'var(--text-secondary)', marginLeft: 6 }}>
                                · {videoAnalysis.dominantViTags.join(', ')}
                              </span>
                            )}
                          </span>
                          <span className="video-hud-pill" style={{ fontFamily: 'var(--font-mono)' }}>
                            {videoAnalysis.width}×{videoAnalysis.height} · {Math.round(videoAnalysis.fps)}fps
                          </span>
                        </div>

                        {demoHeroFrame ? (
                          <img
                            src={demoHeroFrame}
                            alt="Video Preview"
                            style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                          />
                        ) : (
                          <video
                            ref={videoElRef}
                            src={filePathToMediaUrl(videoAnalysis.filePath)}
                            playsInline
                            loop={videoLoop}
                            onEnded={() => {
                              if (!videoLoop) {
                                setIsVideoPlaying(false);
                                audioEngine.stopStack();
                              }
                            }}
                          />
                        )}

                        <div className="video-hud-time">
                          {formatTimePrecise(playhead)} / {formatTimePrecise(videoAnalysis.duration)}
                        </div>
                      </>
                    ) : (
                      <div
                        className="video-dropzone"
                        onClick={async () => {
                          const fp = await window.fcxpAPI.chooseVideoFile();
                          if (fp) handleLoadVideoPath(fp);
                        }}
                      >
                        <div style={{ fontSize: 34 }}>🎬</div>
                        <div style={{ fontSize: 14.5, fontWeight: 700, color: 'var(--cyan)' }}>
                          Thả Video vào đây hoặc bấm để chọn Video (MP4 / MOV / MKV)
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', maxWidth: 380 }}>
                          App tự động quét khung hình, bắt điểm chuyển cảnh (Hard Cut), chuyển động nhanh, tiêu đề/logo và dùng AI đặt các lớp SFX trực quan ngay ở Stack bên dưới.
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="video-transport-bar">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <button className="icon-btn" title="Về đầu video" onClick={() => seekVideoAndPlayhead(0)}>
                        ⏮
                      </button>
                      <button
                        className="icon-btn"
                        title="Lùi 1 khung hình"
                        onClick={() => seekVideoAndPlayhead(playhead - 1 / (videoAnalysis?.fps || 30))}
                      >
                        ◀
                      </button>
                      <button
                        className="btn btn-gold"
                        style={{ padding: '5px 14px' }}
                        disabled={!videoAnalysis}
                        onClick={toggleVideoAndStackPlayback}
                      >
                        {isVideoPlaying ? '⏸ Tạm dừng' : '▶ Phát'}
                      </button>
                      <button
                        className="icon-btn"
                        title="Tiến 1 khung hình"
                        onClick={() => seekVideoAndPlayhead(playhead + 1 / (videoAnalysis?.fps || 30))}
                      >
                        ▶
                      </button>
                      <button
                        className={`icon-btn ${videoLoop ? 'active' : ''}`}
                        title="Lặp lại Video + Stack"
                        onClick={() => {
                          const lv = !videoLoop;
                          setVideoLoop(lv);
                          audioEngine.loopStack = lv;
                        }}
                      >
                        🔁
                      </button>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{videoMuted ? '🔇' : '🔊'}</span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={videoMuted ? 0 : videoVolume}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          setVideoVolume(v);
                          setVideoMuted(v === 0);
                          if (videoElRef.current) {
                            videoElRef.current.volume = v;
                            videoElRef.current.muted = v === 0;
                          }
                        }}
                        style={{ width: 72 }}
                      />
                      <button
                        className="btn"
                        style={{ padding: '4px 9px', fontSize: 11.5 }}
                        onClick={async () => {
                          const fp = await window.fcxpAPI.chooseVideoFile();
                          if (fp) handleLoadVideoPath(fp);
                        }}
                      >
                        Đổi…
                      </button>
                      {videoAnalysis && (
                        <button
                          className="icon-btn"
                          style={{ width: 24, height: 24 }}
                          onClick={() => {
                            audioEngine.stopStack();
                            setIsVideoPlaying(false);
                            setVideoAnalysis(null);
                            setDemoHeroFrame(null);
                          }}
                        >
                          ✕
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Top-Right: AI Video Recognition & SFX Placement Controls */}
                <div className="video-ai-card">
                  <div className="ai-card-top">
                    <div style={{ fontWeight: 700, fontSize: 13.5, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span>✨</span>
                      <span>{videoAnalysis ? videoAnalysis.fileName : 'AI Nhận dạng Video & Phối SFX'}</span>
                    </div>
                    <button
                      className="tag-pill gold"
                      style={{ cursor: 'pointer' }}
                      onClick={() => setShowAISettings(true)}
                      title="Bấm để cấu hình API Key ChatGPT / DeepSeek / Gemini"
                    >
                      ● {activeEngineStatus.label} ⚙️
                    </button>
                  </div>

                  {/* Recognition Status & Jump Chips */}
                  <div className="progress-wrap">
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5 }}>
                      <span style={{ color: 'var(--cyan)', fontWeight: 600 }}>
                        {videoAnalyzeProgress
                          ? videoAnalyzeProgress.msg
                          : videoAnalysis
                          ? `✓ Hoàn tất nhận dạng: ${videoAnalysis.overviewSummary}`
                          : 'Chờ nạp video để nhận dạng cảnh quay & điểm cắt…'}
                      </span>
                      <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}>
                        {videoAnalyzeProgress ? `${Math.round(videoAnalyzeProgress.prog * 100)}%` : videoAnalysis ? '100%' : '0%'}
                      </span>
                    </div>
                    <div className="progress-track">
                      <div
                        className="progress-fill"
                        style={{
                          width: `${videoAnalyzeProgress ? Math.round(videoAnalyzeProgress.prog * 100) : videoAnalysis ? 100 : 0}%`,
                        }}
                      />
                    </div>
                    {videoAnalysis && videoAnalysis.events.length > 0 && (
                      <div className="jump-strip">
                        <span style={{ fontSize: 10.5, color: 'var(--text-muted)', flexShrink: 0 }}>Nhảy tới:</span>
                        {videoAnalysis.events.slice(0, 8).map((ev: VideoEvent) => (
                          <button
                            key={ev.id}
                            className="jump-chip"
                            onClick={() => seekVideoAndPlayhead(ev.time)}
                            title={ev.detail}
                          >
                            {ev.kind === 'titleCard' ? 'Aa' : ev.kind === 'flash' ? '⚡' : ev.kind === 'motionPeak' ? '💨' : '✂'}{' '}
                            {formatTimePrecise(ev.time)}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Mode & Density */}
                  <div className="ai-controls-row" style={{ justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 3 }}>Kiểu ghép âm thanh</div>
                      <div className="seg-group">
                        {(
                          [
                            ['sfxOnly', 'Chỉ thêm SFX'],
                            ['sfxAndAmbience', 'SFX + Không gian'],
                            ['fullScoreAndSFX', 'SFX + Nhạc nền'],
                          ] as Array<[VideoSFXMode, string]>
                        ).map(([m, lbl]) => (
                          <button
                            key={m}
                            className={`seg-btn ${videoSFXMode === m ? 'active' : ''}`}
                            onClick={() => {
                              setVideoSFXMode(m);
                              persist({ videoSFXMode: m });
                            }}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div>
                      <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 3 }}>Mật độ SFX</div>
                      <div className="seg-group">
                        {(
                          [
                            ['subtle', 'Tinh tế'],
                            ['balanced', 'Vừa phải'],
                            ['cinematic', 'Dày / Điện ảnh'],
                          ] as Array<[VideoSFXDensity, string]>
                        ).map(([d, lbl]) => (
                          <button
                            key={d}
                            className={`seg-btn ${videoSFXDensity === d ? 'active' : ''}`}
                            onClick={() => {
                              setVideoSFXDensity(d);
                              persist({ videoSFXDensity: d });
                            }}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Source Pool & Engine Selector */}
                  <div className="ai-controls-row">
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>Kho SFX/Nhạc:</span>
                    <select
                      className="select-pill"
                      value={composeSourceMode}
                      onChange={(e) => {
                        const m = e.target.value as ComposeSourceMode;
                        setComposeSourceMode(m);
                        persist({ composeSourceMode: m });
                      }}
                    >
                      <option value="allBlend">
                        Kết hợp tất cả kho ({totalTonalFiles.toLocaleString('vi-VN')} SFX · 12 tone)
                      </option>
                      <option value="addedOnly">Chỉ kho thêm vào</option>
                      <option value="customPacks">Chọn từng kho…</option>
                    </select>

                    <select
                      className="select-pill"
                      value={aiEngine}
                      onChange={(e) => {
                        const eng = e.target.value as AIEngine;
                        setAiEngine(eng);
                        persist({ aiEngine: eng });
                      }}
                    >
                      <option value="auto">AI: Tự động</option>
                      <option value="chatgpt">ChatGPT (Vision)</option>
                      <option value="deepseek">DeepSeek 4.1 Flash</option>
                      <option value="gemini">Google Gemini (Vision)</option>
                      <option value="offline">Offline Video AI</option>
                    </select>
                  </div>

                  <input
                    className="hint-input"
                    type="text"
                    placeholder="Ghi chú thêm cho AI (tuỳ chọn: vd nhấn mạnh whoosh chuyển cảnh, thêm boom ở logo cuối…)"
                    value={videoHint}
                    onChange={(e) => setVideoHint(e.target.value)}
                  />

                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={keepExistingLanes}
                        onChange={(e) => setKeepExistingLanes(e.target.checked)}
                      />
                      Giữ lớp cũ (chồng thêm)
                    </label>

                    <div style={{ display: 'flex', gap: 6 }}>
                      {prevStackBackup && (
                        <button
                          className="btn"
                          onClick={() => {
                            setStack(prevStackBackup);
                            persist({ stack: prevStackBackup });
                            setPrevStackBackup(null);
                          }}
                        >
                          ↩ Hoàn tác
                        </button>
                      )}
                      <button className="btn btn-gold" disabled={isComposing} onClick={handleRunVideoAISFX}>
                        {isComposing ? '⏳ AI đang phân tích & đặt SFX…' : '✨ AI Phân tích & Thêm SFX'}
                      </button>
                    </div>
                  </div>

                  {videoResult && (
                    <div className="ai-summary-mini">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                        <b style={{ color: 'var(--gold)' }}>{videoResult.title}</b>
                        <span className="tag-pill cyan">{videoResult.engine}</span>
                        <span className="tag-pill">
                          {keyShortName(videoResult.key)} · {videoResult.bpm} BPM
                        </span>
                      </div>
                      <div>{videoResult.summary}</div>
                    </div>
                  )}
                </div>
              </div>

              {/* Bottom Half: Synchronized Multi-Track Stack Directly Below Video */}
              {renderTimelineDock(true)}
            </div>
          )}

          {/* 3. AI MUSIC COMPOSER VIEW */}
          {nav.kind === 'composer' && (
            <div className="composer-scroll">
              <div className="panel-card">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <h2 style={{ fontSize: 17, fontWeight: 800, color: 'var(--gold)' }}>
                      ✨ AI Soạn nhạc đa thư viện (Multi-Library Film Score Composer)
                    </h2>
                    <p style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                      Mô tả cảnh phim bằng tiếng Việt — AI tự chọn tông, căn đỉnh Riser khớp điểm nổ Hit và phối nhiều lớp từ cả thư viện chính lẫn Kho của tôi.
                    </p>
                  </div>
                  <button className="btn" onClick={() => setShowAISettings(true)}>
                    ⚙️ Cài đặt AI
                  </button>
                </div>

                <textarea
                  className="prompt-textarea"
                  value={prompt}
                  onChange={(e) => {
                    const val = e.target.value;
                    setPrompt(val);
                    const parsed = parsePromptIntent(val);
                    if (parsed.durationExplicit) {
                      setComposeDuration(Math.max(10, Math.min(120, parsed.duration)));
                    }
                  }}
                  placeholder="Mô tả cảm xúc, nhạc cụ, diễn biến, thời lượng… (vd: Nhạc nền 45 giây piano buồn có tiếng mưa rơi, không trống, dịu dần về cuối)"
                />

                <div className="preset-chips">
                  {allPresets.map((p, idx) => (
                    <button
                      key={idx}
                      className="preset-chip"
                      onClick={() => {
                        setPrompt(p.prompt);
                        setRecentUsedItemIds([]);
                        setRecentFullTrackIds([]);
                        setRecentStemKitIds([]);
                        const parsed = parsePromptIntent(p.prompt);
                        setComposeDuration(Math.max(10, Math.min(120, parsed.duration)));
                      }}
                    >
                      {p.icon} {p.title}
                    </button>
                  ))}
                </div>

                {(intentPreview.matched.length > 0 ||
                  intentPreview.requestedLabels.length > 0 ||
                  intentPreview.avoidedLabels.length > 0 ||
                  intentPreview.explicitKey ||
                  intentPreview.arcType !== 'auto') && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11.5 }}>
                    <span style={{ color: 'var(--text-muted)' }}>AI hiểu yêu cầu:</span>
                    {intentPreview.matched.map((t) => (
                      <span key={`m:${t}`} className="tag-pill gold">
                        {t}
                      </span>
                    ))}
                    {intentPreview.requestedLabels.map((lbl) => (
                      <span key={`r:${lbl}`} className="tag-pill cyan">
                        🎵 {lbl}
                      </span>
                    ))}
                    {intentPreview.avoidedLabels.map((lbl) => (
                      <span
                        key={`a:${lbl}`}
                        className="tag-pill"
                        style={{ borderColor: 'rgba(255,107,107,0.45)', color: '#ff9b9b', background: 'rgba(255,107,107,0.1)' }}
                      >
                        🚫 {lbl}
                      </span>
                    ))}
                    {intentPreview.explicitKey && (
                      <span className="tag-pill gold">🔑 Tông {keyShortName(intentPreview.explicitKey)}</span>
                    )}
                    {intentPreview.bpm && (
                      <span className="tag-pill">⏱ {intentPreview.bpm} BPM</span>
                    )}
                    {intentPreview.arcType !== 'auto' && (
                      <span className="tag-pill">📐 {intentPreview.arcLabel}</span>
                    )}
                    {!intentPreview.explicitKey && (
                      <span className="tag-pill">
                        Gợi ý: {intentPreview.mode === 'minor' ? 'Thứ (Minor)' : 'Trưởng (Major)'}
                      </span>
                    )}
                  </div>
                )}

                {/* Composer Architecture Mode Switch: Full Background Track Smart Cut vs Synchronized Stems vs Free SFX */}
                <div className="composer-control-row">
                  <div className="composer-control-group">
                    <span className="composer-control-label">Chế độ dựng:</span>
                    <div className="seg-group">
                      <button
                        className={`seg-btn ${composerMode === 'smartTrack' ? 'active' : ''}`}
                        onClick={() => setComposerMode('smartTrack')}
                        title="Cắt dựng thông minh từ bài nhạc nền hoàn chỉnh thật (100% đúng nhịp, giai điệu rõ ràng) + tự chèn SFX đồng tông"
                      >
                        🎧 Nhạc nền hoàn chỉnh ({fullMusicTracks.length})
                      </button>
                      <button
                        className={`seg-btn ${composerMode === 'stems' ? 'active-emerald' : ''}`}
                        onClick={() => setComposerMode('stems')}
                        title="Dựng nhạc từ các bộ Stems / Construction Kits cùng 1 bài (UVR5, Epidemic Sound...)"
                      >
                        🎼 Bộ Stems / Kit ({stemKits.length})
                      </button>
                      <button
                        className={`seg-btn ${composerMode === 'sfx' ? 'active' : ''}`}
                        onClick={() => setComposerMode('sfx')}
                        title="Phối tự do từ các vòng lặp & SFX rời trong thư viện"
                      >
                        🧩 Phối tự do kho SFX
                      </button>
                    </div>
                  </div>
                </div>

                {/* Full Background Music Smart Cut Panel */}
                {composerMode === 'smartTrack' && (
                  <div className="stem-kit-panel" style={{ background: 'linear-gradient(135deg, rgba(237, 189, 107, 0.1), rgba(89, 209, 250, 0.06))', borderColor: 'var(--gold-border)' }}>
                    {fullMusicTracks.length > 0 ? (
                      <>
                        <div className="stem-kit-row">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: '1 1 280px' }}>
                            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--gold-bright)' }}>🎧 Nhạc nền gốc:</span>
                            <select
                              className="select-pill"
                              style={{ maxWidth: 360 }}
                              value={selectedFullTrackId}
                              onChange={(e) => setSelectedFullTrackId(e.target.value)}
                            >
                              <option value="auto">🎲 Tự động chọn bài hợp mô tả ({fullMusicTracks.length} bài không lời sẵn sàng)</option>
                              {fullMusicTracks.slice(0, 250).map((t) => (
                                <option key={t.id} value={t.id}>
                                  {t.name} ({formatTime(t.duration)}) · {t.pack}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={smartIncludeSfx}
                                onChange={(e) => setSmartIncludeSfx(e.target.checked)}
                              />
                              Chèn SFX nối đoạn / chốt Logo
                            </label>
                            <button
                              className="btn"
                              style={{ padding: '4px 10px', fontSize: 11.5 }}
                              onClick={async () => {
                                const dirs = await window.fcxpAPI.choosePersonalFolders();
                                if (dirs.length > 0) {
                                  const next = Array.from(new Set([...personalRoots, ...dirs]));
                                  setPersonalRoots(next);
                                  persist({ personalRoots: next });
                                  await rescanAll(rootPath, next);
                                  showToast(`Đã nạp ${dirs.length} thư mục nhạc nền vào kho!`);
                                }
                              }}
                            >
                              📁 Thêm kho nhạc nền…
                            </button>
                          </div>
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                          <span>
                            💡 <b>Smart Mix v3</b> khớp đúng lưới <b>phách nhịp BPM</b>, lọc hệ màu SFX hợp bối cảnh và tận dụng nhiều lượt (<b>Cầu vang Ghost Swell đồng bài · Gương SFX Đảo ngược→Xuôi · Vọng nhịp BPM · Hồi kết A→B→A&apos;</b>).
                          </span>
                          {earProgress.total > 0 && (
                            <span className="tag-pill" style={{ color: earProgress.running ? 'var(--cyan)' : 'var(--emerald)', flexShrink: 0 }}>
                              {earProgress.running
                                ? `🎧 Đang học kho âm thanh: ${earProgress.done}/${earProgress.total}…`
                                : `✓ Đã học ${earProgress.done} âm thanh (Nhạc + SFX)`}
                            </span>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="stem-kit-row">
                        <div style={{ flex: '1 1 320px', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                          <b style={{ color: 'var(--gold-bright)' }}>🎧 Dựng thông minh từ Nhạc nền hoàn chỉnh (Smart Cut + Auto SFX):</b>{' '}
                          Chọn thư mục chứa các bài nhạc nền không lời (dài từ 40 giây trở lên — tải miễn phí từ Pixabay Music, Mixkit, YouTube Audio Library hoặc thư mục nhạc sẵn có của bạn). App tự cắt nối đoạn mở + cao trào hay nhất đúng thời lượng video và chèn SFX đồng tông!
                        </div>
                        <button
                          className="btn btn-gold"
                          style={{ padding: '6px 12px', fontSize: 12 }}
                          onClick={async () => {
                            const dirs = await window.fcxpAPI.choosePersonalFolders();
                            if (dirs.length > 0) {
                              const next = Array.from(new Set([...personalRoots, ...dirs]));
                              setPersonalRoots(next);
                              persist({ personalRoots: next });
                              await rescanAll(rootPath, next);
                              showToast(`Đã nạp ${dirs.length} thư mục nhạc nền!`);
                            }
                          }}
                        >
                          📁 Chọn thư mục nhạc nền…
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Stem / Construction Kit Picker & 1-Click Folder Loader */}
                {composerMode === 'stems' && (
                  <div className="stem-kit-panel">
                    {stemKits.length > 0 ? (
                      <>
                        <div className="stem-kit-row">
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: '1 1 280px' }}>
                            <span style={{ fontSize: 12, fontWeight: 700, color: '#8bf0cc' }}>🎼 Bộ Stems đồng bộ:</span>
                            <select
                              className="select-pill"
                              style={{ maxWidth: 340 }}
                              value={selectedStemKitId}
                              onChange={(e) => setSelectedStemKitId(e.target.value)}
                            >
                              <option value="auto">🎲 Tự động chọn bộ Stems hợp mô tả ({stemKits.length} bộ sẵn sàng)</option>
                              {stemKits.map((k) => (
                                <option key={k.id} value={k.id}>
                                  {k.name} · {keyShortName(k.key)} · {k.bpm} BPM · {k.stems.length} lớp ({Math.round(k.duration)}s)
                                </option>
                              ))}
                            </select>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                              <input
                                type="checkbox"
                                checked={stemIncludeSfx}
                                onChange={(e) => setStemIncludeSfx(e.target.checked)}
                              />
                              Chèn SFX 12 tông (Riser / Hit)
                            </label>
                            <button
                              className="btn"
                              style={{ padding: '4px 10px', fontSize: 11.5 }}
                              onClick={async () => {
                                const dirs = await window.fcxpAPI.choosePersonalFolders();
                                if (dirs.length > 0) {
                                  const next = Array.from(new Set([...personalRoots, ...dirs]));
                                  setPersonalRoots(next);
                                  persist({ personalRoots: next });
                                  await rescanAll(rootPath, next);
                                  showToast(`Đã nạp ${dirs.length} thư mục Stems / Kit vào kho!`);
                                }
                              }}
                            >
                              📁 Thêm thư mục Stems…
                            </button>
                          </div>
                        </div>
                        {(() => {
                          const previewKit =
                            (selectedStemKitId !== 'auto' ? stemKits.find((k) => k.id === selectedStemKitId) : stemKits[0]) || null;
                          if (!previewKit) return null;
                          return (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', fontSize: 11 }}>
                              <span style={{ color: 'var(--text-muted)' }}>
                                {selectedStemKitId === 'auto' ? 'Ví dụ bộ sẵn có:' : 'Lớp nhạc đồng pha trong bộ:'}
                              </span>
                              {previewKit.hasDrums && <span className="stem-role-chip">🥁 Trống</span>}
                              {previewKit.hasBass && <span className="stem-role-chip">🎸 Bass</span>}
                              {previewKit.hasMelody && <span className="stem-role-chip">🎹 Giai điệu / Other</span>}
                              {previewKit.hasPad && <span className="stem-role-chip">🌊 Pad / Dàn dây</span>}
                              {previewKit.hasVocals && <span className="stem-role-chip">🎤 Vocal (tự tắt khi không gọi)</span>}
                              <span style={{ color: 'var(--text-muted)' }}>
                                · Giữ nguyên 100% nhịp gốc ({previewKit.bpm} BPM · {keyShortName(previewKit.key)})
                              </span>
                            </div>
                          );
                        })()}
                      </>
                    ) : (
                      <div className="stem-kit-row">
                        <div style={{ flex: '1 1 320px', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.45 }}>
                          <b style={{ color: '#8bf0cc' }}>🎼 Dựng nhạc bằng Bộ Stems / Construction Kits (Khớp nhịp 100%):</b>{' '}
                          Chọn thư mục chứa các file tách lớp cùng 1 bài (<i>Drums, Bass, Piano/Other, Strings…</i> từ Ghosthack, Cymatics, Epidemic Sound hoặc tách bằng UVR5). App tự động bật/tắt từng nhạc cụ theo hồi <b>Mở → Trầm giữa → Cao trào</b> + chèn SFX 12 tông đúng tông bài!
                        </div>
                        <button
                          className="btn btn-gold"
                          style={{ padding: '6px 12px', fontSize: 12 }}
                          onClick={async () => {
                            const dirs = await window.fcxpAPI.choosePersonalFolders();
                            if (dirs.length > 0) {
                              const next = Array.from(new Set([...personalRoots, ...dirs]));
                              setPersonalRoots(next);
                              persist({ personalRoots: next });
                              await rescanAll(rootPath, next);
                              showToast(`Đã nạp ${dirs.length} thư mục — app đang tự nhận diện các Bộ Stems!`);
                            }
                          }}
                        >
                          📁 Chọn thư mục Stems / Kit…
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Row 1: Style & Duration / Key Lock (Primary Creative Controls) */}
                <div className="composer-control-row">
                  <div className="composer-control-group">
                    <span className="composer-control-label">Phong cách:</span>
                    <div className="seg-group">
                      {(
                        [
                          ['auto', 'Tự động'],
                          ['cinematic', 'Điện ảnh'],
                          ['modern', 'Hiện đại'],
                          ['emotional', 'Cảm xúc'],
                          ['tension', 'Căng thẳng'],
                          ['minimal', 'Tối giản'],
                        ] as Array<[ComposeStyle, string]>
                      ).map(([st, lbl]) => (
                        <button
                          key={st}
                          className={`seg-btn ${composeStyle === st ? 'active' : ''}`}
                          onClick={() => {
                            setComposeStyle(st);
                            setRecentUsedItemIds([]);
                            setRecentFullTrackIds([]);
                            setRecentStemKitIds([]);
                          }}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="composer-control-group">
                    <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 6 }}>
                      Thời lượng: <b style={{ color: 'var(--gold)' }}>{composeDuration}s</b>
                      <input
                        type="range"
                        min={10}
                        max={120}
                        step={5}
                        value={composeDuration}
                        onChange={(e) => setComposeDuration(Number(e.target.value))}
                        style={{ width: 92 }}
                      />
                    </label>

                    {composerMode === 'sfx' && (
                      <label style={{ fontSize: 12, color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                        <input type="checkbox" checked={lockProjectKey} onChange={(e) => setLockProjectKey(e.target.checked)} />
                        Khoá tông {keyShortName(projectKey)}
                      </label>
                    )}
                  </div>
                </div>

                {/* Row 2: Sound Library Source & AI Engine */}
                <div className="composer-control-row">
                  <div className="composer-control-group">
                    <span className="composer-control-label">Kho nhạc:</span>
                    <div className="seg-group">
                      <button
                        className={`seg-btn ${composeSourceMode === 'allBlend' ? 'active' : ''}`}
                        onClick={() => {
                          setComposeSourceMode('allBlend');
                          setRecentFullTrackIds([]);
                          setRecentStemKitIds([]);
                          persist({ composeSourceMode: 'allBlend' });
                        }}
                      >
                        Tất cả kho
                      </button>
                      <button
                        className={`seg-btn ${composeSourceMode === 'addedOnly' ? 'active' : ''}`}
                        onClick={() => {
                          setComposeSourceMode('addedOnly');
                          setRecentFullTrackIds([]);
                          setRecentStemKitIds([]);
                          persist({ composeSourceMode: 'addedOnly' });
                        }}
                      >
                        Kho thêm vào
                      </button>
                      <button
                        className={`seg-btn ${composeSourceMode === 'customPacks' ? 'active' : ''}`}
                        onClick={() => {
                          setComposeSourceMode('customPacks');
                          setRecentFullTrackIds([]);
                          setRecentStemKitIds([]);
                          persist({ composeSourceMode: 'customPacks' });
                        }}
                      >
                        Chọn từng kho…
                      </button>
                    </div>
                    <span className="tag-pill">
                      {composerMode === 'smartTrack'
                        ? `${fullMusicTracks.length} bài nền · ${composePool.reduce((a, i) => a + Math.max(1, Object.keys(i.variants).length), 0).toLocaleString('vi-VN')} âm thanh`
                        : composerMode === 'stems'
                        ? `${stemKits.length} bộ Stems · ${composePool.reduce((a, i) => a + Math.max(1, Object.keys(i.variants).length), 0).toLocaleString('vi-VN')} âm thanh`
                        : `${composePool.reduce((a, i) => a + Math.max(1, Object.keys(i.variants).length), 0).toLocaleString('vi-VN')} âm thanh`}
                    </span>
                  </div>

                  {composerMode === 'sfx' && (
                    <div className="composer-control-group">
                      <span className="composer-control-label">Bộ não AI:</span>
                      <div className="seg-group">
                        <button className={`seg-btn ${aiEngine === 'auto' ? 'active' : ''}`} onClick={() => { setAiEngine('auto'); persist({ aiEngine: 'auto' }); }}>
                          Tự động
                        </button>
                        <button className={`seg-btn ${aiEngine === 'chatgpt' ? 'active-emerald' : ''}`} onClick={() => { setAiEngine('chatgpt'); persist({ aiEngine: 'chatgpt' }); }}>
                          ChatGPT {keyState.hasOpenAI ? '✓' : ''}
                        </button>
                        <button className={`seg-btn ${aiEngine === 'deepseek' ? 'active-cyan' : ''}`} onClick={() => { setAiEngine('deepseek'); persist({ aiEngine: 'deepseek' }); }}>
                          DeepSeek {keyState.hasDeepSeek ? '✓' : ''}
                        </button>
                        <button className={`seg-btn ${aiEngine === 'gemini' ? 'active' : ''}`} onClick={() => { setAiEngine('gemini'); persist({ aiEngine: 'gemini' }); }}>
                          Gemini {keyState.hasGemini ? '✓' : ''}
                        </button>
                        <button className={`seg-btn ${aiEngine === 'offline' ? 'active' : ''}`} onClick={() => { setAiEngine('offline'); persist({ aiEngine: 'offline' }); }}>
                          Offline
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Inline 1-Click API Key Paste when selected Cloud Engine has no saved key (SFX mode only) */}
                {composerMode === 'sfx' && activeEngineStatus.needsKey && (
                  <div className="provider-box" style={{ borderColor: 'var(--gold-border)' }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--gold-bright)' }}>
                      🔑 Nhập hoặc dán nhanh API Key cho {activeEngineStatus.needsKey === 'openai' ? 'ChatGPT (OpenAI)' : activeEngineStatus.needsKey === 'deepseek' ? 'DeepSeek 4.1 Flash' : 'Google Gemini'}:
                    </div>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="hint-input"
                        type="password"
                        placeholder="sk-..."
                        value={inlineKeyInput}
                        onChange={(e) => setInlineKeyInput(e.target.value)}
                      />
                      <button
                        className="btn btn-gold"
                        onClick={async () => {
                          const txt = inlineKeyInput.trim() || (await window.fcxpAPI.readClipboard());
                          if (txt && activeEngineStatus.needsKey) {
                            await saveApiKeyQuick(activeEngineStatus.needsKey, txt);
                          }
                        }}
                      >
                        📋 Dán & Lưu
                      </button>
                    </div>
                  </div>
                )}

                {composeSourceMode === 'customPacks' && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 2 }}>
                    {allPackNames.map((pk) => {
                      const enabled = !composeDisabledPacks.includes(pk);
                      return (
                        <label key={pk} className="rel-chip" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <input
                            type="checkbox"
                            checked={enabled}
                            onChange={() => {
                              const next = enabled
                                ? [...composeDisabledPacks, pk]
                                : composeDisabledPacks.filter((x) => x !== pk);
                              setComposeDisabledPacks(next);
                              setRecentFullTrackIds([]);
                              setRecentStemKitIds([]);
                              persist({ composeDisabledPacks: next });
                            }}
                          />
                          {packDisplayName(pk)}
                        </label>
                      );
                    })}
                  </div>
                )}

                {/* Reference-Guided Musical Structure Toggle (when a Reference Track is loaded) */}
                {refAnalysis && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '8px 11px',
                      borderRadius: 9,
                      background: useReferenceGuide ? 'rgba(237, 189, 107, 0.1)' : 'var(--bg-card)',
                      border: useReferenceGuide ? '1px solid rgba(237, 189, 107, 0.35)' : '1px solid var(--border-subtle)',
                    }}
                  >
                    <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 12, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={useReferenceGuide}
                        onChange={(e) => setUseReferenceGuide(e.target.checked)}
                      />
                      <span>
                        🎵 <b>Bám cấu trúc &amp; đường năng lượng bài mẫu:</b> {refName || 'Bài tham chiếu'} (
                        <span style={{ color: 'var(--gold)' }}>
                          {keyShortName(refAnalysis.key)}
                          {refAnalysis.bpm ? ` · ${refAnalysis.bpm} BPM` : ''}
                        </span>
                        {refAnalysis.sections ? ` · ${refAnalysis.sections.length} đoạn cảm xúc` : ''})
                      </span>
                    </label>
                    {refAnalysis.energyCurve && refAnalysis.energyCurve.length > 0 && (
                      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 1.5, height: 18 }}>
                        {refAnalysis.energyCurve.slice(0, 24).map((e, i) => (
                          <div
                            key={i}
                            style={{
                              width: 3,
                              height: `${Math.max(18, Math.round(e * 100))}%`,
                              borderRadius: 1,
                              background: e >= 0.72 ? 'var(--gold)' : 'rgba(255,255,255,0.28)',
                            }}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Collapsible Advanced Harmony / Mix / Reverb Drawer */}
                {showAdvancedMix && (
                  <div className="composer-advanced-drawer">
                    {composerMode === 'sfx' && (
                      <label className="composer-advanced-field">
                        <span>🎹 Vòng hợp âm (12 tông)</span>
                        <select
                          className="select-pill"
                          value={chordProgressionId}
                          onChange={(e) => setChordProgressionId(e.target.value)}
                        >
                          <option value="auto">Tự động theo phong cách</option>
                          {CHORD_PROGRESSIONS.map((cp) => (
                            <option key={cp.id} value={cp.id}>
                              {cp.viName}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <label className="composer-advanced-field">
                      <span>🎚 Chế độ âm thanh (Mix)</span>
                      <select
                        className="select-pill"
                        value={mixPreset}
                        onChange={(e) => {
                          const mp = e.target.value as MixPreset;
                          setMixPreset(mp);
                          audioEngine.mixPreset = mp;
                        }}
                      >
                        <option value="cinema">Điện ảnh (Mượt & ấm)</option>
                        <option value="clean">Trong trẻo (Gọn gàng)</option>
                        <option value="punchy">Mạnh mẽ (Trailer)</option>
                        <option value="raw">Mộc (Tắt Auto-EQ)</option>
                      </select>
                    </label>

                    <label className="composer-advanced-field">
                      <span>🏛 Không gian vang (Reverb)</span>
                      <select
                        className="select-pill"
                        value={reverbPreset}
                        onChange={(e) => {
                          const rv = e.target.value as ReverbPreset;
                          setReverbPreset(rv);
                          audioEngine.reverbPreset = rv;
                        }}
                      >
                        <option value="none">Tắt độ vang</option>
                        <option value="room">Room (Phòng gọn)</option>
                        <option value="hall">Hall (Rạp điện ảnh)</option>
                        <option value="cavern">Cavern (Sâu / Kịch tính)</option>
                      </select>
                    </label>
                  </div>
                )}

                {/* Footer Action Bar: Subtle Advanced Toggle on Left, Primary CTA on Right */}
                <div className="composer-footer-bar">
                  <button
                    className="btn"
                    style={{
                      fontSize: 12,
                      color: showAdvancedMix ? 'var(--gold-bright)' : 'var(--text-secondary)',
                      borderColor: showAdvancedMix ? 'var(--gold-border)' : undefined,
                    }}
                    onClick={() => setShowAdvancedMix((v) => !v)}
                  >
                    🎛 Tuỳ chỉnh sâu {showAdvancedMix ? '▲' : '▼'}
                    <span style={{ color: 'var(--text-muted)', marginLeft: 6, fontWeight: 400 }}>
                      {composerMode === 'sfx' ? `· ${chordProgressionId === 'auto' ? 'Hợp âm tự động' : 'Hợp âm chọn tay'} ` : ''}·{' '}
                      {mixPreset === 'cinema' ? 'Điện ảnh' : mixPreset === 'clean' ? 'Trong trẻo' : mixPreset === 'punchy' ? 'Mạnh mẽ' : 'Mộc'} ·{' '}
                      {reverbPreset === 'none' ? 'Không vang' : reverbPreset.toUpperCase()}
                    </span>
                  </button>

                  <button
                    className="btn btn-gold"
                    style={{ padding: '9px 22px', fontSize: 13.5 }}
                    disabled={isComposing}
                    onClick={() => void handleRunMusicComposer(false)}
                  >
                    {isComposing ? '⏳ Đang phối & Auto-Mix…' : '✨ Soạn nhạc ngay'}
                  </button>
                </div>
              </div>

              {/* Composer Result Card */}
              {composerResult && (
                <div className="panel-card">
                  <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
                    <div style={{ flex: '1 1 360px', minWidth: 0 }}>
                      <h3 style={{ fontSize: 16.5, fontWeight: 800, color: 'var(--text-primary)', lineHeight: 1.3 }}>
                        {composerResult.title}
                      </h3>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                        <span className="tag-pill cyan">{composerResult.engine}</span>
                        <span className="tag-pill gold">
                          {keyName(composerResult.key)} · {composerResult.bpm} BPM · {Math.round(composerResult.duration)}s
                        </span>
                        {composerResult.chordProgression && (
                          <span className="tag-pill" style={{ borderColor: 'rgba(237, 189, 107, 0.35)', color: 'var(--gold-bright)' }}>
                            🎹 {composerResult.chordProgression}
                          </span>
                        )}
                        {composerResult.tokenUsage && (
                          <span className="tag-pill">{composerResult.tokenUsage.total} tokens</span>
                        )}
                      </div>
                      <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 6, lineHeight: 1.45 }}>
                        {composerResult.summary}
                      </p>
                      {composerResult.notice && (
                        <p style={{ fontSize: 11.5, color: 'var(--gold)', marginTop: 4 }}>⚠ {composerResult.notice}</p>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', flexShrink: 0, maxWidth: '100%', alignItems: 'center' }}>
                      <button
                        className="btn btn-gold"
                        onClick={() => {
                          if (audioEngine.isStackPlaying) audioEngine.stopStack();
                          else audioEngine.playStack(buildMixSpecs(composerResult.lanes), 0, 0, { reverbPreset, autoDuck, mixPreset });
                        }}
                      >
                        {audioEngine.isStackPlaying ? '■ Dừng' : '▶ Nghe thử'}
                      </button>
                      <button className="btn" onClick={() => setNav({ kind: 'stack' })}>
                        🥞 Mở trong Stack
                      </button>
                      <button className="btn" onClick={() => handleExportWAV(composerResult.lanes, composerResult.title)}>
                        💾 Xuất WAV
                      </button>
                      <button className="btn" onClick={() => handleExportFCPXML(composerResult.lanes, false)}>
                        🎞 FCPXML
                      </button>
                      {composerResult.lanes.some((l) => l.locked) && (
                        <button
                          className="btn btn-cyan"
                          disabled={isComposing}
                          onClick={() => void handleRunMusicComposer(true)}
                          title="Giữ nguyên các lớp đã khoá 🔒 và để AI phối sáng tạo các lớp còn lại xung quanh"
                        >
                          🔒 Giữ {composerResult.lanes.filter((l) => l.locked).length} lớp & Phối lại
                        </button>
                      )}
                      <button className="btn" disabled={isComposing} onClick={() => void handleRunMusicComposer(false)}>
                        🎲 Bản khác
                      </button>
                    </div>
                  </div>

                  {/* Section Energy Structure */}
                  {composerResult.sections.length > 0 && (
                    <div className="sections-bar">
                      {composerResult.sections.map((sec) => (
                        <div
                          key={sec.id}
                          className="section-block"
                          style={{
                            flex: Math.max(1, sec.end - sec.start),
                            background: `rgba(237, 189, 107, ${0.08 + sec.energy * 0.25})`,
                          }}
                        >
                          <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--gold-bright)' }}>
                            {sec.name} ({Math.round(sec.start)}s–{Math.round(sec.end)}s)
                          </div>
                          <div style={{ fontSize: 10.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {sec.description}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Per-Layer AI Reasoning + Lock (DSP badges shown cleanly in tooltip or when Advanced mode is open) */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                    {composerResult.lanes.map((l) => {
                      const it = itemsById.get(l.itemID);
                      const dspSummary = [
                        l.playbackRate && Math.abs(l.playbackRate - 1) > 0.005 ? `${l.playbackRate.toFixed(2)}× BPM` : '',
                        l.pan && Math.abs(l.pan) > 0.04 ? `Pan ${l.pan > 0 ? `R${Math.round(l.pan * 100)}` : `L${Math.round(-l.pan * 100)}`}` : '',
                        l.hpfHz ? `HPF ${l.hpfHz}Hz` : '',
                        l.reverbSend && l.reverbSend > 0.04 ? `Rev ${Math.round(l.reverbSend * 100)}%` : '',
                      ]
                        .filter(Boolean)
                        .join(' · ');
                      return (
                        <div
                          key={l.id}
                          className={`composer-lane-row ${l.locked ? 'locked' : ''}`}
                          title={dspSummary ? `Auto-Mix DSP: ${dspSummary}` : undefined}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flexWrap: 'wrap' }}>
                            <button
                              className="mini-action"
                              style={{ width: 22, height: 22, fontSize: 11, color: l.locked ? 'var(--gold)' : undefined }}
                              title={l.locked ? 'Bỏ khoá lớp này' : 'Khoá lớp này để giữ lại khi bấm Bản khác'}
                              onClick={() => toggleLaneLock(l.id)}
                            >
                              {l.locked ? '🔒' : '🔓'}
                            </button>
                            <span className="cat-dot" style={{ background: categoryColor(it?.category || '') }} />
                            <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--gold)', fontSize: 11, flexShrink: 0 }}>
                              {formatTimePrecise(l.offset)}
                            </span>
                            <b style={{ color: 'var(--text-primary)' }}>{it?.name || l.itemID}</b>
                            {l.reversed && (
                              <span className="tag-pill cyan" style={{ fontSize: 10 }}>
                                ⏪ Đảo ngược
                              </span>
                            )}
                            {it && <span className="tag-pill">{packDisplayName(it.pack)}</span>}
                            {showAdvancedMix && dspSummary && (
                              <span style={{ fontSize: 10.5, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                                {dspSummary}
                              </span>
                            )}
                          </div>
                          <span style={{ color: 'var(--text-secondary)', fontSize: 11.5, textAlign: 'right', flexShrink: 0 }}>
                            {l.note}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 4. FULL-HEIGHT STACK MULTI-TRACK VIEW */}
          {nav.kind === 'stack' && renderTimelineDock(false)}

          {/* 5. 12-KEY SOUND LIBRARY BROWSER VIEW */}
          {(nav.kind === 'all' || nav.kind === 'vocals' || nav.kind === 'favorites' || nav.kind === 'recents' || nav.kind === 'category' || nav.kind === 'pack') && (
            <>
              {/* Top 12-Key Harmonic Bar */}
              <div className="key-bar">
                <div className="key-hero">
                  <div>
                    <div className="key-hero-label">Tông dự án</div>
                    <div className="key-hero-value">
                      <span className="key-big">{keyShortName(projectKey)}</span>
                      <span className="key-camelot">{camelotCode(projectKey)}</span>
                    </div>
                  </div>
                </div>

                <div className="pitch-strip">
                  {PITCH_NAMES.map((nm, idx) => (
                    <button
                      key={nm}
                      className={`pitch-btn ${PITCH_IS_BLACK[idx] ? 'black-key' : ''} ${projectKey.root === idx ? 'active' : ''}`}
                      onClick={() => {
                        const next = { ...projectKey, root: idx };
                        setProjectKey(next);
                        persist({ projectKey: next });
                      }}
                    >
                      {nm}
                    </button>
                  ))}
                </div>

                <div className="seg-group">
                  <button
                    className={`seg-btn ${projectKey.mode === 'major' ? 'active' : ''}`}
                    onClick={() => {
                      const next: MusicalKey = { ...projectKey, mode: 'major' };
                      setProjectKey(next);
                      persist({ projectKey: next });
                    }}
                  >
                    Major
                  </button>
                  <button
                    className={`seg-btn ${projectKey.mode === 'minor' ? 'active' : ''}`}
                    onClick={() => {
                      const next: MusicalKey = { ...projectKey, mode: 'minor' };
                      setProjectKey(next);
                      persist({ projectKey: next });
                    }}
                  >
                    Minor
                  </button>
                </div>

                <div className="rel-box">
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={relativeMatch}
                      onChange={(e) => {
                        setRelativeMatch(e.target.checked);
                        persist({ relativeMatch: e.target.checked });
                      }}
                    />
                    Khớp tương đối
                  </label>
                  <span>Liên quan:</span>
                  {[relativeKey(projectKey), dominantKey(projectKey), subdominantKey(projectKey)].map((rk, i) => (
                    <button
                      key={i}
                      className="rel-chip"
                      onClick={() => {
                        setProjectKey(rk);
                        persist({ projectKey: rk });
                      }}
                    >
                      {keyShortName(rk)}
                    </button>
                  ))}
                </div>
              </div>

              {/* Filter & Sort Bar */}
              <div className="filter-bar">
                <div className="filter-title">
                  <h2>
                    {nav.kind === 'vocals'
                      ? '🗣️ SFX Tiếng người / Vocal'
                      : nav.kind === 'favorites'
                      ? 'Yêu thích'
                      : nav.kind === 'recents'
                      ? 'Nghe gần đây'
                      : nav.kind === 'category'
                      ? filteredSounds[0]?.category || 'Danh mục'
                      : 'Tất cả âm thanh'}
                  </h2>
                  <span className="filter-count">
                    {filteredSounds
                      .reduce((a, i) => a + Math.max(1, Object.keys(i.variants).length), 0)
                      .toLocaleString('vi-VN')}{' '}
                    file SFX ({filteredSounds.length.toLocaleString('vi-VN')} bộ âm)
                  </span>
                </div>

                <div className="filter-controls">
                  {nav.kind !== 'vocals' && (
                    <select
                      className="select-pill"
                      value={voiceFilter}
                      title="Lọc nhanh SFX có giọng nói, tiếng người, đám đông, cười/khóc/hét, hợp xướng"
                      style={
                        voiceFilter !== 'all'
                          ? { borderColor: 'rgba(177, 140, 255, 0.55)', color: '#d6c2ff' }
                          : undefined
                      }
                      onChange={(e) => setVoiceFilter(e.target.value as 'all' | 'only' | 'hide')}
                    >
                      <option value="all">🗣️ Tiếng người: Tất cả</option>
                      <option value="only">🗣️ Chỉ SFX tiếng người ({voiceInfoMap.size})</option>
                      <option value="hide">🔇 Ẩn SFX tiếng người</option>
                    </select>
                  )}

                  <div className="seg-group">
                    {(
                      [
                        ['all', 'Tất cả'],
                        ['major', 'Major'],
                        ['minor', 'Minor'],
                        ['any', 'Mọi tông'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        className={`seg-btn ${tonalityFilter === k ? 'active' : ''}`}
                        onClick={() => setTonalityFilter(k)}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  <select className="select-pill" value={bpmFilter} onChange={(e) => setBpmFilter(e.target.value)}>
                    <option value="all">BPM: Tất cả</option>
                    <option value="slow">Chậm (&lt; 100)</option>
                    <option value="mid">Vừa (100–125)</option>
                    <option value="fast">Nhanh (&gt; 125)</option>
                  </select>

                  <select
                    className="select-pill"
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value as 'default' | 'name' | 'short' | 'long')}
                  >
                    <option value="default">Sắp xếp: Mặc định</option>
                    <option value="name">Tên A → Z</option>
                    <option value="short">Ngắn → Dài</option>
                    <option value="long">Dài → Ngắn</option>
                  </select>

                  <button
                    className="btn"
                    style={{
                      padding: '4px 10px',
                      fontSize: 11.5,
                      borderColor: bulkSelectMode ? 'var(--gold-border)' : undefined,
                      color: bulkSelectMode ? 'var(--gold-bright)' : undefined,
                    }}
                    title="Bật chọn nhiều bài cùng lúc để ẩn hoặc xóa hàng loạt SFX không cần thiết"
                    onClick={() => {
                      setBulkSelectMode((v) => {
                        if (v) setSelectedBulkIds(new Set());
                        return !v;
                      });
                    }}
                  >
                    {bulkSelectMode ? '✓ Đang chọn lọc' : '☑ Chọn lọc nhiều'}
                  </button>
                </div>
              </div>

              {/* Bulk Cleanup Bar (shown when bulk select mode is active) */}
              {bulkSelectMode && (
                <div className="bulk-action-bar">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <b style={{ color: 'var(--gold-bright)' }}>
                      Đã chọn {selectedBulkIds.size.toLocaleString('vi-VN')} bộ âm
                    </b>
                    <button
                      className="btn"
                      style={{ padding: '3px 9px', fontSize: 11.5 }}
                      onClick={() => setSelectedBulkIds(new Set(filteredSounds.map((i) => i.id)))}
                    >
                      Chọn tất cả đang lọc ({filteredSounds.length.toLocaleString('vi-VN')})
                    </button>
                    {selectedBulkIds.size > 0 && (
                      <button
                        className="btn"
                        style={{ padding: '3px 9px', fontSize: 11.5 }}
                        onClick={() => setSelectedBulkIds(new Set())}
                      >
                        Bỏ chọn
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <button
                      className="btn"
                      style={{ padding: '4px 10px', fontSize: 11.5 }}
                      disabled={selectedBulkIds.size === 0}
                      onClick={() => hideBulkItems(Array.from(selectedBulkIds))}
                    >
                      👁 Ẩn {selectedBulkIds.size} bài khỏi app
                    </button>
                    <button
                      className="btn btn-danger"
                      style={{ padding: '4px 10px', fontSize: 11.5 }}
                      disabled={selectedBulkIds.size === 0}
                      onClick={() => openBulkDeleteModal(Array.from(selectedBulkIds))}
                    >
                      🗑 Xoá {selectedBulkIds.size} bài vào Thùng rác
                    </button>
                    <button
                      className="btn"
                      style={{ padding: '4px 8px', fontSize: 11.5 }}
                      onClick={() => {
                        setBulkSelectMode(false);
                        setSelectedBulkIds(new Set());
                      }}
                    >
                      Đóng
                    </button>
                  </div>
                </div>
              )}

              {/* Sound Rows List (progressive 80-row windowing for instant 60fps on huge libraries!) */}
              <div
                className="sound-list"
                onScroll={(e) => {
                  const el = e.currentTarget;
                  if (visibleLimit < filteredSounds.length && el.scrollTop + el.clientHeight >= el.scrollHeight - 280) {
                    setVisibleLimit((lim) => Math.min(filteredSounds.length, lim + 80));
                  }
                }}
              >
                {filteredSounds.slice(0, visibleLimit).map((it) => {
                  const res = resolveSound(it, projectKey, relativeMatch, keyOverrides[it.id]);
                  const col = categoryColor(it.category);
                  const isPlayingThis = audioEngine.isPreviewPlaying && audioEngine.previewPath === res.path;
                  const isFav = favoriteSet.has(it.id);
                  const rootsCount = availableRoots(it).length;
                  const voiceInfo = voiceInfoMap.get(it.id);
                  const isBulkChecked = bulkSelectMode && selectedBulkIds.has(it.id);

                  return (
                    <div
                      key={it.id}
                      className={`sound-row ${selectedItem?.id === it.id ? 'selected' : ''} ${isBulkChecked ? 'bulk-checked' : ''}`}
                      draggable={!bulkSelectMode}
                      onDragStart={(e) => {
                        if (bulkSelectMode) return;
                        e.dataTransfer.setData('application/x-fcxp-sound', it.id);
                        if (res.path) {
                          window.fcxpAPI.startNativeDrag(res.path);
                        }
                      }}
                      onClick={() => handleSelectAndPreview(it, true)}
                    >
                      {bulkSelectMode ? (
                        <input
                          type="checkbox"
                          className="bulk-check"
                          checked={isBulkChecked}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggleBulkItem(it.id)}
                        />
                      ) : (
                        <button
                          className="play-circle"
                          style={{
                            background: isPlayingThis ? col : `${col}26`,
                            color: isPlayingThis ? '#111' : col,
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedID(it.id);
                            if (res.path) audioEngine.togglePreview(res.path);
                          }}
                        >
                          {isPlayingThis ? '■' : '▶'}
                        </button>
                      )}

                      <div className="sound-meta">
                        <div className="sound-title">{it.name}</div>
                        <div className="sound-sub">
                          <span className="cat-dot" style={{ background: col, width: 6, height: 6 }} />
                          <span>{it.category}</span>
                          {it.id.startsWith('my:') && <span style={{ color: 'var(--gold)' }}>· {it.pack}</span>}
                          {voiceInfo?.voiceKind && (
                            <span style={{ color: '#d6c2ff' }}>· {voiceInfo.voiceKind}</span>
                          )}
                        </div>
                      </div>

                      <div className="sound-pills">
                        {voiceInfo && (
                          <span className="tag-pill voice" title={`SFX có tiếng người (${voiceInfo.voiceKind || 'Vocal'})`}>
                            🗣️ Tiếng người
                          </span>
                        )}
                        {res.root != null ? (
                          <span className={`tag-pill ${res.isRelative ? 'rel' : 'gold'}`}>
                            {res.isRelative ? '≈ ' : ''}
                            {pitchName(res.root)}
                            {it.tonality === 'minor' ? 'm' : ''}
                            {rootsCount > 1 ? ` · ${rootsCount} tone` : ''}
                          </span>
                        ) : (
                          <span className="tag-pill">{tonalityLabel(it.tonality)}</span>
                        )}
                        <span className="tag-pill">{it.bpm ? `${it.bpm} BPM` : '∞ Tự do'}</span>
                      </div>

                      <WaveformCanvas
                        filePath={res.path}
                        synthetic={syntheticPeaks.get(it.id)}
                        color={col}
                        height={26}
                        progress={isPlayingThis ? audioEngine.getPreviewProgress() : 0}
                        onScrub={(frac) => {
                          setSelectedID(it.id);
                          if (res.path) audioEngine.playPreview(res.path, frac);
                        }}
                      />

                      <div className="sound-dur">{formatTime(it.duration)}</div>

                      <div className="row-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          className={`mini-action ${isFav ? 'fav' : ''}`}
                          title="Yêu thích"
                          onClick={() => toggleFavorite(it.id)}
                        >
                          {isFav ? '★' : '☆'}
                        </button>
                        <button
                          className="mini-action"
                          title="Thêm vào Stack"
                          onClick={() => addSoundToStack(it)}
                        >
                          ＋
                        </button>
                        <button
                          className="mini-action danger"
                          title="Ẩn hoặc xóa bài này…"
                          onClick={() => openDeleteItemModal(it)}
                        >
                          🗑
                        </button>
                      </div>
                    </div>
                  );
                })}
                {visibleLimit < filteredSounds.length && (
                  <div className="list-load-more">
                    <span>
                      Đang hiển thị {visibleLimit.toLocaleString('vi-VN')} / {filteredSounds.length.toLocaleString('vi-VN')} bộ âm
                    </span>
                    <button
                      className="btn"
                      style={{ padding: '4px 12px', fontSize: 11.5 }}
                      onClick={() => setVisibleLimit((lim) => Math.min(filteredSounds.length, lim + 120))}
                    >
                      Tải thêm…
                    </button>
                  </div>
                )}
              </div>

              {/* Bottom Reference Track Key/BPM Detector Dock */}
              <div
                className="ref-dock"
                onDragOver={(e) => e.preventDefault()}
                onDrop={async (e) => {
                  e.preventDefault();
                  const f = e.dataTransfer.files?.[0] as (File & { path?: string }) | undefined;
                  if (f?.path) {
                    const ana = await audioEngine.loadAndAnalyzeReference(f.path);
                    setRefAnalysis(ana);
                    setRefName(f.name);
                    setProjectKey(ana.key);
                    persist({ projectKey: ana.key });
                  }
                }}
              >
                {refAnalysis ? (
                  <>
                    <div className="ref-dock-left">
                      <button className="btn btn-gold" onClick={() => audioEngine.toggleReference()}>
                        {audioEngine.isRefPlaying ? '⏸' : '▶'}
                      </button>
                      <div>
                        <div className="ref-text-title">
                          🎵 {refName} — Dò được tông <span style={{ color: 'var(--gold)' }}>{keyName(refAnalysis.key)}</span> (
                          {Math.round(refAnalysis.confidence * 100)}%)
                          {refAnalysis.bpm ? ` · ${refAnalysis.bpm} BPM` : ''}
                        </div>
                        <div className="ref-text-sub" style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                          <span>Gợi ý khác:</span>
                          {refAnalysis.candidates.slice(0, 3).map((c, idx) => (
                            <button
                              key={idx}
                              className="rel-chip"
                              onClick={() => {
                                setProjectKey(c.key);
                                persist({ projectKey: c.key });
                              }}
                            >
                              {keyShortName(c.key)}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <button
                        className="btn btn-gold"
                        style={{ padding: '4px 10px', fontSize: 11.5 }}
                        title="Dùng đường cong năng lượng, Key & BPM của bài này để AI phối bản mới"
                        onClick={() => {
                          setUseReferenceGuide(true);
                          setNav({ kind: 'composer' });
                          showToast('Đã bật chế độ Bám cấu trúc bài mẫu trong AI Soạn nhạc!');
                        }}
                      >
                        ✨ Soạn theo bài mẫu
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        defaultValue={0.6}
                        onChange={(e) => audioEngine.setRefVolume(Number(e.target.value))}
                        style={{ width: 72 }}
                      />
                      <button
                        className="icon-btn"
                        onClick={() => {
                          audioEngine.clearReference();
                          setRefAnalysis(null);
                          setRefName(null);
                        }}
                      >
                        ✕
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="ref-dock-left">
                      <span className="ref-icon">🎚️</span>
                      <div>
                        <div className="ref-text-title">Thả bài nhạc nền vào đây để tự dò Tông (Key) + BPM</div>
                        <div className="ref-text-sub">
                          App tự động đổi toàn bộ thư viện 12 tông sang đúng tông bài nhạc và phát song song để bạn nghe thử SFX chồng lên.
                        </div>
                      </div>
                    </div>
                    <button
                      className="btn"
                      onClick={async () => {
                        const fp = await window.fcxpAPI.chooseReferenceFile();
                        if (fp) {
                          const ana = await audioEngine.loadAndAnalyzeReference(fp);
                          setRefAnalysis(ana);
                          setRefName(fp.split(/[/\\]/).pop() || fp);
                          setProjectKey(ana.key);
                          persist({ projectKey: ana.key });
                        }
                      }}
                    >
                      Chọn file…
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </main>

        {/* ================= RIGHT INSPECTOR (WAVEFORM + 12-NOTE PIANO + DRAG TO PREMIERE/RESOLVE) ================= */}
        {showInspector && selectedItem && (() => {
          const res = resolveSound(selectedItem, projectKey, relativeMatch, keyOverrides[selectedItem.id]);
          const col = categoryColor(selectedItem.category);
          const roots = availableRoots(selectedItem);
          const isPlayingSel = audioEngine.isPreviewPlaying && audioEngine.previewPath === res.path;
          const whiteNotes = [0, 2, 4, 5, 7, 9, 11];
          const blackNotes: Array<{ pc: number; leftPct: number }> = [
            { pc: 1, leftPct: 9.5 },
            { pc: 3, leftPct: 23.8 },
            { pc: 6, leftPct: 52.4 },
            { pc: 8, leftPct: 66.7 },
            { pc: 10, leftPct: 81.0 },
          ];

          return (
            <aside className="inspector">
              <div className="insp-header">
                <div className="insp-badge" style={{ background: col }}>
                  ♪
                </div>
                <div className="insp-title-box">
                  <div className="insp-title">{selectedItem.name}</div>
                  <div className="insp-cat">{selectedItem.category}</div>
                  <div className="insp-pack">{packDisplayName(selectedItem.pack)}</div>
                </div>
                <button
                  className={`mini-action ${favorites.includes(selectedItem.id) ? 'fav' : ''}`}
                  style={{ fontSize: 17 }}
                  onClick={() => toggleFavorite(selectedItem.id)}
                >
                  {favorites.includes(selectedItem.id) ? '★' : '☆'}
                </button>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                <span className="tag-pill gold">{tonalityLabel(selectedItem.tonality)}</span>
                <span className="tag-pill">{selectedItem.isOneShot ? 'One-shot' : 'Âm dài / Loop'}</span>
                <span className="tag-pill">⏱ {formatTime(selectedItem.duration)}</span>
                <span className="tag-pill">{(selectedItem.sampleRate / 1000).toFixed(1)} kHz</span>
                {selectedItem.profile && (
                  <>
                    <span className="tag-pill cyan" title="Điểm đỉnh năng lượng thực tế đo bằng Audio Ear">
                      Peak {selectedItem.profile.peakTime.toFixed(1)}s
                    </span>
                    <span className="tag-pill" title="Màu âm sắc đo bằng Audio Ear">
                      {selectedItem.profile.brightness >= 0.58
                        ? '✨ Sáng'
                        : selectedItem.profile.bassWeight >= 0.5
                        ? '🌑 Trầm ấm'
                        : '🎼 Cân bằng'}
                    </span>
                  </>
                )}
              </div>

              <div className="insp-wave-box">
                <WaveformCanvas
                  filePath={res.path}
                  synthetic={syntheticPeaks.get(selectedItem.id)}
                  color={col}
                  height={92}
                  progress={isPlayingSel ? audioEngine.getPreviewProgress() : 0}
                  onScrub={(f) => res.path && audioEngine.playPreview(res.path, f)}
                />
              </div>

              <div className="insp-transport">
                <button
                  className="play-circle"
                  style={{ width: 38, height: 38, background: col, color: '#111', fontSize: 13 }}
                  onClick={() => res.path && audioEngine.togglePreview(res.path)}
                >
                  {isPlayingSel ? '■' : '▶'}
                </button>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--text-secondary)' }}>
                  {formatTime(selectedItem.duration)}
                </span>
                <button
                  className={`icon-btn ${audioEngine.loopPreview ? 'active' : ''}`}
                  onClick={() => {
                    audioEngine.loopPreview = !audioEngine.loopPreview;
                    forceAudioTick((n) => n + 1);
                  }}
                  title="Lặp lại"
                >
                  🔁
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  defaultValue={0.9}
                  onChange={(e) => {
                    audioEngine.previewVolume = Number(e.target.value);
                  }}
                  style={{ flex: 1 }}
                />
              </div>

              {/* 12-Note Interactive Piano Keyboard */}
              {roots.length > 0 ? (
                <div className="piano-card">
                  <div className="piano-head">
                    <span>🎹 Chọn tông ({roots.length}/12 tông sẵn có)</span>
                    {keyOverrides[selectedItem.id] != null && (
                      <button
                        className="nav-header-btn"
                        style={{ color: 'var(--gold)' }}
                        onClick={() => setKeyOverrides((p) => ({ ...p, [selectedItem.id]: null }))}
                      >
                        Theo dự án
                      </button>
                    )}
                  </div>
                  <div className="piano-keys">
                    {whiteNotes.map((pc) => {
                      const avail = roots.includes(pc);
                      const active = res.root === pc;
                      return (
                        <div
                          key={pc}
                          className={`piano-white ${avail ? 'avail' : ''} ${active ? 'active' : ''}`}
                          onClick={() => {
                            if (!avail) return;
                            setKeyOverrides((p) => ({ ...p, [selectedItem.id]: pc }));
                            const pth = selectedItem.variants[pc];
                            if (pth) audioEngine.playPreview(pth, 0);
                          }}
                        >
                          {pitchName(pc)}
                        </div>
                      );
                    })}
                    {blackNotes.map(({ pc, leftPct }) => {
                      const avail = roots.includes(pc);
                      const active = res.root === pc;
                      return (
                        <div
                          key={pc}
                          className={`piano-black ${avail ? 'avail' : ''} ${active ? 'active' : ''}`}
                          style={{ left: `${leftPct}%` }}
                          onClick={() => {
                            if (!avail) return;
                            setKeyOverrides((p) => ({ ...p, [selectedItem.id]: pc }));
                            const pth = selectedItem.variants[pc];
                            if (pth) audioEngine.playPreview(pth, 0);
                          }}
                        >
                          {pitchName(pc)}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="piano-card" style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  ✓ Âm thanh này không cố định cao độ — ghép khớp với mọi tông nhạc dự án.
                </div>
              )}

              {/* Drag Directly to Premiere / DaVinci Resolve / CapCut PC */}
              <div
                className="drag-nle-card"
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/x-fcxp-sound', selectedItem.id);
                  if (res.path) window.fcxpAPI.startNativeDrag(res.path);
                }}
              >
                <span style={{ fontSize: 22 }}>🖐️</span>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 12.5, color: '#a8f0b4' }}>Kéo thẻ này vào Timeline dựng phim</div>
                  <div style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                    Premiere Pro · DaVinci Resolve · CapCut PC · Explorer
                  </div>
                </div>
              </div>

              <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', letterSpacing: 0.6 }}>⚡ THAO TÁC NHANH</div>
              <div className="insp-actions-grid">
                <button className="btn" onClick={() => addSoundToStack(selectedItem, playhead)}>
                  🥞 Thêm vào Stack
                </button>
                <button
                  className="btn"
                  onClick={() => res.path && window.fcxpAPI.revealInExplorer(res.path)}
                >
                  📂 Mở trong Explorer
                </button>
                <button
                  className="btn"
                  onClick={async () => {
                    if (res.path) {
                      const out = await window.fcxpAPI.exportSingleSound(res.path);
                      if (out) showToast('✓ Đã sao chép file âm thanh!');
                    }
                  }}
                >
                  📥 Sao chép tới…
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    if (res.path) {
                      window.fcxpAPI.writeClipboard(res.path);
                      showToast('Đã copy đường dẫn file!');
                    }
                  }}
                >
                  🔗 Copy đường dẫn
                </button>
                {roots.length > 1 && (
                  <button
                    className="btn"
                    style={{ gridColumn: '1 / -1' }}
                    onClick={async () => {
                      const paths = roots.map((r) => selectedItem.variants[r]).filter(Boolean);
                      const out = await window.fcxpAPI.exportAllKeys(selectedItem.name, paths);
                      if (out) showToast(`✓ Đã xuất đủ ${paths.length} tông!`);
                    }}
                  >
                    🎹 Xuất trọn bộ {roots.length} tông…
                  </button>
                )}
                <button
                  className="btn btn-danger"
                  style={{ gridColumn: '1 / -1' }}
                  onClick={() => openDeleteItemModal(selectedItem)}
                >
                  🗑 Ẩn / Xóa bài này…
                </button>
              </div>

              <div style={{ fontSize: 11, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', wordBreak: 'break-all' }}>
                {(res.path || anyPath(selectedItem)).split(/[/\\]/).pop()}
              </div>
            </aside>
          );
        })()}
      </div>

      {/* ================= DELETE / HIDE CONFIRMATION MODAL ================= */}
      {deleteTarget && (
        <div className="modal-backdrop" onClick={() => !isDeleting && setDeleteTarget(null)}>
          <div className="modal-card" style={{ maxWidth: 480 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ fontSize: 16, fontWeight: 800, color: '#ff9c9c' }}>
                {deleteTarget.kind === 'item'
                  ? '🗑 Ẩn hoặc Xóa bài nhạc'
                  : deleteTarget.kind === 'category'
                  ? '🗑 Ẩn hoặc Xóa mục nhạc'
                  : '🗑 Gỡ / Xóa Album'}
              </h3>
              <button className="icon-btn" disabled={isDeleting} onClick={() => setDeleteTarget(null)}>
                ✕
              </button>
            </div>

            {deleteTarget.kind === 'item' && (
              <>
                <div style={{ fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.5 }}>
                  <b>{deleteTarget.item.name}</b>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                    Thuộc: {packDisplayName(deleteTarget.item.pack)} · {deleteTarget.item.category}
                    {deleteTarget.allPaths.length > 1
                      ? ` · Gồm ${deleteTarget.allPaths.length} file WAV các tông`
                      : ' · 1 file âm thanh'}
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                  <button
                    className="btn"
                    disabled={isDeleting}
                    onClick={() => {
                      hideSingleItem(deleteTarget.item.id, deleteTarget.item.name);
                      setDeleteTarget(null);
                    }}
                  >
                    👁 Chỉ ẩn khỏi app (giữ nguyên file trên ổ đĩa)
                  </button>
                  {deleteTarget.allPaths.length > 1 && deleteTarget.currentPath && (
                    <button
                      className="btn btn-danger"
                      disabled={isDeleting}
                      onClick={() =>
                        void executeTrashPaths(
                          [deleteTarget.currentPath],
                          `${deleteTarget.item.name} — tông ${deleteTarget.currentRoot != null ? pitchName(deleteTarget.currentRoot) : ''}`
                        )
                      }
                    >
                      🗑 Xóa chỉ tông hiện tại ({deleteTarget.currentRoot != null ? pitchName(deleteTarget.currentRoot) : '1 file'}) vào Thùng rác
                    </button>
                  )}
                  <button
                    className="btn btn-danger"
                    disabled={isDeleting}
                    onClick={() => void executeTrashPaths(deleteTarget.allPaths, deleteTarget.item.name)}
                  >
                    {isDeleting
                      ? '⏳ Đang chuyển vào Thùng rác…'
                      : deleteTarget.allPaths.length > 1
                      ? `🗑 Xóa trọn bộ ${deleteTarget.allPaths.length} file các tông vào Thùng rác`
                      : '🗑 Xóa file này vào Thùng rác'}
                  </button>
                </div>
              </>
            )}

            {deleteTarget.kind === 'category' && (
              <>
                <div style={{ fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.5 }}>
                  Mục <b>{deleteTarget.categoryName}</b> ({packDisplayName(deleteTarget.pack)})
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                    Gồm <b>{deleteTarget.itemCount}</b> bài ({deleteTarget.allPaths.length} file trên ổ đĩa).
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                  <button
                    className="btn"
                    disabled={isDeleting}
                    onClick={() => {
                      hideSingleCategory(deleteTarget.categoryID, deleteTarget.categoryName);
                      setDeleteTarget(null);
                    }}
                  >
                    👁 Chỉ ẩn mục này khỏi app (giữ nguyên file gốc)
                  </button>
                  <button
                    className="btn btn-danger"
                    disabled={isDeleting}
                    onClick={() => void executeTrashPaths(deleteTarget.allPaths, deleteTarget.categoryName)}
                  >
                    {isDeleting
                      ? '⏳ Đang chuyển vào Thùng rác…'
                      : `🗑 Xóa toàn bộ ${deleteTarget.allPaths.length} file vào Thùng rác`}
                  </button>
                </div>
              </>
            )}

            {deleteTarget.kind === 'pack' && (
              <>
                <div style={{ fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.5 }}>
                  Album <b>{packDisplayName(deleteTarget.pack)}</b>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                    Gồm <b>{deleteTarget.itemCount}</b> bài ({deleteTarget.allPaths.length} file trên ổ đĩa).
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                  {deleteTarget.isPersonal ? (
                    <button
                      className="btn"
                      disabled={isDeleting}
                      onClick={async () => {
                        const pk = deleteTarget.pack;
                        setDeleteTarget(null);
                        await removePersonalRootByPack(pk);
                      }}
                    >
                      ✕ Gỡ thư mục khỏi Kho của tôi (giữ nguyên file gốc)
                    </button>
                  ) : (
                    <button
                      className="btn"
                      disabled={isDeleting}
                      onClick={() => {
                        hideSinglePack(deleteTarget.pack);
                        setDeleteTarget(null);
                      }}
                    >
                      👁 Chỉ ẩn album này khỏi app (giữ nguyên file gốc)
                    </button>
                  )}
                  <button
                    className="btn btn-danger"
                    disabled={isDeleting}
                    onClick={() =>
                      void executeTrashPaths(
                        deleteTarget.allPaths,
                        packDisplayName(deleteTarget.pack),
                        deleteTarget.isPersonal ? deleteTarget.pack : undefined
                      )
                    }
                  >
                    {isDeleting
                      ? '⏳ Đang chuyển vào Thùng rác…'
                      : `🗑 Xóa toàn bộ ${deleteTarget.allPaths.length} file trong album vào Thùng rác`}
                  </button>
                </div>
              </>
            )}

            {deleteTarget.kind === 'bulk' && (
              <>
                <div style={{ fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.5 }}>
                  Đang chọn hàng loạt <b>{deleteTarget.itemCount.toLocaleString('vi-VN')} bộ âm thanh</b>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>
                    Tổng cộng <b>{deleteTarget.allPaths.length.toLocaleString('vi-VN')} file</b> trên ổ đĩa sẽ được xử lý.
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                  <button
                    className="btn"
                    disabled={isDeleting}
                    onClick={() => {
                      hideBulkItems(deleteTarget.itemIds);
                      setDeleteTarget(null);
                    }}
                  >
                    👁 Chỉ ẩn {deleteTarget.itemCount} bộ âm khỏi app (giữ nguyên file gốc)
                  </button>
                  <button
                    className="btn btn-danger"
                    disabled={isDeleting}
                    onClick={async () => {
                      await executeTrashPaths(deleteTarget.allPaths, `${deleteTarget.itemCount} SFX đã chọn`);
                      setSelectedBulkIds(new Set());
                    }}
                  >
                    {isDeleting
                      ? '⏳ Đang chuyển vào Thùng rác…'
                      : `🗑 Xóa toàn bộ ${deleteTarget.allPaths.length.toLocaleString('vi-VN')} file vào Thùng rác`}
                  </button>
                </div>
              </>
            )}

            {deleteTarget.kind === 'forceDelete' && (
              <>
                <div style={{ fontSize: 13, color: 'var(--text-primary)', lineHeight: 1.5 }}>
                  <b style={{ color: 'var(--gold)' }}>
                    ⚠️ Thùng rác Windows từ chối {deleteTarget.failed.length} file
                  </b>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
                    <b>Nguyên nhân:</b> {deleteTarget.failed[0]?.error}
                  </div>
                  <div
                    style={{
                      marginTop: 8,
                      padding: '7px 9px',
                      borderRadius: 7,
                      background: 'var(--bg-input)',
                      border: '1px solid var(--border-subtle)',
                      fontSize: 11,
                      fontFamily: 'var(--font-mono)',
                      color: 'var(--text-muted)',
                      maxHeight: 84,
                      overflowY: 'auto',
                      wordBreak: 'break-all',
                    }}
                  >
                    {deleteTarget.failed.slice(0, 6).map((f) => (
                      <div key={f.path}>{f.path}</div>
                    ))}
                    {deleteTarget.failed.length > 6 && (
                      <div>… và {deleteTarget.failed.length - 6} file khác</div>
                    )}
                  </div>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
                  <button
                    className="btn"
                    disabled={isDeleting}
                    onClick={() =>
                      void executeTrashPaths(
                        deleteTarget.failed.map((f) => f.path),
                        deleteTarget.label,
                        deleteTarget.removePersonalPack,
                        false
                      )
                    }
                  >
                    🔄 Thử lại đưa vào Thùng rác
                  </button>
                  {deleteTarget.itemIds.length > 0 && (
                    <button
                      className="btn"
                      disabled={isDeleting}
                      onClick={() => {
                        hideBulkItems(deleteTarget.itemIds);
                        setDeleteTarget(null);
                      }}
                    >
                      👁 Chỉ ẩn {deleteTarget.itemIds.length} bài khỏi app (giữ nguyên file gốc)
                    </button>
                  )}
                  <button
                    className="btn btn-danger"
                    disabled={isDeleting}
                    onClick={() =>
                      void executeTrashPaths(
                        deleteTarget.failed.map((f) => f.path),
                        deleteTarget.label,
                        deleteTarget.removePersonalPack,
                        true
                      )
                    }
                  >
                    {isDeleting
                      ? '⏳ Đang xóa trực tiếp…'
                      : `⚠️ Xóa trực tiếp ${deleteTarget.failed.length} file khỏi ổ đĩa (bỏ qua Thùng rác)`}
                  </button>
                </div>
              </>
            )}

            <p style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>
              💡 Mọi thao tác xóa file đều đưa vào <b>Recycle Bin / Thùng rác</b> của hệ điều hành nên bạn vẫn có thể khôi phục lại nếu đổi ý.
            </p>
          </div>
        </div>
      )}

      {/* ================= AI SETTINGS MODAL (ChatGPT · DeepSeek 4.1 Flash · Gemini) ================= */}
      {showAISettings && (
        <div className="modal-backdrop" onClick={() => setShowAISettings(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ fontSize: 16.5, fontWeight: 800, color: 'var(--gold)' }}>
                🤖 Cài đặt AI (ChatGPT · DeepSeek 4.1 Flash · Gemini)
              </h3>
              <button className="icon-btn" onClick={() => setShowAISettings(false)}>
                ✕
              </button>
            </div>
            <p style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
              API Key được lưu an toàn cục bộ trên máy bạn (không bao giờ gửi đi nơi khác ngoài hãng AI bạn chọn). Nếu không nhập key, chế độ <b>Offline AI</b> vẫn hoạt động miễn phí 100%.
            </p>

            {/* 1. ChatGPT / OpenAI */}
            <div className="provider-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <b style={{ color: 'var(--emerald)', fontSize: 13.5 }}>🟢 ChatGPT (OpenAI API · Hỗ trợ Vision đọc khung hình Video)</b>
                <span className="tag-pill">{keyState.hasOpenAI ? `Đã lưu: ${keyState.maskedOpenAI}` : 'Chưa nhập key'}</span>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  className="select-pill"
                  value={openAIModel}
                  onChange={(e) => {
                    setOpenAIModel(e.target.value);
                    persist({ openAIModel: e.target.value });
                  }}
                >
                  {Array.from(new Set([...(remoteConfig.recommended_models?.openai_models || []), ...OPENAI_MODELS])).map((m) => (
                    <option key={m} value={m}>
                      Model: {m}
                    </option>
                  ))}
                </select>
                <input
                  className="hint-input"
                  placeholder="Base URL tuỳ chọn (mặc định https://api.openai.com/v1)"
                  value={openAIBaseURL}
                  onChange={(e) => {
                    setOpenAIBaseURL(e.target.value);
                    persist({ openAIBaseURL: e.target.value });
                  }}
                />
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className="btn btn-emerald"
                  onClick={async () => {
                    const clip = await window.fcxpAPI.readClipboard();
                    if (clip) await saveApiKeyQuick('openai', clip);
                  }}
                >
                  📋 Dán API Key từ Clipboard & Lưu
                </button>
                {keyState.hasOpenAI && (
                  <button className="btn" onClick={() => saveApiKeyQuick('openai', '')}>
                    Xoá key
                  </button>
                )}
              </div>
            </div>

            {/* 2. DeepSeek 4.1 Flash */}
            <div className="provider-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <b style={{ color: 'var(--cyan)', fontSize: 13.5 }}>🔵 DeepSeek 4.1 Flash (Tốc độ cao · Chi phí cực rẻ)</b>
                <span className="tag-pill">{keyState.hasDeepSeek ? `Đã lưu: ${keyState.maskedDeepSeek}` : 'Chưa nhập key'}</span>
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <select
                  className="select-pill"
                  value={deepSeekModel}
                  onChange={(e) => {
                    setDeepSeekModel(e.target.value);
                    persist({ deepSeekModel: e.target.value });
                  }}
                >
                  {Array.from(new Set([...(remoteConfig.recommended_models?.deepseek_models || []), ...DEEPSEEK_MODELS])).map((m) => (
                    <option key={m} value={m}>
                      Model: {m}
                    </option>
                  ))}
                </select>
                <input
                  className="hint-input"
                  placeholder="Base URL tuỳ chọn (mặc định https://api.deepseek.com)"
                  value={deepSeekBaseURL}
                  onChange={(e) => {
                    setDeepSeekBaseURL(e.target.value);
                    persist({ deepSeekBaseURL: e.target.value });
                  }}
                />
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, whiteSpace: 'nowrap' }}>
                  <input
                    type="checkbox"
                    checked={deepSeekThinking}
                    onChange={(e) => {
                      setDeepSeekThinking(e.target.checked);
                      persist({ deepSeekThinking: e.target.checked });
                    }}
                  />
                  Thinking
                </label>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className="btn btn-cyan"
                  onClick={async () => {
                    const clip = await window.fcxpAPI.readClipboard();
                    if (clip) await saveApiKeyQuick('deepseek', clip);
                  }}
                >
                  📋 Dán API Key từ Clipboard & Lưu
                </button>
                {keyState.hasDeepSeek && (
                  <button className="btn" onClick={() => saveApiKeyQuick('deepseek', '')}>
                    Xoá key
                  </button>
                )}
              </div>
            </div>

            {/* 3. Google Gemini */}
            <div className="provider-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <b style={{ color: 'var(--purple)', fontSize: 13.5 }}>🟣 Google Gemini (Có gói Free Tier · Hỗ trợ Vision)</b>
                <span className="tag-pill">{keyState.hasGemini ? `Đã lưu: ${keyState.maskedGemini}` : 'Chưa nhập key'}</span>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <select
                  className="select-pill"
                  value={geminiModel}
                  onChange={(e) => {
                    setGeminiModel(e.target.value);
                    persist({ geminiModel: e.target.value });
                  }}
                >
                  {GEMINI_MODELS.map((m) => (
                    <option key={m} value={m}>
                      Model: {m}
                    </option>
                  ))}
                </select>
                <button
                  className="btn"
                  onClick={async () => {
                    const clip = await window.fcxpAPI.readClipboard();
                    if (clip) await saveApiKeyQuick('gemini', clip);
                  }}
                >
                  📋 Dán API Key từ Clipboard & Lưu
                </button>
                {keyState.hasGemini && (
                  <button className="btn" onClick={() => saveApiKeyQuick('gemini', '')}>
                    Xoá key
                  </button>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button className="btn btn-gold" onClick={() => setShowAISettings(false)}>
                Hoàn tất
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ================= OTA AUTO-UPDATER & REMOTE CONFIG MODAL ================= */}
      {showUpdateModal && (
        <div className="modal-backdrop" onClick={() => setShowUpdateModal(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <h3 style={{ fontSize: 16.5, fontWeight: 800, color: 'var(--gold)' }}>
                🔄 Cập nhật trực tiếp TNDP x FCXPVN x Multiplysound (OTA)
              </h3>
              <button className="icon-btn" onClick={() => setShowUpdateModal(false)}>
                ✕
              </button>
            </div>

            <div className="provider-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>Phiên bản hiện tại: v{boot?.version || '1.5.0'}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    Nguồn phát hành chính thức: github.com/{boot?.githubRepo || 'ntvmedia35/tndp-x-fcxpvn-x-multiplysound'}
                  </div>
                </div>
                <button
                  className="btn"
                  disabled={isCheckingUpdate}
                  onClick={async () => {
                    setIsCheckingUpdate(true);
                    setUpdateCheckStatus({ kind: 'info', text: '⏳ Đang kết nối GitHub kiểm tra bản cập nhật…' });
                    try {
                      const res = await window.fcxpAPI.checkForUpdates();
                      if (res.hasUpdate && res.release) {
                        setAvailableUpdate(res.release);
                        setUpdateCheckStatus({
                          kind: 'ok',
                          text: `🎉 Đã tìm thấy bản mới v${res.release.version}! Bấm nút xanh bên dưới để cập nhật tự động.`,
                        });
                      } else if (res.noReleasesYet) {
                        setUpdateCheckStatus({
                          kind: 'warn',
                          text: `ℹ️ Trên github.com/${boot?.githubRepo || 'dongythuanthien2023-creator/MultyflySound'} hiện chưa có bản Release nào được đăng (hoặc GitHub Actions chưa bật). Hãy đăng bản .exe vào mục Releases hoặc bật Actions trên GitHub!`,
                        });
                      } else {
                        setUpdateCheckStatus({
                          kind: 'ok',
                          text: `✅ Bạn đang dùng phiên bản mới nhất (v${res.currentVersion})!`,
                        });
                      }
                    } catch (err) {
                      setUpdateCheckStatus({
                        kind: 'err',
                        text: `⚠️ Không kiểm tra được: ${(err as Error).message}`,
                      });
                    } finally {
                      setIsCheckingUpdate(false);
                    }
                  }}
                >
                  {isCheckingUpdate ? '⏳ Đang kiểm tra…' : '🔍 Kiểm tra ngay'}
                </button>
              </div>

              {updateCheckStatus && (
                <div
                  style={{
                    marginTop: 8,
                    padding: '8px 10px',
                    borderRadius: 8,
                    fontSize: 12,
                    lineHeight: 1.45,
                    background:
                      updateCheckStatus.kind === 'err'
                        ? 'rgba(255, 107, 107, 0.12)'
                        : updateCheckStatus.kind === 'warn'
                        ? 'rgba(237, 189, 107, 0.1)'
                        : updateCheckStatus.kind === 'ok'
                        ? 'rgba(41, 209, 158, 0.1)'
                        : 'var(--bg-input)',
                    border:
                      updateCheckStatus.kind === 'err'
                        ? '1px solid rgba(255, 107, 107, 0.4)'
                        : updateCheckStatus.kind === 'warn'
                        ? '1px solid rgba(237, 189, 107, 0.35)'
                        : updateCheckStatus.kind === 'ok'
                        ? '1px solid rgba(41, 209, 158, 0.35)'
                        : '1px solid var(--border-subtle)',
                    color:
                      updateCheckStatus.kind === 'err'
                        ? '#ff9b9b'
                        : updateCheckStatus.kind === 'warn'
                        ? 'var(--gold-bright)'
                        : updateCheckStatus.kind === 'ok'
                        ? 'var(--emerald)'
                        : 'var(--text-secondary)',
                  }}
                >
                  <div>{updateCheckStatus.text}</div>
                  {updateCheckStatus.kind === 'warn' && (
                    <div style={{ display: 'flex', gap: 8, marginTop: 7, flexWrap: 'wrap' }}>
                      <button
                        className="btn"
                        style={{ padding: '4px 10px', fontSize: 11.5 }}
                        onClick={() =>
                          window.fcxpAPI.openExternal(
                            `https://github.com/${boot?.githubRepo || 'dongythuanthien2023-creator/MultyflySound'}/releases`
                          )
                        }
                      >
                        🌐 Mở trang GitHub Releases
                      </button>
                      <button
                        className="btn"
                        style={{ padding: '4px 10px', fontSize: 11.5 }}
                        onClick={() =>
                          window.fcxpAPI.openExternal(
                            `https://github.com/${boot?.githubRepo || 'dongythuanthien2023-creator/MultyflySound'}/actions`
                          )
                        }
                      >
                        ⚙️ Mở GitHub Actions
                      </button>
                    </div>
                  )}
                </div>
              )}

              {availableUpdate && (
                <div style={{ marginTop: 8, padding: 10, borderRadius: 8, background: 'rgba(41,209,158,0.1)', border: '1px solid rgba(41,209,158,0.35)' }}>
                  <div style={{ fontWeight: 700, color: 'var(--emerald)' }}>
                    🎉 Có bản cập nhật mới v{availableUpdate.version} ({availableUpdate.asset_name})
                  </div>
                  {availableUpdate.notes && (
                    <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4, whiteSpace: 'pre-wrap' }}>
                      {availableUpdate.notes}
                    </div>
                  )}
                  {updateProgress ? (
                    <div style={{ marginTop: 8 }}>
                      <div style={{ fontSize: 11.5, marginBottom: 4 }}>
                        {updateProgress.stage} ({updateProgress.percent}%)
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${updateProgress.percent}%` }} />
                      </div>
                    </div>
                  ) : (
                    <button
                      className="btn btn-emerald"
                      style={{ marginTop: 8 }}
                      onClick={async () => {
                        try {
                          await window.fcxpAPI.installUpdate(
                            availableUpdate.download_url,
                            availableUpdate.asset_name,
                            availableUpdate.sha256
                          );
                        } catch (err) {
                          setUpdateProgress(null);
                          showToast(`Lỗi cập nhật: ${(err as Error).message}`);
                        }
                      }}
                    >
                      ⬇️ Cập nhật tự động 1 chạm & Khởi động lại
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="provider-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>☁️ Cấu hình AI & Preset đám mây (Hot Remote Config)</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
                    Tự động nhận danh sách Model AI mới, Preset soạn nhạc mới và luật phân loại SFX mà không cần cài lại app (v{remoteConfig.config_version}).
                  </div>
                </div>
                <button
                  className="btn"
                  onClick={async () => {
                    try {
                      const rc = await window.fcxpAPI.syncRemoteConfig();
                      setRemoteConfig(rc);
                      showToast(`✓ Đã đồng bộ cấu hình AI đám mây (v${rc.config_version})!`);
                    } catch (err) {
                      showToast(`Lỗi đồng bộ: ${(err as Error).message}`);
                    }
                  }}
                >
                  🔄 Đồng bộ ngay
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(<App />);
}
