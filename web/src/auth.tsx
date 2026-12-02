import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ACCESS_EXPIRED_EVENT,
  AccessExpiredError,
  ApiError,
  api,
  getToken,
  setToken,
  setTokenRenewer,
  signInThroughAccess,
} from './api';
import { forgetPushDevice, resyncPush } from './push';
import { AuthShell } from './pages/AuthShell';
import type { User } from './types';

interface AuthState {
  user: User | null;
  loading: boolean;
  /** True when the session was opened by Cloudflare Access (no app password involved). */
  viaAccess: boolean;
  login: (token: string, user: User) => void;
  logout: () => void;
  setUser: (user: User) => void;
}

const AuthContext = createContext<AuthState | null>(null);

// Set when the session was opened through Cloudflare Access, so that logging out also ends the
// Access session (otherwise the next page load would silently sign the person in again).
const VIA_ACCESS_KEY = 'billsplit.viaAccess';

function readViaAccess(): boolean {
  try {
    return localStorage.getItem(VIA_ACCESS_KEY) === '1';
  } catch {
    return false;
  }
}

function writeViaAccess(on: boolean): void {
  try {
    if (on) localStorage.setItem(VIA_ACCESS_KEY, '1');
    else localStorage.removeItem(VIA_ACCESS_KEY);
  } catch {
    /* storage unavailable */
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [viaAccess, setViaAccess] = useState<boolean>(() => Boolean(getToken()) && readViaAccess());
  // Cloudflare Access turned a call away: its 30-day session ran out (see api.ts).
  const [accessExpired, setAccessExpired] = useState(false);
  // While boot() runs it deals with a rejected token itself (it falls back to /auth/access).
  const booting = useRef(true);

  useEffect(() => {
    const onExpired = () => setAccessExpired(true);
    window.addEventListener(ACCESS_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(ACCESS_EXPIRED_EVENT, onExpired);
  }, []);

  useEffect(() => {
    async function boot() {
      if (getToken()) {
        try {
          const r = await api<{ user: User }>('/auth/me');
          setUser(r.user);
          return;
        } catch (err) {
          // Turned away by Cloudflare Access, not by our API: keep the token for after its login.
          if (err instanceof AccessExpiredError) return;
          // Only our API's 401 means the token is bad (api() has already dropped it then). Offline
          // or a server error: keep it for the next launch.
          if (!(err instanceof ApiError && err.status === 401)) return;
          setToken(null);
        }
      }
      // No usable token: behind Cloudflare Access the API can sign us in from the Access assertion.
      // Anywhere else this fails quietly and the normal login form is shown.
      try {
        const r = await api<{ token: string; user: User }>('/auth/access', {
          method: 'POST',
        });
        setToken(r.token);
        writeViaAccess(true);
        setViaAccess(true);
        setUser(r.user);
      } catch {
        /* not behind Access, not allowed (login form), or its session ran out (that screen shows) */
      }
    }
    boot().finally(() => {
      booting.current = false;
      setLoading(false);
    });
  }, []);

  // When the API turns our token away (it expires after 30 days), a session opened through
  // Cloudflare Access gets a new one from the Access assertion instead of a login form the person
  // may have no password for. api() then sends the failed request again.
  useEffect(() => {
    setTokenRenewer(async () => {
      if (booting.current || !readViaAccess()) return false;
      const r = await api<{ token: string; user: User }>('/auth/access', { method: 'POST', noRenew: true });
      setToken(r.token);
      setUser(r.user);
      return true;
    });
    return () => setTokenRenewer(null);
  }, []);

  const userId = user?.id;
  useEffect(() => {
    if (userId) void resyncPush();
  }, [userId]);

  useEffect(() => {
    const onLogout = () => setUser(null);
    window.addEventListener('billsplit:logout', onLogout);
    return () => window.removeEventListener('billsplit:logout', onLogout);
  }, []);

  const login = useCallback((token: string, u: User) => {
    setToken(token);
    writeViaAccess(false);
    setViaAccess(false);
    setUser(u);
  }, []);

  const logout = useCallback(() => {
    const endAccessSession = readViaAccess();
    forgetPushDevice(); // needs the token, so before it is cleared
    setToken(null);
    writeViaAccess(false);
    setViaAccess(false);
    setUser(null);
    if (endAccessSession) window.location.assign('/cdn-cgi/access/logout');
  }, []);

  const value = useMemo(
    () => ({ user, loading, viaAccess, login, logout, setUser }),
    [user, loading, viaAccess, login, logout],
  );
  return (
    <AuthContext.Provider value={value}>{accessExpired ? <AccessExpired /> : children}</AuthContext.Provider>
  );
}

/** Shown instead of the app once the Cloudflare Access session has run out: one tap to its login and back. */
function AccessExpired() {
  return (
    <AuthShell
      title="Σύνδεση"
      subtitle="Συνδέσου με το email σου μέσω Cloudflare. Η σύνδεση κρατά 30 μέρες, οπότε θα το ξαναδείς μετά από αυτές ή μετά από αποσύνδεση."
    >
      <button type="button" className="btn btn-primary btn-block" onClick={signInThroughAccess}>
        Σύνδεση
      </button>
    </AuthShell>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
