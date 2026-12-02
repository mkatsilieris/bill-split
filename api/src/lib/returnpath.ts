/**
 * Where to send the browser after the Cloudflare Access login (GET /api/auth/access/return?to=...).
 *
 * Only a path on this same site is accepted, so the endpoint cannot be used to bounce a visitor to
 * another site (open redirect). Anything else, and any path that would land in the API (this
 * endpoint included, which would loop), falls back to the start page.
 */
export function safeReturnPath(to: unknown): string {
  if (typeof to !== 'string' || to.length === 0 || to.length > 2000) return '/';
  // Exactly one leading slash: "//evil.example" is another host.
  if (!to.startsWith('/') || to.startsWith('//')) return '/';
  // No backslash (browsers read "/\evil.example" as another host too), whitespace or control character.
  if (/[\\\s\u0000-\u001f\u007f]/.test(to)) return '/';
  // The path as the browser resolves it ("." and ".." segments, also written %2e). It must not
  // start with "//" either: "/.//evil.example" resolves to "//evil.example".
  const resolved = new URL(to, BASE).pathname;
  if (resolved.startsWith('//') || reachesApi(resolved)) return '/';
  // Always the original string, never a normalised form.
  return to;
}

const BASE = 'https://same-site.invalid';
const API_PATH = /^\/api(?:\/|$)/i;

/** The resolved path is in the API as the browser sees it, or as nginx routes it (percent-decoded, slashes merged). */
function reachesApi(resolved: string): boolean {
  if (API_PATH.test(resolved)) return true;
  let decoded: string;
  try {
    decoded = decodeURIComponent(resolved);
  } catch {
    return true; // malformed escapes: refuse rather than guess
  }
  // A decoded backslash or control character: the URL parser would drop or rewrite it, unlike nginx.
  if (/[\\\u0000-\u001f\u007f]/.test(decoded)) return true;
  try {
    const routed = new URL(decoded.replace(/[?#]/g, '_').replace(/\/+/g, '/'), BASE).pathname;
    return API_PATH.test(routed);
  } catch {
    return true;
  }
}
