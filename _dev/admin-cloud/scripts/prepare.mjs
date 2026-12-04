// Copies the admin page from _dev/admin (the same files the local admin uses, so there is one copy to keep
// up to date) into ./public for Cloudflare, and records which page generator this Worker is built with.
// Runs before every `wrangler dev` / `wrangler deploy` (see [build] in wrangler.toml). Node 18+, no dependencies.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(HERE, '..', '..');
const PUBLIC = path.join(HERE, 'public');
const from = (p) => path.join(REPO, p);

fs.rmSync(PUBLIC, { recursive: true, force: true });
const put = (rel, data) => { const f = path.join(PUBLIC, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const copy = (src, rel = src) => put(rel, fs.readFileSync(from(src)));

// The page itself, marked as the online version so admin.js knows before its first request.
const html = fs.readFileSync(from('_dev/admin/index.html'), 'utf8');
if (!html.includes('<html lang="en-IN">')) throw new Error('_dev/admin/index.html no longer starts with <html lang="en-IN">; update scripts/prepare.mjs');
put('index.html', html.replace('<html lang="en-IN">', '<html lang="en-IN" data-mode="cloud">'));
copy('_dev/admin/admin.js', 'admin/admin.js');
copy('_dev/admin/admin.css', 'admin/admin.css');
// The WebP encoder (WebAssembly) the page loads by itself where the browser can't make WebP pictures (Safari on
// iPhone, iPad and Mac). Self-hosted, never from a CDN; its licence files go along with it.
const VENDOR = from('_dev/admin/vendor');
if (!fs.existsSync(path.join(VENDOR, 'jsquash-webp', 'codec', 'enc', 'webp_enc.wasm'))) throw new Error('_dev/admin/vendor/jsquash-webp is missing; photos could not be added from Safari. Get it back with git checkout -- _dev/admin/vendor');
fs.cpSync(VENDOR, path.join(PUBLIC, 'admin', 'vendor'), { recursive: true, filter: (f) => !path.basename(f).startsWith('.') });
copy('favicon.ico');
copy('images/brand/mark-gold.png');
for (const w of [400, 500, 600]) copy(`fonts/general-sans-${w}.woff2`);
put('robots.txt', 'User-agent: *\nDisallow: /\n');
// Headers for the static files (the Worker sets its own on API and photo responses).
// heic2any (iPhone photo converter) loads from jsDelivr on demand, as in the local admin. 'wasm-unsafe-eval' lets the
// page compile the WebP encoder in admin/vendor/ (same policy as ADMIN_CSP in _dev/admin/server.mjs).
const CSP = "default-src 'self'; img-src 'self' blob: data:; script-src 'self' https://cdn.jsdelivr.net blob: 'unsafe-eval' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
put('_headers', `/*\n  Content-Security-Policy: ${CSP}\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Frame-Options: DENY\n  X-Robots-Tag: noindex, nofollow\n/\n  Cache-Control: no-store\n/admin/*\n  Cache-Control: no-cache\n`);

// Git's id for render.mjs (line endings as in the repo). The Worker compares it with the repo's copy: if they
// differ, it saves data only and leaves the pages to the GitHub Action, which uses the repo's own render.mjs.
const src = fs.readFileSync(from('_dev/tools/render.mjs')).toString('utf8').replace(/\r\n/g, '\n');
const body = Buffer.from(src, 'utf8');
const sha = crypto.createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
fs.mkdirSync(path.join(HERE, 'src/generated'), { recursive: true });
fs.writeFileSync(path.join(HERE, 'src/generated/build-info.mjs'), `// Written by scripts/prepare.mjs. Do not edit.\nexport const RENDER_SHA = '${sha}';\n`);
console.log(`prepared public/ (admin UI from _dev/admin) and render.mjs ${sha.slice(0, 7)}`);
