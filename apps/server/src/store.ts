// The data folder: config.json (settings and secrets, readable only by the host's
// account) and fiasco.db (SQLite: tables, seats, host sessions, games and their events,
// each table's camera quality).

import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync as Db } from 'node:sqlite';

export const DEFAULT_PORT = 30000;

/** Where the data folder goes when --data isn't given, following each system's convention (as Foundry does). */
export function defaultDataDir(): string {
  const home = homedir();
  if (platform() === 'win32') return join(process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local'), 'Backfire');
  if (platform() === 'darwin') return join(home, 'Library', 'Application Support', 'Backfire');
  return join(process.env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'Backfire');
}

export interface HttpsConfig {
  mode: 'duckdns' | 'custom' | 'selfsigned';
  subdomain?: string;
  token?: string;
  email?: string;
  /** Use Let's Encrypt's staging service (for testing; browsers don't trust its certificates). */
  staging?: boolean;
  certFile?: string;
  keyFile?: string;
  publicName?: string;
}

export interface Config {
  version: 1;
  port: number;
  /** Signs invite links. Changing it revokes every link. */
  secret: string;
  hostName?: string;
  passwordHash?: string;
  https?: HttpsConfig;
}

export class ConfigStore {
  private constructor(
    readonly file: string,
    public data: Config,
  ) {}

  static async load(dataDir: string): Promise<ConfigStore> {
    const file = join(dataDir, 'config.json');
    if (existsSync(file)) {
      const data = JSON.parse(await readFile(file, 'utf8')) as Config;
      return new ConfigStore(file, data);
    }
    const store = new ConfigStore(file, { version: 1, port: DEFAULT_PORT, secret: randomBytes(32).toString('base64') });
    await store.save();
    return store;
  }

  get setUp() {
    return Boolean(this.data.passwordHash && this.data.https);
  }

  async save() {
    const tmp = this.file + '.tmp';
    await writeFile(tmp, JSON.stringify(this.data, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, this.file);
    await chmod(this.file, 0o600).catch(() => {});
  }
}

export async function ensureDataDir(dataDir: string) {
  for (const sub of ['', 'certs', 'playsets', 'logs']) await mkdir(join(dataDir, sub), { recursive: true, mode: 0o700 });
}

// ---- SQLite ----

const MIGRATIONS = [
  `create table tables (
     id text primary key,
     name text not null,
     created text not null,
     archived integer not null default 0,
     invite_version integer not null default 1
   );
   create table seats (
     id text primary key,
     table_id text not null references tables(id),
     position integer not null,
     name text not null default '',
     is_host integer not null default 0,
     key_hash text,
     claimed text
   );
   create index seats_by_table on seats(table_id, position);
   create table sessions (
     hash text primary key,
     created text not null,
     last_seen text not null
   );`,
  // Games and their event logs. The table is rebuilt by replaying a game's events
  // that weren't undone; an undo is itself an event, and the events it took back stay, marked.
  `create table games (
     id text primary key,
     table_id text not null references tables(id),
     created text not null,
     ended text,
     start text not null
   );
   create index games_by_table on games(table_id, created);
   create table events (
     game_id text not null references games(id),
     seq integer not null,
     type text not null,
     data text not null,
     by_seat text,
     at text not null,
     reverted integer not null default 0,
     primary key (game_id, seq)
   );`,
  // Each table's camera quality, chosen by the host.
  `alter table tables add column video_quality text not null default 'normal';`,
];

export function openDb(file: string): Db {
  // node:sqlite is still marked experimental in Node 22; load it here, after main.ts has quietened that warning.
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 2000;');
  const { user_version: version } = db.prepare('pragma user_version').get() as { user_version: number };
  for (let i = version; i < MIGRATIONS.length; i++) {
    db.exec('begin');
    db.exec(MIGRATIONS[i]);
    db.exec(`pragma user_version = ${i + 1}`);
    db.exec('commit');
  }
  return db;
}

export type { Db };
