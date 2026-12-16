// The live connection to a table. Reconnects by itself after a dropped network, a
// laptop waking up or a server restart, and brings the player back to their seat.

import { t } from './text';
import { CloseCode, PROTOCOL_VERSION, ServerMessage, type Action, type GameView, type Seat, type VideoEvent, type VideoRequest } from '@backfire/protocol';

export type VideoAnswer = { ok: true; data: any } | { ok: false; error: string };

export type ConnState = 'connecting' | 'open' | 'retrying' | 'denied';

const DELAYS = [1, 2, 4, 8, 15];

/** Per browser: the table's invite (from the link), the key to the seat taken with it, and the key of a second player at this computer. */
function stored(kind: 'invite' | 'seat' | 'seat2') {
  const k = (table: string) => `fiasco:${kind}:${table}`;
  return {
    get: (table: string) => localStorage.getItem(k(table)) ?? undefined,
    set: (table: string, value: string) => localStorage.setItem(k(table), value),
    clear: (table: string) => localStorage.removeItem(k(table)),
  };
}
export const invites = stored('invite');
export const seatKeys = stored('seat');
export const secondKeys = stored('seat2');

export class TableConnection {
  state = $state<ConnState>('connecting');
  tableName = $state('');
  /** Null once connected but not seated: the page shows the seats to pick from. `also`: a second player at this computer. */
  you = $state<{ seatId: string; isHost: boolean; also: string[] } | null>(null);
  seats = $state<Seat[]>([]);
  message = $state('');
  retryIn = $state(0);
  claiming = $state(false);
  /** The game as this seat sees it; replaced whole after every change. */
  game = $state.raw<GameView | null>(null);
  /** Counts welcomes and first seats: anything set up per connection (video) starts again when it changes. */
  opened = $state(0);
  /** The last action the server turned down, with its reason. */
  refused = $state('');
  private pending = new Map<string, (r: { ok: boolean; error?: string }) => void>();
  private videoPending = new Map<string, (r: VideoAnswer) => void>();
  /** Camera news from the server (video.svelte.ts listens). */
  onVideoEvent: ((ev: VideoEvent) => void) | null = null;
  private nextId = 0;

  private ws: WebSocket | null = null;
  private attempt = 0;
  private lastError = '';
  private timer: ReturnType<typeof setTimeout> | undefined;
  private countdown: ReturnType<typeof setInterval> | undefined;
  private closed = false;

  constructor(
    readonly tableId: string,
    /** The host comes in by their session cookie, without invite or seat key. */
    readonly asHost: boolean,
  ) {
    this.onOnline = this.onOnline.bind(this);
    window.addEventListener('online', this.onOnline);
    this.connect();
  }

  private onOnline() {
    if (this.state === 'retrying') this.connect();
  }

  private connect() {
    clearTimeout(this.timer);
    clearInterval(this.countdown);
    if (this.closed) return;
    this.state = this.tableName ? 'retrying' : 'connecting';
    this.lastError = '';
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;
    // A second player whose companion's seat was freed takes over as this browser's player.
    if (!this.asHost && !seatKeys.get(this.tableId) && secondKeys.get(this.tableId)) {
      seatKeys.set(this.tableId, secondKeys.get(this.tableId)!);
      secondKeys.clear(this.tableId);
    }
    const seat = this.asHost ? undefined : seatKeys.get(this.tableId);
    const invite = this.asHost ? undefined : invites.get(this.tableId);
    const second = secondKeys.get(this.tableId);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL_VERSION, table: this.tableId, invite, seat, also: second ? [second] : undefined }));
    ws.onmessage = (ev) => {
      const parsed = ServerMessage.safeParse(JSON.parse(String(ev.data)));
      if (!parsed.success) return;
      const msg = parsed.data;
      if (msg.t === 'welcome') {
        this.attempt = 0;
        this.state = 'open';
        this.message = '';
        this.tableName = msg.table.name;
        this.you = msg.you ? { ...msg.you, also: msg.you.also ?? [] } : null;
        this.seats = msg.seats;
        this.opened++;
        if (msg.you && second && !msg.you.also?.length) secondKeys.clear(this.tableId); // the second player's seat was freed meanwhile
        if (!msg.you && seat) {
          seatKeys.clear(this.tableId); // that seat was freed meanwhile
          if (second) {
            this.ws = null; // come back as the second player instead
            ws.close(1000);
            return this.connect();
          }
        }
      } else if (msg.t === 'claimed') {
        if (msg.also && this.you) {
          secondKeys.set(this.tableId, msg.key);
          this.you = { ...this.you, also: [...this.you.also, msg.seatId] };
        } else {
          seatKeys.set(this.tableId, msg.key);
          this.you = { seatId: msg.seatId, isHost: false, also: [] };
          this.opened++;
        }
        this.claiming = false;
        this.message = '';
      } else if (msg.t === 'also') {
        if (this.you) this.you = { ...this.you, also: msg.seats };
        if (!msg.seats.length) secondKeys.clear(this.tableId);
      } else if (msg.t === 'seats') {
        this.seats = msg.seats;
      } else if (msg.t === 'presence') {
        this.seats = this.seats.map((s) => (s.id === msg.seatId ? { ...s, online: msg.online } : s));
      } else if (msg.t === 'game') {
        this.game = msg.view;
      } else if (msg.t === 'ack') {
        const error = msg.ok ? undefined : msg.error ?? 'That didn’t work.';
        if (!msg.ok) this.refused = error!;
        this.pending.get(msg.id)?.({ ok: msg.ok, error });
        this.pending.delete(msg.id);
      } else if (msg.t === 'videoReply') {
        this.videoPending.get(msg.id)?.(msg.ok ? { ok: true, data: msg.data } : { ok: false, error: msg.error ?? 'Video didn’t work just now.' });
        this.videoPending.delete(msg.id);
      } else if (msg.t === 'videoEvent') {
        this.onVideoEvent?.(msg.ev);
      } else if (msg.t === 'error') {
        this.lastError = msg.code;
        this.message = msg.message;
        this.claiming = false;
      }
    };
    ws.onclose = (ev) => {
      if (this.ws !== ws || this.closed) return;
      for (const done of this.pending.values()) done({ ok: false, error: t('The connection dropped. Try again once it’s back.') });
      this.pending.clear();
      for (const done of this.videoPending.values()) done({ ok: false, error: t('The connection dropped.') });
      this.videoPending.clear();
      if (ev.code === CloseCode.denied) {
        if (this.lastError === 'freed') {
          // Back to picking a seat, with the invite if it still works.
          seatKeys.clear(this.tableId);
          this.you = null;
          return this.connect();
        }
        this.state = 'denied';
        return;
      }
      this.state = 'retrying';
      const delay = (DELAYS[Math.min(this.attempt, DELAYS.length - 1)] + Math.random()) * 1000;
      this.attempt++;
      this.retryIn = Math.ceil(delay / 1000);
      this.countdown = setInterval(() => (this.retryIn = Math.max(0, this.retryIn - 1)), 1000);
      this.timer = setTimeout(() => this.connect(), delay);
    };
  }

  /** Takes an open seat under this name; with `also`, for a second player at this computer. */
  claim(seatId: string, name: string, also = false) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.claiming = true;
    this.message = '';
    this.ws.send(JSON.stringify({ t: 'claim', seatId, name, also: also || undefined }));
  }

  /** Does something at the table, as this browser's player or as the second player here (`as`). Resolves when the server has answered (the new view arrives first). */
  act(action: Action, as?: string): Promise<{ ok: boolean; error?: string }> {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      this.refused = t('Not connected right now.');
      return Promise.resolve({ ok: false, error: this.refused });
    }
    const id = `a${++this.nextId}`;
    this.refused = '';
    this.ws.send(JSON.stringify({ t: 'act', id, action, as: as && as !== this.you?.seatId ? as : undefined }));
    return new Promise((done) => this.pending.set(id, done));
  }

  /** A video request (see video.ts on the server); resolves with the server's answer. */
  video(req: VideoRequest): Promise<VideoAnswer> {
    if (this.ws?.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, error: t('Not connected right now.') });
    const id = `v${++this.nextId}`;
    this.ws.send(JSON.stringify({ t: 'video', id, req }));
    return new Promise((done) => this.videoPending.set(id, done));
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.countdown);
    window.removeEventListener('online', this.onOnline);
    this.ws?.close(1000);
  }
}
