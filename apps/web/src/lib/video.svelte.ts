// Cameras in the browser: this player's camera goes to the host's server once,
// and everyone else's comes back from it. Video only. The mediasoup library is loaded only here,
// when the table opens.
//
// The connection is set up again after every reconnect (join); a camera that was on comes back
// on by itself.

import { VIDEO_QUALITY, type VideoEvent, type VideoJoined, type VideoQuality } from '@backfire/protocol';
import type { types } from 'mediasoup-client';
import type { TableConnection } from './connection.svelte';
import { t } from './text';

const PREF = 'fiasco:camera';
/** Small: tiles are about 240 px wide. */
const CAPTURE: MediaTrackConstraints = { width: { ideal: 320 }, height: { ideal: 180 }, aspectRatio: { ideal: 16 / 9 }, frameRate: { ideal: 15, max: 15 } };

interface Pref {
  on: boolean;
  device?: string;
}
const loadPref = (): Pref => {
  try {
    return { on: false, ...JSON.parse(localStorage.getItem(PREF) ?? '{}') };
  } catch {
    return { on: false };
  }
};
const savePref = (p: Pref) => localStorage.setItem(PREF, JSON.stringify(p));

export class Video {
  /** The other players' cameras, by seat. */
  streams = $state.raw<Record<string, MediaStream>>({});
  /** This browser's own camera, shown on its own tile. */
  local = $state.raw<MediaStream | null>(null);
  /** Seats with a camera on (this one included), as the server last said. */
  cameras = $state.raw<string[]>([]);
  quality = $state<VideoQuality>('normal');
  /** What is wrong with video right now, in words for the player. */
  problem = $state('');
  busy = $state(false);
  devices = $state.raw<MediaDeviceInfo[]>([]);
  device = $state(loadPref().device ?? '');

  private lib?: typeof import('mediasoup-client');
  private dev?: types.Device;
  private send?: types.Transport;
  private recv?: types.Transport;
  private producer?: types.Producer;
  private consumers = new Map<string, { consumer: types.Consumer; seatId: string }>();
  private round = 0;
  private closed = false;
  /** The "can't get through" problem as last shown, so it can be cleared once video does get through. */
  private blocked = '';

  constructor(private conn: TableConnection) {
    conn.onVideoEvent = (ev) => void this.event(ev);
  }

  private get seat() {
    return this.conn.you?.seatId ?? '';
  }

  /** Joins the table's video: after the page opens and after every reconnect. */
  async join() {
    const round = ++this.round;
    this.dropTransports();
    const r = await this.conn.video({ do: 'join' });
    if (round !== this.round || this.closed) return;
    if (!r.ok) {
      this.problem = r.error;
      return;
    }
    const joined = r.data as VideoJoined;
    try {
      this.lib ??= await import('mediasoup-client');
      const dev = new this.lib.Device();
      await dev.load({ routerRtpCapabilities: joined.rtpCapabilities as unknown as types.RtpCapabilities });
      if (round !== this.round) return;
      this.dev = dev;
      this.quality = joined.quality;
      this.cameras = joined.cameras.map((c) => c.seatId);
      this.problem = '';
      this.recv = await this.transport('recv');
      for (const c of joined.cameras) if (c.seatId !== this.seat || !this.local) await this.watch(c.seatId, c.producer);
      if (round !== this.round) return;
      if (this.local) await this.publish();
      else if (loadPref().on && (await cameraAllowed())) await this.cameraOn(loadPref().device);
    } catch (e) {
      if (round === this.round) this.problem = (e as Error).message || t('Video didn’t start in this browser.');
    }
  }

  private async transport(direction: 'send' | 'recv'): Promise<types.Transport> {
    const r = await this.conn.video({ do: 'transport', direction, rtpCapabilities: direction === 'recv' ? (this.dev!.rtpCapabilities as unknown as Record<string, unknown>) : undefined });
    if (!r.ok) throw new Error(r.error);
    const tr = direction === 'send' ? this.dev!.createSendTransport(r.data) : this.dev!.createRecvTransport(r.data);
    tr.on('connect', ({ dtlsParameters }, ok, fail) => {
      void this.conn.video({ do: 'connect', transport: tr.id, dtlsParameters: dtlsParameters as unknown as Record<string, unknown> }).then((a) => (a.ok ? ok() : fail(new Error(a.error))));
    });
    tr.on('produce', ({ kind, rtpParameters }, ok, fail) => {
      void this.conn.video({ do: 'produce', kind, rtpParameters: rtpParameters as unknown as Record<string, unknown> }).then((a) => (a.ok ? ok({ id: a.data.producer }) : fail(new Error(a.error))));
    });
    tr.on('connectionstatechange', (state) => {
      if (state === 'failed') this.problem = this.blocked = t('Video can’t reach the host. The host may need to forward the UDP port.');
      if (state === 'connected' && this.problem && this.problem === this.blocked) this.problem = '';
    });
    return tr;
  }

  /** Starts showing another player's camera. */
  private async watch(seatId: string, producer: string) {
    if (!this.recv || this.recv.closed) return;
    const r = await this.conn.video({ do: 'consume', producer });
    if (!r.ok || this.recv.closed) return;
    const consumer = await this.recv.consume({ id: r.data.id, producerId: producer, kind: 'video', rtpParameters: r.data.rtpParameters });
    this.consumers.get(producer)?.consumer.close();
    this.consumers.set(producer, { consumer, seatId });
    this.streams = { ...this.streams, [seatId]: new MediaStream([consumer.track]) };
    await this.conn.video({ do: 'resume', consumer: r.data.id });
  }

  private forget(producer: string) {
    const c = this.consumers.get(producer);
    if (!c) return;
    c.consumer.close();
    this.consumers.delete(producer);
    if (![...this.consumers.values()].some((x) => x.seatId === c.seatId)) {
      const { [c.seatId]: _, ...rest } = this.streams;
      this.streams = rest;
    }
  }

  private async event(ev: VideoEvent) {
    if (ev.event === 'camera') {
      this.cameras = [...new Set([...this.cameras, ev.seatId])];
      // The same player's camera from another tab replaces this one.
      if (ev.seatId === this.seat && this.local) this.stopLocal();
      await this.watch(ev.seatId, ev.producer);
    } else if (ev.event === 'gone') {
      this.forget(ev.producer);
      if (this.producer?.id === ev.producer) this.producer = undefined;
      const stillOn = ev.seatId === this.seat && this.local;
      if (!stillOn && ![...this.consumers.values()].some((c) => c.seatId === ev.seatId)) this.cameras = this.cameras.filter((s) => s !== ev.seatId);
    } else if (ev.event === 'quality') {
      this.quality = ev.quality;
      await this.producer?.setRtpEncodingParameters({ ...VIDEO_QUALITY[ev.quality] }).catch(() => {});
    } else if (ev.event === 'reset') {
      await this.join();
    }
  }

  /** Sends this browser's camera to the table. */
  private async publish() {
    const track = this.local?.getVideoTracks()[0];
    if (!this.dev || !track) return;
    if (!this.send || this.send.closed) this.send = await this.transport('send');
    this.producer?.close();
    this.producer = await this.send.produce({ track, encodings: [{ ...VIDEO_QUALITY[this.quality] }], codecOptions: { videoGoogleStartBitrate: 200 }, stopTracks: false });
    this.cameras = [...new Set([...this.cameras, this.seat])];
  }

  async cameraOn(device = this.device) {
    if (!navigator.mediaDevices?.getUserMedia) {
      this.problem = t('This browser only allows cameras on the https:// address of the table.');
      return;
    }
    this.busy = true;
    try {
      const stream = await getCamera(device);
      this.local?.getTracks().forEach((t) => t.stop());
      this.local = stream;
      this.device = stream.getVideoTracks()[0]?.getSettings().deviceId ?? device;
      savePref({ on: true, device: this.device });
      this.problem = '';
      await this.listDevices();
      await this.publish();
    } catch (e) {
      this.problem = cameraProblem(e as Error);
    } finally {
      this.busy = false;
    }
  }

  async cameraOff() {
    savePref({ on: false, device: this.device });
    this.stopLocal();
    await this.conn.video({ do: 'stop' });
  }

  private stopLocal() {
    this.producer?.close();
    this.producer = undefined;
    this.local?.getTracks().forEach((t) => t.stop());
    this.local = null;
    this.cameras = this.cameras.filter((s) => s !== this.seat || [...this.consumers.values()].some((c) => c.seatId === s));
  }

  /** Changes camera while it is on, without stopping the stream the others see. */
  async useDevice(device: string) {
    this.device = device;
    if (!this.local) return savePref({ ...loadPref(), device });
    this.busy = true;
    try {
      const stream = await getCamera(device);
      const track = stream.getVideoTracks()[0];
      await this.producer?.replaceTrack({ track });
      this.local.getTracks().forEach((t) => t.stop());
      this.local = stream;
      savePref({ on: true, device });
    } catch (e) {
      this.problem = cameraProblem(e as Error);
    } finally {
      this.busy = false;
    }
  }

  async listDevices() {
    const all = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
    this.devices = all.filter((d) => d.kind === 'videoinput' && d.deviceId);
  }

  private dropTransports() {
    this.send?.close();
    this.recv?.close();
    this.send = this.recv = this.producer = undefined;
    for (const c of this.consumers.values()) c.consumer.close();
    this.consumers.clear();
    this.streams = {};
  }

  close() {
    this.closed = true;
    this.round++;
    this.dropTransports();
    this.local?.getTracks().forEach((t) => t.stop());
    this.local = null;
    if (this.conn.onVideoEvent) this.conn.onVideoEvent = null;
  }
}

function getCamera(device: string | undefined) {
  return navigator.mediaDevices.getUserMedia({ audio: false, video: { ...CAPTURE, ...(device ? { deviceId: { ideal: device } } : {}) } });
}

/** Turns the camera back on after a reload only if the browser won't ask again. */
async function cameraAllowed(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: 'camera' as PermissionName })).state === 'granted';
  } catch {
    return false;
  }
}

function cameraProblem(e: Error): string {
  if (e.name === 'NotAllowedError') return t('The browser wasn’t allowed to use the camera. Allow it in the address bar, then try again.');
  if (e.name === 'NotFoundError' || e.name === 'OverconstrainedError') return t('No camera found on this computer.');
  if (e.name === 'NotReadableError') return t('Another program is using the camera.');
  return e.message || t('The camera didn’t start.');

}

/** `<video use:feed={stream}>`: shows a camera stream in a video element. */
export function feed(el: HTMLVideoElement, stream: MediaStream | null) {
  const set = (s: MediaStream | null) => {
    if (el.srcObject !== s) el.srcObject = s;
  };
  set(stream);
  return { update: set };
}
