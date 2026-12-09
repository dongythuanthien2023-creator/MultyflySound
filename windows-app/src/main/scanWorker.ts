import * as fs from 'fs';
import * as path from 'path';
import { parentPort, workerData } from 'worker_threads';
import { analyzeWavBuffer } from '../core/audioEar';
import { anyPath, AudioProfile, MusicalKey, RemoteSFXRule, SoundItem } from '../core/models';
import { scanLibrary, scanPersonalFolder } from '../core/scanner';

interface ScanWorkerInput {
  rootPath: string;
  personalRoots: string[];
  extraRules?: RemoteSFXRule[];
  earCachePath?: string;
}

interface ScanWorkerOutput {
  mainExists: boolean;
  items: SoundItem[];
}

interface EarCacheEntry {
  profile: AudioProfile;
  detectedKey?: MusicalKey;
  detectedBpm?: number;
}

const input = workerData as ScanWorkerInput;

function loadEarCache(cachePath?: string): Record<string, EarCacheEntry> {
  if (!cachePath) return {};
  try {
    if (fs.existsSync(cachePath)) {
      return JSON.parse(fs.readFileSync(cachePath, 'utf8')) as Record<string, EarCacheEntry>;
    }
  } catch {}
  return {};
}

function saveEarCache(cachePath: string | undefined, cache: Record<string, EarCacheEntry>): void {
  if (!cachePath) return;
  try {
    fs.writeFileSync(cachePath, JSON.stringify(cache), 'utf8');
  } catch {}
}

function itemPriority(it: SoundItem): number {
  const c = it.category.toLowerCase();
  // Highest priority: personal tonal items without key/bpm, then risers & transitions (need exact peakTime!)
  if (it.id.startsWith('my:') && Object.keys(it.variants).length === 0 && it.duration >= 3.5) return 0;
  if (c.includes('riser') || c.includes('swell') || c.includes('whoosh') || c.includes('transition')) return 1;
  if (c.includes('hit') || c.includes('boom')) return 2;
  if (c.includes('melod') || c.includes('riff') || c.includes('story') || c.includes('progression')) return 3;
  if (c.includes('pad') || c.includes('drone') || c.includes('rhythm') || c.includes('drum')) return 4;
  return 5;
}

function enrichWithAudioEar(items: SoundItem[], cachePath?: string): void {
  const cache = loadEarCache(cachePath);
  let dirty = false;

  // Pass 1: apply cached acoustic profiles & personal keys immediately
  const uncached: Array<{ item: SoundItem; samplePath: string; cacheKey: string; detectKeyBpm: boolean }> = [];
  for (const it of items) {
    const samplePath = anyPath(it);
    if (!samplePath || path.extname(samplePath).toLowerCase() !== '.wav') continue;
    let st: fs.Stats;
    try {
      st = fs.statSync(samplePath);
    } catch {
      continue;
    }
    const cacheKey = `${samplePath.toLowerCase()}|${st.size}|${Math.round(st.mtimeMs)}`;
    const isPersonalNeedsKey =
      it.id.startsWith('my:') &&
      Object.keys(it.variants).length === 0 &&
      it.duration >= 3.5 &&
      it.duration <= 300 &&
      ['Music', 'Drones', 'Rhythms', 'Drums'].includes(it.category);

    const hit = cache[cacheKey];
    if (hit) {
      it.profile = hit.profile;
      if (isPersonalNeedsKey) {
        if (hit.detectedKey && ['Music', 'Drones', 'Rhythms'].includes(it.category)) {
          it.tonality = hit.detectedKey.mode === 'minor' ? 'minor' : 'major';
          it.variants = { [hit.detectedKey.root]: samplePath };
          it.singlePath = undefined;
        }
        if (!it.bpm && hit.detectedBpm) it.bpm = hit.detectedBpm;
      }
    } else if (st.size <= 32 * 1024 * 1024) {
      uncached.push({ item: it, samplePath, cacheKey, detectKeyBpm: isPersonalNeedsKey });
    }
  }

  // Pass 2: analyze up to 140 priority uncached WAVs per scan (fast ~0.4–1.2s total in worker thread)
  uncached.sort((a, b) => itemPriority(a.item) - itemPriority(b.item));
  const budget = Math.min(140, uncached.length);

  for (let i = 0; i < budget; i++) {
    const job = uncached[i];
    try {
      const buf = fs.readFileSync(job.samplePath);
      const res = analyzeWavBuffer(buf, { detectKeyBpm: job.detectKeyBpm });
      if (!res) continue;
      job.item.profile = res.profile;
      if (job.detectKeyBpm) {
        if (res.detectedKey && ['Music', 'Drones', 'Rhythms'].includes(job.item.category)) {
          job.item.tonality = res.detectedKey.mode === 'minor' ? 'minor' : 'major';
          job.item.variants = { [res.detectedKey.root]: job.samplePath };
          job.item.singlePath = undefined;
        }
        if (!job.item.bpm && res.detectedBpm) {
          job.item.bpm = res.detectedBpm;
        }
      }
      cache[job.cacheKey] = res;
      dirty = true;
    } catch {}
  }

  if (dirty) {
    saveEarCache(cachePath, cache);
  }
}

try {
  const mainExists = !!input.rootPath && fs.existsSync(input.rootPath);
  const items: SoundItem[] = mainExists ? scanLibrary(input.rootPath) : [];

  for (const p of input.personalRoots || []) {
    if (p && fs.existsSync(p)) {
      items.push(...scanPersonalFolder(p, input.extraRules));
    }
  }

  enrichWithAudioEar(items, input.earCachePath);

  const result: ScanWorkerOutput = { mainExists, items };
  parentPort?.postMessage({ ok: true, result });
} catch (err) {
  parentPort?.postMessage({ ok: false, error: (err as Error)?.message || String(err) });
}
