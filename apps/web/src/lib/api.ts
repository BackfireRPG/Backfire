// Calls to the server's HTTP API. Errors come back as { error: "…" } with a status code.

import type {
  CreateTableRequest,
  HostTable,
  PlaysetDetail,
  PlaysetManifest,
  PlaysetSummary,
  SavePlaysetRequest,
  ServerStatus,
  SetupRequest,
  UploadStarted,
} from '@backfire/protocol';
import { t } from './text';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Saving a playset: one with the same id is already saved. */
    readonly exists = false,
  ) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ? data.error : t('The server answered {status}.', { status: res.status }), res.status, Boolean(data.exists));
  return data as T;
}

export const api = {
  status: () => call<ServerStatus>('GET', '/api/status'),
  setup: (req: SetupRequest, code?: string) => call<ServerStatus>('POST', '/api/setup', req, code ? { 'x-setup-code': code } : {}),
  login: (password: string) => call<ServerStatus>('POST', '/api/login', { password }),
  logout: () => call<{ ok: true }>('POST', '/api/logout', {}),
  tables: () => call<HostTable[]>('GET', '/api/tables'),
  createTable: (req: CreateTableRequest) => call<HostTable>('POST', '/api/tables', req),
  deleteTable: (id: string) => call<{ ok: true }>('DELETE', `/api/tables/${id}`),
  newLink: (table: string) => call<HostTable>('POST', `/api/tables/${table}/new-link`, {}),
  freeSeat: (table: string, seat: string) => call<HostTable>('POST', `/api/tables/${table}/seats/${seat}/free`, {}),
  playsets: () => call<PlaysetSummary[]>('GET', '/api/playsets'),
  playset: (id: string) => call<PlaysetDetail>('GET', `/api/playsets/${id}`),
  updatePlayset: (id: string, manifest: PlaysetManifest) => call<PlaysetDetail>('PUT', `/api/playsets/${id}`, manifest),
  deletePlayset: (id: string) => call<{ ok: true }>('DELETE', `/api/playsets/${id}`),
  startUpload: (req: SavePlaysetRequest) => call<UploadStarted>('POST', '/api/playsets', req),
  finishUpload: (upload: string) => call<PlaysetSummary>('POST', `/api/uploads/${upload}/finish`, {}),
  abortUpload: (upload: string) => call<{ ok: true }>('DELETE', `/api/uploads/${upload}`),
  async uploadFile(upload: string, path: string, data: Blob, type: string) {
    const res = await fetch(`/api/uploads/${upload}/${path}`, { method: 'PUT', headers: { 'content-type': type }, body: data, credentials: 'same-origin' });
    if (!res.ok) {
      const error: string | undefined = (await res.json().catch(() => ({}))).error;
      throw new ApiError(error ? error : t('Uploading {path} failed ({status}).', { path, status: res.status }), res.status);
    }
  },
};

/** Player colours by seat. */
export const TONES = ['#4DE3FF', '#FF8A3D', '#FF3EA5', '#9BF27C', '#FFB547', '#B79CFF'];
