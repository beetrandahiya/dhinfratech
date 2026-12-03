// Small helpers for the Worker: bytes, base64, git blob ids, HMAC. Web APIs only (they also run in Node 18+ for the tests).
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: false });

export const utf8 = (s) => enc.encode(s);
export const fromUtf8 = (b) => dec.decode(b);
export const hex = (buf) => [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, '0')).join('');

export function fromBase64(s) {
  const bin = atob(String(s).replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const b64url = (bytes) => toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64url = (s) => fromBase64(String(s).replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((String(s).length + 3) % 4));
// Exact byte length of base64 text, without decoding it.
export function base64Bytes(s) {
  const t = String(s).replace(/\s+/g, '');
  return Math.floor((t.length * 3) / 4) - (t.endsWith('==') ? 2 : t.endsWith('=') ? 1 : 0);
}
export const isBase64 = (s) => typeof s === 'string' && s.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s) && s.length % 4 === 0;

// The id git gives a file: sha1("blob <size>\0<bytes>"). Used to tell which generated pages really changed.
export async function gitBlobSha(content) {
  const body = typeof content === 'string' ? utf8(content) : content;
  const head = utf8(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return hex(await crypto.subtle.digest('SHA-1', all));
}

const hmacKeys = new Map();
async function hmacKey(secret) {
  if (!hmacKeys.has(secret)) {
    const raw = await crypto.subtle.digest('SHA-256', utf8(`dhinfratech-admin upload ticket\0${secret}`));
    hmacKeys.set(secret, await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']));
  }
  return hmacKeys.get(secret);
}
export async function hmacSign(secret, message) {
  return b64url(new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), utf8(message))));
}
export async function hmacVerify(secret, message, signature) {
  try { return await crypto.subtle.verify('HMAC', await hmacKey(secret), fromB64url(signature), utf8(message)); } catch { return false; }
}

// Run async jobs with at most `limit` in flight.
export async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}
