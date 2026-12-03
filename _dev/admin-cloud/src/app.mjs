// The online admin Worker: the admin page (static files in ./public, served by Cloudflare before this code runs),
// the JSON API under /api/, and photo previews under /images/ read straight from the GitHub repo.
import { UserError, fail, RELOAD, MAX_W, MAX_IMAGE_BYTES, checkRepoPath, sniffImage, checkOg, checkLogo } from '../../admin/shared/rules.mjs';
import { verifyAccess, AuthError } from './access.mjs';
import { GitHub } from './github.mjs';
import { loadState, commitChange, snapshotOf, fixedRefs, rendererCurrent } from './repo.mjs';
import * as ops from './ops.mjs';
import { base64Bytes, isBase64, fromBase64, fromB64url, fromUtf8, utf8, b64url, gitBlobSha, hmacSign, hmacVerify } from './util.mjs';

const MAX_BODY = 2 * 1024 * 1024; // JSON for one save
const MAX_UPLOAD_BODY = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 64 * 1024; // one picture as base64, plus a little JSON
const TICKET_TTL = 24 * 60 * 60 * 1000;
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'X-Robots-Tag': 'noindex, nofollow' };
const PICTURE_TYPES = { webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml' };

const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8' } });
const plain = (status, msg, extra = {}) => new Response(msg, { status, headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8', ...extra } });

async function readBody(request, max) {
  const tooBig = () => new UserError(413, `That is too much data at once (over ${Math.round(max / 1048576)} MB).`, { fix: 'Add fewer or smaller pictures at a time.' });
  if (Number(request.headers.get('content-length') || 0) > max) throw tooBig();
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) { await reader.cancel().catch(() => {}); throw tooBig(); }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  return fromUtf8(all);
}

// Each uploaded picture gets a signed "ticket" naming its blob id, kind and size. A save only accepts pictures
// with a valid ticket, so the size checks done at upload still hold when the picture is used.
function ticketsFor(env, now) {
  const secret = String(env.TICKET_SECRET || env.GITHUB_TOKEN || '');
  return {
    async sign({ sha, kind, type, w, h }) {
      const body = b64url(utf8(JSON.stringify({ s: sha, k: kind, t: type, w, h, x: now() + TICKET_TTL })));
      return `${body}.${await hmacSign(secret, body)}`;
    },
    async check(ref, kind) {
      const bad = () => new UserError(400, 'An uploaded picture could not be matched to this change (it may be from an earlier visit).', { fix: 'Add the picture again.' });
      if (!secret || !ref || typeof ref !== 'object' || typeof ref.ticket !== 'string') throw bad();
      const [body, sig, extra] = ref.ticket.split('.');
      if (!body || !sig || extra !== undefined || !(await hmacVerify(secret, body, sig))) throw bad();
      let t;
      try { t = JSON.parse(fromUtf8(fromB64url(body))); } catch { throw bad(); }
      if (t.k !== kind || !(t.x > now()) || !/^[0-9a-f]{40}$/.test(t.s) || (ref.sha !== undefined && ref.sha !== t.s)) throw bad();
      return { sha: t.s, type: t.t, w: t.w, h: t.h };
    },
  };
}

async function uploadBlob(body, { gh, tickets }) {
  const kind = body.kind;
  if (!['photo', 'og', 'logo'].includes(kind)) fail(400, 'The admin got an upload it does not know what to do with.', { fix: RELOAD });
  if (!isBase64(body.data)) fail(400, 'The picture arrived damaged.', { fix: 'Add it again.' });
  const n = base64Bytes(body.data);
  if (n > MAX_IMAGE_BYTES) fail(413, `That picture is ${(n / 1048576).toFixed(1)} MB, and the limit is 15 MB.`, { fix: 'Use a smaller copy of the picture.' });
  const bytes = fromBase64(body.data);
  const d = sniffImage(bytes);
  if (!d) fail(415, 'That file is not a WebP, JPEG or PNG picture.', { fix: 'Save it as a JPEG and try again.' });
  if (kind === 'photo') {
    if (d.type !== 'image/webp') fail(400, 'A processed photo arrived but is not a WebP picture.', { fix: 'Use Google Chrome or Microsoft Edge. Other browsers may not be able to make WebP pictures.' });
    if (d.w < 16 || d.h < 16 || d.w > MAX_W || d.h > 10000) fail(400, `The processed photo has an unexpected size (${d.w}×${d.h}).`, { fix: RELOAD });
  }
  if (kind === 'og') checkOg(d.type === 'image/jpeg' ? d : null);
  if (kind === 'logo') checkLogo(d.type === 'image/webp' ? d : null);
  const expected = await gitBlobSha(bytes);
  const sha = await gh.createBlob(body.data);
  if (sha !== expected) throw new UserError(502, 'GitHub stored the picture differently from what was sent.', { fix: 'Add the picture again.', details: `expected ${expected}, got ${sha}` });
  gh.rememberBlob(sha, bytes);
  return { ok: true, sha, type: d.type, w: d.w, h: d.h, bytes: n, ticket: await tickets.sign({ sha, kind, type: d.type, w: d.w, h: d.h }) };
}

const change = (op) => async (body, c) => {
  const r = await commitChange(c.gh, c.user, (st) => op(st, body, c.tickets));
  return {
    ok: true, mode: 'cloud', ...(r.result || {}), notes: r.notes, unchanged: !!r.unchanged,
    commit: r.commit || null, pagesBy: r.unchanged ? null : r.pagesHere ? 'admin' : 'github', changed: r.changed, removed: r.removed,
    ...snapshotOf(r.projects, r.site, r.files),
  };
};

async function data(body, c) {
  const st = await loadState(c.gh, { fresh: true });
  return {
    ok: true, mode: 'cloud', user: { email: c.user.email }, ...snapshotOf(st.projects, st.site, st.files), fixed: await fixedRefs(st), dryRun: false,
    repo: c.gh.repo, branch: c.gh.branch, head: st.head, liveUrl: String(c.env.LIVE_URL || st.site.url || ''), rendererCurrent: rendererCurrent(st), logoutUrl: '/cdn-cgi/access/logout',
  };
}
async function history(body, c) {
  const list = await c.gh.recentCommits(60);
  const items = [];
  for (const x of Array.isArray(list) ? list : []) {
    const first = String(x?.commit?.message || '').split('\n')[0];
    const m = first.match(/^Admin: (.*?)(?: \(by ([^()]+)\))?$/);
    if (!m) continue;
    items.push({ sha: x.sha, url: x.html_url || c.gh.commitUrl(x.sha), title: m[1], by: m[2] || null, date: x.commit.committer?.date || x.commit.author?.date || null });
    if (items.length >= 25) break;
  }
  const latest = list?.[0] ? { sha: list[0].sha, url: list[0].html_url || c.gh.commitUrl(list[0].sha), title: String(list[0].commit?.message || '').split('\n')[0], date: list[0].commit?.committer?.date || null } : null;
  return { ok: true, items, latest, liveUrl: String(c.env.LIVE_URL || '') };
}

const ROUTES = {
  'GET /api/data': { fn: data },
  'GET /api/check': { fn: async (body, c) => { const st = await loadState(c.gh, { fresh: true }); return { ok: true, problems: snapshotOf(st.projects, st.site, st.files).problems }; } },
  'GET /api/history': { fn: history },
  'POST /api/blobs': { fn: uploadBlob, max: MAX_UPLOAD_BODY },
  'POST /api/projects/save': { fn: change(ops.saveProject) },
  'POST /api/projects/delete': { fn: change(ops.deleteProject) },
  'POST /api/photos/add': { fn: change(ops.addPhotosOp) },
  'POST /api/photos/arrange': { fn: change(ops.arrangePhotos) },
  'POST /api/photos/delete': { fn: change(ops.deletePhoto) },
  'POST /api/site/save': { fn: change(ops.saveSite) },
  'POST /api/logos/upload': { fn: change(ops.uploadLogo) },
};
const LOCAL_ONLY = new Set(['GET /api/git', 'POST /api/publish', 'POST /api/build', 'POST /api/photos/upload']);

async function handleApi(request, env, url, deps) {
  const key = `${request.method} ${url.pathname}`;
  const user = await verifyAccess(request, env, { fetch: deps.fetch, now: deps.now() });
  const route = Object.hasOwn(ROUTES, key) ? ROUTES[key] : null;
  if (!route) fail(404, LOCAL_ONLY.has(key) ? 'That only works in the admin on the laptop. Online, every save goes live by itself.' : 'Unknown admin action.', { fix: RELOAD });
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') fail(403, 'Requests from other websites are not allowed.');
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) fail(403, 'Requests from other websites are not allowed.', { fix: 'Open the admin from its own address.' });
  let body = {};
  if (request.method === 'POST') {
    if (!origin) fail(403, 'Requests from other websites are not allowed.', { fix: 'Open the admin from its own address.' });
    if (!/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) fail(415, 'The admin only accepts JSON data.', { fix: RELOAD });
    const raw = await readBody(request, route.max || MAX_BODY);
    try { body = JSON.parse(raw || '{}'); } catch { fail(400, 'The data sent to the admin was damaged.', { fix: RELOAD }); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'The data sent to the admin was damaged.', { fix: RELOAD });
  }
  const gh = new GitHub(env, deps.fetch);
  return json(200, await route.fn(body, { env, gh, user, url, tickets: ticketsFor(env, deps.now) }));
}

// Photo previews for the admin page, straight from the repo (so a photo saved a moment ago shows at once).
// Only files under images/ are served; nothing else in the repo, and never anything outside it.
async function servePicture(request, env, url, deps) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, 'Method not allowed');
  try { await verifyAccess(request, env, { fetch: deps.fetch, now: deps.now() }); } catch (e) { return plain(401, e instanceof AuthError ? e.message : 'Not signed in.'); }
  let rel;
  try { rel = checkRepoPath(decodeURIComponent(url.pathname.slice(1)), 'images/'); } catch { return plain(403, 'Not allowed'); }
  const type = PICTURE_TYPES[rel.split('.').pop().toLowerCase()];
  if (!type) return plain(404, 'Not found');
  const gh = new GitHub(env, deps.fetch);
  const lookup = async (fresh) => (await gh.tree((await gh.commit(await gh.head({ fresh }))).tree.sha)).get(rel);
  const e = (await lookup(false)) || (await lookup(true));
  if (!e) return plain(404, 'Not found');
  const tag = `"${e.sha}"`;
  const headers = { ...HEADERS, 'Content-Type': type, 'Cache-Control': 'private, max-age=60', ETag: tag, 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" };
  if (request.headers.get('If-None-Match') === tag) return new Response(null, { status: 304, headers });
  const bytes = await gh.blob(e.sha);
  return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers });
}

function errorResponse(e, api) {
  if (e instanceof AuthError) return api ? json(401, { ok: false, error: e.message, fix: e.fix, signIn: true }) : plain(401, e.message);
  if (e instanceof UserError) return api ? json(e.status, { ok: false, error: e.message, fix: e.fix, fields: e.fields, details: e.details, code: e.code }) : plain(e.status, e.message);
  console.error('[admin]', e?.stack || e);
  const msg = 'Something unexpected went wrong in the online admin.';
  return api ? json(500, { ok: false, error: msg, fix: 'Try again. If it keeps happening, send the technical details to your developer.', details: String(e?.stack || e) }) : plain(500, msg);
}

export function createWorker({ fetch: fetchImpl = (...a) => fetch(...a), now = () => Date.now() } = {}) {
  const deps = { fetch: fetchImpl, now };
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      const api = url.pathname.startsWith('/api/');
      try {
        if (api) return await handleApi(request, env, url, deps);
        if (url.pathname.startsWith('/images/')) return await servePicture(request, env, url, deps);
        if (url.pathname === '/admin' || url.pathname === '/admin/') return new Response(null, { status: 302, headers: { ...HEADERS, Location: '/' } });
        if (env.ASSETS) return await env.ASSETS.fetch(request);
        return plain(404, 'Not found');
      } catch (e) { return errorResponse(e, api); }
    },
  };
}
