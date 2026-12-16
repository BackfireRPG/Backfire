// Tables and their seats. The host always has seat 1. Each table has one invite link; a
// player who opens it picks an open seat and types their name, and gets a seat key that
// brings them back to that seat later (only its hash is stored).

import { inviteToken, newId, newToken, safeEqual, sha256 } from './auth.ts';
import type { VideoQuality } from '@backfire/protocol';
import type { Db } from './store.ts';

export interface TableRow {
  id: string;
  name: string;
  created: string;
  invite_version: number;
}

export interface SeatRow {
  id: string;
  table_id: string;
  position: number;
  name: string;
  is_host: number;
  key_hash: string | null;
  claimed: string | null;
}

export class Tables {
  constructor(
    private db: Db,
    private secret: () => string,
  ) {}

  create(name: string, hostName: string, players: number): TableRow {
    const table: TableRow = { id: newId(8), name, created: new Date().toISOString(), invite_version: 1 };
    this.db.exec('begin');
    try {
      this.db.prepare('insert into tables (id, name, created) values (?, ?, ?)').run(table.id, table.name, table.created);
      const seat = this.db.prepare('insert into seats (id, table_id, position, name, is_host) values (?, ?, ?, ?, ?)');
      seat.run(newId(), table.id, 0, hostName, 1);
      for (let i = 1; i < players; i++) seat.run(newId(), table.id, i, '', 0);
      this.db.exec('commit');
    } catch (e) {
      this.db.exec('rollback');
      throw e;
    }
    return table;
  }

  list(): TableRow[] {
    return this.db.prepare('select id, name, created, invite_version from tables where archived = 0 order by created desc').all() as unknown as TableRow[];
  }

  get(id: string): TableRow | undefined {
    return this.db.prepare('select id, name, created, invite_version from tables where id = ? and archived = 0').get(id) as TableRow | undefined;
  }

  seats(tableId: string): SeatRow[] {
    return this.db.prepare('select * from seats where table_id = ? order by position').all(tableId) as unknown as SeatRow[];
  }

  invite(table: TableRow): string {
    return inviteToken(this.secret(), table.id, table.invite_version);
  }

  inviteValid(tableId: string, token: string | undefined): boolean {
    const table = this.get(tableId);
    return Boolean(table && token && safeEqual(this.invite(table), token));
  }

  /** The guest seat this seat key belongs to, if any. */
  seatByKey(tableId: string, key: string): SeatRow | undefined {
    return this.db.prepare('select * from seats where table_id = ? and key_hash = ? and is_host = 0').get(tableId, sha256(key)) as SeatRow | undefined;
  }

  hostSeat(tableId: string): SeatRow | undefined {
    return this.db.prepare('select * from seats where table_id = ? and is_host = 1').get(tableId) as SeatRow | undefined;
  }

  /** Takes an open seat. Returns the seat key, or undefined if the seat isn't open (someone was quicker). */
  claim(tableId: string, seatId: string, name: string): string | undefined {
    const key = newToken();
    const done = this.db
      .prepare('update seats set name = ?, key_hash = ?, claimed = ? where table_id = ? and id = ? and is_host = 0 and key_hash is null')
      .run(name, sha256(key), new Date().toISOString(), tableId, seatId);
    return done.changes > 0 ? key : undefined;
  }

  /** Opens a taken seat again; its player's key stops working. */
  free(tableId: string, seatId: string): boolean {
    return this.db.prepare("update seats set name = '', key_hash = null, claimed = null where table_id = ? and id = ? and is_host = 0").run(tableId, seatId).changes > 0;
  }

  /** Makes a new invite link; the old one stops working. Seated players keep their seats. */
  newLink(tableId: string): boolean {
    return this.db.prepare('update tables set invite_version = invite_version + 1 where id = ? and archived = 0').run(tableId).changes > 0;
  }

  videoQuality(tableId: string): VideoQuality {
    const row = this.db.prepare('select video_quality as q from tables where id = ?').get(tableId) as { q: string } | undefined;
    return row?.q === 'low' ? 'low' : 'normal';
  }

  setVideoQuality(tableId: string, quality: VideoQuality) {
    this.db.prepare('update tables set video_quality = ? where id = ?').run(quality, tableId);
  }

  archive(tableId: string): boolean {
    return this.db.prepare('update tables set archived = 1 where id = ?').run(tableId).changes > 0;
  }
}
