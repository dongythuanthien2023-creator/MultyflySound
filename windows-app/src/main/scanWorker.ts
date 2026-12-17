import * as fs from 'fs';
import * as path from 'path';
import { parentPort, workerData } from 'worker_threads';
import { analyzeWavBuffer } from '../core/audioEar';
import { anyPath, AudioProfile, MusicalKey, RemoteSFXRule, SoundItem } from '../core/models';
import { FileMetaCache, ScanCacheStats, scanLibrary, scanPersonalFolder } from '../core/scanner';

interface ScanWorkerInput {
  rootPath: string;
  personalRoots: string[];
  extraRules?: RemoteSFXRule[];
  earCachePath?: string;
  metaCachePath?: string;
  /** Max uncached WAVs to PCM-analyze in this pass (low during background boot so app stays ultra-snappy!) */
  earBudget?: number;
}

interface ScanWorkerOutput {
  mainExists: boolean;
  items: SoundItem[];
  cacheHits: number;
  cacheMisses: number;
}

interface EarCacheEntry {
  profile: AudioProfile;
  detectedKey?: MusicalKey;
  detectedBpm?: number;
}

const input = workerData as ScanWorkerInput;

function loadJsonFile<T>(filePath: string | undefined, fallback: T): T {
  if (!filePath) return fallback;
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
    }
  } catch {}
  return fallback;
}

function saveJsonFile(filePath: string | undefined, data: unknown): void {
  if (!filePath) return;
  try {
    fs.writeFileSync(filePath, JSON.stringify(data), 'utf8');
  } catch {}
}

function itemPriority(it: SoundItem): number {
  const c = it.category.toLowerCase();
  if (it.id.startsWith('my:') && Object.keys(it.variants).length === 0 && it.duration >= 3.5) return 0;
  if (c.includes('riser') || c.includes('swell') || c.includes('whoosh') || c.includes('transition')) return 1;
  if (c.includes('hit') || c.includes('boom')) return 2;
  if (c.includes('melod') || c.includes('riff') || c.includes('story') || c.includes('progression')) return 3;
  if (c.includes('pad') || c.includes('drone') || c.includes('rhythm') || c.includes('drum')) return 4;
  return 5;
}

function enrichWithAudioEar(
  items: SoundItem[],
  metaCache: FileMetaCache,
  cachePath?: string,
  maxBudget = 24
): void {
  const cache = loadJsonFile<Record<string, EarCacheEntry>>(cachePath, {});
  let dirty = false;

  // Pass 1: apply cached acoustic profiles & personal keys using size/mtime ALREADY fetched in metaCache (0 extra statSync!)
  const uncached: Array<{ item: SoundItem; samplePath: string; cacheKey: string; detectKeyBpm: boolean }> = [];
  for (const it of items) {
    const samplePath = anyPath(it);
    if (!samplePath || path.extname(samplePath).toLowerCase() !== '.wav') continue;

    let size = 0;
    let mtime = 0;
    const metaHit = metaCache[samplePath.toLowerCase()];
    if (metaHit) {
      size = metaHit[0];
      mtime = metaHit[1];
    } else {
      try {
        const st = fs.statSync(samplePath);
        size = st.size;
        mtime = Math.round(st.mtimeMs);
      } catch {
        continue;
      }
    }

    const cacheKey = `${samplePath.toLowerCase()}|${size}|${mtime}`;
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
    } else if (maxBudget > 0 && size <= 24 * 1024 * 1024) {
      uncached.push({ item: it, samplePath, cacheKey, detectKeyBpm: isPersonalNeedsKey });
    }
  }

  // Pass 2: analyze a small priority budget of uncached WAVs so disk I/O stays light
  if (maxBudget > 0 && uncached.length > 0) {
    uncached.sort((a, b) => itemPriority(a.item) - itemPriority(b.item));
    const budget = Math.min(maxBudget, uncached.length);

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
  }

  if (dirty) {
    saveJsonFile(cachePath, cache);
  }
}

try {
  const metaCache = loadJsonFile<FileMetaCache>(input.metaCachePath, {});
  const stats: ScanCacheStats = { hits: 0, misses: 0 };

  const mainExists = !!input.rootPath && fs.existsSync(input.rootPath);
  const items: SoundItem[] = mainExists ? scanLibrary(input.rootPath, metaCache, stats) : [];

  for (const p of input.personalRoots || []) {
    if (p && fs.existsSync(p)) {
      items.push(...scanPersonalFolder(p, input.extraRules, metaCache, stats));
    }
  }

  if (stats.misses > 0) {
    saveJsonFile(input.metaCachePath, metaCache);
  }

  enrichWithAudioEar(items, metaCache, input.earCachePath, input.earBudget ?? 24);

  const result: ScanWorkerOutput = {
    mainExists,
    items,
    cacheHits: stats.hits,
    cacheMisses: stats.misses,
  };
  parentPort?.postMessage({ ok: true, result });
} catch (err) {
  parentPort?.postMessage({ ok: false, error: (err as Error)?.message || String(err) });
}
