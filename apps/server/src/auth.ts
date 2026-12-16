// Host password, host sessions and invite links.

import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { Db } from './store.ts';

const N = 32768;
const R = 8;
const P = 1;

const scryptAsync = (pw: string, salt: Buffer, len: number) =>
  new Promise<Buffer>((ok, fail) => scrypt(pw, salt, len, { N, r: R, p: P, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? fail(err) : ok(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 32);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, , , , salt, hash] = stored.split('$');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64url');
  const got = await scryptAsync(password, Buffer.from(salt, 'base64url'), want.length);
  return timingSafeEqual(want, got);
}

export const newToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('base64url');

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Short random ids for tables and seats (lower-case, no look-alike characters). */
export function newId(length = 10) {
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(length);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

/**
 * An invite token is an HMAC of the seat and its link version, so nothing secret is
 * stored in the database, the host can copy a link again at any time, and "new link"
 * just bumps the version. 22 base64url characters carry 132 bits.
 */
/** A table's invite token. Nothing is stored: "new link" bumps the version and the old token stops matching. */
export function inviteToken(secret: string, tableId: string, version: number) {
  return createHmac('sha256', Buffer.from(secret, 'base64')).update(`invite:${tableId}:${version}`).digest('base64url').slice(0, 22);
}

// ---- host sessions ----

export const SESSION_COOKIE = 'ft_session';
const SESSION_DAYS = 30;

export class Sessions {
  constructor(private db: Db) {}

  create(): string {
    const token = newToken();
    const now = new Date().toISOString();
    this.db.prepare('insert into sessions (hash, created, last_seen) values (?, ?, ?)').run(sha256(token), now, now);
    return token;
  }

  valid(token: string | undefined): boolean {
    if (!token) return false;
    const row = this.db.prepare('select last_seen from sessions where hash = ?').get(sha256(token)) as { last_seen: string } | undefined;
    if (!row) return false;
    if (Date.now() - Date.parse(row.last_seen) > SESSION_DAYS * 864e5) {
      this.revoke(token);
      return false;
    }
    this.db.prepare('update sessions set last_seen = ? where hash = ?').run(new Date().toISOString(), sha256(token));
    return true;
  }

  revoke(token: string) {
    this.db.prepare('delete from sessions where hash = ?').run(sha256(token));
  }

  revokeAll() {
    this.db.prepare('delete from sessions').run();
  }
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

export function sessionCookie(token: string, secure: boolean, maxAge = SESSION_DAYS * 86400) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

/** Simple per-address limiter for password attempts. */
export class AttemptLimiter {
  private hits = new Map<string, { n: number; until: number }>();
  constructor(
    private max = 5,
    private windowMs = 60_000,
  ) {}
  allow(key: string): boolean {
    const now = Date.now();
    const h = this.hits.get(key);
    if (!h || h.until < now) {
      this.hits.set(key, { n: 1, until: now + this.windowMs });
      return true;
    }
    h.n++;
    return h.n <= this.max;
  }
  reset(key: string) {
    this.hits.delete(key);
  }
}
