export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/** Same-origin calls; the session is an httpOnly cookie, so no token is kept in JavaScript. */
export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const json = typeof init.body === 'string';
  const response = await fetch(`/api${path}`, { ...init, headers: json ? { 'Content-Type': 'application/json' } : {} });
  if (response.status === 401 && path !== '/auth/login') {
    window.location.assign('/login');
    return new Promise<T>(() => {});
  }
  const body = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, body?.message ?? `Request failed (${response.status})`);
  return body as T;
}

export const FINISHED = ['COMPLETED', 'NEEDS_REVIEW', 'FAILED'];
export const label = (value: string) => value.toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
export const when = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
