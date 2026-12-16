// DuckDNS: keeps <name>.duckdns.org pointed at the home IP, and sets the TXT record
// Let's Encrypt checks during DNS validation. API: https://www.duckdns.org/spec.jsp

export class DuckDns {
  constructor(
    readonly subdomain: string,
    private token: string,
    private base = 'https://www.duckdns.org',
  ) {}

  get domain() {
    return `${this.subdomain}.duckdns.org`;
  }

  private async call(params: Record<string, string>): Promise<string> {
    const url = new URL('/update', this.base);
    url.searchParams.set('domains', this.subdomain);
    url.searchParams.set('token', this.token);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set('verbose', 'true');
    const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    const text = (await res.text()).trim();
    if (!res.ok || !text.startsWith('OK')) throw new Error('DuckDNS refused the update. Check the name and the token.');
    return text;
  }

  /** Points the name at the address this request comes from (DuckDNS detects it). Returns that address. */
  async updateIp(): Promise<string> {
    const text = await this.call({ ip: '' });
    return text.split('\n')[1] ?? '';
  }

  setTxt(value: string) {
    return this.call({ txt: value });
  }

  clearTxt() {
    return this.call({ txt: '', clear: 'true' });
  }
}
