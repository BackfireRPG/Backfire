// Messages between the browser and the server, and the JSON shapes of the HTTP API.
// Both sides validate with these schemas, so this file is the contract.

import { z } from 'zod';

export const PROTOCOL_VERSION = 2;

// ---- shared shapes ----

export const Seat = z.object({
  id: z.string(),
  position: z.number().int().min(0),
  /** Empty while the seat is open. */
  name: z.string(),
  isHost: z.boolean(),
  /** A player sits here. The host's seat is always taken. */
  taken: z.boolean(),
  online: z.boolean(),
});
export type Seat = z.infer<typeof Seat>;

export const TableInfo = z.object({
  id: z.string(),
  name: z.string(),
});
export type TableInfo = z.infer<typeof TableInfo>;

// ---- WebSocket: browser → server ----

export const Hello = z.object({
  t: z.literal('hello'),
  v: z.literal(PROTOCOL_VERSION),
  table: z.string().min(1).max(64),
  /** The table's invite token: lets a player see the seats and take an open one. */
  invite: z.string().max(128).optional(),
  /** The key a player got when they took their seat: brings them back to it. The host is recognised by their session cookie instead. */
  seat: z.string().max(128).optional(),
  /** Seat keys of other players at this computer (two people sharing one screen). */
  also: z.array(z.string().max(128)).max(1).optional(),
  /** Last change the browser saw; the server sends only what is newer. */
  lastSeq: z.number().int().min(0).optional(),
});

/**
 * Take an open seat (needs a valid invite). With `also`, a browser that already has a seat adds a
 * second player sitting at the same computer (the host needs no invite for that).
 */
export const Claim = z.object({ t: z.literal('claim'), seatId: z.string().max(64), name: z.string().trim().min(1).max(40), also: z.boolean().optional() });

export const Ping = z.object({ t: z.literal('ping') });


// ---- WebSocket: server → browser ----

export const Welcome = z.object({
  t: z.literal('welcome'),
  /** Null: not seated yet, so the page shows the open seats to pick from. */
  /** `also`: the other players at this computer (see Hello). */
  you: z.object({ seatId: z.string(), isHost: z.boolean(), also: z.array(z.string()).optional() }).nullable(),
  table: TableInfo,
  seats: z.array(Seat),
  seq: z.number().int(),
});

export const SeatsChanged = z.object({ t: z.literal('seats'), seats: z.array(Seat), seq: z.number().int() });

/** The seat is yours. Keep the key: it brings you back to this seat later. */
export const Claimed = z.object({ t: z.literal('claimed'), seatId: z.string(), key: z.string(), also: z.boolean().optional() });

/** The other players at this computer changed (the host freed one of their seats). */
export const Also = z.object({ t: z.literal('also'), seats: z.array(z.string()) });

export const Presence = z.object({ t: z.literal('presence'), seatId: z.string(), online: z.boolean() });

export const Pong = z.object({ t: z.literal('pong') });

export const ErrorCode = z.enum([
  'bad-message',
  'unknown-table',
  'not-invited',
  /** The host made a new table link; the old one no longer works. */
  'revoked',
  /** Someone else took that seat first. */
  'seat-taken',
  /** The host freed your seat. */
  'freed',
  'version',
  /** An action that wasn't accepted (not yours to do, or the card moved meanwhile). */
  'refused',
]);
export const ServerError = z.object({ t: z.literal('error'), code: ErrorCode, message: z.string() });


/** WebSocket close codes the browser acts on (4000–4999 are free for applications). */
export const CloseCode = {
  /** Don't reconnect as before: the link was replaced, never valid, or the seat was freed. */
  denied: 4001,
  /** The server is stopping; reconnect after a pause. */
  restarting: 4002,
} as const;

// ---- HTTP API ----

export const HttpsMode = z.enum(['duckdns', 'custom', 'selfsigned']);
export type HttpsMode = z.infer<typeof HttpsMode>;

export const SetupRequest = z.object({
  password: z.string().min(8).max(200),
  hostName: z.string().trim().min(1).max(40),
  https: z.discriminatedUnion('mode', [
    z.object({
      mode: z.literal('duckdns'),
      /** The part before .duckdns.org. */
      subdomain: z.string().regex(/^[a-z0-9-]{1,63}$/),
      token: z.string().regex(/^[0-9a-f-]{36}$/i),
      email: z.string().email().optional(),
      /** The host agreed to Let's Encrypt's Subscriber Agreement. */
      agree: z.literal(true),
    }),
    z.object({ mode: z.literal('custom'), certFile: z.string().min(1), keyFile: z.string().min(1), publicName: z.string().min(1) }),
    z.object({ mode: z.literal('selfsigned'), publicName: z.string().min(1).optional() }),
  ]),
});
export type SetupRequest = z.infer<typeof SetupRequest>;

export const ServerStatus = z.object({
  setUp: z.boolean(),
  /** True when this request came from the host's own computer. */
  local: z.boolean(),
  signedIn: z.boolean(),
  hostName: z.string().optional(),
  port: z.number(),
  https: z
    .object({
      mode: HttpsMode,
      publicUrl: z.string(),
      /** The same server on the home network, when publicUrl is an internet address (self-signed only). */
      homeUrl: z.string().optional(),
      state: z.enum(['ready', 'pending', 'error']),
      detail: z.string().optional(),
      expires: z.string().optional(),
    })
    .optional(),
});
export type ServerStatus = z.infer<typeof ServerStatus>;

export const LoginRequest = z.object({ password: z.string().min(1).max(200) });

export const CreateTableRequest = z.object({
  name: z.string().trim().min(1).max(60),
  /** Players at the table, the host included. */
  players: z.number().int().min(3).max(6),
});
export type CreateTableRequest = z.infer<typeof CreateTableRequest>;

export const HostTable = TableInfo.extend({
  created: z.string(),
  /** The one link the host sends to everyone; each player picks a seat. */
  invite: z.string(),
  /** The same link with the home-network address, for players in the host's home (self-signed only). */
  homeInvite: z.string().optional(),
  seats: z.array(Seat),
});
export type HostTable = z.infer<typeof HostTable>;

// ---- playsets (cards imported from a print-and-play PDF in the host's browser) ----

export const CardKind = z.enum(['relationship', 'need', 'object', 'location', 'blank', 'setAside', 'outcome', 'aftermath', 'letsNot']);
export type CardKind = z.infer<typeof CardKind>;

/** Where a card image sits inside the playset's folder; empty when that side has nothing printed. */
export const CardImagePath = z.string().regex(/^(cards\/[a-z0-9-]{1,40}\.(webp|jpg))?$/);

const CardFace = z.object({ image: CardImagePath, lines: z.array(z.string().max(400)).max(80) });

export const PlaysetCard = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,24}$/),
  index: z.number().int().min(0),
  sheet: z.number().int().min(0),
  row: z.number().int().min(0),
  col: z.number().int().min(0),
  kind: CardKind,
  code: z.string().max(24).optional(),
  title: z.string().max(200).optional(),
  detail: z.string().max(1000).optional(),
  name: z.string().max(80).optional(),
  polarity: z.enum(['positive', 'negative']).optional(),
  colour: z.enum(['red', 'blue']).optional(),
  total: z.string().max(12).optional(),
  tilt: z.object({ value: z.number().int().min(0).max(9).optional(), category: z.string().max(80).optional(), text: z.string().max(400).optional() }).optional(),
  role: z.enum(['cover', 'kickers', 'other']).optional(),
  accent: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  front: CardFace,
  back: CardFace,
  flags: z.array(z.string().max(40)).max(12),
});
export type PlaysetCard = z.infer<typeof PlaysetCard>;

export const PlaysetManifest = z.object({
  format: z.literal('fiasco-table/playset@1'),
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  /**
   * Where the cards came from: a PDF the host imported (the default), or typed in the playset
   * creator. Typed cards have no pictures; source, layout and image then hold neutral values.
   */
  origin: z.enum(['pdf', 'typed']).optional(),
  title: z.string().trim().min(1).max(100),
  deck: z.enum(['playset', 'engine']),
  lang: z.enum(['en', 'pl']),
  source: z.object({
    file: z.string().max(260),
    pages: z.number().int().min(1).max(1000),
    pageSize: z.object({ w: z.number().positive(), h: z.number().positive() }),
  }),
  layout: z.object({
    cols: z.number().int().min(1).max(20),
    rows: z.number().int().min(1).max(20),
    card: z.object({ w: z.number().positive(), h: z.number().positive() }),
    orientation: z.enum(['landscape', 'portrait']),
    duplex: z.enum(['long', 'short', 'none']),
    gridMethod: z.array(z.enum(['lines', 'copied', 'manual'])).max(1000),
  }),
  image: z.object({ w: z.number().int().positive(), h: z.number().int().positive(), type: z.string().max(40) }),
  counts: z.partialRecord(CardKind, z.number().int().min(0)),
  cards: z.array(PlaysetCard).min(1).max(400),
  warnings: z.array(z.string().max(400)).max(400),
  /** Offer the names printed on the card backs as character names during play. */
  useNames: z.boolean().optional(),
  /** Set by the server when the cards were uploaded; part of the image URLs, so a re-import isn't served from cache. */
  saved: z.string().optional(),
  /** Set by the server when the host last changed the text or sorting. */
  edited: z.string().optional(),
});
export type PlaysetManifest = z.infer<typeof PlaysetManifest>;

export const SavePlaysetRequest = z.object({
  manifest: PlaysetManifest,
  /** Replace a saved playset with the same id. */
  replace: z.boolean().optional(),
  /** The source PDF will be uploaded too (kept so it can be imported again later). */
  withSource: z.boolean().optional(),
});
export type SavePlaysetRequest = z.infer<typeof SavePlaysetRequest>;

/** Answer to SavePlaysetRequest: upload each listed file to /api/uploads/<upload>/<path>, then finish. */
export const UploadStarted = z.object({ upload: z.string(), files: z.array(z.string()) });
export type UploadStarted = z.infer<typeof UploadStarted>;

export const PlaysetSummary = z.object({
  id: z.string(),
  title: z.string(),
  deck: z.enum(['playset', 'engine']),
  lang: z.enum(['en', 'pl']),
  counts: z.partialRecord(CardKind, z.number()),
  cards: z.number().int(),
  /** Character names on the backs, and whether they are offered in play. */
  names: z.number().int(),
  useNames: z.boolean(),
  saved: z.string(),
  /** Card images are at base + their path, e.g. base + "cards/c01-front.webp". */
  base: z.string(),
  cover: z.string().optional(),
  hasSource: z.boolean(),
  /** Made in the playset creator: edited there, not on the review screen. */
  typed: z.boolean(),
});
export type PlaysetSummary = z.infer<typeof PlaysetSummary>;

export const PlaysetDetail = z.object({ manifest: PlaysetManifest, base: z.string(), hasSource: z.boolean() });
export type PlaysetDetail = z.infer<typeof PlaysetDetail>;

// ---- the game ----
// The server keeps the table as zones of cards and checks only who may touch what and who may
// see what; it never checks whether a move is legal in Fiasco. The host decides.

export const Phase = z.enum(['setup', 'act1', 'tilt', 'act2', 'aftermath']);
export type Phase = z.infer<typeof Phase>;
export const Polarity = z.enum(['positive', 'negative']);
export type Polarity = z.infer<typeof Polarity>;

const SeatId = z.string().regex(/^[a-z0-9]{1,64}$/);
/** A card in the game: "p." + its id in the playset, or "e." + its id in the Engine deck. */
export const CardId = z.string().regex(/^[pe]\.[a-z0-9-]{1,24}$/);
/**
 * Where a card is. deck: undealt playset cards. setAside: playset cards not in play (cover, blanks).
 * box: Engine cards not in play (Aftermath, Let's Not, spare Outcomes). pos / neg: the Outcome pool.
 * tilt: the Tilt area. hand:<seat>, out:<seat> (Outcomes given to that player), after:<seat>
 * (their Aftermath card). pair:<i>: the tile between seat i and seat i+1 in turn order.
 */
export const ZoneId = z.string().regex(/^(deck|setAside|box|pos|neg|tilt|(hand|out|after):[a-z0-9]{1,64}|pair:[0-5])$/);
export type ZoneId = z.infer<typeof ZoneId>;

export const Action = z.discriminatedUnion('type', [
  /** Host, before the deal: which playset and Engine deck this game uses. */
  z.object({ type: z.literal('configure'), playset: z.string().max(63).nullable(), engine: z.string().max(63).nullable() }),
  /** Host, before the deal: two players change places (seat order is turn order). */
  z.object({ type: z.literal('swapSeats'), a: SeatId, b: SeatId }),
  /** Host: shuffle and deal playset cards to every hand, and fill the Outcome pool. Starts the cards over. */
  z.object({ type: z.literal('deal'), each: z.number().int().min(0).max(30), pos: z.number().int().min(0).max(60), neg: z.number().int().min(0).max(60) }),
  /** A player puts a card from their hand on a tile. */
  z.object({ type: z.literal('play'), card: CardId, pair: z.number().int().min(0).max(5) }),
  /** Host: put a card they can see anywhere. */
  z.object({ type: z.literal('move'), card: CardId, to: ZoneId }),
  /** Turn a card over: a player their own Outcomes, the host any card they can see. */
  z.object({ type: z.literal('flip'), card: CardId }),
  /** Host: turn all of one player's Outcomes face up (for the Tilt and the Aftermath). */
  z.object({ type: z.literal('reveal'), seat: SeatId }),
  /** Host: give the top positive or negative Outcome from the pool to a player, face down. */
  z.object({ type: z.literal('give'), polarity: Polarity, seat: SeatId }),
  /** A player names their character; the host can name anyone's. */
  z.object({ type: z.literal('character'), seat: SeatId, name: z.string().trim().max(60) }),
  /** Host: move the table to a phase. */
  z.object({ type: z.literal('phase'), phase: Phase }),
  /** Host: start the next scene, with whose scene it is. */
  z.object({ type: z.literal('scene'), seat: SeatId, mode: z.enum(['establish', 'resolve']).nullable() }),
  /** Host: shuffle the undealt cards. */
  z.object({ type: z.literal('shuffle') }),
  /** Anyone: raise a Let's Not. It shows on every screen until the host deals with it. */
  z.object({ type: z.literal('letsNot') }),
  z.object({ type: z.literal('letsNotClear') }),
  /** Host: which Aftermath colour goes with a positive total (the helper's suggestion only). */
  z.object({ type: z.literal('aftermathColours'), positive: z.enum(['red', 'blue']) }),
  /** Host: take back the last action, or every action after event `to` (e.g. back to the start of the scene). */
  z.object({ type: z.literal('undo'), to: z.number().int().min(0).optional() }),
  /** Host: end this game and start a new one at the same table. */
  z.object({ type: z.literal('newGame') }),
]);
export type Action = z.infer<typeof Action>;

/** One card in a zone, as one viewer sees it: its id if they may see it, otherwise only what everyone knows. */
export const CardRef = z.object({
  id: CardId.nullable(),
  /** Face up (Outcomes; other zones have a fixed face). */
  up: z.boolean().optional(),
  /** Outcomes are positive or negative for all to see; their value stays hidden until flipped. */
  polarity: Polarity.optional(),
});
export type CardRef = z.infer<typeof CardRef>;

/** What a viewer may know about a card they can see. Images are URLs on this server. */
export const CardInfo = z.object({
  deck: z.enum(['playset', 'engine']),
  kind: CardKind,
  title: z.string().optional(),
  detail: z.string().optional(),
  name: z.string().optional(),
  code: z.string().optional(),
  polarity: Polarity.optional(),
  colour: z.enum(['red', 'blue']).optional(),
  total: z.string().optional(),
  tilt: z.object({ value: z.number().optional(), category: z.string().optional(), text: z.string().optional() }).optional(),
  accent: z.string().optional(),
  front: z.string(),
  back: z.string(),
});
export type CardInfo = z.infer<typeof CardInfo>;

export const DeckInfo = z.object({
  id: z.string(),
  title: z.string(),
  lang: z.enum(['en', 'pl']),
  orientation: z.enum(['landscape', 'portrait']),
  /** Card height divided by width. */
  ratio: z.number(),
  useNames: z.boolean(),
});
export type DeckInfo = z.infer<typeof DeckInfo>;

/** One line of the table's log, with only what everyone may know. */
export const LogEntry = z.object({
  seq: z.number().int(),
  at: z.string(),
  type: z.string(),
  by: SeatId.nullable(),
  card: CardId.optional(),
  seat: SeatId.optional(),
  /** The second seat, when two are involved (seats swapped). */
  other: SeatId.optional(),
  from: ZoneId.optional(),
  to: ZoneId.optional(),
  polarity: Polarity.optional(),
  phase: Phase.optional(),
  scene: z.number().int().optional(),
  mode: z.string().optional(),
  name: z.string().optional(),
  n: z.number().int().optional(),
  pos: z.number().int().optional(),
  neg: z.number().int().optional(),
});
export type LogEntry = z.infer<typeof LogEntry>;

/** The table as one seat sees it. Sent whole after every change: it is small. */
export const GameView = z.object({
  id: z.string(),
  seq: z.number().int(),
  phase: Phase,
  scene: z.number().int(),
  sceneSeat: SeatId.nullable(),
  sceneMode: z.enum(['establish', 'resolve']).nullable(),
  /** Event that started the current scene (or phase): the host's "undo back to the start of the scene". */
  sceneStart: z.number().int(),
  /** Who has had a scene in this act, in order (the current one last). */
  sceneSeats: z.array(SeatId),
  order: z.array(SeatId),
  characters: z.record(z.string(), z.string()),
  dealt: z.boolean(),
  config: z.object({ playset: z.string().nullable(), engine: z.string().nullable() }),
  decks: z.object({ playset: DeckInfo.nullable(), engine: DeckInfo.nullable() }),
  zones: z.record(z.string(), z.array(CardRef)),
  cards: z.record(z.string(), CardInfo),
  letsNot: z.object({ by: SeatId, seq: z.number().int() }).nullable(),
  aftermathPositive: z.enum(['red', 'blue']),
  log: z.array(LogEntry),
  canUndo: z.boolean(),
});
export type GameView = z.infer<typeof GameView>;

// ---- Video ----
// Cameras go through the host's server (a mediasoup router), video only. The browser asks for
// transports and producers/consumers with `video` requests; the server answers each with a
// `videoReply` carrying the same id, and tells everyone about cameras with `videoEvent`.
// WebRTC parameter objects are checked by mediasoup itself, so here they are only size-capped
// (the WebSocket refuses messages over 64 KB).

export const VideoQuality = z.enum(['normal', 'low']);
export type VideoQuality = z.infer<typeof VideoQuality>;
/** What each quality means for a camera stream: the browser encodes to it, the server caps it. */
export const VIDEO_QUALITY: Record<VideoQuality, { maxBitrate: number; maxFramerate: number }> = {
  normal: { maxBitrate: 250_000, maxFramerate: 15 },
  low: { maxBitrate: 120_000, maxFramerate: 10 },
};

const Params = z.record(z.string(), z.unknown());
const Id = z.string().min(1).max(64);

export const VideoRequest = z.discriminatedUnion('do', [
  /** Join the table's video: answers with the router's capabilities, the cameras on now and the quality. */
  z.object({ do: z.literal('join') }),
  /** A send transport (for your camera) or a receive transport (for everyone else's, with your browser's capabilities). */
  z.object({ do: z.literal('transport'), direction: z.enum(['send', 'recv']), rtpCapabilities: Params.optional() }),
  z.object({ do: z.literal('connect'), transport: Id, dtlsParameters: Params }),
  /** Your camera, on your send transport. Video only. */
  z.object({ do: z.literal('produce'), kind: z.enum(['audio', 'video']), rtpParameters: Params }),
  z.object({ do: z.literal('stop') }),
  z.object({ do: z.literal('consume'), producer: Id }),
  z.object({ do: z.literal('resume'), consumer: Id }),
  /** Host only. */
  z.object({ do: z.literal('quality'), quality: VideoQuality }),
  z.object({ do: z.literal('stats') }),
]);
export type VideoRequest = z.infer<typeof VideoRequest>;

export const Camera = z.object({ seatId: z.string(), producer: z.string() });
export type Camera = z.infer<typeof Camera>;

export const VideoJoined = z.object({ rtpCapabilities: Params, cameras: z.array(Camera), quality: VideoQuality });
export type VideoJoined = z.infer<typeof VideoJoined>;

/** Measured on the server, in kbps: what each seat sends in, and what the server sends out to each. */
export const VideoStats = z.object({
  seats: z.array(z.object({ seatId: z.string(), in: z.number(), out: z.number(), where: z.enum(['this computer', 'home network', 'internet']) })),
});
export type VideoStats = z.infer<typeof VideoStats>;

export const VideoEvent = z.discriminatedUnion('event', [
  z.object({ event: z.literal('camera'), seatId: z.string(), producer: z.string() }),
  z.object({ event: z.literal('gone'), seatId: z.string(), producer: z.string() }),
  z.object({ event: z.literal('quality'), quality: VideoQuality }),
  /** The video router restarted: join again. */
  z.object({ event: z.literal('reset') }),
]);
export type VideoEvent = z.infer<typeof VideoEvent>;

// ---- WebSocket unions ----

/** Do something at the table. The server answers with an ack carrying the same id. */
export const Act = z.object({
  t: z.literal('act'),
  id: z.string().min(1).max(40),
  action: Action,
  /** Which player at this computer does it (default: the browser's own seat). */
  as: z.string().max(64).optional(),
});

export const Video = z.object({ t: z.literal('video'), id: z.string().min(1).max(40), req: VideoRequest });

export const ClientMessage = z.discriminatedUnion('t', [Hello, Claim, Ping, Act, Video]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export const Ack = z.object({ t: z.literal('ack'), id: z.string(), ok: z.boolean(), error: z.string().optional() });
export const GameMessage = z.object({ t: z.literal('game'), view: GameView });

export const VideoReply = z.object({ t: z.literal('videoReply'), id: z.string(), ok: z.boolean(), data: z.unknown().optional(), error: z.string().optional() });
export const VideoEventMessage = z.object({ t: z.literal('videoEvent'), ev: VideoEvent });

export const ServerMessage = z.discriminatedUnion('t', [Welcome, Claimed, Also, SeatsChanged, Presence, Pong, ServerError, Ack, GameMessage, VideoReply, VideoEventMessage]);
export type ServerMessage = z.infer<typeof ServerMessage>;
