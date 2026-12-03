// Checks the Cloudflare Access sign-in on every API request. Cloudflare Access sits in front of the admin and
// adds a signed token (a JWT) to each request in the Cf-Access-Jwt-Assertion header. We check it ourselves too,
// so the admin stays locked even if Access were switched off or misconfigured. Anything unexpected is refused.
import { fromB64url, fromUtf8, utf8 } from './util.mjs';

const LEEWAY = 30; // seconds of clock difference we accept on exp / nbf
const KEY_TTL = 60 * 60 * 1000; // re-read the signing keys at least hourly
const REFETCH_GAP = 30 * 1000; // an unknown key id triggers at most one re-read per 30 s
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const certCache = new Map(); // team domain -> { keys: Map(kid -> CryptoKey), at }

export class AuthError extends Error {
  constructor(message, fix) { super(message); this.status = 401; this.fix = fix; }
}

export const teamDomainOf = (v) => String(v || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
// ALLOWED_EMAILS (a Worker secret): comma-separated, each entry "email" or "email=Display name".
const entries = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => { const i = s.indexOf('='); return i < 0 ? [s.toLowerCase(), ''] : [s.slice(0, i).trim().toLowerCase(), s.slice(i + 1).trim()]; }).filter(([e]) => e);
export const allowedEmails = (v) => entries(v).map(([e]) => e);
export const displayName = (v, email) => { const hit = entries(v).find(([e]) => e === String(email || '').toLowerCase()); return (hit && hit[1]) || 'admin'; };
export const isLocalHost = (hostname) => LOCAL_HOSTS.has(String(hostname).toLowerCase());

async function fetchKeys(team, fetchImpl) {
  let res;
  try { res = await fetchImpl(`https://${team}/cdn-cgi/access/certs`, { headers: { Accept: 'application/json' } }); } catch { res = null; }
  if (!res || !res.ok) throw new AuthError("Couldn't check your sign-in right now, because the Cloudflare sign-in service didn't answer.", 'Wait a minute and reload the page. If it keeps happening, check TEAM_DOMAIN in wrangler.toml (SETUP.md, step 4).');
  let body;
  try { body = await res.json(); } catch { body = null; }
  const keys = new Map();
  for (const jwk of body?.keys || []) {
    if (jwk?.kty !== 'RSA' || !jwk.kid || !jwk.n || !jwk.e) continue;
    try { keys.set(jwk.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])); } catch { /* skip a key we can't read */ }
  }
  return keys;
}
async function keyFor(team, kid, fetchImpl, now) {
  let entry = certCache.get(team);
  const stale = !entry || now - entry.at > KEY_TTL;
  if (stale || (!entry.keys.has(kid) && now - entry.at > REFETCH_GAP)) {
    entry = { keys: await fetchKeys(team, fetchImpl), at: now };
    certCache.set(team, entry);
  }
  return entry.keys.get(kid) || null;
}

const SIGN_IN_AGAIN = 'Reload the page to sign in again with your email code.';

// Returns { email } for an allowed, correctly signed-in person; throws AuthError otherwise.
export async function verifyAccess(request, env, { fetch: fetchImpl = fetch, now = Date.now() } = {}) {
  const host = new URL(request.url).hostname;
  if (env.DEV_BYPASS_AUTH === '1' || env.DEV_BYPASS_AUTH === 'true') {
    if (isLocalHost(host)) { const email = String(env.DEV_EMAIL || 'dev@localhost').toLowerCase(); return { email, name: displayName(env.ALLOWED_EMAILS, email), dev: true }; }
    throw new AuthError('This admin has DEV_BYPASS_AUTH switched on. That is only for testing on a computer, so it refuses to answer on the internet.', 'Remove DEV_BYPASS_AUTH from the Worker variables and deploy again (npm run deploy).');
  }
  const team = teamDomainOf(env.TEAM_DOMAIN);
  const aud = String(env.ACCESS_AUD || '').trim();
  const allowed = allowedEmails(env.ALLOWED_EMAILS);
  if (!team || !aud || !allowed.length || /your-team|paste-/i.test(`${team} ${aud}`)) {
    throw new AuthError("The admin's sign-in (Cloudflare Access) isn't set up yet, so it refuses every request.", 'Follow DEPLOY.md: set TEAM_DOMAIN and ACCESS_AUD in wrangler.toml and the ALLOWED_EMAILS secret, then run npm run deploy.');
  }
  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) throw new AuthError('You are not signed in. This admin only answers requests that come through the Cloudflare Access sign-in page.', SIGN_IN_AGAIN);
  const bad = () => new AuthError("Your sign-in couldn't be checked, so the admin refused it.", SIGN_IN_AGAIN);
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((x) => !/^[A-Za-z0-9_-]+$/.test(x))) throw bad();
  let header;
  let claims;
  try { header = JSON.parse(fromUtf8(fromB64url(parts[0]))); claims = JSON.parse(fromUtf8(fromB64url(parts[1]))); } catch { throw bad(); }
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string' || !claims || typeof claims !== 'object') throw bad();
  const key = await keyFor(team, header.kid, fetchImpl, now);
  if (!key) throw bad();
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, fromB64url(parts[2]), utf8(`${parts[0]}.${parts[1]}`)).catch(() => false);
  if (!ok) throw bad();
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(aud)) throw new AuthError('Your sign-in belongs to a different Cloudflare Access application, so the admin refused it.', 'Check ACCESS_AUD in wrangler.toml matches the AUD tag of the admin application (SETUP.md, step 4).');
  if (claims.iss !== `https://${team}`) throw new AuthError('Your sign-in comes from a different Cloudflare team, so the admin refused it.', 'Check TEAM_DOMAIN in wrangler.toml (SETUP.md, step 4).');
  const t = Math.floor(now / 1000);
  if (typeof claims.exp !== 'number' || claims.exp < t - LEEWAY) throw new AuthError('Your sign-in has expired.', SIGN_IN_AGAIN);
  if (typeof claims.nbf === 'number' && claims.nbf > t + LEEWAY) throw bad();
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  if (!email || !allowed.includes(email)) throw new AuthError(`${email || 'This sign-in'} is not on the list of people allowed to use this admin.`, 'Ask Prakrisht to add the email address to the ALLOWED_EMAILS secret and to the Cloudflare Access policy (DEPLOY.md).');
  return { email, name: displayName(env.ALLOWED_EMAILS, email) };
}
