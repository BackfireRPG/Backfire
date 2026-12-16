// Addresses on the internet (an IP address or a name such as a DuckDNS one, which anyone can look
// up) are hidden on screen until the host asks to see them, so a page shown on a stream or a screen
// share doesn't give away where the host lives. Copy buttons still copy the real link. Addresses on
// the home network (192.168.…) say nothing about anyone and stay visible.

const MASK = '•••••';

function onHomeNetwork(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1') return true;
  const v4 = h.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (v4) {
    const [x, y] = [Number(v4[1]), Number(v4[2])];
    return x === 127 || x === 10 || (x === 172 && y >= 16 && y < 32) || (x === 192 && y === 168) || (x === 169 && y === 254);
  }
  return /^f[cd]|^fe80/.test(h);
}

/** Whether this link names an address that is hidden until shown. */
export function hasInternetAddress(url: string): boolean {
  try {
    return !onHomeNetwork(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** The link with its internet address hidden, unless `show`. */
export function shown(url: string, show: boolean): string {
  if (show || !hasInternetAddress(url)) return url;
  const { hostname } = new URL(url);
  return url.replace(hostname, MASK);
}
