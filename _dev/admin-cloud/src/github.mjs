// A small GitHub REST client for the Git Data API, with plain-language errors.
// Blobs, trees and commits never change once made (they are named by their content), so they are cached
// for as long as the Worker stays warm. Only the branch head changes; it is cached for a few seconds when
// reading and always fetched fresh before saving.
import { UserError } from '../../admin/shared/rules.mjs';
import { fromBase64, toBase64 } from './util.mjs';

const HEAD_TTL = 5000;
const BLOB_CACHE_BYTES = 24 * 1024 * 1024;
const caches = new Map(); // one per API base + repo, so tests with several fake repos never mix

function cacheFor(key) {
  if (!caches.has(key)) caches.set(key, { head: new Map(), commits: new Map(), trees: new Map(), blobs: new Map(), blobBytes: 0 });
  return caches.get(key);
}
function remember(map, key, value, max) {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}

const KEY_HELP = 'Ask Prakrisht to make a new one; the steps are in SETUP.md.';
export class GitHub {
  constructor(env, fetchImpl = fetch) {
    this.base = String(env.GITHUB_API_BASE || 'https://api.github.com').replace(/\/+$/, '');
    this.repo = String(env.GITHUB_REPO || '');
    this.branch = String(env.GITHUB_BRANCH || 'main');
    this.token = env.GITHUB_TOKEN;
    this.fetch = fetchImpl;
    this.cache = cacheFor(`${this.base}|${this.repo}`);
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(this.repo) || !/^[A-Za-z0-9._/-]+$/.test(this.branch) || this.branch.includes('..')) {
      throw new UserError(500, 'The admin is set up with a repository or branch name that is not valid.', { fix: 'Check GITHUB_REPO (like beetrandahiya/dhinfratech) and GITHUB_BRANCH (main) in wrangler.toml, then run npm run deploy.' });
    }
  }
  get webBase() { return this.base === 'https://api.github.com' ? 'https://github.com' : `${this.base}/web`; }
  commitUrl(sha) { return `${this.webBase}/${this.repo}/commit/${sha}`; }

  async call(method, path, { body, accept = 'application/vnd.github+json', okStatus = [] } = {}) {
    if (!this.token) throw new UserError(500, "The admin doesn't have its GitHub key yet, so it can't read or save the website.", { fix: 'Prakrisht needs to add it with: npx wrangler secret put GITHUB_TOKEN (SETUP.md, step 2).' });
    const headers = { Authorization: `Bearer ${this.token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'dhinfratech-admin' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try {
      res = await this.fetch(`${this.base}/repos/${this.repo}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (e) {
      throw new UserError(502, "Couldn't reach GitHub, where the website is stored.", { fix: 'Wait a minute and try again. Nothing was changed.', details: String(e?.message || e) });
    }
    if (res.ok || okStatus.includes(res.status)) return res;
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    throw githubError(res, data, method, path, this.repo);
  }
  async json(method, path, opts) { return (await this.call(method, path, opts)).json(); }

  // The commit the branch points at now.
  async head({ fresh = false } = {}) {
    const hit = this.cache.head.get(this.branch);
    if (!fresh && hit && Date.now() - hit.at < HEAD_TTL) return hit.sha;
    const ref = await this.json('GET', `/git/ref/heads/${this.branch}`);
    const sha = ref?.object?.sha;
    if (!sha) throw new UserError(502, `GitHub didn't say where the ${this.branch} branch is.`, { fix: 'Wait a minute and try again.' });
    this.cache.head.set(this.branch, { sha, at: Date.now() });
    return sha;
  }
  noteHead(sha) { this.cache.head.set(this.branch, { sha, at: Date.now() }); }
  async commit(sha) {
    if (!this.cache.commits.has(sha)) remember(this.cache.commits, sha, await this.json('GET', `/git/commits/${sha}`), 64);
    return this.cache.commits.get(sha);
  }
  // Every file in a tree, as a Map of path -> { sha, size, mode }.
  async tree(sha) {
    if (!this.cache.trees.has(sha)) {
      const t = await this.json('GET', `/git/trees/${sha}?recursive=1`);
      if (t.truncated) throw new UserError(500, 'The website repository has too many files for GitHub to list in one go.', { fix: 'Ask your developer: the online admin needs updating for a repository this large.' });
      const files = new Map();
      for (const e of t.tree || []) if (e.type === 'blob') files.set(e.path, { sha: e.sha, size: e.size, mode: e.mode });
      remember(this.cache.trees, sha, files, 8);
    }
    return this.cache.trees.get(sha);
  }
  async blob(sha) {
    const c = this.cache;
    if (c.blobs.has(sha)) { const b = c.blobs.get(sha); remember(c.blobs, sha, b, Infinity); return b; }
    const j = await this.json('GET', `/git/blobs/${sha}`);
    const bytes = j.encoding === 'utf-8' ? new TextEncoder().encode(j.content || '') : fromBase64(j.content || '');
    this.rememberBlob(sha, bytes);
    return bytes;
  }
  rememberBlob(sha, bytes) {
    const c = this.cache;
    if (c.blobs.has(sha) || bytes.length > BLOB_CACHE_BYTES / 4) return;
    c.blobs.set(sha, bytes);
    c.blobBytes += bytes.length;
    while (c.blobBytes > BLOB_CACHE_BYTES && c.blobs.size) { const [k, v] = c.blobs.entries().next().value; c.blobs.delete(k); c.blobBytes -= v.length; }
  }
  async createBlob(bytesOrBase64) {
    const content = typeof bytesOrBase64 === 'string' ? bytesOrBase64 : toBase64(bytesOrBase64);
    const r = await this.json('POST', '/git/blobs', { body: { content, encoding: 'base64' } });
    return r.sha;
  }
  async createTree(baseTree, entries) { return this.json('POST', '/git/trees', { body: { base_tree: baseTree, tree: entries } }); }
  async createCommit(message, tree, parent) { return this.json('POST', '/git/commits', { body: { message, tree, parents: [parent] } }); }
  // Moves the branch to the new commit only if nobody else moved it meanwhile. Returns false if they did.
  async moveBranch(sha) {
    const res = await this.call('PATCH', `/git/refs/heads/${this.branch}`, { body: { sha, force: false }, okStatus: [409, 422] });
    if (res.ok) { this.noteHead(sha); return true; }
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (/fast.?forward|reference cannot be updated|is at .* but expected|conflict/i.test(data?.message || '') || res.status === 409) return false;
    throw githubError(res, data, 'PATCH', `/git/refs/heads/${this.branch}`, this.repo);
  }
  async recentCommits(n = 40) { return this.json('GET', `/commits?sha=${encodeURIComponent(this.branch)}&per_page=${n}`); }
}

// Turn a GitHub error into words the owner can act on.
export function githubError(res, data, method, path, repo = 'the website repository') {
  const msg = String(data?.message || '');
  const details = `GitHub said ${res.status} to ${method} ${path}${msg ? `: ${msg}` : ''}`;
  if (res.status === 401) return new UserError(502, "The GitHub key has expired (or was removed), so the admin can't read or save the website.", { fix: KEY_HELP, details, code: 'github-key' });
  if ((res.status === 403 || res.status === 429) && (res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(msg))) return new UserError(503, 'GitHub is limiting how often the admin can ask for things right now.', { fix: 'Wait a few minutes and try again. Nothing was changed.', details });
  if (res.status === 403 || (res.status === 404 && !/\/git\/(blobs|trees|commits)\//.test(path))) return new UserError(502, "The GitHub key isn't allowed to read or change the website repository.", { fix: `Ask Prakrisht to check the key is for ${repo} with "Contents: Read and write" access, or to make a new one; the steps are in SETUP.md.`, details, code: 'github-permission' });
  if (res.status === 422 && /protected branch|required status|review/i.test(msg)) return new UserError(502, 'GitHub refused the change because the main branch is protected.', { fix: 'Ask Prakrisht to allow the admin key to push to main, or to remove the branch protection (SETUP.md).', details });
  if (res.status >= 500) return new UserError(502, "GitHub isn't answering properly right now.", { fix: 'Wait a minute and try again. Nothing was changed.', details });
  return new UserError(502, 'GitHub refused the request.', { fix: 'Reload the admin page (press F5) and try again. If it keeps happening, send the technical details to your developer.', details });
}
