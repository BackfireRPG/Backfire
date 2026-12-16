// Builds the release:
//  - dist/backfire/: the server bundled into main.js, the built web app (web/) and mediasoup with
//    the video worker npm installed for this computer. Runs on an installed Node. The Docker image
//    runs this folder.
//  - For Linux and Windows (x64) each:
//    - dist/backfire-<version>-<target>.tar.gz or .zip: that folder with mediasoup's prebuilt worker
//      for the target, for running with an installed Node;
//    - dist/backfire-<version>-<target>[.exe]: one program file with Node itself inside, run like a
//      Minecraft server (Node's "single executable applications"; entry point apps/server/src/exe.ts).
//
//   npm run release                    everything (on Linux x64; needs tar, unzip and zip)
//   npm run release -- --no-archive    the folder only (the Dockerfile uses this)
//
// Nothing from any playset is in it: cards only ever come from PDFs the host imports into their
// own data folder. The script checks that no PDF or card image slipped in.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { arch, platform } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

/** A system the archives and programs are built for. */
interface Target {
  /** In the file names. */
  name: string;
  /** Node's name for it, in nodejs.org's file names. */
  node: string;
  /** mediasoup's name for its prebuilt worker. The Linux one is mediasoup's "kernel6" build, which
   * needs glibc 2.34 or newer (Ubuntu 22.04, Debian 12), so it runs on more systems. */
  prebuilt: string;
  worker: string;
  exe: '' | '.exe';
  archive: 'tar.gz' | 'zip';
}
const TARGETS: Target[] = [
  { name: 'linux-x64', node: 'linux-x64', prebuilt: 'linux-x64-kernel6', worker: 'mediasoup-worker', exe: '', archive: 'tar.gz' },
  { name: 'windows-x64', node: 'win-x64', prebuilt: 'win32-x64', worker: 'mediasoup-worker.exe', exe: '.exe', archive: 'zip' },
];
const HOST = TARGETS[0];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string; engines: Record<string, string> };
const dist = join(root, 'dist');
const cache = join(dist, '.cache');
const out = join(dist, 'backfire');
const archive = !process.argv.includes('--no-archive');
const run = (cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) =>
  execFileSync(cmd, args, { cwd, stdio: 'inherit', env: env ?? process.env });
const mb = (file: string) => `${(statSync(file).size / 1e6).toFixed(1)} MB`;

if (archive && (platform() !== 'linux' || arch() !== 'x64')) throw new Error('The archives and programs are built on Linux x64 so far: use --no-archive elsewhere.');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

console.log('Building the web app…');
run('npm', ['run', 'build'], root);
cpSync(join(root, 'apps/web/dist'), join(out, 'web'), { recursive: true });

console.log('Bundling the server…');
await build({
  entryPoints: [join(root, 'apps/server/src/main.ts')],
  outfile: join(out, 'main.js'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  // mediasoup brings its own video worker program; ws works without its optional speed-ups.
  external: ['mediasoup', 'bufferutil', 'utf-8-validate'],
  // Some bundled packages are CommonJS and call require(): give them one.
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  legalComments: 'external',
  logLevel: 'warning',
});

// mediasoup, exactly the version the server was tested with, installed for this system.
const serverRequire = createRequire(join(root, 'apps/server/package.json'));
const mediasoupEntry = serverRequire.resolve('mediasoup');
const mediasoupDir = mediasoupEntry.slice(0, mediasoupEntry.lastIndexOf('node_modules/mediasoup') + 'node_modules/mediasoup'.length);
const mediasoupVersion = (JSON.parse(readFileSync(join(mediasoupDir, 'package.json'), 'utf8')) as { version: string }).version;
writeFileSync(
  join(out, 'package.json'),
  JSON.stringify(
    {
      name: 'backfire',
      version: pkg.version,
      private: true,
      type: 'module',
      engines: pkg.engines,
      scripts: { start: 'node main.js' },
      dependencies: { mediasoup: mediasoupVersion },
    },
    null,
    2,
  ) + '\n',
);
console.log(`Installing mediasoup ${mediasoupVersion} and its video worker…`);
run('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--no-package-lock'], out);

writeFileSync(join(out, 'README.txt'), readme(`${platform()}-${arch()}`, '~/Backfire'));

// Backfire's own licence, and the licences of everything bundled into it.
copyFileSync(join(root, 'LICENSE.md'), join(out, 'LICENSE.md'));
writeFileSync(join(out, 'THIRD-PARTY-LICENSES.txt'), thirdPartyLicences());

// Nothing from a playset may ship.
const shipped: string[] = [];
const walk = (dir: string) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else shipped.push(relative(out, p));
  }
};
walk(out);
const listed = (dir: string) => shipped.filter((f) => f.startsWith(dir + '/'));
const bad = shipped.filter((f) => /\.pdf$/i.test(f) || /(^|\/)(playsets|\.data)\//.test(f) || (/\.webp$/i.test(f) && !f.startsWith('node_modules/')));
if (bad.length) throw new Error(`These must not ship:\n  ${bad.join('\n  ')}`);
console.log(`Release folder: ${relative(root, out)} (${shipped.length} files)`);

if (archive) {
  for (const target of TARGETS) await release(target);
  rmSync(join(dist, 'stage'), { recursive: true, force: true });
}

function readme(system: string, data: string): string {
  return `Backfire ${pkg.version}
A self-hosted virtual table for Fiasco (card edition).

Needs Node ${pkg.engines.node.replace('>=', '')} or newer:

    node main.js --data ${data}

Then open http://localhost:30000.

  --data <folder>   settings, tables and imported playsets
  --port <number>   TCP for the page, UDP for the cameras (default 30000)

Players outside your network need the port forwarded to this computer, TCP and UDP.
No cards are included: import your own print-and-play PDFs or type cards in.

The video worker in node_modules is built for ${system}. On another system, run
"npm install" here first, or use the Docker image.

This is an unofficial, fan-made tool for Fiasco. Bully Pulpit Games is in no way affiliated
with it. For more information, see https://bullypulpitgames.com/games/fiasco/license/
FIASCO™ and the FIASCO™ logo are trademarks of Bully Pulpit Games LLC. All rights reserved.
Backfire is free for noncommercial use under the PolyForm Noncommercial License 1.0.0
(LICENSE.md in this folder).
`;
}

/** The archive and the program for one target. */
async function release(t: Target) {
  console.log(`\n${t.name}:`);
  // The release folder, with the target's prebuilt worker in place of the one npm installed.
  const stage = join(dist, 'stage', t.name);
  const folder = join(stage, 'backfire');
  rmSync(stage, { recursive: true, force: true });
  cpSync(out, folder, { recursive: true });
  const workerDir = join(folder, 'node_modules/mediasoup/worker/out/Release');
  rmSync(workerDir, { recursive: true, force: true });
  mkdirSync(workerDir, { recursive: true });
  copyFileSync(await mediasoupWorker(t), join(workerDir, t.worker));
  chmodSync(join(workerDir, t.worker), 0o755);
  writeFileSync(join(folder, 'README.txt'), readme(t.name, t.exe ? '%USERPROFILE%\\Backfire' : '~/Backfire'));

  const name = join(dist, `backfire-${pkg.version}-${t.name}.${t.archive}`);
  rmSync(name, { force: true });
  if (t.archive === 'zip') run('zip', ['-qr', name, 'backfire'], stage);
  else run('tar', ['-czf', name, 'backfire'], stage);
  console.log(`Archive: ${relative(root, name)} (${mb(name)})`);

  await buildProgram(t, folder);
}

/** Downloads a file once into dist/.cache and checks it against the given SHA-256. */
async function download(url: string, file: string, sha256: string): Promise<string> {
  const path = join(cache, file);
  mkdirSync(cache, { recursive: true });
  console.log(`Downloading ${url}…`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (createHash('sha256').update(data).digest('hex') !== sha256) throw new Error(`${file} doesn't match its published checksum`);
  writeFileSync(path, data);
  return path;
}

// The official Node build for the target, of the version running this script, from nodejs.org,
// checked against nodejs.org's checksums and kept in dist/.cache. (Node from Ubuntu's packages
// can't be used: it is a small launcher around a shared library.)
async function officialNode(t: Target): Promise<string> {
  const version = `v${process.versions.node}`;
  const name = `node-${version}-${t.node}`;
  const dir = join(cache, name);
  const bin = join(dir, `node${t.exe}`);
  if (existsSync(bin) && existsSync(join(dir, 'LICENSE'))) return bin;

  const base = `https://nodejs.org/dist/${version}/`;
  const file = `${name}.${t.exe ? 'zip' : 'tar.xz'}`;
  const sums = await fetch(base + 'SHASUMS256.txt');
  if (!sums.ok) throw new Error(`nodejs.org: ${sums.status} for SHASUMS256.txt`);
  const expected = (await sums.text()).split('\n').find((l) => l.endsWith(`  ${file}`))?.split(/\s+/)[0];
  if (!expected) throw new Error(`nodejs.org lists no ${file}`);
  await download(base + file, file, expected);
  mkdirSync(dir, { recursive: true });
  if (t.exe) run('unzip', ['-q', '-o', '-j', file, `${name}/node.exe`, `${name}/LICENSE`, '-d', name], cache);
  else {
    run('tar', ['-xJf', file, '-C', name, '--strip-components=2', `${name}/bin/node`], cache);
    run('tar', ['-xJf', file, '-C', name, '--strip-components=1', `${name}/LICENSE`], cache);
  }
  rmSync(join(cache, file));
  return bin;
}

// mediasoup's own prebuilt worker for the target, from its GitHub release, checked against the
// checksum GitHub lists for it and kept in dist/.cache.
async function mediasoupWorker(t: Target): Promise<string> {
  const name = `mediasoup-worker-${mediasoupVersion}-${t.prebuilt}`;
  const dir = join(cache, name);
  const bin = join(dir, t.worker);
  if (existsSync(bin)) return bin;

  const file = `${name}.tgz`;
  const res = await fetch(`https://api.github.com/repos/versatica/mediasoup/releases/tags/${mediasoupVersion}`, { headers: { accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error(`GitHub: ${res.status} for mediasoup's ${mediasoupVersion} release`);
  const assets = ((await res.json()) as { assets: { name: string; digest?: string | null; browser_download_url: string }[] }).assets;
  const asset = assets.find((a) => a.name === file);
  if (!asset?.digest?.startsWith('sha256:')) throw new Error(`mediasoup's ${mediasoupVersion} release has no ${file} with a checksum`);
  await download(asset.browser_download_url, file, asset.digest.slice('sha256:'.length));
  mkdirSync(dir, { recursive: true });
  run('tar', ['-xzf', join('..', file), t.worker], dir);
  rmSync(join(cache, file));
  return bin;
}

/** Removes the Authenticode signature from a Windows program, as `signtool remove /s` does: the
 * copy with the server written into it is no longer what the Node.js project signed. */
function unsign(file: string) {
  const b = readFileSync(file);
  const pe = b.readUInt32LE(0x3c);
  if (b.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error(`${file} is not a Windows program`);
  const optional = pe + 24;
  const directories = optional + (b.readUInt16LE(optional) === 0x20b ? 112 : 96);
  const security = directories + 4 * 8; // IMAGE_DIRECTORY_ENTRY_SECURITY
  const at = b.readUInt32LE(security);
  const size = b.readUInt32LE(security + 4);
  if (!at) return;
  b.writeUInt32LE(0, security);
  b.writeUInt32LE(0, security + 4);
  // The certificates sit at the end of the file (a file offset, not an address): cut them off.
  writeFileSync(file, at + size >= b.length - 8 ? b.subarray(0, at) : b);
}

// The single-file program: a copy of the target's official Node with the server bundle, the web
// app and the target's video worker written into it.
async function buildProgram(t: Target, folder: string) {
  const node = await officialNode(t);
  const work = join(dist, 'program-build');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });

  console.log('Bundling the server for the single-file program…');
  await build({
    entryPoints: [join(root, 'apps/server/src/exe.ts')],
    outfile: join(work, 'main.cjs'),
    bundle: true,
    platform: 'node',
    // Node 22 runs a packed script only as CommonJS, and its require() there loads only Node's own
    // modules: everything else, mediasoup's code included, goes into this one file.
    format: 'cjs',
    target: 'node22',
    external: ['bufferutil', 'utf-8-validate'],
    define: { 'import.meta.url': '__backfireUrl' },
    banner: { js: "var __backfireUrl = require('node:url').pathToFileURL(process.execPath).href;" },
    legalComments: 'inline',
    logLevel: 'warning',
  });

  const files: Record<string, string> = { [t.worker]: join(folder, 'node_modules/mediasoup/worker/out/Release', t.worker) };
  for (const f of listed('web')) files[f] = join(folder, f);
  files['LICENSE.md'] = join(folder, 'LICENSE.md');
  writeFileSync(join(work, 'THIRD-PARTY-LICENSES.txt'), `${readFileSync(join(folder, 'THIRD-PARTY-LICENSES.txt'), 'utf8')}\n${'='.repeat(78)}\nnode ${process.versions.node} (the program is a copy of Node.js)\n\n${readFileSync(join(dirname(node), 'LICENSE'), 'utf8')}`);
  files['THIRD-PARTY-LICENSES.txt'] = join(work, 'THIRD-PARTY-LICENSES.txt');
  const hash = createHash('sha256').update(t.name).update(readFileSync(join(work, 'main.cjs')));
  for (const key of Object.keys(files).sort()) hash.update(key).update(readFileSync(files[key]));
  const packed = { build: `${pkg.version}-${hash.digest('hex').slice(0, 12)}`, worker: t.worker, files: Object.keys(files) };
  writeFileSync(join(work, 'packed.json'), JSON.stringify(packed));
  writeFileSync(
    join(work, 'sea-config.json'),
    JSON.stringify({
      main: 'main.cjs',
      output: 'program.blob',
      disableExperimentalSEAWarning: true,
      // No code cache or snapshot: then the blob doesn't depend on the system that made it.
      useCodeCache: false,
      useSnapshot: false,
      assets: { 'packed.json': join(work, 'packed.json'), ...files },
    }),
  );
  // The blob is made by the same Node version it goes into, run here as the Linux build.
  run(await officialNode(HOST), ['--experimental-sea-config', 'sea-config.json'], work);

  const program = join(dist, `backfire-${pkg.version}-${t.name}${t.exe}`);
  rmSync(program, { force: true });
  copyFileSync(node, program);
  chmodSync(program, 0o755);
  if (t.exe) unsign(program);
  // postject (from the Node.js project) writes the blob into the copy. It is quiet unless it fails:
  // its ELF library warns about unnamed note sections in every Linux build of Node, harmlessly.
  const fuse = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
  const postject = createRequire(import.meta.url).resolve('postject/dist/cli.js');
  const injected = spawnSync(process.execPath, [postject, program, 'NODE_SEA_BLOB', join(work, 'program.blob'), '--sentinel-fuse', fuse], { encoding: 'utf8' });
  if (injected.status !== 0) {
    const noise = /^warning: Can't find string offset for section name '\.note[.\d]*'$/;
    const said = `${injected.stdout}\n${injected.stderr}`.split('\n').map((l) => l.replace(/\x1b\[[\d;]*m/g, '').trim());
    throw new Error(`postject failed:\n${said.filter((l) => l && !noise.test(l)).join('\n')}`);
  }

  if (t === HOST) {
    // Check that it starts and unpacks, in a throwaway cache.
    const unpacked = join(work, 'cache');
    execFileSync(program, ['--help'], { env: { ...process.env, BACKFIRE_CACHE: unpacked }, stdio: 'ignore' });
    if (!existsSync(join(unpacked, packed.build, '.complete'))) throw new Error('The program started but did not unpack itself.');
  } else if (!readFileSync(program).includes(`${fuse}:1`)) {
    // It can't run here: check at least that postject marked it as holding a program.
    throw new Error(`${program} wasn't marked as a single-file program.`);
  }
  rmSync(work, { recursive: true, force: true });
  console.log(`Program: ${relative(root, program)} (${mb(program)})`);
}

// The licence text of every package whose code ships: what the server bundle and the web app are
// built from (their dependencies, followed down), Svelte's runtime, and mediasoup.
function thirdPartyLicences(): string {
  const seen = new Map<string, { version: string; dir: string; license?: string }>();
  const visit = (name: string, from: string) => {
    const dir = packageDir(name, from);
    if (!dir) return; // optional dependencies that aren't installed (ws's speed-ups) don't ship
    const info = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
      name: string; version: string; license?: string; dependencies?: Record<string, string>;
    };
    if (info.name.startsWith('@backfire/')) {
      for (const dep of Object.keys(info.dependencies ?? {})) visit(dep, dir);
      return;
    }
    const key = `${info.name}@${info.version}`;
    if (seen.has(key)) return;
    seen.set(key, { version: info.version, dir, license: info.license });
    for (const dep of Object.keys(info.dependencies ?? {})) visit(dep, dir);
  };
  for (const app of ['apps/server', 'apps/web']) {
    const info = JSON.parse(readFileSync(join(root, app, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    for (const dep of Object.keys(info.dependencies ?? {})) visit(dep, join(root, app));
  }
  visit('svelte', join(root, 'apps/web'));

  const parts = [
    `Backfire ${pkg.version} includes the following third-party software. Each package's licence follows.\n`,
  ];
  for (const [key, p] of [...seen].sort(([a], [b]) => a.localeCompare(b))) {
    const file = readdirSync(p.dir).find((f) => /^(licen[cs]e|copying)(\.(md|txt))?$/i.test(f));
    const text = file ? readFileSync(join(p.dir, file), 'utf8').trim() : `Licence: ${p.license ?? 'not stated'} (the package has no licence file).`;
    parts.push(`${'='.repeat(78)}\n${key}${p.license ? ` (${p.license})` : ''}\n\n${text}\n`);
  }
  return parts.join('\n');
}

/** Where a package is installed, as seen from `from`: found by walking up node_modules folders, so
 * packages whose "exports" hide their package.json are found too. */
function packageDir(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return candidate;
    if (dirname(dir) === dir) return undefined;
  }
}
