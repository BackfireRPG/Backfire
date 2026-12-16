// Starts Backfire, the way a Foundry or Minecraft server is started:
//   node main.js [--data <folder>] [--port <number>]
// The single-file program (exe.ts) unpacks itself and then runs this too. No top-level await here:
// that program's script has to be CommonJS.

import { dirname, join, resolve } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// node:sqlite still prints an "experimental" warning on Node 22. Hide that one warning only.
const emit = process.emitWarning.bind(process);
process.emitWarning = ((warning: string | Error, ...rest: any[]) => {
  const text = typeof warning === 'string' ? warning : warning.message;
  const type = typeof rest[0] === 'string' ? rest[0] : rest[0]?.type;
  if (type === 'ExperimentalWarning' && /SQLite/i.test(text)) return;
  return (emit as any)(warning, ...rest);
}) as typeof process.emitWarning;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0) return process.argv[i + 1];
  return process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
}

async function main() {
  // Loaded only now, after the warning filter above is in place.
  const { startServer } = await import('./app.ts');
  const { defaultDataDir } = await import('./store.ts');
  const { findPublicIp } = await import('./certs.ts');

  if (process.argv.includes('--help')) {
    console.log(`Backfire server

  --data <folder>   where settings, tables and imported playsets live
                    (default: ${defaultDataDir()})
  --port <number>   the port to listen on, TCP and UDP (default: 30000, or what config.json says)
  --web <folder>    the built web app (default: next to this program)`);
    process.exit(0);
  }

  const here = dirname(fileURLToPath(import.meta.url));
  // Next to the program in a release (web/), or the workspace's build when run from the source.
  // The single-file program says where it unpacked its copy.
  const webGiven = arg('web') ?? process.env.BACKFIRE_WEB;
  const webDir = webGiven
    ? resolve(webGiven)
    : [join(here, 'web'), join(here, '../web'), join(here, '../../web/dist')].find((d) => existsSync(join(d, 'index.html')));
  const dataDir = resolve(arg('data') ?? process.env.BACKFIRE_DATA ?? defaultDataDir());
  const portArg = arg('port');

  const server = await startServer({ dataDir, port: portArg ? Number(portArg) : undefined, webDir, findPublicIp });

  console.log(`
  Backfire is running.
    On this computer:  http://localhost:${server.port}
    Cameras:           ${server.videoOff ?? `UDP port ${server.port}`}
    Data folder:       ${dataDir}${webDir ? '' : '\n    (no web app found: API only)'}

  Players outside your network need port ${server.port} forwarded, TCP and UDP.`);
  if (server.setupCode) {
    console.log(`
  First run: open http://localhost:${server.port} to set it up.
  Setup code for other devices: ${server.setupCode}`);
  }
  console.log('');

  let stopping = false;
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.on(sig, async () => {
      if (stopping) process.exit(1);
      stopping = true;
      console.log('Stopping…');
      await server.close();
      process.exit(0);
    });
  }
}

main().catch((err) => {
  if (err?.code === 'EADDRINUSE') {
    console.error(`
  Port ${err.port} is already in use. Stop the program using it, or pick another with --port <number>.
`);
  } else if (err?.code === 'EACCES') {
    console.error(`
  Not allowed to use port ${err.port}. Pick one above 1024 with --port <number>.
`);
  } else {
    console.error(err);
  }
  process.exit(1);
});
