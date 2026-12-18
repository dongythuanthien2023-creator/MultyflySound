import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  net,
  protocol,
  shell,
} from 'electron';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import { pathToFileURL } from 'url';
import { Worker } from 'worker_threads';
import AdmZip from 'adm-zip';
import { scanLibrary, scanPersonalFolder } from '../core/scanner';
import { analyzeMonoSamples } from '../core/keyDetector';
import { composeOfflineMusic, composeOfflineVideoSFX, normalizeDeepSeekKey, normalizeOpenAIKey } from '../core/composer';
import { buildFCPXML } from '../core/fcpxml';
import { ReleaseManifest, RemoteConfig, RemoteSFXRule, SoundItem, VideoAnalysis } from '../core/models';

const DEFAULT_GITHUB_REPO = 'dongythuanthien2023-creator/MultyflySound';

const DROPBOX_LIBRARY_URL =
  'https://www.dropbox.com/scl/fo/x7ndrzqnxi4uiz7d2x65d/ANbvfmSrHQKRP1kUSYkmgvk?rlkey=xsv5a65b0ffw4zum3pgpl8to2&st=tgqk1ucd&dl=0';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'fcxp',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      bypassCSP: true,
    },
  },
]);

const isSnapshot = process.argv.includes('--snapshot');
const isSelfTest = process.argv.includes('--selftest');

function getAppRoot(): string {
  return path.resolve(__dirname, '..');
}

function getUserDataDir(): string {
  if (isSnapshot || isSelfTest) {
    const tmp = path.join(os.tmpdir(), 'tndp-fcxpvn-multiplysound-test');
    fs.mkdirSync(tmp, { recursive: true });
    return tmp;
  }
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readBundledJson<T>(fileName: string, fallback: T): T {
  try {
    const p = path.join(getAppRoot(), fileName);
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8')) as T;
    }
  } catch {}
  return fallback;
}

function getSettingsPath(): string {
  return path.join(getUserDataDir(), 'settings.json');
}

function getSecretsPath(): string {
  return path.join(getUserDataDir(), 'secrets.json');
}

function getRemoteConfigCachePath(): string {
  return path.join(getUserDataDir(), 'remote_config_cache.json');
}

function getLibraryCachePath(): string {
  return path.join(getUserDataDir(), 'library_index_cache.json');
}

function getFileMetaCachePath(): string {
  return path.join(getUserDataDir(), 'file_meta_cache.json');
}

function getAudioEarCachePath(): string {
  return path.join(getUserDataDir(), 'audio_ear_cache.json');
}

interface LibraryCacheFile {
  schemaVersion: number;
  rootPath: string;
  personalRoots: string[];
  mainExists: boolean;
  items: SoundItem[];
  fingerprint?: string;
  savedAt: number;
}

function computeLibraryFingerprint(mainExists: boolean, items: SoundItem[]): string {
  let variantTotal = 0;
  let durSum = 0;
  let profileCount = 0;
  let voiceCount = 0;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    variantTotal += Object.keys(it.variants || {}).length;
    durSum += Math.round((it.duration || 0) * 10);
    if (it.profile) profileCount++;
    if (it.hasHumanVoice) voiceCount++;
  }
  const firstId = items[0]?.id || '';
  const midId = items[Math.floor(items.length / 2)]?.id || '';
  const lastId = items[items.length - 1]?.id || '';
  return `${mainExists ? 1 : 0}|${items.length}|${variantTotal}|${durSum}|${profileCount}|${voiceCount}|${firstId}|${midId}|${lastId}`;
}

let lastCachedFingerprint = '';

function normalizeRootList(list: string[]): string[] {
  return (list || []).map((p) => path.resolve(p).toLowerCase()).sort();
}

async function loadLibraryCache(
  rootPath: string,
  personalRoots: string[]
): Promise<{ hit: boolean; mainExists: boolean; items: SoundItem[]; fingerprint?: string }> {
  if (isSnapshot || isSelfTest) return { hit: false, mainExists: false, items: [] };
  try {
    const p = getLibraryCachePath();
    if (!fs.existsSync(p)) return { hit: false, mainExists: false, items: [] };
    const raw = await fs.promises.readFile(p, 'utf8');
    const parsed = JSON.parse(raw) as LibraryCacheFile;
    if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.items)) {
      return { hit: false, mainExists: false, items: [] };
    }
    const sameRoot = (parsed.rootPath ? path.resolve(parsed.rootPath).toLowerCase() : '') === (rootPath ? path.resolve(rootPath).toLowerCase() : '');
    const a = normalizeRootList(parsed.personalRoots || []);
    const b = normalizeRootList(personalRoots || []);
    const samePersonal = a.length === b.length && a.every((v, i) => v === b[i]);
    if (!sameRoot || !samePersonal) {
      return { hit: false, mainExists: false, items: [] };
    }
    const fp = parsed.fingerprint || computeLibraryFingerprint(!!parsed.mainExists, parsed.items);
    lastCachedFingerprint = fp;
    return { hit: true, mainExists: !!parsed.mainExists, items: parsed.items, fingerprint: fp };
  } catch {
    return { hit: false, mainExists: false, items: [] };
  }
}

async function saveLibraryCache(
  rootPath: string,
  personalRoots: string[],
  mainExists: boolean,
  items: SoundItem[],
  fingerprint?: string
): Promise<void> {
  if (isSnapshot || isSelfTest) return;
  try {
    const fp = fingerprint || computeLibraryFingerprint(mainExists, items);
    lastCachedFingerprint = fp;
    const payload: LibraryCacheFile = {
      schemaVersion: 1,
      rootPath,
      personalRoots,
      mainExists,
      items,
      fingerprint: fp,
      savedAt: Date.now(),
    };
    await fs.promises.writeFile(getLibraryCachePath(), JSON.stringify(payload), 'utf8');
  } catch {}
}

async function pruneLibraryCachePaths(trashedPaths: string[]): Promise<void> {
  if (isSnapshot || isSelfTest || trashedPaths.length === 0) return;
  try {
    const p = getLibraryCachePath();
    if (!fs.existsSync(p)) return;
    const parsed = JSON.parse(await fs.promises.readFile(p, 'utf8')) as LibraryCacheFile;
    if (!Array.isArray(parsed.items)) return;
    const removed = new Set(trashedPaths.map((fp) => path.resolve(fp).toLowerCase()));
    const nextItems: SoundItem[] = [];
    for (const it of parsed.items) {
      const nextVariants: Record<number, string> = {};
      for (const [k, fp] of Object.entries(it.variants || {})) {
        if (!removed.has(path.resolve(fp).toLowerCase())) {
          nextVariants[Number(k)] = fp;
        }
      }
      const nextSingle = it.singlePath && !removed.has(path.resolve(it.singlePath).toLowerCase()) ? it.singlePath : undefined;
      if (Object.keys(nextVariants).length > 0 || nextSingle) {
        nextItems.push({ ...it, variants: nextVariants, singlePath: nextSingle });
      }
    }
    parsed.items = nextItems;
    parsed.fingerprint = computeLibraryFingerprint(!!parsed.mainExists, nextItems);
    lastCachedFingerprint = parsed.fingerprint;
    parsed.savedAt = Date.now();
    await fs.promises.writeFile(p, JSON.stringify(parsed), 'utf8');
  } catch {}
}

let activeScanWorker: Worker | null = null;
let scanGeneration = 0;

function runScanInWorker(
  rootPath: string,
  personalRoots: string[],
  extraRules?: RemoteSFXRule[],
  earBudget = 24
): Promise<{ mainExists: boolean; items: SoundItem[]; superseded?: boolean }> {
  const myGen = ++scanGeneration;
  if (activeScanWorker) {
    try {
      activeScanWorker.terminate().catch(() => {});
    } catch {}
    activeScanWorker = null;
  }

  const workerFile = path.join(__dirname, 'scanWorker.js');
  if (!fs.existsSync(workerFile)) {
    const mainOk = !!rootPath && fs.existsSync(rootPath);
    const scanned = mainOk ? scanLibrary(rootPath) : [];
    for (const p of personalRoots || []) {
      if (p && fs.existsSync(p)) {
        scanned.push(...scanPersonalFolder(p, extraRules));
      }
    }
    return Promise.resolve({ mainExists: mainOk, items: scanned });
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const earCachePath = isSnapshot || isSelfTest ? undefined : path.join(getUserDataDir(), 'audio_ear_cache.json');
    const metaCachePath = isSnapshot || isSelfTest ? undefined : getFileMetaCachePath();
    const worker = new Worker(workerFile, {
      workerData: { rootPath, personalRoots, extraRules, earCachePath, metaCachePath, earBudget },
    });
    activeScanWorker = worker;

    const finish = (res: { mainExists: boolean; items: SoundItem[]; superseded?: boolean }) => {
      if (settled) return;
      settled = true;
      if (activeScanWorker === worker) activeScanWorker = null;
      resolve(res);
    };

    worker.on('message', (msg: { ok: boolean; result?: { mainExists: boolean; items: SoundItem[] }; error?: string }) => {
      if (myGen !== scanGeneration) {
        finish({ mainExists: false, items: [], superseded: true });
        return;
      }
      if (msg?.ok && msg.result) {
        finish(msg.result);
      } else {
        if (!settled) {
          settled = true;
          if (activeScanWorker === worker) activeScanWorker = null;
          reject(new Error(msg?.error || 'Scan worker failed'));
        }
      }
    });

    worker.on('error', (err) => {
      if (myGen !== scanGeneration) {
        finish({ mainExists: false, items: [], superseded: true });
        return;
      }
      if (!settled) {
        settled = true;
        if (activeScanWorker === worker) activeScanWorker = null;
        reject(err);
      }
    });

    worker.on('exit', () => {
      if (!settled) {
        finish({ mainExists: false, items: [], superseded: true });
      }
    });
  });
}

function loadSettings(): Record<string, unknown> {
  try {
    const p = getSettingsPath();
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {}
  const defaultRoot =
    process.platform === 'win32'
      ? path.join(os.homedir(), 'Music', 'SFX')
      : '/Volumes/Lexar/Tai Nguyen/SFX';
  return {
    rootPath: defaultRoot,
    personalRoots: [],
    hiddenPacks: [],
    hiddenCategories: [],
    hiddenItems: [],
    favorites: [],
    recents: [],
    projectKey: { root: 9, mode: 'minor' },
    relativeMatch: true,
    autoPlayOnSelect: true,
    stackGridBPM: 120,
    stackSnap: true,
    snapToVideoCuts: true,
    aiEngine: 'auto',
    autoPrefer: 'deepseek',
    openAIModel: 'gpt-5-mini',
    openAIBaseURL: '',
    deepSeekModel: 'deepseek-flash',
    deepSeekBaseURL: '',
    deepSeekThinking: false,
    geminiModel: 'gemini-2.5-flash',
    composeSourceMode: 'allBlend',
    composeDisabledPacks: [],
    videoSFXMode: 'sfxOnly',
    videoSFXDensity: 'balanced',
    stack: [],
  };
}

function saveSettings(patch: Record<string, unknown>): Record<string, unknown> {
  const cur = { ...loadSettings(), ...patch };
  if (!isSnapshot && !isSelfTest) {
    fs.writeFileSync(getSettingsPath(), JSON.stringify(cur, null, 2), 'utf8');
  }
  return cur;
}

function loadSecrets(): Record<string, string> {
  try {
    const p = getSecretsPath();
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {}
  return {};
}

function saveSecret(provider: string, rawValue: string): string {
  const secrets = loadSecrets();
  let clean = rawValue.trim().replace(/^["'`]|["'`]$/g, '').replace(/^bearer\s+/i, '').trim();
  if (provider === 'deepseek') clean = normalizeDeepSeekKey(clean);
  if (provider === 'openai') clean = normalizeOpenAIKey(clean);
  if (!clean) delete secrets[provider];
  else secrets[provider] = clean;
  if (!isSnapshot && !isSelfTest) {
    fs.writeFileSync(getSecretsPath(), JSON.stringify(secrets, null, 2), { mode: 0o600 });
  }
  return clean;
}

function loadRemoteConfig(): RemoteConfig {
  try {
    const cache = getRemoteConfigCachePath();
    if (fs.existsSync(cache)) {
      return JSON.parse(fs.readFileSync(cache, 'utf8')) as RemoteConfig;
    }
  } catch {}
  return readBundledJson<RemoteConfig>('remote_config.json', { config_version: 1 });
}

function getFfmpegBinary(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ffPath: string | null = require('ffmpeg-static');
    if (ffPath) {
      const unpacked = ffPath.replace('app.asar', 'app.asar.unpacked');
      if (fs.existsSync(unpacked)) return unpacked;
      if (fs.existsSync(ffPath)) return ffPath;
    }
  } catch {}
  return 'ffmpeg';
}

function createDragIcon(): Electron.NativeImage {
  const iconPng = path.join(getAppRoot(), 'build', 'icon.png');
  if (fs.existsSync(iconPng)) {
    return nativeImage.createFromPath(iconPng).resize({ width: 32, height: 32 });
  }
  return nativeImage.createEmpty();
}

function parseSemVer(v: string): number[] {
  return v
    .trim()
    .replace(/^v/i, '')
    .split('-')[0]
    .split('.')
    .map((n) => parseInt(n.replace(/\D/g, ''), 10) || 0);
}

function isNewerSemVer(remote: string, local: string): boolean {
  const a = parseSemVer(remote);
  const b = parseSemVer(local);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    if (av !== bv) return av > bv;
  }
  return false;
}

// MARK: - Automated Headless Self-Test (--selftest) for Local & Windows CI Verification

async function runCliSelfTest(): Promise<void> {
  console.log('Running TNDP x FCXPVN x Multiplysound Windows/Electron Self-Test...');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fcxp-selftest-'));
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

    // 1. Test Multi-pack + Personal Scanner (Direct + Worker Thread)
    const mainItems = scanLibrary(path.join(tmpRoot, 'MainLib'));
    const personalItems = scanPersonalFolder(userDir);
    if (mainItems.length !== 2) throw new Error(`Expected 2 main items, got ${mainItems.length}`);
    if (personalItems.length !== 3) throw new Error(`Expected 3 personal items, got ${personalItems.length}`);
    const workerScan = await runScanInWorker(path.join(tmpRoot, 'MainLib'), [userDir]);
    if (!workerScan.mainExists || workerScan.items.length !== 5) {
      throw new Error(`Expected worker scan to find 5 items, got ${workerScan.items.length}`);
    }
    console.log('✓ Scanner + Worker Thread OK:', mainItems.length, 'multi-key +', personalItems.length, 'personal items');

    // 2. Test Temperley Chroma FFT Key Detector
    const sr = 11025;
    const mono = new Float32Array(sr * 5);
    for (let i = 0; i < mono.length; i++) {
      const t = i / sr;
      mono[i] =
        0.6 * Math.sin(2 * Math.PI * 220 * t) +
        0.35 * Math.sin(2 * Math.PI * 261.63 * t) +
        0.3 * Math.sin(2 * Math.PI * 329.63 * t);
    }
    const keyRes = analyzeMonoSamples(mono, sr);
    if (keyRes.key.root !== 9) throw new Error(`Expected A (9), got root=${keyRes.key.root}`);
    console.log('✓ Temperley FFT KeyDetector OK:', keyRes.key, 'conf=', keyRes.confidence.toFixed(2));

    // 3. Test Multi-library AI Music Composer
    const allItems = [...mainItems, ...personalItems];
    const musicArr = composeOfflineMusic(
      'Intro 20 giây hành động kịch tính, kết bằng cú hit hiện logo',
      allItems,
      { preferAdded: true }
    );
    if (musicArr.lanes.length < 3) throw new Error('Music composer produced too few lanes');
    if (!musicArr.lanes.some((l) => l.itemID.startsWith('my:'))) {
      throw new Error('Multi-library blend did not include user_added items');
    }
    console.log('✓ Multi-Library Music Composer OK:', musicArr.title, 'lanes=', musicArr.lanes.length);

    // 4. Test Video AI SFX Frame Alignment
    const mockAnalysis: VideoAnalysis = {
      filePath: path.join(tmpRoot, 'demo.mp4'),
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
        { id: 's1', index: 1, start: 0, end: 4, viTags: ['ban đêm'], motion: 0.3, brightness: 0.2, summary: 'Shot 1', keyframeTime: 2 },
        { id: 's2', index: 2, start: 4, end: 9, viTags: ['hành động nhanh'], motion: 0.7, brightness: 0.5, summary: 'Shot 2', keyframeTime: 6.5 },
        { id: 's3', index: 3, start: 9, end: 12, viTags: ['tiêu đề / logo'], motion: 0.1, brightness: 0.3, summary: 'Shot 3', keyframeTime: 10.5 },
      ],
      filmstrip: [],
      dominantViTags: ['ban đêm', 'hành động nhanh'],
      overviewSummary: '3 cảnh quay · 2 điểm cắt',
    };
    const videoArr = composeOfflineVideoSFX(mockAnalysis, allItems, 'sfxAndAmbience', 'balanced', '');
    if (videoArr.lanes.length < 3) throw new Error('Video SFX composer produced too few lanes');
    console.log('✓ Video AI SFX Composer OK: lanes=', videoArr.lanes.length);

    // 5. Test FCPXML 1.9 Exporter (with Windows path URL encoding & Video Spine)
    const xml = buildFCPXML(
      'TNDP x FCXPVN x Multiplysound Windows Test',
      [
        {
          filePath: path.join(userDir, 'Fast Cinematic Whoosh.wav'),
          name: 'Fast Cinematic Whoosh',
          offset: 3.5,
          length: 1.5,
          fileDuration: 1.5,
          volume: 0.8,
          fadeIn: 0.1,
          fadeOut: 0.3,
        },
      ],
      120,
      {
        filePath: mockAnalysis.filePath,
        duration: 12,
        width: 1920,
        height: 1080,
        fps: 30,
        hasAudio: true,
        volume: 0.8,
      }
    );
    if (!xml.includes('<fcpxml version="1.9">') || !xml.includes('ref="v1"')) {
      throw new Error('Invalid FCPXML output');
    }
    console.log('✓ FCPXML 1.9 Video+Audio Spine Exporter OK');

    // 6. Test Key Normalization
    if (normalizeDeepSeekKey('c9b95b1234567890abcdef123456f1b1') !== 'sk-c9b95b1234567890abcdef123456f1b1') {
      throw new Error('DeepSeek 32-hex key fix failed');
    }
    if (normalizeOpenAIKey('OPENAI_API_KEY="sk-proj-AbCdEf1234567890_XyZ987654"') !== 'sk-proj-AbCdEf1234567890_XyZ987654') {
      throw new Error('OpenAI key parse failed');
    }
    console.log('✓ API Key Normalizers (ChatGPT + DeepSeek) OK');
    console.log('ALL SELF-TESTS PASSED!');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

// MARK: - Window Creation & IPC Handlers

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  const isWin = process.platform === 'win32';
  const iconFile = path.join(getAppRoot(), 'build', isWin ? 'icon.ico' : 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1500,
    height: 900,
    minWidth: 1160,
    minHeight: 700,
    title: 'TNDP x FCXPVN x Multiplysound',
    backgroundColor: '#121214',
    icon: fs.existsSync(iconFile) ? iconFile : undefined,
    autoHideMenuBar: true,
    frame: false, // Sleek unified Obsidian-Gold titlebar identical across Windows 10/11 & macOS!
    show: !isSnapshot || process.platform !== 'linux',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const indexHtml = path.join(__dirname, 'index.html');
  const scenarioIdx = process.argv.indexOf('--scenario');
  const scenario = scenarioIdx !== -1 && process.argv[scenarioIdx + 1] ? process.argv[scenarioIdx + 1] : '';
  const query = isSnapshot ? { snapshot: '1', scenario: scenario || 'video' } : undefined;
  mainWindow.loadFile(indexHtml, query ? { query } : undefined);

  if (isSnapshot) {
    const snapIdx = process.argv.indexOf('--snapshot');
    const outPng = process.argv[snapIdx + 1] || path.join(os.tmpdir(), 'fcxp_win_snapshot.png');
    mainWindow.webContents.on('did-finish-load', () => {
      setTimeout(async () => {
        try {
          if (mainWindow) {
            const image = await mainWindow.webContents.capturePage();
            fs.mkdirSync(path.dirname(outPng), { recursive: true });
            fs.writeFileSync(outPng, image.toPNG());
            console.log('Snapshot written:', outPng);
          }
        } catch (err) {
          console.error('Snapshot error:', err);
        }
        app.exit(0);
      }, 2800);
    });
  }
}

app.whenReady().then(async () => {
  if (isSelfTest) {
    try {
      await runCliSelfTest();
      app.exit(0);
    } catch (err) {
      console.error('SELF-TEST FAILED:', err);
      app.exit(1);
    }
    return;
  }

  // Register fcxp://local?path=... media streaming handler
  protocol.handle('fcxp', (request) => {
    try {
      const u = new URL(request.url);
      const fp = u.searchParams.get('path') || '';
      if (!fp || !fs.existsSync(fp)) {
        return new Response('Not found', { status: 404 });
      }
      return net.fetch(pathToFileURL(fp).href, { headers: request.headers });
    } catch {
      return new Response('Bad request', { status: 400 });
    }
  });

  createWindow();
});

app.on('window-all-closed', () => {
  app.quit();
});

// IPC Handlers
ipcMain.on('window-control', (_e, action: 'minimize' | 'maximize' | 'close') => {
  if (!mainWindow) return;
  if (action === 'minimize') mainWindow.minimize();
  else if (action === 'maximize') {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
  } else if (action === 'close') mainWindow.close();
});

ipcMain.handle('get-boot-data', () => {
  const settings = loadSettings();
  const secrets = loadSecrets();
  const updateCfg = readBundledJson('update_config.json', {
    version: app.getVersion() || '1.5.0',
    build: 18,
    github_repo: DEFAULT_GITHUB_REPO,
  });
  const remoteConfig = loadRemoteConfig();
  const mask = (s?: string) => {
    if (!s) return '';
    if (s.length <= 8) return '••••';
    return `${s.slice(0, 7)}••••${s.slice(-4)}`;
  };
  return {
    version: updateCfg.version || app.getVersion() || '1.5.0',
    build: updateCfg.build || 18,
    githubRepo: updateCfg.github_repo || DEFAULT_GITHUB_REPO,
    dropboxLibraryUrl: DROPBOX_LIBRARY_URL,
    settings,
    remoteConfig,
    keys: {
      hasOpenAI: !!secrets.openai,
      maskedOpenAI: mask(secrets.openai),
      hasDeepSeek: !!secrets.deepseek,
      maskedDeepSeek: mask(secrets.deepseek),
      hasGemini: !!secrets.gemini,
      maskedGemini: mask(secrets.gemini),
    },
  };
});

ipcMain.handle('save-settings', (_e, patch: Record<string, unknown>) => saveSettings(patch));
ipcMain.handle('get-secret', (_e, provider: string) => loadSecrets()[provider] || '');
ipcMain.handle('set-secret', (_e, provider: string, value: string) => {
  const clean = saveSecret(provider, value);
  const masked = clean ? (clean.length <= 8 ? '••••' : `${clean.slice(0, 7)}••••${clean.slice(-4)}`) : '';
  return { hasKey: !!clean, masked, clean };
});
ipcMain.handle('read-clipboard', () => clipboard.readText());
ipcMain.handle('write-clipboard', (_e, text: string) => clipboard.writeText(text));

ipcMain.handle('get-cached-library', async (_e, rootPath: string, personalRoots: string[]) => {
  return loadLibraryCache(rootPath, personalRoots);
});

ipcMain.handle('load-audio-ear-cache', async () => {
  if (isSnapshot || isSelfTest) return {};
  try {
    const p = getAudioEarCachePath();
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(await fs.promises.readFile(p, 'utf8')) as {
        schemaVersion?: number;
        entries?: Record<string, unknown>;
      };
      if (parsed && parsed.schemaVersion === 1 && parsed.entries && typeof parsed.entries === 'object') {
        return parsed.entries;
      }
    }
  } catch {}
  return {};
});

ipcMain.handle('save-audio-ear-cache', async (_e, patch: Record<string, unknown>) => {
  if (isSnapshot || isSelfTest || !patch || typeof patch !== 'object') return false;
  try {
    const p = getAudioEarCachePath();
    let existing: Record<string, unknown> = {};
    if (fs.existsSync(p)) {
      try {
        const parsed = JSON.parse(await fs.promises.readFile(p, 'utf8')) as {
          schemaVersion?: number;
          entries?: Record<string, unknown>;
        };
        if (parsed?.schemaVersion === 1 && parsed.entries) existing = parsed.entries;
      } catch {}
    }
    const merged = { ...existing, ...patch };
    const tmp = `${p}.tmp`;
    await fs.promises.writeFile(tmp, JSON.stringify({ schemaVersion: 1, savedAt: Date.now(), entries: merged }), 'utf8');
    await fs.promises.rename(tmp, p);
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle(
  'scan-libraries',
  async (_e, rootPath: string, personalRoots: string[], opts?: { background?: boolean }) => {
    const rc = loadRemoteConfig();
    const isBg = !!opts?.background;
    // Keep background boot scans featherweight (16 WAVs max) vs explicit user rescans (48 WAVs)
    const res = await runScanInWorker(rootPath, personalRoots, rc.extra_sfx_rules, isBg ? 16 : 48);
    if (!res.superseded) {
      const fp = computeLibraryFingerprint(res.mainExists, res.items);
      if (isBg && lastCachedFingerprint && fp === lastCachedFingerprint) {
        // Nothing changed on disk: skip IPC transfer of huge item array + skip rewriting JSON cache!
        return { mainExists: res.mainExists, items: [], unchanged: true };
      }
      void saveLibraryCache(rootPath, personalRoots, res.mainExists, res.items, fp);
    }
    return res;
  }
);

function toLongWinPath(fp: string): string {
  if (process.platform !== 'win32') return fp;
  const resolved = path.resolve(fp);
  if (resolved.startsWith('\\\\?\\')) return resolved;
  if (resolved.length < 248) return resolved;
  if (resolved.startsWith('\\\\')) {
    return '\\\\?\\UNC\\' + resolved.slice(2);
  }
  return '\\\\?\\' + resolved;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function explainTrashError(fp: string, rawError: string): string {
  const lc = rawError.toLowerCase();
  if (process.platform === 'win32' && fp.length >= 250) {
    return `Đường dẫn quá dài (${fp.length} ký tự > giới hạn 260 ký tự của Thùng rác Windows)`;
  }
  if (lc.includes('ebusy') || lc.includes('sharing') || lc.includes('being used')) {
    return 'File đang được mở bởi phần mềm khác (Premiere, CapCut, Explorer…)';
  }
  if (lc.includes('eperm') || lc.includes('eacces') || lc.includes('access is denied')) {
    return 'Không đủ quyền xóa file hoặc file đang bị khóa bảo vệ';
  }
  if (lc.includes('aborted') || lc.includes('cancelled') || lc.includes('canceled')) {
    return 'Thùng rác Windows từ chối file này (có thể do ổ USB/exFAT không có Thùng rác, tên file đặc biệt hoặc file vừa bị khóa tạm)';
  }
  return rawError;
}

ipcMain.handle(
  'trash-files',
  async (_e, filePaths: string[], opts?: { permanentFallback?: boolean }) => {
    const permanentFallback = !!opts?.permanentFallback;
    const unique = Array.from(new Set((filePaths || []).filter(Boolean).map((fp) => path.resolve(fp))));
    const trashed: string[] = [];
    const failed: Array<{ path: string; error: string }> = [];

    for (const fp of unique) {
      const fsPath = toLongWinPath(fp);
      try {
        if (!fs.existsSync(fsPath)) {
          trashed.push(fp);
          continue;
        }
        // Clear Read-Only attribute (common on ZIP/macOS SFX packs)
        await fs.promises.chmod(fsPath, 0o666).catch(() => {});

        let done = false;
        let lastErr = '';

        if (!permanentFallback) {
          // Retry up to 3 times with short backoff so Windows releases any just-closed audio preview handle
          const delays = [0, 160, 340];
          for (let attempt = 0; attempt < delays.length; attempt++) {
            if (delays[attempt] > 0) await sleepMs(delays[attempt]);
            try {
              await shell.trashItem(fp);
              done = true;
              break;
            } catch (err) {
              lastErr = (err as Error)?.message || String(err);
              // Long path (> 255 chars) won't succeed in shell.trashItem on retries; bail immediately so user sees fallback
              if (process.platform === 'win32' && fp.length >= 255) break;
            }
          }
        }

        if (!done && permanentFallback) {
          const delays = [0, 180, 380];
          for (let attempt = 0; attempt < delays.length; attempt++) {
            if (delays[attempt] > 0) await sleepMs(delays[attempt]);
            try {
              await fs.promises.chmod(fsPath, 0o666).catch(() => {});
              await fs.promises.unlink(fsPath);
              done = true;
              break;
            } catch (err) {
              const code = (err as NodeJS.ErrnoException)?.code;
              if (code === 'ENOENT') {
                done = true;
                break;
              }
              lastErr = (err as Error)?.message || String(err);
            }
          }
        }

        if (done) {
          trashed.push(fp);
        } else {
          failed.push({ path: fp, error: explainTrashError(fp, lastErr || 'Operation was aborted') });
        }
      } catch (err) {
        failed.push({ path: fp, error: explainTrashError(fp, (err as Error)?.message || String(err)) });
      }
    }

    if (trashed.length > 0) {
      await pruneLibraryCachePaths(trashed);
    }
    return { trashed, failed };
  }
);

ipcMain.handle('read-file-buffer', async (_e, filePath: string) => {
  const buf = await fs.promises.readFile(filePath);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
});

ipcMain.handle('choose-library-folder', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Chọn thư mục thư viện âm thanh (ví dụ thư mục SFX)',
    properties: ['openDirectory'],
  });
  return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
});

ipcMain.handle('choose-personal-folders', async () => {
  if (!mainWindow) return [];
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Chọn thư mục nhạc hoặc SFX cá nhân để thêm vào Kho của tôi',
    properties: ['openDirectory', 'multiSelections'],
  });
  return res.canceled ? [] : res.filePaths;
});

ipcMain.handle('choose-archives-extract', async () => {
  if (!mainWindow) return null;
  const zRes = await dialog.showOpenDialog(mainWindow, {
    title: 'Chọn các file nén pack âm thanh (.zip)',
    filters: [{ name: 'ZIP Archives', extensions: ['zip'] }],
    properties: ['openFile', 'multiSelections'],
  });
  if (zRes.canceled || zRes.filePaths.length === 0) return null;

  const dRes = await dialog.showOpenDialog(mainWindow, {
    title: 'Chọn thư mục đích để giải nén thư viện',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (dRes.canceled || dRes.filePaths.length === 0) return null;
  const dest = dRes.filePaths[0];

  const logs: string[] = [];
  let ok = 0;
  for (const zf of zRes.filePaths) {
    try {
      const zip = new AdmZip(zf);
      zip.extractAllTo(dest, true);
      ok++;
      logs.push(`✓ Đã giải nén ${path.basename(zf)}`);
    } catch (err) {
      logs.push(`✗ Lỗi ${path.basename(zf)}: ${(err as Error).message}`);
    }
  }
  return { dest, ok, total: zRes.filePaths.length, logs };
});

ipcMain.handle('choose-reference-file', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Chọn bài nhạc nền tham chiếu để dò Tông & BPM',
    filters: [{ name: 'Audio / Video', extensions: ['mp3', 'wav', 'm4a', 'flac', 'ogg', 'mp4', 'mov'] }],
    properties: ['openFile'],
  });
  return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
});

ipcMain.handle('choose-video-file', async () => {
  if (!mainWindow) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Chọn Video để tự động nhận dạng cảnh & dùng AI thêm SFX',
    filters: [{ name: 'Video Files', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'] }],
    properties: ['openFile'],
  });
  return res.canceled || res.filePaths.length === 0 ? null : res.filePaths[0];
});

ipcMain.handle('save-wav-file', async (_e, defaultName: string, bytes: Uint8Array) => {
  if (!mainWindow) return null;
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Xuất bản mix Stack (WAV 24-bit / 48 kHz)',
    defaultPath: defaultName,
    filters: [{ name: 'WAV Audio', extensions: ['wav'] }],
  });
  if (res.canceled || !res.filePath) return null;
  await fs.promises.writeFile(res.filePath, Buffer.from(bytes));
  shell.showItemInFolder(res.filePath);
  return res.filePath;
});

ipcMain.handle(
  'save-fcpxml-file',
  async (
    _e,
    defaultName: string,
    xmlContent: string,
    sidecars?: Array<{ placeholder: string; fileName: string; bytes: Uint8Array }>
  ) => {
    if (!mainWindow) return null;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Xuất Timeline nhiều lớp sang DaVinci Resolve / Premiere / Final Cut Pro (.fcpxml)',
      defaultPath: defaultName,
      filters: [{ name: 'FCPXML 1.9 Timeline', extensions: ['fcpxml', 'xml'] }],
    });
    if (res.canceled || !res.filePath) return null;
    let finalXml = xmlContent;
    if (sidecars && sidecars.length > 0) {
      const baseStem = path.basename(res.filePath, path.extname(res.filePath));
      const sidecarDir = path.join(path.dirname(res.filePath), `${baseStem}_FX`);
      await fs.promises.mkdir(sidecarDir, { recursive: true });
      for (const sc of sidecars) {
        const safeName = sc.fileName.replace(/[<>:"/\\|?*]+/g, '_');
        const dst = path.join(sidecarDir, safeName);
        await fs.promises.writeFile(dst, Buffer.from(sc.bytes));
        const normalized = dst.replace(/\\/g, '/');
        const encoded = normalized
          .split('/')
          .map((seg, i) => (i === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
          .join('/');
        const uri = normalized.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
        finalXml = finalXml.split(sc.placeholder).join(uri);
      }
    }
    await fs.promises.writeFile(res.filePath, finalXml, 'utf8');
    shell.showItemInFolder(res.filePath);
    return res.filePath;
  }
);

ipcMain.handle(
  'export-video-with-sfx',
  async (
    _e,
    opts: {
      videoPath: string;
      defaultName: string;
      wavBytes: Uint8Array | null;
      videoVolume: number;
      videoMuted: boolean;
    }
  ) => {
    if (!mainWindow) return null;
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Xuất Video MP4 đã ghép toàn bộ SFX & Nhạc trong Stack',
      defaultPath: opts.defaultName,
      filters: [{ name: 'MP4 Video', extensions: ['mp4'] }],
    });
    if (res.canceled || !res.filePath) return null;
    const outPath = res.filePath;

    const tmpWav = opts.wavBytes
      ? path.join(os.tmpdir(), `fcxp_mix_${Date.now()}.wav`)
      : null;
    if (tmpWav && opts.wavBytes) {
      await fs.promises.writeFile(tmpWav, Buffer.from(opts.wavBytes));
    }

    try {
      const ffmpeg = getFfmpegBinary();
      const useOrig = !opts.videoMuted && opts.videoVolume > 0.01;
      let args: string[];

      if (tmpWav && useOrig) {
        // Attempt mixing original video audio + SFX WAV; fallback if input video has no audio stream
        args = [
          '-y',
          '-i',
          opts.videoPath,
          '-i',
          tmpWav,
          '-filter_complex',
          `[0:a]volume=${opts.videoVolume.toFixed(2)}[oa];[1:a]volume=1.0[sa];[oa][sa]amix=inputs=2:duration=first:dropout_transition=2[aout]`,
          '-map',
          '0:v:0',
          '-map',
          '[aout]',
          '-c:v',
          'copy',
          '-c:a',
          'aac',
          '-b:a',
          '256k',
          '-shortest',
          outPath,
        ];
      } else if (tmpWav) {
        args = ['-y', '-i', opts.videoPath, '-i', tmpWav, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-shortest', outPath];
      } else {
        args = ['-y', '-i', opts.videoPath, '-c', 'copy', outPath];
      }

      const runFfmpeg = (ffArgs: string[]) =>
        new Promise<void>((resolve, reject) => {
          const proc = spawn(ffmpeg, ffArgs, { windowsHide: true });
          let stderr = '';
          proc.stderr.on('data', (d) => (stderr += d.toString()));
          proc.on('error', reject);
          proc.on('close', (code) => {
            if (code === 0) resolve();
            else reject(new Error(stderr.slice(-300) || `FFmpeg exited with code ${code}`));
          });
        });

      try {
        await runFfmpeg(args);
      } catch {
        // Fallback when source video has no audio track (`0:a` missing)
        if (tmpWav && useOrig) {
          await runFfmpeg(['-y', '-i', opts.videoPath, '-i', tmpWav, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-shortest', outPath]);
        } else {
          throw new Error('Không thể ghép xuất video bằng FFmpeg.');
        }
      }

      shell.showItemInFolder(outPath);
      return outPath;
    } finally {
      if (tmpWav) fs.rmSync(tmpWav, { force: true });
    }
  }
);

ipcMain.handle('export-single-sound', async (_e, srcPath: string) => {
  if (!mainWindow || !fs.existsSync(srcPath)) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Chọn thư mục đích để sao chép file âm thanh (đúng tông hiện tại)',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  const dst = path.join(res.filePaths[0], path.basename(srcPath));
  await fs.promises.copyFile(srcPath, dst);
  shell.showItemInFolder(dst);
  return dst;
});

ipcMain.handle('export-all-keys', async (_e, name: string, paths: string[]) => {
  if (!mainWindow || paths.length === 0) return null;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: `Chọn thư mục để xuất toàn bộ ${paths.length} tông của "${name}"`,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || res.filePaths.length === 0) return null;
  const sub = path.join(res.filePaths[0], name.replace(/[/\\:*?"<>|]/g, '-'));
  fs.mkdirSync(sub, { recursive: true });
  for (const p of paths) {
    if (fs.existsSync(p)) {
      await fs.promises.copyFile(p, path.join(sub, path.basename(p)));
    }
  }
  shell.showItemInFolder(sub);
  return sub;
});

ipcMain.handle('reveal-in-explorer', (_e, filePath: string) => {
  if (filePath && fs.existsSync(filePath)) shell.showItemInFolder(filePath);
});

ipcMain.handle('open-external', (_e, url: string) => shell.openExternal(url));

ipcMain.on('start-native-drag', (event, filePath: string) => {
  if (filePath && fs.existsSync(filePath)) {
    event.sender.startDrag({ file: filePath, icon: createDragIcon() });
  }
});

// MARK: - Solution 1 & 3: OTA Auto-Updater & Hot Remote Config

ipcMain.handle('sync-remote-config', async () => {
  const cfg = readBundledJson('update_config.json', { github_repo: DEFAULT_GITHUB_REPO });
  const repo = cfg.github_repo || DEFAULT_GITHUB_REPO;
  const url = `https://raw.githubusercontent.com/${repo}/main/remote_config.json`;
  const resp = await net.fetch(url, { cache: 'no-store' });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const parsed = (await resp.json()) as RemoteConfig;
  if (!isSnapshot && !isSelfTest) {
    fs.writeFileSync(getRemoteConfigCachePath(), JSON.stringify(parsed, null, 2), 'utf8');
  }
  return parsed;
});

ipcMain.handle(
  'check-for-updates',
  async (): Promise<{ hasUpdate: boolean; currentVersion: string; release?: ReleaseManifest; noReleasesYet?: boolean }> => {
    const cfg = readBundledJson('update_config.json', {
      version: app.getVersion() || '1.5.0',
      github_repo: DEFAULT_GITHUB_REPO,
    });
    const currentVersion = cfg.version || app.getVersion() || '1.5.0';
    const repo = cfg.github_repo || DEFAULT_GITHUB_REPO;
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': `TNDPxFCXPVNxMultiplysound-Windows/${currentVersion}`,
    };

    let json: Record<string, unknown> | null = null;
    const resp = await net.fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers });
    if (resp.ok) {
      json = (await resp.json()) as Record<string, unknown>;
    } else if (resp.status === 404) {
      // Fallback: check /releases list (in case only prereleases exist, or 0 releases published yet)
      const listResp = await net.fetch(`https://api.github.com/repos/${repo}/releases?per_page=3`, { headers });
      if (listResp.ok) {
        const list = (await listResp.json()) as Array<Record<string, unknown>>;
        if (Array.isArray(list) && list.length > 0) {
          json = list[0];
        } else {
          return { hasUpdate: false, currentVersion, noReleasesYet: true };
        }
      } else if (listResp.status === 404) {
        return { hasUpdate: false, currentVersion, noReleasesYet: true };
      } else {
        throw new Error(`GitHub API HTTP ${listResp.status}`);
      }
    } else {
      throw new Error(`GitHub API HTTP ${resp.status}`);
    }

    if (!json) {
      return { hasUpdate: false, currentVersion, noReleasesYet: true };
    }
    const tag = String(json.tag_name || '1.0.0').replace(/^v/i, '');
    const assets = (json.assets as Array<Record<string, unknown>>) || [];

    const isWin = process.platform === 'win32';
    const preferredAsset =
      assets.find((a) => {
        const n = String(a.name || '').toLowerCase();
        return isWin ? n.endsWith('.exe') && n.includes('setup') : n.endsWith('.zip') && n.includes('app');
      }) ||
      assets.find((a) => {
        const n = String(a.name || '').toLowerCase();
        return isWin ? n.endsWith('.exe') : n.endsWith('.zip');
      });

    if (!preferredAsset) {
      return { hasUpdate: false, currentVersion };
    }

    let sha256: string | undefined;
    const digest = String(preferredAsset.digest || '');
    if (digest.toLowerCase().startsWith('sha256:')) {
      sha256 = digest.slice(7).toLowerCase();
    }

    const release: ReleaseManifest = {
      version: tag,
      published_at: String(json.published_at || '').slice(0, 10),
      notes: String(json.body || ''),
      download_url: String(preferredAsset.browser_download_url || ''),
      asset_name: String(preferredAsset.name || 'update.exe'),
      sha256,
      size_bytes: Number(preferredAsset.size || 0),
    };

    return {
      hasUpdate: isNewerSemVer(tag, currentVersion),
      currentVersion,
      release,
    };
  }
);

ipcMain.handle('install-update', async (_e, downloadUrl: string, assetName: string, expectedSha256?: string) => {
  const destPath = path.join(os.tmpdir(), `fcxp_update_${Date.now()}_${assetName}`);
  mainWindow?.webContents.send('update-progress', { stage: 'Đang tải bản cập nhật…', percent: 5 });

  const resp = await net.fetch(downloadUrl);
  if (!resp.ok || !resp.body) throw new Error(`Tải thất bại (HTTP ${resp.status})`);
  const total = Number(resp.headers.get('content-length') || 0);

  const hash = crypto.createHash('sha256');
  const fileStream = fs.createWriteStream(destPath);
  const reader = resp.body.getReader();
  let received = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      const chunk = Buffer.from(value);
      hash.update(chunk);
      fileStream.write(chunk);
      received += chunk.length;
      if (total > 0) {
        mainWindow?.webContents.send('update-progress', {
          stage: 'Đang tải bản cập nhật…',
          percent: Math.min(95, Math.round((received / total) * 95)),
        });
      }
    }
  }
  await new Promise<void>((resolve) => fileStream.end(resolve));

  if (expectedSha256 && expectedSha256.length === 64) {
    mainWindow?.webContents.send('update-progress', { stage: 'Đang kiểm tra mã SHA-256…', percent: 97 });
    const actual = hash.digest('hex').toLowerCase();
    if (actual !== expectedSha256.toLowerCase()) {
      fs.rmSync(destPath, { force: true });
      throw new Error('Mã bảo mật SHA-256 không khớp! Đã huỷ cập nhật để bảo vệ ứng dụng.');
    }
  }

  mainWindow?.webContents.send('update-progress', { stage: 'Đang khởi chạy bộ nâng cấp…', percent: 100 });

  if (process.platform === 'win32' && destPath.toLowerCase().endsWith('.exe')) {
    const isSetup = assetName.toLowerCase().includes('setup');
    const child = spawn(destPath, isSetup ? ['/S'] : [], {
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    setTimeout(() => app.quit(), 400);
    return true;
  } else {
    shell.showItemInFolder(destPath);
    return true;
  }
});
