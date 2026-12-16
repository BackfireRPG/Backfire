// Entry point of the single-file program, built by `npm run release`:
//   ./backfire [--data <folder>] [--port <number>]
// The file is a copy of Node with the bundled server, the built web app and mediasoup's video
// worker inside. The worker is a program of its own and the web app is served from files, so both
// are unpacked once into a cache folder named after this build; then the server starts as usual.
// The cache can be deleted at any time: the next start unpacks it again.

import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join } from 'node:path';
import { getAsset, getRawAsset } from 'node:sea';

/** Written by scripts/release.ts: this build's name and the files packed into it. */
interface Packed {
  build: string;
  worker: string;
  files: string[];
}

function cacheDir(): string {
  if (process.env.BACKFIRE_CACHE) return process.env.BACKFIRE_CACHE;
  const home = homedir();
  if (platform() === 'win32') return join(process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'Backfire', 'Cache');
  if (platform() === 'darwin') return join(home, 'Library', 'Caches', 'Backfire');
  return join(process.env.XDG_CACHE_HOME || join(home, '.cache'), 'Backfire');
}

const packed = JSON.parse(getAsset('packed.json', 'utf8')) as Packed;

function unpack(): string {
  const dir = join(cacheDir(), packed.build);
  if (existsSync(join(dir, '.complete'))) return dir;

  // Unpack beside the final folder and rename it into place, so a start that was cut short never
  // leaves a half-written folder that looks finished.
  const tmp = `${dir}.${process.pid}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  for (const file of packed.files) {
    const target = join(tmp, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, new Uint8Array(getRawAsset(file)));
  }
  chmodSync(join(tmp, packed.worker), 0o755);
  writeFileSync(join(tmp, '.complete'), packed.build + '\n');
  if (existsSync(dir) && !existsSync(join(dir, '.complete'))) rmSync(dir, { recursive: true, force: true }); // left half-done
  try {
    renameSync(tmp, dir);
  } catch (err) {
    // Another copy of this build started at the same moment and got there first.
    rmSync(tmp, { recursive: true, force: true });
    if (!existsSync(join(dir, '.complete'))) throw err;
  }
  return dir;
}

let dir: string;
try {
  dir = unpack();
} catch (err) {
  console.error(`Backfire couldn't unpack itself into ${cacheDir()}:\n  ${(err as Error).message}\nSet BACKFIRE_CACHE to a folder it may write to.`);
  process.exit(1);
}
// mediasoup reads this when it is first loaded, which happens only inside main.ts.
process.env.MEDIASOUP_WORKER_BIN = join(dir, packed.worker);
process.env.BACKFIRE_WEB ??= join(dir, 'web');

void import('./main.ts');
