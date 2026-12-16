// Live connections: one WebSocket per open browser tab. A browser comes in one of three ways:
//   - with a seat key: a player returning to the seat they took;
//   - with the table's invite: not seated yet, sees the seats live and takes an open one;
//   - with the host's session cookie: the host, at seat 1.
// Several tabs may hold the same seat; it counts as online while any of them is open.
// One browser may also hold a second seat (`also`): two players sharing one computer. It then
// sees both players' hands, and each action says which of the two makes it.
// Seated connections also get the game: their own view of it after every change, and may join
// the table's video (video.ts) over the same WebSocket.

import type { IncomingMessage } from 'node:http';
import type { WebSocket } from 'ws';
import { ClientMessage, CloseCode, PROTOCOL_VERSION, type Action, type Seat, type ServerMessage, type VideoRequest } from '@backfire/protocol';
import type { Games } from './games.ts';
import type { SeatRow, Tables } from './tables.ts';
import { VideoError, type Video } from './video.ts';

interface Conn {
  ws: WebSocket;
  tableId: string;
  /** Null while the player is still picking a seat. */
  seatId: string | null;
  /** Another player sitting at the same computer (at most one). */
  also: string[];
  isHost: boolean;
  /** The invite this connection came in with, checked again when it takes a seat. */
  invite?: string;
  alive: boolean;
  /** For video: the address the browser used to reach us, and where it connected from. */
  hostHeader?: string;
  remoteAddress?: string;
}

const seatsOf = (c: Conn): string[] => (c.seatId ? [c.seatId, ...c.also] : []);
const viewerOf = (c: Conn) => ({ seatId: c.seatId, isHost: c.isHost, also: c.also });

type DenyCode = 'bad-message' | 'unknown-table' | 'not-invited' | 'revoked' | 'freed' | 'version';

export class Hub {
  private byTable = new Map<string, Set<Conn>>();
  /** The newest round of game views being sent per table: an ack waits for it, so views always arrive first. */
  private sending = new Map<string, Promise<void>>();
  private seq = new Map<string, number>();
  private heartbeat: NodeJS.Timeout;

  constructor(
    private tables: Tables,
    private games: Games,
    private video: Video,
    /** Whether this upgrade request carries a valid host session from the same site. */
    private isHostRequest: (req: IncomingMessage) => boolean,
    private log: (msg: string) => void = () => {},
  ) {
    games.onChange = (tableId) => {
      const prev = this.sending.get(tableId) ?? Promise.resolve();
      const next = prev.then(() => this.broadcastGame(tableId));
      this.sending.set(tableId, next);
    };
    // Browsers answer pings on their own; a connection that misses one round is gone.
    this.heartbeat = setInterval(() => {
      for (const conns of this.byTable.values()) {
        for (const c of conns) {
          if (!c.alive) c.ws.terminate();
          else {
            c.alive = false;
            c.ws.ping();
          }
        }
      }
    }, 25_000);
  }

  private send(ws: WebSocket, msg: ServerMessage) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  private deny(ws: WebSocket, code: DenyCode, message: string) {
    this.send(ws, { t: 'error', code, message });
    ws.close(CloseCode.denied, code);
  }

  private online(tableId: string): Set<string> {
    const on = new Set<string>();
    for (const c of this.byTable.get(tableId) ?? []) for (const s of seatsOf(c)) on.add(s);
    return on;
  }

  seatsOf(tableId: string): Seat[] {
    const on = this.online(tableId);
    return this.tables.seats(tableId).map((s) => ({
      id: s.id,
      position: s.position,
      name: s.name,
      isHost: Boolean(s.is_host),
      taken: Boolean(s.is_host || s.key_hash),
      online: on.has(s.id),
    }));
  }

  private broadcast(tableId: string, msg: ServerMessage, except?: Conn) {
    for (const c of this.byTable.get(tableId) ?? []) if (c !== except) this.send(c.ws, msg);
  }

  handle(ws: WebSocket, req: IncomingMessage) {
    let conn: Conn | null = null;
    const helloTimer = setTimeout(() => ws.close(1008, 'no hello'), 10_000);

    ws.on('message', (raw, isBinary) => {
      let msg: ClientMessage;
      try {
        if (isBinary) throw new Error('binary');
        msg = ClientMessage.parse(JSON.parse(raw.toString()));
      } catch {
        if (!conn) return this.deny(ws, 'bad-message', 'Unreadable message.');
        return this.send(ws, { t: 'error', code: 'bad-message', message: 'Unreadable message.' });
      }
      if (msg.t === 'ping') return this.send(ws, { t: 'pong' });
      if (msg.t === 'claim') return conn ? this.claim(conn, msg.seatId, msg.name, Boolean(msg.also)) : this.deny(ws, 'bad-message', 'Say hello first.');
      if (msg.t === 'act') return conn ? this.act(conn, msg.id, msg.action, msg.as) : this.deny(ws, 'bad-message', 'Say hello first.');
      if (msg.t === 'video') return conn ? this.videoRequest(conn, msg.id, msg.req) : this.deny(ws, 'bad-message', 'Say hello first.');
      if (conn) return; // one hello per connection
      clearTimeout(helloTimer);
      if (msg.v !== PROTOCOL_VERSION) return this.deny(ws, 'version', 'This page is out of date. Reload it.');
      const table = this.tables.get(msg.table);
      if (!table) return this.deny(ws, 'unknown-table', 'This table no longer exists.');

      let seat: SeatRow | undefined;
      let isHost = false;
      if (msg.seat) seat = this.tables.seatByKey(table.id, msg.seat);
      // Kept even for a seated player: it lets them add a second player at their computer.
      const invite = msg.invite && this.tables.inviteValid(table.id, msg.invite) ? msg.invite : undefined;
      if (!seat && msg.invite && !invite) return this.deny(ws, 'not-invited', 'This invite link no longer works. Ask the host for the current one.');
      if (!seat && !invite && this.isHostRequest(req)) {
        seat = this.tables.hostSeat(table.id);
        isHost = true;
      }
      if (!seat && !invite) return this.deny(ws, 'not-invited', 'You don’t have a seat at this table. Ask the host for the invite link.');

      const also: string[] = [];
      for (const key of seat ? (msg.also ?? []) : []) {
        const other = this.tables.seatByKey(table.id, key);
        if (other && other.id !== seat!.id && !also.includes(other.id)) also.push(other.id);
      }
      const before = this.online(table.id);
      conn = { ws, tableId: table.id, seatId: seat?.id ?? null, also, isHost, invite, alive: true, hostHeader: req.headers.host, remoteAddress: req.socket.remoteAddress };
      if (!this.byTable.has(table.id)) this.byTable.set(table.id, new Set());
      this.byTable.get(table.id)!.add(conn);
      this.send(ws, {
        t: 'welcome',
        you: seat ? { seatId: seat.id, isHost, also } : null,
        table: { id: table.id, name: table.name },
        seats: this.seatsOf(table.id),
        seq: this.seq.get(table.id) ?? 0,
      });
      for (const s of seatsOf(conn)) if (!before.has(s)) this.broadcast(table.id, { t: 'presence', seatId: s, online: true }, conn);
      if (seat) void this.sendGame(conn);
    });

    ws.on('pong', () => {
      if (conn) conn.alive = true;
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (!conn) return;
      this.video.leave(conn);
      const set = this.byTable.get(conn.tableId);
      set?.delete(conn);
      if (set) {
        const on = this.online(conn.tableId);
        for (const s of seatsOf(conn)) if (!on.has(s)) this.broadcast(conn.tableId, { t: 'presence', seatId: s, online: false });
      }
      if (set && !set.size) this.byTable.delete(conn.tableId);
    });
    ws.on('error', () => ws.terminate());
  }

  private claim(conn: Conn, seatId: string, name: string, also: boolean) {
    if (conn.seatId) return also ? this.claimAlso(conn, seatId, name) : this.send(conn.ws, { t: 'error', code: 'bad-message', message: 'You already have a seat.' });
    if (!this.tables.inviteValid(conn.tableId, conn.invite)) return this.deny(conn.ws, 'revoked', 'The host made a new invite link. Ask them for it.');
    const key = this.tables.claim(conn.tableId, seatId, name);
    if (!key) return this.send(conn.ws, { t: 'error', code: 'seat-taken', message: 'Someone took that seat just now. Pick another.' });
    conn.seatId = seatId;
    this.send(conn.ws, { t: 'claimed', seatId, key });
    this.seatsChanged(conn.tableId);
    void this.sendGame(conn);
  }

  /** A second player sits down at the same computer. */
  private claimAlso(conn: Conn, seatId: string, name: string) {
    const fail = (code: 'bad-message' | 'not-invited' | 'seat-taken', message: string) => this.send(conn.ws, { t: 'error', code, message });
    if (conn.also.length) return fail('bad-message', 'Two players at one computer is the most.');
    if (!conn.isHost && !this.tables.inviteValid(conn.tableId, conn.invite)) return fail('not-invited', 'Adding a player needs the table’s current invite link. Open it on this computer first.');
    const key = this.tables.claim(conn.tableId, seatId, name);
    if (!key) return fail('seat-taken', 'Someone took that seat just now. Pick another.');
    conn.also.push(seatId);
    this.send(conn.ws, { t: 'claimed', seatId, key, also: true });
    this.seatsChanged(conn.tableId);
    void this.sendGame(conn);
  }

  private act(conn: Conn, id: string, action: Action, as?: string) {
    if (!conn.seatId) return this.send(conn.ws, { t: 'ack', id, ok: false, error: 'Take a seat first.' });
    const seatId = as ?? conn.seatId;
    if (!seatsOf(conn).includes(seatId)) return this.send(conn.ws, { t: 'ack', id, ok: false, error: 'That player isn’t at this computer.' });
    // Host powers go with the host's own seat, not with a guest sharing the host's screen.
    const actor = { seatId, isHost: conn.isHost && seatId === conn.seatId };
    void this.games.act(conn.tableId, actor, action).then(async (r) => {
      await this.sending.get(conn.tableId);
      this.send(conn.ws, r.ok ? { t: 'ack', id, ok: true } : { t: 'ack', id, ok: false, error: r.error });
    });
  }

  private videoRequest(conn: Conn, id: string, req: VideoRequest) {
    const seatId = conn.seatId;
    if (!seatId) return this.send(conn.ws, { t: 'videoReply', id, ok: false, error: 'Take a seat first.' });
    const info = () => ({
      tableId: conn.tableId,
      seatId,
      isHost: conn.isHost,
      hostHeader: conn.hostHeader,
      remoteAddress: conn.remoteAddress,
      notify: (ev: import('@backfire/protocol').VideoEvent) => this.send(conn.ws, { t: 'videoEvent', ev }),
    });
    this.video.request(conn, info, req).then(
      (data) => this.send(conn.ws, { t: 'videoReply', id, ok: true, data }),
      (e) => {
        if (!(e instanceof VideoError)) this.log(`video ${req.do}: ${(e as Error).message}`);
        this.send(conn.ws, { t: 'videoReply', id, ok: false, error: e instanceof VideoError ? e.message : 'Video didn’t work just now.' });
      },
    );
  }

  /** This connection's view of the table's game. */
  private async sendGame(conn: Conn) {
    try {
      const game = await this.games.current(conn.tableId);
      if (!conn.seatId) return;
      this.send(conn.ws, { t: 'game', view: await this.games.view(game, viewerOf(conn)) });
    } catch (e) {
      this.log(`game for table ${conn.tableId}: ${(e as Error).message}`);
    }
  }

  /** Everyone seated at the table gets their own view of the game as it is now. */
  private async broadcastGame(tableId: string) {
    try {
      const game = await this.games.peek(tableId);
      if (!game) return;
      const views = new Map<string, string>();
      for (const c of this.byTable.get(tableId) ?? []) {
        if (!c.seatId || c.ws.readyState !== c.ws.OPEN) continue;
        const key = `${c.seatId}:${c.isHost}:${c.also.join(',')}`;
        if (!views.has(key)) views.set(key, JSON.stringify({ t: 'game', view: await this.games.view(game, viewerOf(c)) } satisfies ServerMessage));
        c.ws.send(views.get(key)!);
      }
    } catch (e) {
      this.log(`game for table ${tableId}: ${(e as Error).message}`);
    }
  }

  /** Tells everyone at the table about taken, freed or renamed seats. */
  seatsChanged(tableId: string) {
    const seq = (this.seq.get(tableId) ?? 0) + 1;
    this.seq.set(tableId, seq);
    this.broadcast(tableId, { t: 'seats', seats: this.seatsOf(tableId), seq });
  }

  /** The host freed a seat: its player is sent back to pick again (if their invite still works). */
  seatFreed(tableId: string, seatId: string) {
    for (const c of [...(this.byTable.get(tableId) ?? [])]) {
      if (c.seatId === seatId) this.deny(c.ws, 'freed', 'The host freed your seat.');
      else if (c.also.includes(seatId)) {
        c.also = c.also.filter((s) => s !== seatId);
        this.send(c.ws, { t: 'also', seats: c.also });
        void this.sendGame(c);
      }
    }
    this.seatsChanged(tableId);
  }

  /** The host made a new invite link: anyone still picking a seat with the old one is let go. */
  linkReplaced(tableId: string) {
    for (const c of [...(this.byTable.get(tableId) ?? [])]) {
      if (!c.seatId) this.deny(c.ws, 'revoked', 'The host made a new invite link. Ask them for it.');
    }
  }

  tableRemoved(tableId: string) {
    for (const c of [...(this.byTable.get(tableId) ?? [])]) this.deny(c.ws, 'unknown-table', 'The host removed this table.');
    this.games.forget(tableId);
  }

  close() {
    clearInterval(this.heartbeat);
    for (const conns of this.byTable.values()) for (const c of conns) c.ws.close(CloseCode.restarting, 'server stopping');
  }
}
