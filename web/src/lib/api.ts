// The only way the GUI talks to the server: the public /api/v1 REST API,
// the same one agents use. Nothing here calls anything an API token could not.
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public issues?: unknown[]) {
    super(message);
  }
}

export const unauthorizedEvent = 'metrix:unauthorized';

export async function api<T = any>(method: string, path: string, opts: { body?: unknown; query?: Record<string, unknown> } = {}): Promise<T> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  const url = `/api/v1${path}${qs.size ? `?${qs}` : ''}`;
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: opts.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data: any;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/') && path !== '/setup') window.dispatchEvent(new Event(unauthorizedEvent));
    const e = data?.error;
    throw new ApiError(res.status, e?.code ?? 'error', e?.message ?? `Request failed (${res.status})`, e?.issues);
  }
  return data as T;
}

export const get = <T = any>(path: string, query?: Record<string, unknown>) => api<T>('GET', path, { query });
export const post = <T = any>(path: string, body?: unknown) => api<T>('POST', path, { body: body ?? {} });
export const put = <T = any>(path: string, body: unknown) => api<T>('PUT', path, { body });
export const patch = <T = any>(path: string, body: unknown) => api<T>('PATCH', path, { body });
export const del = <T = any>(path: string, query?: Record<string, unknown>) => api<T>('DELETE', path, { query });
