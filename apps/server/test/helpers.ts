// Helpers shared by the server tests: HTTP(S) calls that accept the self-signed
// certificate, and a WebSocket client that waits for messages by type.

import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { WebSocket } from 'ws';

export interface Res {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: any;
  /** The response exactly as received, for binary files. */
  bytes: Buffer;
}

/** An HTTP(S) request. `body` is sent as JSON; `raw` as bytes with the content type `type`. */
export function call(method: string, url: string, opts: { body?: unknown; raw?: Buffer; type?: string; cookie?: string; headers?: Record<string, string> } = {}): Promise<Res> {
  const u = new URL(url);
  const send = u.protocol === 'https:' ? httpsRequest : httpRequest;
  const body = opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  if (opts.raw) opts = { ...opts, headers: { 'content-type': opts.type ?? 'application/octet-stream', ...opts.headers } };
  return new Promise((ok, fail) => {
    const req = send(
      u,
      {
        method,
        rejectUnauthorized: false,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(opts.cookie ? { cookie: opts.cookie } : {}), ...opts.headers },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const bytes = Buffer.concat(chunks);
          let parsed: any = bytes.toString('utf8');
          try {
            parsed = JSON.parse(parsed);
          } catch {}
          ok({ status: res.statusCode!, headers: res.headers, body: parsed, bytes });
        });
      },
    );
    req.on('error', fail);
    req.end(body);
  });
}

export const cookieOf = (r: Res) => String((r.headers['set-cookie'] as string[])[0]).split(';')[0];

/** A WebSocket client that queues messages so tests can wait for the next one of a type. */
export function client(url: string, hello: object, headers: Record<string, string> = {}) {
  const ws = new WebSocket(url, { rejectUnauthorized: false, headers });
  const queue: any[] = [];
  const waiters: { type: string; ok: (m: any) => void }[] = [];
  let closed: { code: number } | null = null;
  const closeWaiters: ((c: { code: number }) => void)[] = [];
  ws.on('open', () => ws.send(JSON.stringify(hello)));
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    const i = waiters.findIndex((w) => w.type === msg.t);
    if (i >= 0) waiters.splice(i, 1)[0].ok(msg);
    else queue.push(msg);
  });
  ws.on('close', (code) => {
    closed = { code };
    closeWaiters.forEach((f) => f(closed!));
  });
  return {
    ws,
    next(type: string, ms = 3000): Promise<any> {
      const i = queue.findIndex((m) => m.t === type);
      if (i >= 0) return Promise.resolve(queue.splice(i, 1)[0]);
      return new Promise((ok, fail) => {
        const where = new Error().stack?.split("\n").find((l) => l.includes("TestContext"))?.trim(); // the test line that waited
        const waiter = { type, ok: (m: any) => (clearTimeout(timer), ok(m)) };
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1); // or it would swallow a later message
          fail(new Error(`no ${type} message (${where})`));
        }, ms);
        waiters.push(waiter);
      });
    },
    /** Takes every message of this type that has arrived and not been waited for, oldest first. */
    drain(type: string): any[] {
      const out = queue.filter((m) => m.t === type);
      for (const m of out) queue.splice(queue.indexOf(m), 1);
      return out;
    },
    closedWith(): Promise<{ code: number }> {
      return closed ? Promise.resolve(closed) : new Promise((ok) => closeWaiters.push(ok));
    },
    close() {
      ws.close();
      return this.closedWith();
    },
  };
}

