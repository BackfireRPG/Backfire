<script lang="ts">
  // Cameras & invite. Everyone: their own camera (preview, which camera, on or off). The host
  // also: the invite link, who is here with a camera, the quality setting, and how much video
  // the host's computer is sending out, measured.
  import { VIDEO_QUALITY, type VideoQuality, type VideoStats } from '@backfire/protocol';
  import { onDestroy, onMount } from 'svelte';
  import { hasInternetAddress, shown } from '../../lib/address';
  import { api } from '../../lib/api';
  import type { TableConnection } from '../../lib/connection.svelte';
  import { player, toneOf, type Names } from '../../lib/game';
  import { feed, type Video } from '../../lib/video.svelte';
  import { plural, t } from '../../lib/text';

  let { conn, video, names, onclose }: { conn: TableConnection; video: Video; names: Names; onclose: () => void } = $props();

  const isHost = $derived(Boolean(conn.you?.isHost));
  const order = $derived(names.view.order);
  let invite = $state('');
  // Hidden until asked for, in case this screen is on a stream (lib/address.ts).
  let showAddress = $state(false);
  let copied = $state(false);
  let stats = $state<VideoStats | null>(null);
  let error = $state('');
  let timer: ReturnType<typeof setInterval> | undefined;

  const port = location.port || (location.protocol === 'https:' ? '443' : '80');
  const kbps = (q: VideoQuality) => Math.round(VIDEO_QUALITY[q].maxBitrate / 1000);
  const mbps = (k: number) => (k / 1000).toFixed(k < 1000 ? 2 : 1);
  /** Where a player's browser is, seen from the host's computer. */
  const whereName = (w: VideoStats['seats'][number]['where']) => (w === 'this computer' ? t('this computer') : w === 'home network' ? t('home network') : t('internet'));
  const online = (seat: string) => conn.seats.find((s) => s.id === seat)?.online ?? false;
  // Every camera goes from the host's computer to every other browser that isn't on it.
  const remote = $derived(stats ? stats.seats.filter((s) => s.where !== 'this computer').length : order.filter((s) => s !== conn.you?.seatId && online(s)).length);
  const expected = $derived(video.cameras.length * remote * kbps(video.quality));
  const measured = $derived(stats ? stats.seats.filter((s) => s.where === 'internet').reduce((a, s) => a + s.out, 0) : 0);
  const measuredAll = $derived(stats ? stats.seats.reduce((a, s) => a + s.out, 0) : 0);

  onMount(async () => {
    void video.listDevices();
    if (!isHost) return;
    try {
      const tables = await api.tables();
      invite = tables.find((t) => t.id === conn.tableId)?.invite ?? '';
    } catch {
      invite = '';
    }
    const poll = async () => {
      const r = await conn.video({ do: 'stats' });
      stats = r.ok ? (r.data as VideoStats) : null;
    };
    void poll();
    timer = setInterval(poll, 3000);
  });
  onDestroy(() => clearInterval(timer));

  async function copy() {
    try {
      await navigator.clipboard.writeText(invite);
      copied = true;
      setTimeout(() => (copied = false), 2000);
    } catch {
      prompt(t('Copy this invite link:'), invite);
    }
  }

  async function setQuality(q: VideoQuality) {
    error = '';
    const r = await conn.video({ do: 'quality', quality: q });
    if (!r.ok) error = r.error;
  }
</script>

<aside class="card tools" aria-labelledby="cams-h">
  <header>
    <h2 id="cams-h">{isHost ? t('Cameras & invite') : t('Your camera')}</h2>
    <button class="btn small" onclick={onclose}><span>{t('Close')}</span></button>
  </header>

  <section>
    {#if isHost}<h3>{t('Your camera')}</h3>{/if}
    <div class="preview">
      {#if video.local}
        <!-- svelte-ignore a11y_media_has_caption -->
        <video use:feed={video.local} autoplay playsinline muted></video>
      {:else}
        <span class="mono">{t('Camera off')}</span>
      {/if}
    </div>
    {#if video.devices.length > 1}
      <label class="field"><span>{t('Camera')}</span>
        <select value={video.device} onchange={(e) => video.useDevice(e.currentTarget.value)}>
          {#each video.devices as d, i (d.deviceId)}<option value={d.deviceId}>{d.label || t('Camera {n}', { n: i + 1 })}</option>{/each}
        </select>
      </label>
    {/if}
    <div class="row">
      {#if video.local}
        <button class="btn" disabled={video.busy} onclick={() => video.cameraOff()}><span>{t('Turn camera off')}</span></button>
      {:else}
        <button class="btn primary" disabled={video.busy} onclick={() => video.cameraOn()}><span>{t('Turn camera on')}</span></button>
      {/if}
    </div>
    {#if video.problem}<p class="error" role="alert">{video.problem}</p>{/if}
    <p class="note">{t('Video only, no sound.')}{#if conn.you?.also.length}{' '}{t('The second player at this computer has no camera.')}{/if}</p>
  </section>

  {#if isHost}
    <section>
      <h3>{t('Invite')}</h3>
      {#if invite}
        <div class="row">
          <input class="link-text" readonly value={shown(invite, showAddress)} aria-label={t('Invite link')} onfocus={(e) => e.currentTarget.select()} />
          <button class="btn small" onclick={copy}><span>{copied ? t('Copied') : t('Copy')}</span></button>
          {#if hasInternetAddress(invite)}<button class="link" aria-pressed={showAddress} onclick={() => (showAddress = !showAddress)}>{showAddress ? t('Hide address') : t('Show address')}</button>{/if}
        </div>
      {:else}
        <p class="note">{t('The invite link is on the host page.')}</p>
      {/if}
    </section>

    <section>
      <h3>{t('Who’s here')}</h3>
      <ul class="who-list">
        {#each order as s (s)}
          {@const st = stats?.seats.find((x) => x.seatId === s)}
          <li>
            <span class="dot" style={`background:${toneOf(conn.seats, s)}`}></span>
            <span class="name">{player(names, s)}</span>
            {#if !online(s)}<span class="chip off">{t('Away')}</span>
            {:else if video.cameras.includes(s)}<span class="chip ok">{t('Camera on')}</span>
            {:else}<span class="chip wait">{t('No camera')}</span>{/if}
            {#if st && st.where !== 'this computer'}<span class="mono">{whereName(st.where)} · ↑{st.in} ↓{st.out} kbps</span>{/if}
          </li>
        {/each}
      </ul>
    </section>

    <section>
      <h3>{t('Quality')}</h3>
      <div class="row">
        <button class="btn small" class:on={video.quality === 'normal'} aria-pressed={video.quality === 'normal'} onclick={() => setQuality('normal')}><span>{t('Normal')}</span></button>
        <button class="btn small" class:on={video.quality === 'low'} aria-pressed={video.quality === 'low'} onclick={() => setQuality('low')}><span>{t('Low')}</span></button>
      </div>
      <p class="note">{t('Each camera sends about {kbps} kbps.', { kbps: kbps(video.quality) })} {t('With {cameras} on and {players} on other computers, you send about', { cameras: plural(video.cameras.length, ['{n} camera', '{n} cameras']), players: plural(remote, ['{n} player', '{n} players']) })} <strong>{mbps(expected)} Mbps</strong>.</p>
      {#if stats}
        <p class="note">{measuredAll !== measured ? t('Measured: {mbps} Mbps to players outside your network ({all} Mbps in all).', { mbps: mbps(measured), all: mbps(measuredAll) }) : t('Measured: {mbps} Mbps to players outside your network.', { mbps: mbps(measured) })} {t('If that is close to your internet upload speed, pick Low.')}</p>
      {/if}
      {#if error}<p class="error" role="alert">{error}</p>{/if}
    </section>

    <section>
      <h3>{t('Router')}</h3>
      <p class="note">{t('Players outside your network need port {port} forwarded to this computer, TCP and UDP.', { port })}</p>

    </section>
  {/if}
</aside>

<style>
  .tools { position: fixed; right: 16px; top: 16px; bottom: 16px; width: min(440px, calc(100vw - 32px)); overflow: auto; z-index: 15; display: flex; flex-direction: column; box-shadow: -8px 8px 0 var(--pink); }
  header { display: flex; align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 3px solid var(--ink); position: sticky; top: 0; background: var(--paper); z-index: 1; }
  header h2 { font-size: 28px; }
  section { padding: 12px 18px 14px; border-bottom: 2px solid #ddd3b9; display: flex; flex-direction: column; gap: 10px; }
  h3 { font-size: 18px; }
  .row { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; }
  .preview { position: relative; aspect-ratio: 16 / 9; background: #0d0b1f; border: 3px solid var(--ink); display: grid; place-items: center; overflow: hidden; }
  .preview video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transform: scaleX(-1); }
  .preview .mono { color: var(--muted); }
  .link { background: none; border: 0; color: var(--cobalt); text-decoration: underline; cursor: pointer; font-size: 14px; padding: 0; }
  .link-text { flex: 1 1 200px; min-width: 0; height: 36px; border: 2px solid var(--ink); padding: 0 8px; font-family: var(--mono); font-size: 12px; background: var(--paper); color: var(--ink); }
  .who-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
  .who-list li { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
  .dot { width: 14px; height: 14px; border: 2px solid var(--ink); }
  .name { font-weight: 700; min-width: 90px; }
  .btn.on { background: var(--amber); }
</style>
