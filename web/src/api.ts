const TOKEN_KEY = 'billsplit.token';

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage unavailable */
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

interface Options {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Internal: this is the repeat after a token renewal, or the renewal itself; do not renew. */
  noRenew?: boolean;
}

// Cloudflare Access session expiry.
//
// Through Cloudflare Access every request needs a valid Access session, which lasts 30 days. After
// that, Access answers the app's API calls with a redirect to its login page (or with a 401 that
// names Cloudflare-Access). fetch() cannot follow that redirect to another site, and the app itself
// comes from the service worker's cache, so the login page would never show by itself. So fetch()
// does not follow redirects here (our API never redirects, so a redirect can only come from Access),
// and when Access turns a call away the app shows a "sign in again" screen (auth.tsx). Its button
// opens /api/auth/access/return, which the service worker leaves to the network: Access shows its
// login there, sets its cookie through /cdn-cgi/access/authorized (also left to the network, see the
// service worker) and the API then sends the browser back to the page it was on.
export const ACCESS_EXPIRED_EVENT = 'billsplit:access-expired';

/** Cloudflare Access, not our API, turned the request away: its session has run out. */
export class AccessExpiredError extends ApiError {
  constructor() {
    super('Η σύνδεση μέσω Cloudflare έληξε. Συνδέσου ξανά.', 0);
  }
}

function blockedByAccess(res: Response): boolean {
  if (res.type === 'opaqueredirect') return true;
  return res.status === 401 && /cloudflare-access/i.test(res.headers.get('WWW-Authenticate') ?? '');
}

/** Takes the whole page through the Cloudflare Access login and back to where it is now. */
export function signInThroughAccess(): void {
  const here = window.location.pathname + window.location.search + window.location.hash;
  window.location.assign(`/api/auth/access/return?to=${encodeURIComponent(here)}`);
}

// When the API turns our token away (it expires after JWT_EXPIRES_IN), auth.tsx can get a new one
// without the login form if the session came through Cloudflare Access. Calls that fail at the same
// time share one renewal, and each of them is then sent once more with the new token.
let renewer: (() => Promise<boolean>) | null = null;
let renewal: Promise<boolean> | null = null;

export function setTokenRenewer(fn: (() => Promise<boolean>) | null): void {
  renewer = fn;
}

function renewToken(): Promise<boolean> {
  if (!renewer) return Promise.resolve(false);
  if (!renewal) {
    renewal = renewer()
      .catch(() => false)
      .finally(() => {
        renewal = null;
      });
  }
  return renewal;
}

export async function api<T = unknown>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      redirect: 'manual',
    });
  } catch {
    throw new ApiError('Δεν υπάρχει σύνδεση με τον διακομιστή', 0);
  }

  if (blockedByAccess(res)) {
    window.dispatchEvent(new Event(ACCESS_EXPIRED_EVENT));
    throw new AccessExpiredError();
  }

  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    if (res.status === 401 && token) {
      // Our token was turned away before the request did anything. If another call has already
      // replaced it, or a new one can be had, send the request once more.
      if (!opts.noRenew && (getToken() !== token || (await renewToken())) && getToken()) {
        return api<T>(path, { ...opts, noRenew: true });
      }
      // Only drop the token this request used, not a newer one stored meanwhile.
      if (getToken() === token) {
        setToken(null);
        window.dispatchEvent(new Event('billsplit:logout'));
      }
    }
    throw new ApiError(data.error ?? `Σφάλμα ${res.status}`, res.status);
  }
  return data;
}

export const errorMessage = (err: unknown): string =>
  err instanceof Error ? err.message : 'Κάτι πήγε στραβά';
