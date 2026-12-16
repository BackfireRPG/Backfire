// Cameras: a mediasoup video router inside the server process. Each browser
// sends its camera once; the server forwards it to the others at the same table. Everything goes
// through one UDP port, the same number as the web port. Video only: audio is refused.
//
// Each browser is told which address to send video to, worked out from the address it used to
// open the page, so the same server works on this computer, on the home network and from the
// internet (through the forwarded port).

import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import * as mediasoup from 'mediasoup';
import type { types as ms } from 'mediasoup';
import { VIDEO_QUALITY, type Camera, type VideoEvent, type VideoJoined, type VideoQuality, type VideoRequest, type VideoStats } from '@backfire/protocol';
import { isLoopback, isPrivate } from './listener.ts';

export { isPrivate };

const CODECS: ms.RouterRtpCodecCapability[] = [
  { kind: 'video', mimeType: 'video/VP8', clockRate: 90000 },
  { kind: 'video', mimeType: 'video/H264', clockRate: 90000, parameters: { 'packetization-mode': 1, 'profile-level-id': '42e01f', 'level-asymmetry-allowed': 1 } },
];
/** Most cameras one browser may watch at once (5 others, plus room for tabs that reconnect). */
const MAX_CONSUMERS = 12;

export type Where = VideoStats['seats'][number]['where'];

/** What the hub knows about a connection that joins the video. */
export interface PeerInfo {
  tableId: string;
  seatId: string;
  isHost: boolean;
  /** The Host header of the page's WebSocket request: the address the browser used to reach us. */
  hostHeader: string | undefined;
  /** Where the browser connected from. */
  remoteAddress: string | undefined;
  notify: (ev: VideoEvent) => void;
}

interface Peer extends PeerInfo {
  where: Where;
  addresses: Promise<string[]>;
  send?: ms.WebRtcTransport;
  recv?: ms.WebRtcTransport;
  rtpCapabilities?: ms.RtpCapabilities;
  producer?: ms.Producer;
  consumers: Map<string, ms.Consumer>;
}

interface Room {
  router: Promise<ms.Router>;
  peers: Set<Peer>;
  /** One camera per seat: if a player has two tabs open, the newest camera wins. */
  cameras: Map<string, { producer: ms.Producer; peer: Peer }>;
}

/** A refusal with a reason the player can read. */
export class VideoError extends Error {}

export interface QualityStore {
  get(tableId: string): VideoQuality;
  set(tableId: string, quality: VideoQuality): void;
}

export class Video {
  private worker?: ms.Worker;
  private server?: ms.WebRtcServer;
  private families = new Set<number>();
  private rooms = new Map<string, Room>();
  private peers = new Map<object, Peer>();
  private closed = false;
  /** Why cameras are off, if they are; null while the video router runs. */
  off: string | null = 'Cameras are starting.';
  port = 0;

  constructor(
    private quality: QualityStore,
    private log: (msg: string) => void = () => {},
  ) {}

  /** Starts the video router on this UDP port. If it can't, the table still works, without cameras. */
  async start(port: number) {
    this.port = port;
    try {
      const worker = await mediasoup.createWorker({ logLevel: 'warn' });
      worker.on('died', (e) => this.died(e));
      this.worker = worker;
      this.server = await this.listen(worker, port);
      this.off = null;
    } catch (e) {
      const msg = (e as Error).message;
      this.off = /in use|EADDRINUSE/i.test(msg)
        ? `UDP port ${port} is in use by another program, so cameras are off.`
        : // Windows' code for a missing DLL: the worker needs Microsoft's C++ runtime.
          /code:3221225781\b/.test(msg)
          ? 'Cameras are off: install the Microsoft Visual C++ Redistributable (x64) from https://aka.ms/vs/17/release/vc_redist.x64.exe, then restart Backfire.'
          : `Cameras are off: the video router didn’t start (${msg}).`;
      this.log(this.off);
      this.worker?.close();
      this.worker = undefined;
    }
  }

  /** Both IPv4 and IPv6 where the computer has them, on the same port number. */
  private async listen(worker: ms.Worker, port: number) {
    const v4: ms.TransportListenInfo = { protocol: 'udp', ip: '0.0.0.0', announcedAddress: '127.0.0.1', port };
    const v6: ms.TransportListenInfo = { protocol: 'udp', ip: '::', announcedAddress: '::1', port, flags: { ipv6Only: true } };
    try {
      const server = await worker.createWebRtcServer({ listenInfos: [v4, v6] });
      this.families = new Set([4, 6]);
      return server;
    } catch {
      const server = await worker.createWebRtcServer({ listenInfos: [v4] });
      this.families = new Set([4]);
      return server;
    }
  }

  /** The router process stopped unexpectedly: everyone is told to join again once it is back. */
  private died(e: Error) {
    this.log(`The video router stopped (${e.message}). Restarting it.`);
    this.off = 'The video router is restarting.';
    this.worker = undefined;
    this.server = undefined;
    const peers = [...this.peers.values()];
    this.peers.clear();
    this.rooms.clear();
    if (this.closed) return;
    setTimeout(async () => {
      await this.start(this.port);
      for (const p of peers) p.notify({ event: 'reset' });
    }, 1000).unref();
  }

  private room(tableId: string): Room {
    let room = this.rooms.get(tableId);
    if (!room) {
      room = { router: this.worker!.createRouter({ mediaCodecs: CODECS }), peers: new Set(), cameras: new Map() };
      room.router.catch(() => {});
      this.rooms.set(tableId, room);
    }
    return room;
  }

  private broadcast(room: Room, ev: VideoEvent, except?: Peer) {
    for (const p of room.peers) if (p !== except) p.notify(ev);
  }

  /** Answers one video request from a seated connection (`key` is the hub's connection). */
  async request(key: object, info: () => PeerInfo, req: VideoRequest): Promise<unknown> {
    if (this.off) throw new VideoError(this.off);
    let peer = this.peers.get(key);
    if (req.do === 'join') {
      if (peer) this.reset(peer);
      else {
        const i = info();
        const where = whereFrom(i.remoteAddress);
        peer = { ...i, where, addresses: addressesFor(i.hostHeader, i.remoteAddress, this.families), consumers: new Map() };
        this.peers.set(key, peer);
        this.room(i.tableId).peers.add(peer);
      }
    }
    if (!peer) throw new VideoError('Join the video first.');
    const room = this.room(peer.tableId);
    const router = await room.router;
    try {
      return await this.handle(peer, room, router, req);
    } catch (e) {
      if (e instanceof VideoError) throw e;
      this.log(`video ${req.do} at table ${peer.tableId}: ${(e as Error).message}`);
      throw new VideoError('The video router turned that down.');
    }
  }

  private async handle(peer: Peer, room: Room, router: ms.Router, req: VideoRequest): Promise<unknown> {
    switch (req.do) {
      case 'join': {
        const cameras: Camera[] = [...room.cameras].map(([seatId, c]) => ({ seatId, producer: c.producer.id }));
        return { rtpCapabilities: router.rtpCapabilities as Record<string, unknown>, cameras, quality: this.quality.get(peer.tableId) } satisfies VideoJoined;
      }
      case 'transport': {
        if (req.direction === 'recv' && !req.rtpCapabilities) throw new VideoError('Say what this browser can show first.');
        // A new transport replaces this browser's old one in the same direction (and what ran on it).
        peer[req.direction]?.close();
        const t = await router.createWebRtcTransport({
          webRtcServer: this.server!,
          enableUdp: true,
          enableTcp: false,
          preferUdp: true,
          initialAvailableOutgoingBitrate: 600_000,
        });
        if (req.direction === 'send') {
          peer.send = t;
          await t.setMaxIncomingBitrate(cap(this.quality.get(peer.tableId)));
        } else {
          peer.recv = t;
          peer.rtpCapabilities = req.rtpCapabilities as ms.RtpCapabilities;
        }
        return { id: t.id, iceParameters: t.iceParameters, iceCandidates: candidates(await peer.addresses, this.port), dtlsParameters: t.dtlsParameters };
      }
      case 'connect': {
        const t = [peer.send, peer.recv].find((x) => x && !x.closed && x.id === req.transport);
        if (!t) throw new VideoError('That connection is closed. Turn the camera off and on again.');
        await t.connect({ dtlsParameters: req.dtlsParameters as unknown as ms.DtlsParameters });
        return {};
      }
      case 'produce': {
        if (req.kind !== 'video') throw new VideoError('Cameras only: the table has no sound.');
        if (!peer.send || peer.send.closed) throw new VideoError('Set up the camera connection first.');
        peer.producer?.close();
        const producer = await peer.send.produce({ kind: 'video', rtpParameters: req.rtpParameters as unknown as ms.RtpParameters });
        peer.producer = producer;
        const seatId = peer.seatId;
        const previous = room.cameras.get(seatId);
        room.cameras.set(seatId, { producer, peer });
        producer.observer.once('close', () => {
          if (peer.producer === producer) peer.producer = undefined;
          if (room.cameras.get(seatId)?.producer === producer) room.cameras.delete(seatId);
          this.broadcast(room, { event: 'gone', seatId, producer: producer.id });
        });
        previous?.producer.close(); // the same player's camera from another tab
        this.broadcast(room, { event: 'camera', seatId, producer: producer.id }, peer);
        return { producer: producer.id };
      }
      case 'stop':
        peer.producer?.close();
        return {};
      case 'consume': {
        if (!peer.recv || peer.recv.closed || !peer.rtpCapabilities) throw new VideoError('Set up the video connection first.');
        const cam = [...room.cameras.values()].find((c) => c.producer.id === req.producer);
        if (!cam) throw new VideoError('That camera is off now.');
        if (!router.canConsume({ producerId: req.producer, rtpCapabilities: peer.rtpCapabilities })) throw new VideoError('This browser can’t show that camera.');
        for (const c of peer.consumers.values()) if (c.producerId === req.producer) c.close();
        if (peer.consumers.size >= MAX_CONSUMERS) throw new VideoError('Too many cameras open at once.');
        const consumer = await peer.recv.consume({ producerId: req.producer, rtpCapabilities: peer.rtpCapabilities, paused: true });
        peer.consumers.set(consumer.id, consumer);
        consumer.observer.once('close', () => peer.consumers.delete(consumer.id));
        return { id: consumer.id, producer: req.producer, seatId: cam.peer.seatId, kind: consumer.kind, rtpParameters: consumer.rtpParameters };
      }
      case 'resume': {
        const c = peer.consumers.get(req.consumer);
        if (!c) throw new VideoError('That camera is off now.');
        await c.resume();
        return {};
      }
      case 'quality': {
        if (!peer.isHost) throw new VideoError('Only the host sets the camera quality.');
        this.quality.set(peer.tableId, req.quality);
        for (const p of room.peers) if (p.send && !p.send.closed) await p.send.setMaxIncomingBitrate(cap(req.quality)).catch(() => {});
        this.broadcast(room, { event: 'quality', quality: req.quality });
        return {};
      }
      case 'stats': {
        if (!peer.isHost) throw new VideoError('Only the host sees this.');
        const rows = new Map<string, VideoStats['seats'][number]>();
        for (const p of room.peers) {
          const [s] = p.send && !p.send.closed ? await p.send.getStats() : [];
          const [r] = p.recv && !p.recv.closed ? await p.recv.getStats() : [];
          const row = rows.get(p.seatId) ?? { seatId: p.seatId, in: 0, out: 0, where: p.where };
          row.in += Math.round((s?.recvBitrate ?? 0) / 1000);
          row.out += Math.round((r?.sendBitrate ?? 0) / 1000);
          rows.set(p.seatId, row);
        }
        return { seats: [...rows.values()] } satisfies VideoStats;
      }
    }
  }

  /** Closes a connection's transports, which closes its camera and what it was watching. */
  private reset(peer: Peer) {
    peer.send?.close();
    peer.recv?.close();
    peer.send = peer.recv = peer.producer = undefined;
    peer.consumers.clear();
  }

  /** The connection closed. */
  leave(key: object) {
    const peer = this.peers.get(key);
    if (!peer) return;
    this.peers.delete(key);
    this.reset(peer);
    const room = this.rooms.get(peer.tableId);
    if (!room) return;
    room.peers.delete(peer);
    if (!room.peers.size) {
      this.rooms.delete(peer.tableId);
      room.router.then((r) => r.close(), () => {});
    }
  }

  /** Which seats have a camera on at this table. */
  cameras(tableId: string): string[] {
    return [...(this.rooms.get(tableId)?.cameras.keys() ?? [])];
  }

  close() {
    this.closed = true;
    this.worker?.close();
    this.peers.clear();
    this.rooms.clear();
  }
}

/** The most a camera may send in at this quality: the stream itself plus room for packet overhead. */
function cap(quality: VideoQuality) {
  return Math.round(VIDEO_QUALITY[quality].maxBitrate * 1.6);
}

function whereFrom(remote: string | undefined): Where {
  if (isLoopback(remote)) return 'this computer';
  if (isPrivate(remote)) return 'home network';
  return 'internet';
}


/**
 * The addresses a browser can send video to: the one it used for the page (a name is looked up
 * here), plus this computer's own addresses for a browser on this computer or the home network
 * (in case the router can't loop the public address back inside).
 */
export async function addressesFor(hostHeader: string | undefined, remote: string | undefined, families: Set<number>): Promise<string[]> {
  const out: string[] = [];
  const host = hostOf(hostHeader);
  if (host) {
    if (isIP(host)) out.push(host);
    else if (host === 'localhost' || host.endsWith('.localhost')) out.push('127.0.0.1', '::1');
    else {
      try {
        const found = await Promise.race([lookup(host, { all: true }), new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), 3000).unref())]);
        out.push(...found.map((f) => f.address));
      } catch {
        // No answer: the local addresses below still cover the host's own network.
      }
    }
  }
  const where = whereFrom(remote);
  if (where === 'this computer') out.push('127.0.0.1', '::1');
  if (where !== 'internet') {
    for (const list of Object.values(networkInterfaces())) {
      for (const a of list ?? []) if (!a.internal && !a.address.toLowerCase().startsWith('fe80')) out.push(a.address);
    }
  }
  return [...new Set(out.map((a) => a.replace(/^::ffff:/, '')))].filter((a) => families.has(isIP(a)) && a !== '0.0.0.0' && a !== '::');
}

function hostOf(header: string | undefined): string {
  if (!header) return '';
  const h = header.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(1, h.indexOf(']'));
  return h.split(':')[0];
}

function candidates(addresses: string[], port: number): ms.IceCandidate[] {
  return addresses.map((address, i) => ({
    foundation: `udp${isIP(address)}`,
    priority: 1_100_000_000 - i * 1000,
    address,
    ip: address,
    protocol: 'udp',
    port,
    type: 'host',
  }));
}
