// Certificates for the HTTPS side of the port. Browsers allow cameras only on https://
// pages (or on localhost), so remote players need one of:
//   duckdns    - a free name, with a Let's Encrypt certificate obtained by DNS validation
//   custom     - the host's own certificate and key files
//   selfsigned - generated here; players click through a warning once
// Until a real certificate is ready, a temporary self-signed one keeps the port working.
// With a self-signed certificate and no address typed in, invite links use this home's address on
// the internet, asked of public "what is my address" services and checked again every 30 minutes.

import { X509Certificate, createPrivateKey } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { createSecureContext, type SecureContext } from 'node:tls';
import { generate } from 'selfsigned';
import acme from 'acme-client';
import { DuckDns } from './duckdns.ts';
import { isPrivate } from './listener.ts';
import type { HttpsConfig } from './store.ts';

export interface CertStatus {
  mode: HttpsConfig['mode'];
  publicUrl: string;
  state: 'ready' | 'pending' | 'error';
  detail?: string;
  expires?: string;
}

interface Pem {
  cert: string;
  key: string;
}

const DAY = 864e5;

/** This computer's own addresses on the local network, for self-signed certificates and LAN-only play. */
export function lanAddresses(): string[] {
  return Object.values(networkInterfaces())
    .flat()
    .filter((a) => a && !a.internal && a.family === 'IPv4')
    .map((a) => a!.address);
}

async function selfSigned(names: string[], commonName: string): Promise<Pem> {
  const altNames = [...new Set(names)].map((n) => (isIP(n) ? { type: 7 as const, ip: n } : { type: 2 as const, value: n }));
  const now = new Date();
  const pems = await generate([{ name: 'commonName', value: commonName }], {
    keyType: 'ec',
    curve: 'P-256',
    algorithm: 'sha256',
    notBeforeDate: new Date(now.getTime() - DAY),
    notAfterDate: new Date(now.getTime() + 800 * DAY),
    extensions: [
      { name: 'basicConstraints', cA: false },
      { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
      { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames },
    ],
  });
  return { cert: pems.cert, key: pems.private };
}

const expiry = (cert: string) => new Date(new X509Certificate(cert).validTo);

/** Services that answer with the address a request came from, tried in turn. */
const PUBLIC_IP_SERVICES = ['https://api.ipify.org', 'https://checkip.amazonaws.com', 'https://ipv4.icanhazip.com'];

/**
 * This home's IPv4 address on the internet, or undefined when no service answers. The services
 * see only that a request came from this address; nothing is sent to them.
 */
export async function findPublicIp(): Promise<string | undefined> {
  for (const url of PUBLIC_IP_SERVICES) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      const ip = (await res.text()).trim();
      if (res.ok && isIP(ip) === 4 && !isPrivate(ip)) return ip;
    } catch {
      // Try the next one.
    }
  }
  return undefined;
}

export class Certificates {
  context!: SecureContext;
  /** The certificate and key in use, for the HTTPS server's default context. */
  pem!: Pem;
  status?: CertStatus;
  private timers: NodeJS.Timeout[] = [];
  private dir: string;
  /** This home's address on the internet, once found. */
  private ip?: string;
  /** Bumped by every apply(), so a late answer for an older setting is ignored. */
  private generation = 0;

  constructor(
    dataDir: string,
    /** Read when needed: with port 0 the real port is known only after listening. */
    private port: () => number,
    private onPem: (pem: Pem) => void,
    private log: (msg: string) => void = console.log,
    /** Finds this home's internet address; without it, links use the home-network address (tests). */
    private findIp?: () => Promise<string | undefined>,
  ) {
    this.dir = join(dataDir, 'certs');
  }

  private use(pem: Pem) {
    this.context = createSecureContext({ cert: pem.cert, key: pem.key });
    this.pem = pem;
    this.onPem(pem);
  }

  private async cached(name: string, make: () => Promise<Pem>, fresh: (pem: Pem) => boolean): Promise<Pem> {
    const certFile = join(this.dir, `${name}.crt`);
    const keyFile = join(this.dir, `${name}.key`);
    if (existsSync(certFile) && existsSync(keyFile)) {
      const pem = { cert: await readFile(certFile, 'utf8'), key: await readFile(keyFile, 'utf8') };
      if (fresh(pem)) return pem;
    }
    const pem = await make();
    await writeFile(certFile, pem.cert);
    await writeFile(keyFile, pem.key, { mode: 0o600 });
    return pem;
  }

  /** Starts with the temporary certificate, then applies the host's choice if there is one. */
  async init(cfg?: HttpsConfig) {
    const temp = await this.cached('temporary', () => selfSigned(['localhost', '127.0.0.1', ...lanAddresses()], 'Backfire (setting up)'), (p) => expiry(p.cert).getTime() > Date.now() + 30 * DAY);
    this.use(temp);
    if (cfg) await this.apply(cfg);
  }

  publicUrl(cfg: HttpsConfig) {
    const host = cfg.mode === 'duckdns' ? `${cfg.subdomain}.duckdns.org` : cfg.publicName || (cfg.mode === 'selfsigned' && this.ip) || lanAddresses()[0] || 'localhost';
    return `https://${host}:${this.port()}`;
  }

  /**
   * The address on the home network, when links otherwise use one on the internet: some routers
   * don't let a computer inside the home reach the home's own internet address. Only for the
   * self-signed certificate, which covers both; other certificates name just one address.
   */
  homeUrl(cfg: HttpsConfig): string | undefined {
    const lan = lanAddresses()[0];
    if (cfg.mode !== 'selfsigned' || !lan) return undefined;
    const url = `https://${lan}:${this.port()}`;
    return url === this.publicUrl(cfg) ? undefined : url;
  }

  async apply(cfg: HttpsConfig) {
    this.stop();
    const generation = ++this.generation;
    await this.applyNow(cfg);
    if (cfg.mode !== 'selfsigned' || cfg.publicName || !this.findIp) return;
    const check = async () => {
      const ip = await this.findIp!().catch(() => undefined);
      if (generation !== this.generation || !ip || ip === this.ip) return;
      const first = !this.ip;
      this.ip = ip;
      this.log(first ? 'Found this home’s internet address: invite links use it now.' : 'This home’s internet address changed: invite links follow it.');
      await this.applyNow(cfg);
    };
    // Wait a little, so the first page already shows it; a slower answer still arrives later.
    await Promise.race([check(), new Promise((done) => setTimeout(done, 4000).unref())]);
    this.timers.push(setInterval(() => void check(), 30 * 60_000));
  }

  private async applyNow(cfg: HttpsConfig) {
    const publicUrl = this.publicUrl(cfg);
    try {
      if (cfg.mode === 'selfsigned') {
        const host = new URL(publicUrl).hostname;
        const names = ['localhost', '127.0.0.1', host, ...lanAddresses()];
        const pem = await this.cached(
          'selfsigned',
          () => selfSigned(names, host),
          (p) => {
            const x = new X509Certificate(p.cert);
            return names.every((n) => (isIP(n) ? x.checkIP(n) : x.checkHost(n))) && expiry(p.cert).getTime() > Date.now() + 30 * DAY;
          },
        );
        this.use(pem);
        this.status = { mode: 'selfsigned', publicUrl, state: 'ready', expires: expiry(pem.cert).toISOString() };
      } else if (cfg.mode === 'custom') {
        await this.loadCustom(cfg, publicUrl);
        // Pick up a renewed certificate (e.g. from certbot) without a restart.
        this.timers.push(setInterval(() => this.loadCustom(cfg, publicUrl).catch((e) => this.fail(cfg, publicUrl, e)), DAY));
      } else {
        this.status = { mode: 'duckdns', publicUrl, state: 'pending', detail: 'Getting a certificate from Let’s Encrypt…' };
        void this.duckdns(cfg, publicUrl);
      }
    } catch (e) {
      this.fail(cfg, publicUrl, e);
    }
  }

  private fail(cfg: HttpsConfig, publicUrl: string, e: unknown) {
    const detail = e instanceof Error ? e.message : String(e);
    this.status = { mode: cfg.mode, publicUrl, state: 'error', detail };
    this.log(`HTTPS: ${detail}`);
  }

  private async loadCustom(cfg: HttpsConfig, publicUrl: string) {
    const cert = await readFile(cfg.certFile!, 'utf8');
    const key = await readFile(cfg.keyFile!, 'utf8');
    const x = new X509Certificate(cert);
    if (!x.checkPrivateKey(createPrivateKey(key))) throw new Error('The key file does not belong to the certificate.');
    this.use({ cert, key });
    const host = new URL(publicUrl).hostname;
    const matches = isIP(host) ? x.checkIP(host) : x.checkHost(host);
    this.status = {
      mode: 'custom',
      publicUrl,
      state: 'ready',
      expires: expiry(cert).toISOString(),
      detail: matches ? undefined : `The certificate is not for ${host}; browsers will warn.`,
    };
  }

  private async duckdns(cfg: HttpsConfig, publicUrl: string) {
    const duck = new DuckDns(cfg.subdomain!, cfg.token!);
    const keepIp = async () => {
      try {
        await duck.updateIp();
      } catch (e) {
        this.log(`DuckDNS: ${(e as Error).message}`);
      }
    };
    await keepIp();
    this.timers.push(setInterval(keepIp, 5 * 60_000));

    const ensure = async () => {
      try {
        const pem = await this.cached('duckdns', () => this.letsEncrypt(duck, cfg), (p) => {
          const x = new X509Certificate(p.cert);
          return Boolean(x.checkHost(duck.domain)) && expiry(p.cert).getTime() > Date.now() + 30 * DAY;
        });
        this.use(pem);
        this.status = { mode: 'duckdns', publicUrl, state: 'ready', expires: expiry(pem.cert).toISOString() };
      } catch (e) {
        this.fail(cfg, publicUrl, e);
      }
    };
    await ensure();
    // Let's Encrypt certificates last 90 days; this renews them 30 days before they end.
    this.timers.push(setInterval(ensure, DAY / 2));
  }

  private async letsEncrypt(duck: DuckDns, cfg: HttpsConfig): Promise<Pem> {
    this.log(`HTTPS: asking Let’s Encrypt for a certificate for ${duck.domain}…`);
    const accountFile = join(this.dir, 'acme-account.key');
    let accountKey: Buffer;
    if (existsSync(accountFile)) accountKey = await readFile(accountFile);
    else {
      accountKey = await acme.crypto.createPrivateEcdsaKey();
      await writeFile(accountFile, accountKey, { mode: 0o600 });
    }
    const client = new acme.Client({
      directoryUrl: cfg.staging ? acme.directory.letsencrypt.staging : acme.directory.letsencrypt.production,
      accountKey,
    });
    const [key, csr] = await acme.crypto.createCsr({ altNames: [duck.domain] }, await acme.crypto.createPrivateEcdsaKey());
    const cert = await client.auto({
      csr,
      email: cfg.email,
      termsOfServiceAgreed: true, // the host ticked the Let's Encrypt agreement on the first-run page
      challengePriority: ['dns-01'],
      challengeCreateFn: async (_authz, _challenge, keyAuthorization) => {
        await duck.setTxt(keyAuthorization);
      },
      challengeRemoveFn: async () => {
        await duck.clearTxt();
      },
    });
    this.log(`HTTPS: certificate for ${duck.domain} received.`);
    return { cert, key: key.toString() };
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }
}
