import * as fs from 'fs';
import { parentPort, workerData } from 'worker_threads';
import { RemoteSFXRule, SoundItem } from '../core/models';
import { scanLibrary, scanPersonalFolder } from '../core/scanner';

interface ScanWorkerInput {
  rootPath: string;
  personalRoots: string[];
  extraRules?: RemoteSFXRule[];
}

interface ScanWorkerOutput {
  mainExists: boolean;
  items: SoundItem[];
}

const input = workerData as ScanWorkerInput;

try {
  const mainExists = !!input.rootPath && fs.existsSync(input.rootPath);
  const items: SoundItem[] = mainExists ? scanLibrary(input.rootPath) : [];

  for (const p of input.personalRoots || []) {
    if (p && fs.existsSync(p)) {
      items.push(...scanPersonalFolder(p, input.extraRules));
    }
  }

  const result: ScanWorkerOutput = { mainExists, items };
  parentPort?.postMessage({ ok: true, result });
} catch (err) {
  parentPort?.postMessage({ ok: false, error: (err as Error)?.message || String(err) });
}
