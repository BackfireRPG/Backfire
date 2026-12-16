// Builds the release for this computer's system and CPU:
//  - dist/backfire/: the server bundled into main.js, the built web app (web/) and mediasoup with
//    its video worker. Runs on an installed Node. The Docker image runs this folder.
//  - dist/backfire-<version>-<system>-<cpu>.tar.gz: that folder, packed.
//  - dist/backfire-<version>-<system>-<cpu>: one program file with Node itself inside, run like a
//    Minecraft server (Node's "single executable applications"; entry point apps/server/src/exe.ts).
//
//   npm run release                    all three
//   npm run release -- --no-archive    the folder only (the Dockerfile uses this)
//   npm run release -- --node <file>   pack this official Node binary instead of downloading one
//
// Nothing from any playset is in it: cards only ever come from PDFs the host imports into their
// own data folder. The script checks that no PDF or card image slipped in.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { arch, platform } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string; engines: Record<string, string> };
const dist = join(root, 'dist');
const out = join(dist, 'backfire');
const archive = !process.argv.includes('--no-archive');
const run = (cmd: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) =>
  execFileSync(cmd, args, { cwd, stdio: 'inherit', env: env ?? process.env });
const option = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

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

writeFileSync(
  join(out, 'README.txt'),
  `Backfire ${pkg.version}
A self-hosted virtual table for Fiasco (card edition).

Needs Node ${pkg.engines.node.replace('>=', '')} or newer:

    node main.js --data ~/Backfire

Then open http://localhost:30000.

  --data <folder>   settings, tables and imported playsets
  --port <number>   TCP for the page, UDP for the cameras (default 30000)

Players outside your network need the port forwarded to this computer, TCP and UDP.
No cards are included: import your own print-and-play PDFs or type cards in.

The video worker in node_modules is built for ${platform()}-${arch()}. On another system, run
"npm install" here first, or use the Docker image.

This is an unofficial, fan-made tool for Fiasco. Bully Pulpit Games is in no way affiliated
with it. For more information, see https://bullypulpitgames.com/games/fiasco/license/
FIASCO™ and the FIASCO™ logo are trademarks of Bully Pulpit Games LLC. All rights reserved.
Backfire is free for noncommercial use under the PolyForm Noncommercial License 1.0.0
(LICENSE.md in this folder).
`,
);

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
  const name = `backfire-${pkg.version}-${platform()}-${arch()}.tar.gz`;
  if (existsSync(join(dist, name))) rmSync(join(dist, name));
  run('tar', ['-czf', name, 'backfire'], dist);
  console.log(`Archive: dist/${name} (${(statSync(join(dist, name)).size / 1e6).toFixed(1)} MB)`);
}

if (archive) await buildProgram();

// The single-file program: a copy of an official Node binary with the server bundle, the web app and
// mediasoup's video worker injected into it. Node from Ubuntu's packages can't be used (it is a small
// launcher around a shared library), so the official build of the Node running this script is
// downloaded from nodejs.org once, checked against nodejs.org's checksums, and kept in dist/.cache.
async function officialNode(): Promise<string> {
  const given = option('--node');
  if (given) {
    if (!existsSync(join(dirname(resolve(given)), 'LICENSE'))) throw new Error(`Put Node's LICENSE file next to ${given}: it ships inside the program.`);
    return resolve(given);
  }
  if (platform() !== 'linux') throw new Error(`Building the single-file program is set up for Linux only so far; pass --node <official node binary> to try on ${platform()}.`);
  const version = `v${process.versions.node}`;
  const name = `node-${version}-linux-${arch()}`;
  const cache = join(dist, '.cache');
  const bin = join(cache, name, 'node');
  if (existsSync(bin) && existsSync(join(cache, name, 'LICENSE'))) return bin;

  const base = `https://nodejs.org/dist/${version}/`;
  const file = `${name}.tar.xz`;
  const sums = await fetch(base + 'SHASUMS256.txt');
  if (!sums.ok) throw new Error(`nodejs.org: ${sums.status} for SHASUMS256.txt`);
  const expected = (await sums.text()).split('\n').find((l) => l.endsWith(`  ${file}`))?.split(/\s+/)[0];
  if (!expected) throw new Error(`nodejs.org lists no ${file}`);
  console.log(`Downloading ${base}${file}…`);
  const res = await fetch(base + file);
  if (!res.ok) throw new Error(`nodejs.org: ${res.status} for ${file}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (createHash('sha256').update(data).digest('hex') !== expected) throw new Error(`${file} doesn't match nodejs.org's checksum`);
  mkdirSync(join(cache, name), { recursive: true });
  writeFileSync(join(cache, file), data);
  run('tar', ['-xJf', file, '-C', name, '--strip-components=2', `${name}/bin/node`], cache);
  run('tar', ['-xJf', file, '-C', name, '--strip-components=1', `${name}/LICENSE`], cache);
  rmSync(join(cache, file));
  return bin;
}

async function buildProgram() {
  const node = await officialNode();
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

  // The web app as it is in the release folder, and the worker the folder's mediasoup installed.
  const worker = platform() === 'win32' ? 'mediasoup-worker.exe' : 'mediasoup-worker';
  const files: Record<string, string> = { [worker]: join(out, 'node_modules/mediasoup/worker/out/Release', worker) };
  for (const f of listed('web')) files[f] = join(out, f);
  files['LICENSE.md'] = join(out, 'LICENSE.md');
  writeFileSync(join(work, 'THIRD-PARTY-LICENSES.txt'), `${readFileSync(join(out, 'THIRD-PARTY-LICENSES.txt'), 'utf8')}\n${'='.repeat(78)}\nnode ${process.versions.node} (the program is a copy of Node.js)\n\n${readFileSync(join(dirname(node), 'LICENSE'), 'utf8')}`);
  files['THIRD-PARTY-LICENSES.txt'] = join(work, 'THIRD-PARTY-LICENSES.txt');
  const hash = createHash('sha256').update(readFileSync(join(work, 'main.cjs')));
  for (const key of Object.keys(files).sort()) hash.update(key).update(readFileSync(files[key]));
  const packed = { build: `${pkg.version}-${hash.digest('hex').slice(0, 12)}`, worker, files: Object.keys(files) };
  writeFileSync(join(work, 'packed.json'), JSON.stringify(packed));
  writeFileSync(
    join(work, 'sea-config.json'),
    JSON.stringify({
      main: 'main.cjs',
      output: 'program.blob',
      disableExperimentalSEAWarning: true,
      assets: { 'packed.json': join(work, 'packed.json'), ...files },
    }),
  );
  // The blob is made by the same Node it goes into.
  run(node, ['--experimental-sea-config', 'sea-config.json'], work);

  const program = join(dist, `backfire-${pkg.version}-${platform()}-${arch()}${platform() === 'win32' ? '.exe' : ''}`);
  rmSync(program, { force: true });
  copyFileSync(node, program);
  // postject (from the Node.js project) writes the blob into the copy. It is quiet unless it fails:
  // its ELF library warns about unnamed note sections in every Linux build of Node, harmlessly.
  const postject = createRequire(import.meta.url).resolve('postject/dist/cli.js');
  const args = [postject, program, 'NODE_SEA_BLOB', join(work, 'program.blob'), '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'];
  if (platform() === 'darwin') args.push('--macho-segment-name', 'NODE_SEA');
  const injected = spawnSync(process.execPath, args, { encoding: 'utf8' });
  if (injected.status !== 0) {
    const noise = /^warning: Can't find string offset for section name '\.note[.\d]*'$/;
    const said = `${injected.stdout}\n${injected.stderr}`.split('\n').map((l) => l.replace(/\x1b\[[\d;]*m/g, '').trim());
    throw new Error(`postject failed:\n${said.filter((l) => l && !noise.test(l)).join('\n')}`);
  }

  // Check that it starts and unpacks, in a throwaway cache.
  const cache = join(work, 'cache');
  execFileSync(program, ['--help'], { env: { ...process.env, BACKFIRE_CACHE: cache }, stdio: 'ignore' });
  if (!existsSync(join(cache, packed.build, '.complete'))) throw new Error('The program started but did not unpack itself.');
  rmSync(work, { recursive: true, force: true });
  console.log(`Program: ${relative(root, program)} (${(statSync(program).size / 1e6).toFixed(0)} MB)`);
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
