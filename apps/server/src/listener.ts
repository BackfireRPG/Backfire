// One port for both http:// and https://. The first byte of a TLS connection is
// always 0x16 (a handshake record), so each new connection goes to the TLS server or
// the plain HTTP server by peeking at it. Plain HTTP serves the host's own computer
// (localhost counts as secure for cameras); everyone else is sent to https://.

import { createServer as createNetServer, isIP, type Server as NetServer, type Socket } from 'node:net';
import type { Server as HttpServer } from 'node:http';
import type { Server as HttpsServer } from 'node:https';

const TLS_HANDSHAKE = 0x16;

export interface OnePort extends NetServer {
  /** Ends every open connection, idle keep-alive ones included, so close() returns at once. */
  destroyAll(): void;
}

export function onePort(http: HttpServer, https: HttpsServer): OnePort {
  // The HTTP servers never listen themselves, so Node doesn't track their connections
  // (closeAllConnections does nothing). This listener tracks them instead.
  const sockets = new Set<Socket>();
  const server = createNetServer((socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    // Drop connections that never send anything.
    socket.setTimeout(15_000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    socket.once('readable', () => {
      const chunk: Buffer | null = socket.read();
      if (!chunk) return socket.destroy();
      socket.setTimeout(0);
      socket.unshift(chunk);
      (chunk[0] === TLS_HANDSHAKE ? https : http).emit('connection', socket);
    });
  }) as OnePort;
  server.destroyAll = () => {
    for (const s of sockets) s.destroy();
  };
  return server;
}

export function isLoopback(address: string | undefined): boolean {
  if (!address) return false;
  const a = address.replace(/^::ffff:/, '');
  return a === '::1' || a.startsWith('127.');
}

/** A home-network (or link-local) address, as opposed to one on the internet. */
export function isPrivate(address: string | undefined): boolean {
  if (!address) return false;
  const a = address.replace(/^::ffff:/, '').toLowerCase();
  if (isIP(a) === 4) {
    const [x, y] = a.split('.').map(Number);
    return x === 10 || (x === 172 && y >= 16 && y < 32) || (x === 192 && y === 168) || (x === 169 && y === 254) || (x === 100 && y >= 64 && y < 128);
  }
  return /^f[cd]/.test(a) || a.startsWith('fe80');
}
