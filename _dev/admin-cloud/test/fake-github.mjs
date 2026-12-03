// An in-memory stand-in for the parts of the GitHub REST API the online admin uses (Git Data API + commit list).
// Objects are hashed exactly like git, so blob ids match what the Worker computes. Use it as a fetch function
// (fake.fetch) in tests, or as a real HTTP server (fake.listen()) for `wrangler dev`.
// It never talks to the real GitHub.
import crypto from 'node:crypto';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const sha1 = (...parts) => { const h = crypto.createHash('sha1'); for (const p of parts) h.update(p); return h.digest('hex'); };
const enc = (s) => Buffer.from(s, 'utf8');

export class FakeGitHub {
  constructor({ repo = 'beetrandahiya/dhinfratech', branch = 'main', token = 'test-token', base = 'http://fake-github.test' } = {}) {
    Object.assign(this, { repo, branch, token, base });
    this.objects = new Map(); // sha -> { type: 'blob', data } | { type: 'tree', entries } | { type: 'commit', ... }
    this.refs = new Map();
    this.log = []; // every request: { method, path, status }
    this.auth = 'ok'; // 'ok' | 'expired' (401) | 'forbidden' (403)
    this.beforeRefUpdate = null; // async hook, to simulate someone else saving at the same moment
    this.clock = Math.floor(Date.now() / 1000) - 3600;
  }

  /* ---------- git objects ---------- */
  putBlob(data) {
    const b = Buffer.isBuffer(data) ? data : Buffer.from(data);
    const sha = sha1(`blob ${b.length}\0`, b);
    this.objects.set(sha, { type: 'blob', data: b });
    return sha;
  }
  // entries: [{ name, mode, type, sha }]
  putTree(entries) {
    const key = (e) => (e.type === 'tree' ? `${e.name}/` : e.name);
    const sorted = [...entries].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    const body = Buffer.concat(sorted.map((e) => Buffer.concat([enc(`${e.type === 'tree' ? '40000' : e.mode} ${e.name}\0`), Buffer.from(e.sha, 'hex')])));
    const sha = sha1(`tree ${body.length}\0`, body);
    this.objects.set(sha, { type: 'tree', entries: sorted });
    return sha;
  }
  // flat: Map(path -> { sha, mode })
  writeTree(flat) {
    const root = new Map();
    for (const [p, e] of flat) {
      const parts = p.split('/');
      let dir = root;
      for (const d of parts.slice(0, -1)) { if (!dir.has(d)) dir.set(d, new Map()); dir = dir.get(d); if (!(dir instanceof Map)) throw new Error(`${p}: a file is in the way`); }
      dir.set(parts.at(-1), { sha: e.sha, mode: e.mode || '100644' });
    }
    const write = (dir) => this.putTree([...dir].map(([name, v]) => (v instanceof Map ? { name, type: 'tree', mode: '040000', sha: write(v) } : { name, type: 'blob', mode: v.mode, sha: v.sha })));
    return write(root);
  }
  flatten(treeSha, prefix = '', out = new Map(), withTrees = null) {
    const t = this.objects.get(treeSha);
    if (!t || t.type !== 'tree') throw new Error(`no tree ${treeSha}`);
    for (const e of t.entries) {
      const p = prefix + e.name;
      if (e.type === 'tree') { withTrees?.push({ path: p, mode: '040000', type: 'tree', sha: e.sha }); this.flatten(e.sha, `${p}/`, out, withTrees); } else out.set(p, { sha: e.sha, mode: e.mode });
    }
    return out;
  }
  putCommit({ tree, parents, message, name = 'Admin key owner', email = 'owner@users.noreply.github.com' }) {
    const ts = this.clock++;
    const body = enc(`tree ${tree}\n${parents.map((p) => `parent ${p}\n`).join('')}author ${name} <${email}> ${ts} +0000\ncommitter ${name} <${email}> ${ts} +0000\n\n${message}`);
    const sha = sha1(`commit ${body.length}\0`, body);
    this.objects.set(sha, { type: 'commit', tree, parents, message, name, email, date: new Date(ts * 1000).toISOString() });
    return sha;
  }
  head() { return this.refs.get(this.branch); }
  filesAt(commitSha = this.head()) { return this.flatten(this.objects.get(commitSha).tree); }
  read(p, commitSha = this.head()) { const e = this.filesAt(commitSha).get(p); return e ? this.objects.get(e.sha).data : null; }
  readText(p, commitSha) { const b = this.read(p, commitSha); return b ? b.toString('utf8') : null; }
  // Make a commit directly on the branch, as if someone else had pushed. changes: { path: string | Buffer | null }
  commitFiles(changes, message = 'Someone else') {
    const flat = this.filesAt();
    for (const [p, v] of Object.entries(changes)) { if (v === null) flat.delete(p); else flat.set(p, { sha: this.putBlob(typeof v === 'string' ? enc(v) : v), mode: '100644' }); }
    const sha = this.putCommit({ tree: this.writeTree(flat), parents: [this.head()], message });
    this.refs.set(this.branch, sha);
    return sha;
  }
  seed(files, message = 'Seed') {
    const flat = new Map();
    for (const [p, data] of files) flat.set(p, { sha: this.putBlob(data), mode: '100644' });
    const sha = this.putCommit({ tree: this.writeTree(flat), parents: [], message });
    this.refs.set(this.branch, sha);
    return sha;
  }
  // Which paths differ between two commits: { changed: [...], added: [...], removed: [...] }
  diff(a, b) {
    const A = this.filesAt(a);
    const B = this.filesAt(b);
    const out = { added: [], changed: [], removed: [] };
    for (const [p, e] of B) { if (!A.has(p)) out.added.push(p); else if (A.get(p).sha !== e.sha) out.changed.push(p); }
    for (const p of A.keys()) if (!B.has(p)) out.removed.push(p);
    for (const k of Object.keys(out)) out[k].sort();
    return out;
  }
  isAncestor(old, sha) {
    const seen = new Set();
    const stack = [sha];
    while (stack.length) { const s = stack.pop(); if (s === old) return true; if (seen.has(s)) continue; seen.add(s); stack.push(...(this.objects.get(s)?.parents || [])); }
    return false;
  }
  commitJSON(sha) {
    const c = this.objects.get(sha);
    return { sha, node_id: sha, html_url: `https://github.com/${this.repo}/commit/${sha}`, tree: { sha: c.tree }, parents: c.parents.map((p) => ({ sha: p })), message: c.message, author: { name: c.name, email: c.email, date: c.date }, committer: { name: c.name, email: c.email, date: c.date } };
  }

  /* ---------- the REST API ---------- */
  async handle(method, url, headers, body) {
    const u = new URL(url);
    const reply = (status, obj, extra = {}) => ({ status, body: obj, headers: extra });
    const auth = headers.authorization || headers.Authorization || '';
    if (auth !== `Bearer ${this.token}` && auth !== `token ${this.token}`) return reply(401, { message: 'Bad credentials' });
    if (this.auth === 'expired') return reply(401, { message: 'Bad credentials' });
    if (this.auth === 'forbidden') return reply(403, { message: 'Resource not accessible by personal access token' });
    const pre = `/repos/${this.repo}`;
    if (!u.pathname.startsWith(`${pre}/`)) return reply(404, { message: 'Not Found' });
    const p = u.pathname.slice(pre.length);
    let m;
    let j = {};
    if (body) { try { j = JSON.parse(body); } catch { return reply(400, { message: 'Problems parsing JSON' }); } }
    if (method === 'GET' && (m = p.match(/^\/git\/ref\/heads\/(.+)$/))) {
      const sha = this.refs.get(m[1]);
      return sha ? reply(200, { ref: `refs/heads/${m[1]}`, object: { sha, type: 'commit' } }) : reply(404, { message: 'Not Found' });
    }
    if (method === 'GET' && (m = p.match(/^\/git\/commits\/([0-9a-f]{40})$/))) return this.objects.get(m[1])?.type === 'commit' ? reply(200, this.commitJSON(m[1])) : reply(404, { message: 'Not Found' });
    if (method === 'GET' && (m = p.match(/^\/git\/trees\/([0-9a-f]{40})$/))) {
      if (this.objects.get(m[1])?.type !== 'tree') return reply(404, { message: 'Not Found' });
      const trees = [];
      const files = this.flatten(m[1], '', new Map(), trees);
      const tree = [...trees, ...[...files].map(([path, e]) => ({ path, mode: e.mode, type: 'blob', sha: e.sha, size: this.objects.get(e.sha).data.length }))].sort((a, b) => (a.path < b.path ? -1 : 1));
      return reply(200, { sha: m[1], tree, truncated: false });
    }
    if (method === 'GET' && (m = p.match(/^\/git\/blobs\/([0-9a-f]{40})$/))) {
      const o = this.objects.get(m[1]);
      if (o?.type !== 'blob') return reply(404, { message: 'Not Found' });
      return reply(200, { sha: m[1], size: o.data.length, encoding: 'base64', content: o.data.toString('base64').replace(/.{60}/g, '$&\n') });
    }
    if (method === 'POST' && p === '/git/blobs') {
      if (typeof j.content !== 'string') return reply(422, { message: 'Invalid request. "content" wasn\'t supplied.' });
      const data = j.encoding === 'base64' ? Buffer.from(j.content, 'base64') : enc(j.content);
      return reply(201, { sha: this.putBlob(data), url: `${this.base}${pre}/git/blobs/x` });
    }
    if (method === 'POST' && p === '/git/trees') {
      let flat = new Map();
      if (j.base_tree) { if (this.objects.get(j.base_tree)?.type !== 'tree') return reply(422, { message: 'Invalid tree info' }); flat = this.flatten(j.base_tree); }
      for (const e of j.tree || []) {
        if (typeof e.path !== 'string' || !e.path || e.path.startsWith('/') || e.path.split('/').some((s) => !s || s === '..' || s === '.')) return reply(422, { message: `Invalid path ${e.path}` });
        if (e.sha === null) { if (!flat.has(e.path)) return reply(422, { message: `GitRPC::BadObjectState: ${e.path} does not exist` }); flat.delete(e.path); continue; }
        let sha = e.sha;
        if (typeof e.content === 'string') sha = this.putBlob(enc(e.content));
        if (this.objects.get(sha)?.type !== 'blob') return reply(422, { message: `tree.sha ${sha} is not a valid blob` });
        flat.set(e.path, { sha, mode: e.mode || '100644' });
      }
      const sha = this.writeTree(flat);
      return reply(201, { sha, tree: this.objects.get(sha).entries.map((e) => ({ path: e.name, mode: e.mode, type: e.type, sha: e.sha })), truncated: false });
    }
    if (method === 'POST' && p === '/git/commits') {
      if (this.objects.get(j.tree)?.type !== 'tree' || !Array.isArray(j.parents) || j.parents.some((x) => this.objects.get(x)?.type !== 'commit')) return reply(422, { message: 'Invalid tree or parents' });
      return reply(201, this.commitJSON(this.putCommit({ tree: j.tree, parents: j.parents, message: String(j.message || '') })));
    }
    if (method === 'PATCH' && (m = p.match(/^\/git\/refs\/heads\/(.+)$/))) {
      if (this.beforeRefUpdate) await this.beforeRefUpdate(this);
      const cur = this.refs.get(m[1]);
      if (!cur) return reply(422, { message: 'Reference does not exist' });
      if (this.objects.get(j.sha)?.type !== 'commit') return reply(422, { message: 'Object does not exist' });
      if (!j.force && !this.isAncestor(cur, j.sha)) return reply(422, { message: 'Update is not a fast forward' });
      this.refs.set(m[1], j.sha);
      return reply(200, { ref: `refs/heads/${m[1]}`, object: { sha: j.sha, type: 'commit' } });
    }
    if (method === 'GET' && p === '/commits') {
      const per = Math.min(Number(u.searchParams.get('per_page') || 30), 100);
      const out = [];
      let s = this.refs.get(u.searchParams.get('sha') || this.branch);
      while (s && out.length < per) { const c = this.commitJSON(s); out.push({ sha: s, html_url: c.html_url, commit: { message: c.message, author: c.author, committer: c.committer } }); s = this.objects.get(s).parents[0]; }
      return reply(200, out);
    }
    return reply(404, { message: 'Not Found' });
  }

  fetch = async (input, init = {}) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const headers = Object.fromEntries(req.headers);
    const body = ['GET', 'HEAD'].includes(req.method) ? '' : await req.text();
    const r = await this.handle(req.method, req.url, headers, body);
    this.log.push({ method: req.method, path: new URL(req.url).pathname, status: r.status });
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...r.headers } });
  };

  listen(port = 0, host = '127.0.0.1') {
    return new Promise((resolve) => {
      const server = http.createServer(async (req, res) => {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const r = await this.handle(req.method, `http://${req.headers.host}${req.url}`, req.headers, Buffer.concat(chunks).toString('utf8'));
        this.log.push({ method: req.method, path: req.url.split('?')[0], status: r.status });
        res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8', ...r.headers });
        res.end(JSON.stringify(r.body));
      });
      server.listen(port, host, () => { this.base = `http://${host}:${server.address().port}`; resolve(server); });
    });
  }
}

// The real working tree (tracked and untracked files, without ignored ones), as the starting repo.
export function workingTreeFiles(repoDir) {
  const out = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], { cwd: repoDir, maxBuffer: 64 * 1024 * 1024 });
  const files = new Map();
  for (const p of out.toString('utf8').split('\0').filter(Boolean)) {
    const abs = path.join(repoDir, p);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) files.set(p, fs.readFileSync(abs));
  }
  return files;
}
