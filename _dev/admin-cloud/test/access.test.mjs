// Cloudflare Access sign-in check, with a locally made RSA key and key list (no network).
import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyAccess, AuthError } from '../src/access.mjs';
import { b64url, utf8 } from '../src/util.mjs';

const TEAM = 'dreamheights.cloudflareaccess.com';
const AUD = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2';
const NOW = 1_800_000_000_000;
const env = { TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ALLOWED_EMAILS: 'Owner@Example.com=Prakrisht, brother@example.com' };

const rsa = () => crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const good = await rsa();
const other = await rsa();
const jwk = { ...(await crypto.subtle.exportKey('jwk', good.publicKey)), kid: 'key-1', alg: 'RS256', use: 'sig' };

let certFetches = 0;
function certsFetch(keys = [jwk]) {
  return async (url) => {
    assert.equal(url, `https://${TEAM}/cdn-cgi/access/certs`);
    certFetches++;
    return new Response(JSON.stringify({ keys, public_cert: {}, public_certs: [] }), { headers: { 'Content-Type': 'application/json' } });
  };
}
async function sign(claims, { key = good.privateKey, kid = 'key-1', alg = 'RS256' } = {}) {
  const head = b64url(utf8(JSON.stringify({ alg, kid, typ: 'JWT' })));
  const body = b64url(utf8(JSON.stringify(claims)));
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}
const t = Math.floor(NOW / 1000);
const claims = (over = {}) => ({ aud: [AUD], email: 'owner@example.com', exp: t + 3600, iat: t - 10, nbf: t - 10, iss: `https://${TEAM}`, type: 'app', sub: 'u1', ...over });
const req = (token, host = 'admin.dhinfratech.in') => new Request(`https://${host}/api/data`, { headers: token ? { 'Cf-Access-Jwt-Assertion': token } : {} });
const check = (request, e = env, fetchImpl = certsFetch()) => verifyAccess(request, e, { fetch: fetchImpl, now: NOW });
async function refused(p, re) {
  await assert.rejects(p, (e) => { assert.ok(e instanceof AuthError, `expected AuthError, got ${e}`); assert.equal(e.status, 401); assert.match(e.message, re); return true; });
}

test('a valid sign-in for an allowed email is accepted (email matched case-insensitively)', async () => {
  const u = await check(req(await sign(claims({ email: 'OWNER@example.com' }))));
  assert.deepEqual(u, { email: 'owner@example.com', name: 'Prakrisht' });
  const b = await check(req(await sign(claims({ email: 'brother@example.com' }))));
  assert.deepEqual(b, { email: 'brother@example.com', name: 'admin' }); // no name given: commits say "by admin", never the address
});
test('aud may be a plain string too', async () => {
  assert.equal((await check(req(await sign(claims({ aud: AUD }))))).email, 'owner@example.com');
});
test('wrong aud is refused', async () => {
  await refused(check(req(await sign(claims({ aud: ['some-other-app'] })))), /different Cloudflare Access application/);
});
test('wrong issuer is refused', async () => {
  await refused(check(req(await sign(claims({ iss: 'https://evil.cloudflareaccess.com' })))), /different Cloudflare team/);
});
test('expired sign-in is refused', async () => {
  await refused(check(req(await sign(claims({ exp: t - 3600 })))), /expired/);
});
test('missing exp is refused', async () => {
  const c = claims();
  delete c.exp;
  await refused(check(req(await sign(c))), /expired/);
});
test('not-yet-valid (nbf in the future) is refused', async () => {
  await refused(check(req(await sign(claims({ nbf: t + 3600 })))), /couldn't be checked/);
});
test('an email that is not on the list is refused', async () => {
  await refused(check(req(await sign(claims({ email: 'stranger@example.com' })))), /stranger@example\.com is not on the list/);
});
test('a token without an email (e.g. a service token) is refused', async () => {
  const c = claims();
  delete c.email;
  await refused(check(req(await sign(c))), /not on the list/);
});
test('a bad signature is refused: signed with another key', async () => {
  await refused(check(req(await sign(claims(), { key: other.privateKey }))), /couldn't be checked/);
});
test('a bad signature is refused: claims changed after signing', async () => {
  const [h, , s] = (await sign(claims())).split('.');
  const forged = b64url(utf8(JSON.stringify(claims({ email: 'brother@example.com' }))));
  await refused(check(req(`${h}.${forged}.${s}`)), /couldn't be checked/);
});
test('alg "none" and HS256 are refused', async () => {
  const body = b64url(utf8(JSON.stringify(claims())));
  await refused(check(req(`${b64url(utf8(JSON.stringify({ alg: 'none', kid: 'key-1' })))}.${body}.`)), /couldn't be checked/);
  await refused(check(req(await sign(claims(), { alg: 'HS256' }))), /couldn't be checked/);
});
test('an unknown key id is refused', async () => {
  await refused(check(req(await sign(claims(), { kid: 'nope' }))), /couldn't be checked/);
});
test('garbage instead of a token is refused', async () => {
  await refused(check(req('not-a-jwt')), /couldn't be checked/);
  await refused(check(req('a.b.c')), /couldn't be checked/);
});
test('a missing header is refused', async () => {
  await refused(check(req(null)), /not signed in/);
});
test('if the admin is not configured yet, everything is refused (fails closed)', async () => {
  const token = await sign(claims());
  await refused(check(req(token), { ...env, ACCESS_AUD: '' }), /isn't set up yet/);
  await refused(check(req(token), { ...env, TEAM_DOMAIN: 'YOUR-TEAM.cloudflareaccess.com' }), /isn't set up yet/);
  await refused(check(req(token), { ...env, ALLOWED_EMAILS: ' , ' }), /isn't set up yet/);
});
test('the key list is cached: two sign-ins, one download', async () => {
  const env2 = { ...env, TEAM_DOMAIN: 'cache-test.cloudflareaccess.com' };
  const sign2 = (c) => sign({ ...c, iss: 'https://cache-test.cloudflareaccess.com' });
  let n = 0;
  const f = async () => { n++; return new Response(JSON.stringify({ keys: [jwk] })); };
  await verifyAccess(req(await sign2(claims())), env2, { fetch: f, now: NOW });
  await verifyAccess(req(await sign2(claims())), env2, { fetch: f, now: NOW + 1000 });
  assert.equal(n, 1);
});
test('if the sign-in service cannot be reached, the request is refused', async () => {
  const env3 = { ...env, TEAM_DOMAIN: 'down.cloudflareaccess.com' };
  await refused(verifyAccess(req(await sign(claims({ iss: 'https://down.cloudflareaccess.com' }))), env3, { fetch: async () => { throw new Error('offline'); }, now: NOW }), /didn't answer/);
});
test('DEV_BYPASS_AUTH works only on localhost', async () => {
  const dev = { DEV_BYPASS_AUTH: '1', DEV_EMAIL: 'Tester@Example.com' };
  assert.deepEqual(await verifyAccess(req(null, 'localhost'), dev), { email: 'tester@example.com', name: 'admin', dev: true });
  assert.equal((await verifyAccess(new Request('http://127.0.0.1:8787/api/data'), dev)).dev, true);
  await refused(verifyAccess(req(null, 'admin.dhinfratech.in'), dev), /DEV_BYPASS_AUTH/);
  await refused(verifyAccess(req(null, 'dhinfratech-admin.someone.workers.dev'), { ...dev, ...env }), /DEV_BYPASS_AUTH/);
});
test('certs were fetched once for the main team across all tests above', () => {
  assert.equal(certFetches, 1);
});
