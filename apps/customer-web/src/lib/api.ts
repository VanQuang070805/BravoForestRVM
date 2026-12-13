const configuredBase = process.env.NEXT_PUBLIC_API_URL?.replace(/\/$/, '');
const tokenKey = 'bravoforest_access_token';
const signedOutKey = 'bravoforest_signed_out';
const refreshLockName = 'bravoforest:customer-auth-refresh:v1';
const noRefreshPaths = new Set([
  '/auth/login',
  '/auth/customer/login',
  '/auth/register',
  '/auth/register/verify',
  '/auth/password-reset/request',
  '/auth/password-reset/verify',
  '/auth/password-reset/confirm',
  '/auth/refresh',
  '/auth/customer/refresh',
  '/auth/logout',
  '/auth/customer/logout',
]);
let accessToken: string | null = null;
let inFlightRefresh: Promise<string> | null = null;

function isNoRefreshPath(path: string) {
  return noRefreshPaths.has(path) || path.startsWith('/family-bank/') || path.startsWith('/demo-bank/');
}

function apiBase() {
  if (!configuredBase) return undefined;
  if (typeof window === 'undefined') return configuredBase;
  try {
    const url = new URL(configuredBase);
    const pageHost = window.location.hostname;
    if (
      ['localhost', '127.0.0.1'].includes(url.hostname)
      && !['localhost', '127.0.0.1'].includes(pageHost)
    ) {
      url.hostname = pageHost;
      return url.toString().replace(/\/$/, '');
    }
  } catch {
    return configuredBase;
  }
  return configuredBase;
}

async function fetchApi(url: string, init: RequestInit, retryNetwork = false) {
  const attempts = retryNetwork ? 3 : 1;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fetch(url, init);
    } catch (error) {
      if (attempt === attempts) {
        throw new ApiError('Không thể kết nối máy chủ. Vui lòng kiểm tra API và kết nối mạng.', 503);
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 500));
    }
  }
  throw new ApiError('Không thể kết nối máy chủ.', 503);
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function token() {
  if (typeof window === 'undefined') return null;
  // Remove access tokens left by older versions; credentials now live only in memory.
  removeStored(tokenKey);
  return accessToken;
}

function removeStored(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Authentication still works when browser storage is disabled.
  }
}

function readStored(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // The access token is memory-only; this marker is only a convenience.
  }
}

function saveToken(value?: string) {
  if (typeof window === 'undefined') return;
  accessToken = value ?? null;
  removeStored(tokenKey);
  if (value) clearSignedOut();
}

function isSignedOut() {
  return typeof window !== 'undefined' && readStored(signedOutKey) === '1';
}

function clearSignedOut() {
  if (typeof window !== 'undefined') removeStored(signedOutKey);
}

function refreshWithCookie() {
  const base = apiBase();
  if (!base) throw new ApiError('Thiếu NEXT_PUBLIC_API_URL.', 503);
  return fetchApi(`${base}/auth/customer/refresh`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    credentials: 'include',
    body: '{}',
  }).then((response) => decode<{ accessToken: string }>(response));
}

async function performRefresh(staleToken: string | null): Promise<string> {
  if (isSignedOut()) throw new ApiError('Phiên đăng nhập đã kết thúc.', 401);
  if (accessToken && accessToken !== staleToken) return accessToken;
  const auth = await refreshWithCookie();
  if (isSignedOut()) throw new ApiError('Phiên đăng nhập đã kết thúc.', 401);
  saveToken(auth.accessToken);
  return auth.accessToken;
}

function refreshAccessToken(staleToken: string | null): Promise<string> {
  if (inFlightRefresh) return inFlightRefresh;
  const pending: Promise<string> = (async () => {
    if (typeof navigator !== 'undefined' && navigator.locks) {
      return await navigator.locks.request(refreshLockName, () => performRefresh(staleToken));
    }
    return await performRefresh(staleToken);
  })().finally(() => {
    inFlightRefresh = null;
  });
  inFlightRefresh = pending;
  return pending;
}

async function decode<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let message = `Yêu cầu thất bại (${response.status})`;
    try {
      const body = await response.json();
      message = Array.isArray(body.message) ? body.message.join(', ') : body.message ?? message;
    } catch {
      // Keep the status-based message when the response has no JSON body.
    }
    throw new ApiError(message, response.status);
  }

  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const base = apiBase();
  if (!base) throw new ApiError('Thiếu NEXT_PUBLIC_API_URL.', 503);

  const headers = new Headers(init.headers);
  headers.set('Accept', 'application/json');
  const current = token();
  if (current) headers.set('Authorization', `Bearer ${current}`);

  const method = (init.method ?? 'GET').toUpperCase();
  const response = await fetchApi(`${base}${path}`, {
    ...init,
    headers,
    credentials: 'include',
    cache: 'no-store',
  }, method === 'GET' || method === 'HEAD');

  if (response.status === 401 && retry && !isNoRefreshPath(path) && !isSignedOut()) {
    try {
      await refreshAccessToken(current);
      return request<T>(path, init, false);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        markSignedOut();
        throw new ApiError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.', 401);
      }
      throw error;
    }
  }

  const result = await decode<T>(response);
  if (path === '/auth/login' || path === '/auth/customer/login' || path === '/auth/register/verify') clearSignedOut();
  return result;
}

export const apiGet = <T,>(path: string) => request<T>(path);

export const apiPost = <T,>(path: string, body?: unknown) =>
  request<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

export const apiPatch = <T,>(path: string, body: unknown) =>
  request<T>(path, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export const apiDelete = <T,>(path: string) => request<T>(path, { method: 'DELETE' });

export function createIdempotencyKey() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`;
}

export function clearAccessToken() {
  saveToken();
}

export function setAccessToken(value: string) {
  saveToken(value);
}

export function markSignedOut() {
  if (typeof window !== 'undefined') {
    saveToken();
    writeStored(signedOutKey, '1');
  }
}
