// The Backfire server: one process, one port (TCP for the web app and WebSocket;
// the same number on UDP carries the cameras, see video.ts).

import { createReadStream, existsSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { WebSocketServer } from 'ws';
import {
  CreateTableRequest,
  LoginRequest,
  PlaysetManifest,
  SavePlaysetRequest,
  SetupRequest,
  type HostTable,
  type ServerStatus,
} from '@backfire/protocol';
import { AttemptLimiter, Sessions, SESSION_COOKIE, hashPassword, newId, parseCookies, sessionCookie, verifyPassword } from './auth.ts';
import { Certificates } from './certs.ts';
import { Games } from './games.ts';
import { Hub } from './hub.ts';
import { isLoopback, onePort } from './listener.ts';
import { PlaysetError, Playsets } from './playsets.ts';
import { ConfigStore, ensureDataDir, openDb, type HttpsConfig } from './store.ts';
import { Tables } from './tables.ts';
import { Video } from './video.ts';

export interface ServerOptions {
  dataDir: string;
  /** Overrides the port in config.json; 0 picks a free one (tests). */
  port?: number;
  /** Built web app to serve; without it only the API runs (development uses Vite's server). */
  webDir?: string;
  /** Cameras, on the same port number over UDP (default on; most tests leave it off). */
  video?: boolean;
  /**
   * Finds this home's address on the internet for invite links (main.ts passes findPublicIp).
   * Left out, links use the home-network address and the server never goes online for it (tests).
   */
  findPublicIp?: () => Promise<string | undefined>;
  log?: (msg: string) => void;
}

export interface RunningServer {
  port: number;
  setupCode?: string;
  /** Why cameras are off, or null when the video router runs. */
  videoOff: string | null;
  close(): Promise<void>;
}

const isSecure = (req: IncomingMessage) => Boolean((req.socket as TLSSocket).encrypted);

/** A state-changing request must come from a page of this server (the Origin header names it). */
function sameOrigin(req: IncomingMessage) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

export async function startServer(opts: ServerOptions): Promise<RunningServer> {
  const log = opts.log ?? ((m: string) => console.log(m));
  await ensureDataDir(opts.dataDir);
  const config = await ConfigStore.load(opts.dataDir);
  const db = openDb(join(opts.dataDir, 'fiasco.db'));
  const sessions = new Sessions(db);
  const tables = new Tables(db, () => config.data.secret);
  const playsets = new Playsets(join(opts.dataDir, 'playsets'), () => config.data.secret);
  await playsets.init();
  const loginLimiter = new AttemptLimiter(5, 60_000);
  // Lets the first run be done from another device (e.g. when the server runs in Docker,
  // where the host's browser doesn't look like localhost). Printed at startup only.
  const setupCode = config.setUp ? undefined : `${newId(4)}-${newId(4)}`.toUpperCase();

  let port = opts.port ?? config.data.port;
  let httpsServer: HttpsServer | undefined;
  const certs = new Certificates(opts.dataDir, () => port, (pem) => httpsServer?.setSecureContext(pem), log, opts.findPublicIp);

  const hostSession = (req: IncomingMessage) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    return sessions.valid(token);
  };

  const games = new Games(db, tables, playsets);
  const video = new Video({ get: (id) => tables.videoQuality(id), set: (id, q) => tables.setVideoQuality(id, q) }, log);
  const hub = new Hub(tables, games, video, (req) => sameOrigin(req) && hostSession(req), log);

  let httpServer!: HttpServer;
  const app = Fastify({
    logger: false,
    bodyLimit: 64 * 1024,
    serverFactory: (handler) => (httpServer = createHttpServer(handler)),
  });

  const status = (req: FastifyRequest): ServerStatus => ({
    setUp: config.setUp,
    local: isLoopback(req.raw.socket.remoteAddress),
    signedIn: config.setUp && hostSession(req.raw),
    hostName: config.data.hostName,
    port,
    https: certs.status && config.data.https ? { ...certs.status, homeUrl: certs.homeUrl(config.data.https) } : certs.status,
  });

  const fail = (reply: FastifyReply, code: number, message: string) => reply.code(code).send({ error: message });

  // Plain http:// is for the host's own computer. Others are sent to the https:// address.
  app.addHook('onRequest', async (req, reply) => {
    const raw = req.raw;
    if (!isSecure(raw) && !isLoopback(raw.socket.remoteAddress)) {
      // To the certificate's name; a self-signed certificate covers every address, so keep theirs.
      const sameHost = new URL(`https://${(raw.headers.host ?? 'localhost').split(':')[0]}:${port}`);
      const target = config.setUp && certs.status && certs.status.mode !== 'selfsigned' ? new URL(certs.status.publicUrl) : sameHost;
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(reply, 400, 'Use the https:// address.');
      return reply.redirect(new URL(req.url, target).toString(), 308);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(raw)) return fail(reply, 403, 'Cross-site request refused.');
  });

  const requireHost = async (req: FastifyRequest, reply: FastifyReply) => {
    if (!config.setUp) return fail(reply, 409, 'The server is not set up yet.');
    if (!hostSession(req.raw)) return fail(reply, 401, 'Sign in as the host.');
  };

  const setCookie = (req: FastifyRequest, reply: FastifyReply, token: string, maxAge?: number) =>
    reply.header('set-cookie', sessionCookie(token, isSecure(req.raw), maxAge));

  app.get('/api/status', async (req) => status(req));

  app.post('/api/setup', async (req, reply) => {
    if (config.setUp) return fail(reply, 409, 'The server is already set up.');
    const local = isLoopback(req.raw.socket.remoteAddress);
    if (!local && req.headers['x-setup-code'] !== setupCode) return fail(reply, 403, 'Set up the server on the host’s computer, or enter the setup code it printed.');
    const body = SetupRequest.safeParse(req.body);
    if (!body.success) return fail(reply, 400, body.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const { password, hostName, https } = body.data;
    const httpsConfig: HttpsConfig =
      https.mode === 'duckdns'
        ? { mode: 'duckdns', subdomain: https.subdomain, token: https.token, email: https.email }
        : https.mode === 'custom'
          ? { mode: 'custom', certFile: https.certFile, keyFile: https.keyFile, publicName: https.publicName }
          : { mode: 'selfsigned', publicName: https.publicName };
    config.data.passwordHash = await hashPassword(password);
    config.data.hostName = hostName;
    config.data.https = httpsConfig;
    await config.save();
    await certs.apply(httpsConfig);
    // Not the address itself: this window may be on a stream.
    log('Set up. The invite links are on the host page.');
    setCookie(req, reply, sessions.create());
    return { ...status(req), signedIn: true };
  });

  app.post('/api/login', async (req, reply) => {
    if (!config.setUp) return fail(reply, 409, 'The server is not set up yet.');
    const ip = req.raw.socket.remoteAddress ?? '';
    if (!loginLimiter.allow(ip)) return fail(reply, 429, 'Too many tries. Wait a minute.');
    const body = LoginRequest.safeParse(req.body);
    if (!body.success || !(await verifyPassword(body.data.password, config.data.passwordHash!))) return fail(reply, 401, 'Wrong password.');
    loginLimiter.reset(ip);
    setCookie(req, reply, sessions.create());
    return { ...status(req), signedIn: true };
  });

  app.post('/api/logout', async (req, reply) => {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (token) sessions.revoke(token);
    setCookie(req, reply, '', 0);
    return { ok: true };
  });

  const hostTable = (id: string): HostTable | undefined => {
    const t = tables.get(id);
    if (!t) return undefined;
    const base = certs.status?.publicUrl ?? '';
    const home = config.data.https && certs.homeUrl(config.data.https);
    const path = `/t/${t.id}/j/${tables.invite(t)}`;
    return { id: t.id, name: t.name, created: t.created, invite: base + path, homeInvite: home ? home + path : undefined, seats: hub.seatsOf(t.id) };
  };

  app.get('/api/tables', { preHandler: requireHost }, async () => tables.list().map((t) => hostTable(t.id)!));

  app.post('/api/tables', { preHandler: requireHost }, async (req, reply) => {
    const body = CreateTableRequest.safeParse(req.body);
    if (!body.success) return fail(reply, 400, 'A table needs a name and 3 to 6 players.');
    const t = tables.create(body.data.name, config.data.hostName ?? 'Host', body.data.players);
    return hostTable(t.id);
  });

  app.delete<{ Params: { id: string } }>('/api/tables/:id', { preHandler: requireHost }, async (req, reply) => {
    if (!tables.archive(req.params.id)) return fail(reply, 404, 'No such table.');
    hub.tableRemoved(req.params.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/tables/:id/new-link', { preHandler: requireHost }, async (req, reply) => {
    if (!tables.newLink(req.params.id)) return fail(reply, 404, 'No such table.');
    hub.linkReplaced(req.params.id);
    return hostTable(req.params.id);
  });

  app.post<{ Params: { id: string; seat: string } }>('/api/tables/:id/seats/:seat/free', { preHandler: requireHost }, async (req, reply) => {
    if (!tables.free(req.params.id, req.params.seat)) return fail(reply, 404, 'No such guest seat.');
    hub.seatFreed(req.params.id, req.params.seat);
    return hostTable(req.params.id);
  });

  // ---- playsets ----
  // Card images, the manifest and the source PDF arrive as raw bytes.
  app.addContentTypeParser(['image/webp', 'image/jpeg', 'application/pdf'], { parseAs: 'buffer', bodyLimit: 200 * 1024 * 1024 }, (_req, body, done) => done(null, body));
  const playsetFail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof PlaysetError) return reply.code(e.status).send({ error: e.message, ...(e.exists ? { exists: true } : {}) });
    throw e;
  };
  const zodMessage = (issues: { path: PropertyKey[]; message: string }[]) =>
    issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');

  app.get('/api/playsets', { preHandler: requireHost }, async () => playsets.list());

  app.get<{ Params: { id: string } }>('/api/playsets/:id', { preHandler: requireHost }, async (req, reply) => {
    try {
      const m = await playsets.read(req.params.id);
      if (!m) return fail(reply, 404, 'No such playset.');
      return { manifest: m, base: playsets.base(m), hasSource: playsets.hasSource(m.id) };
    } catch (e) {
      return playsetFail(reply, e);
    }
  });

  app.post('/api/playsets', { preHandler: requireHost, bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    const body = SavePlaysetRequest.safeParse(req.body);
    if (!body.success) return fail(reply, 400, `The playset doesn’t look right: ${zodMessage(body.error.issues)}`);
    try {
      return await playsets.begin(body.data.manifest, body.data);
    } catch (e) {
      return playsetFail(reply, e);
    }
  });

  app.put<{ Params: { upload: string; '*': string } }>('/api/uploads/:upload/*', { preHandler: requireHost, bodyLimit: 200 * 1024 * 1024 }, async (req, reply) => {
    if (!Buffer.isBuffer(req.body)) return fail(reply, 415, 'Send the file as image/webp, image/jpeg or application/pdf.');
    try {
      await playsets.put(req.params.upload, req.params['*'], req.body);
      return { ok: true };
    } catch (e) {
      return playsetFail(reply, e);
    }
  });

  app.post<{ Params: { upload: string } }>('/api/uploads/:upload/finish', { preHandler: requireHost }, async (req, reply) => {
    try {
      const m = await playsets.finish(req.params.upload);
      log(`Saved playset “${m.title}” (${m.cards.length} cards).`);
      void games.playsetChanged(m.id);
      return playsets.summary(m);
    } catch (e) {
      return playsetFail(reply, e);
    }
  });

  app.delete<{ Params: { upload: string } }>('/api/uploads/:upload', { preHandler: requireHost }, async (req) => {
    await playsets.abort(req.params.upload);
    return { ok: true };
  });

  app.put<{ Params: { id: string } }>('/api/playsets/:id', { preHandler: requireHost, bodyLimit: 4 * 1024 * 1024 }, async (req, reply) => {
    const body = PlaysetManifest.safeParse(req.body);
    if (!body.success) return fail(reply, 400, `The playset doesn’t look right: ${zodMessage(body.error.issues)}`);
    try {
      const m = await playsets.update(req.params.id, body.data);
      void games.playsetChanged(m.id);
      return { manifest: m, base: playsets.base(m), hasSource: playsets.hasSource(m.id) };
    } catch (e) {
      return playsetFail(reply, e);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/playsets/:id', { preHandler: requireHost }, async (req, reply) => {
    try {
      if (!(await playsets.remove(req.params.id))) return fail(reply, 404, 'No such playset.');
      void games.playsetChanged(req.params.id);
      return { ok: true };
    } catch (e) {
      return playsetFail(reply, e);
    }
  });

  // Card images and the source PDF. The token in the address is the permission, so <img> tags work
  // for anyone the server has given the address to: the host and the seated players.
  app.get<{ Params: { id: string; token: string; '*': string } }>('/p/:id/:token/*', async (req, reply) => {
    const f = await playsets.file(req.params.id, req.params.token, req.params['*']).catch(() => undefined);
    if (!f) return fail(reply, 404, 'Not found.');
    reply.header('cache-control', 'private, max-age=31536000, immutable');
    reply.header('content-length', f.size);
    reply.header('x-content-type-options', 'nosniff');
    return reply.type(f.type).send(createReadStream(f.path));
  });

  // The web app. Files are looked up on each request (so an updated build is served without a
  // restart); the hashed files under /assets never change, index.html always might. Any other
  // page path gets index.html, and the app routes itself; a missing file gets a plain 404.
  const webDir = opts.webDir;
  if (webDir && existsSync(join(webDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDir,
      index: ['index.html'],
      cacheControl: false,
      setHeaders: (reply, path) => reply.header('cache-control', path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
  }
  app.setNotFoundHandler((req, reply) => {
    const path = req.url.split('?')[0];
    const isFile = path.startsWith('/assets/') || /\.[a-z0-9]+$/i.test(path);
    if (path.startsWith('/api/') || isFile || !webDir) return fail(reply, 404, 'Not found.');
    reply.header('cache-control', 'no-cache');
    return reply.type('text/html').sendFile('index.html');
  });

  await app.ready();

  // WebSocket, on both the http:// and https:// sides.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  wss.on('connection', (ws, req) => hub.handle(ws, req));
  const upgrade = (req: IncomingMessage, socket: Socket, head: Buffer) => {
    const path = (req.url ?? '').split('?')[0];
    const allowed = path === '/ws' && (isSecure(req) || isLoopback(req.socket.remoteAddress));
    if (!allowed) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  };

  await certs.init(config.data.https);
  httpsServer = createHttpsServer({ ...certs.pem, SNICallback: (_name, cb) => cb(null, certs.context) }, (req, res) => httpServer.emit('request', req, res));
  // Node's request timeouts need listen(), which these two never call: cap idle sockets instead.
  httpServer.setTimeout(120_000);
  httpsServer.setTimeout(120_000);
  httpServer.on('upgrade', upgrade);
  httpsServer.on('upgrade', upgrade);
  httpsServer.on('tlsClientError', () => {});

  const listener = onePort(httpServer, httpsServer);
  await new Promise<void>((ok, fail) => {
    listener.once('error', fail);
    listener.listen(port, () => ok());
  });
  port = (listener.address() as AddressInfo).port;
  if (certs.status) certs.status.publicUrl = certs.publicUrl(config.data.https!); // now with the real port
  if (opts.video === false) video.off = 'Cameras are turned off on this server.';
  else await video.start(port);

  return {
    port,
    setupCode,
    get videoOff() {
      return video.off;
    },
    async close() {
      hub.close();
      video.close();
      certs.stop();
      playsets.close();
      const closed = new Promise<void>((ok) => listener.close(() => ok()));
      wss.close();
      listener.destroyAll();
      await closed;
      db.close();
    },
  };
}
