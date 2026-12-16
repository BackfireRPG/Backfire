<script lang="ts">
  import Credits from '../components/Credits.svelte';
  // First run, on the host's computer: who the host is, their password, and how
  // friends' browsers will reach this server over HTTPS (needed for cameras).
  import type { ServerStatus, SetupRequest } from '@backfire/protocol';
  import { api } from '../lib/api';
  import { t } from '../lib/text';

  let { status, onDone }: { status: ServerStatus; onDone: (s: ServerStatus) => void } = $props();

  type Mode = 'duckdns' | 'custom' | 'selfsigned';
  let hostName = $state('');
  let password = $state('');
  let password2 = $state('');
  let mode = $state<Mode>('duckdns');
  let subdomain = $state('');
  let duckToken = $state('');
  let email = $state('');
  let agree = $state(false);
  let certFile = $state('');
  let keyFile = $state('');
  let publicName = $state('');
  let setupCode = $state('');
  let error = $state('');
  let busy = $state(false);

  const OPTIONS: { mode: Mode; title: string; tag?: string; text: string }[] = $derived([
    { mode: 'duckdns', title: t('Free DuckDNS name'), tag: t('Recommended'), text: t('A free yourname.duckdns.org address with a trusted certificate.') },
    { mode: 'custom', title: t('My own certificate'), text: t('Use your own domain and certificate files.') },
    { mode: 'selfsigned', title: t('Self-signed'), tag: t('Quickest'), text: t('Works right away. Browsers show a security warning once.') },
  ]);

  function request(): SetupRequest | string {
    if (!hostName.trim()) return t('Enter your name.');
    if (password.length < 8) return t('The password needs at least 8 characters.');
    if (password !== password2) return t('The two passwords differ.');
    if (mode === 'duckdns') {
      if (!/^[a-z0-9-]{1,63}$/.test(subdomain)) return t('Enter the DuckDNS name: the part before .duckdns.org, in lower case.');
      if (!/^[0-9a-f-]{36}$/i.test(duckToken.trim())) return t('Paste your DuckDNS token (it looks like 8-4-4-4-12 letters and digits).');
      if (!agree) return t('Tick the Let’s Encrypt agreement to get a certificate.');
      return { password, hostName, https: { mode, subdomain, token: duckToken.trim(), email: email.trim() || undefined, agree: true } };
    }
    if (mode === 'custom') {
      if (!certFile || !keyFile || !publicName) return t('Enter both file paths and the address players will use.');
      return { password, hostName, https: { mode, certFile, keyFile, publicName } };
    }
    return { password, hostName, https: { mode, publicName: publicName.trim() || undefined } };
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    const req = request();
    if (typeof req === 'string') return (error = req);
    busy = true;
    error = '';
    try {
      onDone(await api.setup(req, status.local ? undefined : setupCode.trim()));
    } catch (err) {
      error = (err as Error).message;
    } finally {
      busy = false;
    }
  }
</script>

<header class="topbar">
  <span class="logo"><span>BACKFIRE</span></span>
  <span class="mono">{t('First run')}</span>
</header>

<main class="page">
  <h1 class="title">{t('Set up your table')}</h1>

  <form onsubmit={submit} novalidate>
    {#if !status.local}
      <section class="card step">
        <h2><span class="num">0</span> {t('Setup code')}</h2>
        <p class="note">{t('Enter the code printed in the server’s terminal.')}</p>
        <label class="field"><span>{t('Setup code')}</span><input bind:value={setupCode} autocomplete="off" placeholder="ABCD-EFGH" /></label>
      </section>
    {/if}

    <section class="card step">
      <h2><span class="num">1</span> {t('You')}</h2>
      <div class="grid3">
        <label class="field"><span>{t('Your name at the table')}</span><input bind:value={hostName} maxlength="40" autocomplete="nickname" /></label>
        <label class="field"><span>{t('Host password')}</span><input type="password" bind:value={password} autocomplete="new-password" /></label>
        <label class="field"><span>{t('Password again')}</span><input type="password" bind:value={password2} autocomplete="new-password" /></label>
      </div>
    </section>

    <section class="card step">
      <h2><span class="num">2</span> {t('How friends reach you')}</h2>
      <div class="options" role="radiogroup" aria-label={t('Certificate')}>
        {#each OPTIONS as o}
          <label class="option" class:on={mode === o.mode}>
            <input type="radio" name="mode" value={o.mode} bind:group={mode} class="visually-hidden" />
            <span class="otitle">{o.title}{#if o.tag}<span class="chip {o.mode === 'duckdns' ? 'ok' : 'wait'}">{o.tag}</span>{/if}</span>
            <span class="otext">{o.text}</span>
          </label>
        {/each}
      </div>

      {#if mode === 'duckdns'}
        <ol class="howto">
          <li>{#each t('Sign in at *duckdns.org* and add a name (free).').split('*') as part, i}{#if i % 2}<a href="https://www.duckdns.org" target="_blank" rel="noreferrer">{part}</a>{:else}{part}{/if}{/each}</li>
          <li>{t('Copy the token shown at the top of that page.')}</li>
        </ol>
        <div class="grid3">
          <label class="field"><span>{t('Name')}</span><div class="suffix"><input bind:value={subdomain} placeholder={t('mytable')} autocomplete="off" /><b>.duckdns.org</b></div></label>
          <label class="field"><span>{t('DuckDNS token')}</span><input bind:value={duckToken} autocomplete="off" spellcheck="false" /></label>
          <label class="field"><span>{t('Email (optional)')}</span><input type="email" bind:value={email} /><small>{t('Used only if renewal fails.')}</small></label>
        </div>
        <label class="check"><input type="checkbox" bind:checked={agree} /> {#each t('I agree to the *Let’s Encrypt Subscriber Agreement*.').split('*') as part, i}{#if i % 2}<a href="https://letsencrypt.org/repository/" target="_blank" rel="noreferrer">{part}</a>{:else}{part}{/if}{/each}</label>
      {:else if mode === 'custom'}
        <div class="grid3">
          <label class="field"><span>{t('Certificate file (full chain)')}</span><input bind:value={certFile} placeholder="/etc/letsencrypt/live/example.com/fullchain.pem" /></label>
          <label class="field"><span>{t('Key file')}</span><input bind:value={keyFile} placeholder="/etc/letsencrypt/live/example.com/privkey.pem" /></label>
          <label class="field"><span>{t('Address players use')}</span><input bind:value={publicName} placeholder="table.example.com" /></label>
        </div>
      {:else}
        <div class="grid3">
          <label class="field"><span>{t('Address players use (optional)')}</span><input bind:value={publicName} placeholder={t('your public IP or a name')} /><small>{t('Leave empty to use your public IP.')}</small></label>
        </div>
      {/if}
    </section>

    <section class="card step">
      <h2><span class="num">3</span> {t('Open the port')}</h2>
      <p class="note">{#each t('Players outside your network need port *{port}* forwarded to this computer, *TCP and UDP*.', { port: status.port }).split('*') as part, i}{#if i % 2}<b>{part}</b>{:else}{part}{/if}{/each}</p>
    </section>

    {#if error}<p class="error" role="alert">{error}</p>{/if}
    <div class="actions"><button class="btn primary" type="submit" disabled={busy}><span>{busy ? t('Setting up…') : t('Finish setup →')}</span></button></div>
  </form>
</main>
<Credits />

<style>
  .title { font-size: 64px; margin-top: 12px; }
  form { display: flex; flex-direction: column; gap: 28px; }
  .step { padding: 22px 26px 26px; display: flex; flex-direction: column; gap: 14px; }
  .step h2 { font-size: 30px; display: flex; align-items: center; gap: 12px; }
  .num { display: inline-grid; place-items: center; width: 40px; height: 40px; background: var(--amber); border: 3px solid var(--ink); font-size: 22px; }
  .grid3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px 20px; }
  .options { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; }
  .option { display: flex; flex-direction: column; gap: 6px; padding: 14px 16px; border: 3px solid var(--ink); cursor: pointer; background: var(--paper); }
  .option.on { background: var(--cream); box-shadow: 5px 5px 0 var(--ink); outline: 3px solid var(--cobalt); outline-offset: -8px; }
  .option:focus-within { outline: 3px solid var(--amber); outline-offset: 2px; }
  .otitle { font-weight: 700; font-size: 21px; text-transform: uppercase; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .otext { font-size: 15px; line-height: 1.4; }
  .howto { margin: 0; padding-left: 22px; font-size: 16px; }
  .suffix { display: flex; align-items: stretch; }
  .suffix input { flex: 1; border-right: 0; }
  .suffix b { display: grid; place-items: center; padding: 0 10px; border: 3px solid var(--ink); background: #e6dfcb; font-family: var(--mono); font-size: 13px; }
  .check { display: flex; align-items: center; gap: 10px; font-size: 16px; }
  .check input { width: 22px; height: 22px; accent-color: var(--cobalt); }
  .actions { display: flex; justify-content: flex-end; }
</style>
