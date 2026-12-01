// Dream Heights Infratech — local admin server. Node 18+, built-in modules only, no dependencies.
//   npm run admin                     start it and open the browser
//   node _dev/admin/server.mjs --port=4400 --no-open --dry-run
//     --port=N     first port to try (default 4321; the next free one is used if it is busy)
//     --no-open    don't open a browser window
//     --dry-run    "practice mode": Publish shows what it would do but never commits or pushes
// Listens on 127.0.0.1 only. Lives in _dev/, which GitHub Pages never publishes.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';

const ADMIN = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(ADMIN, '..', '..');
const FILES = {
  projects: path.join(REPO, '_dev/data/projects.json'),
  site: path.join(REPO, '_dev/data/site.json'),
  build: path.join(REPO, '_dev/tools/build.mjs'),
};
const ARGS = process.argv.slice(2);
const flag = (n) => ARGS.includes(`--${n}`);
const option = (n) => ARGS.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const DRY_RUN = flag('dry-run') || process.env.ADMIN_DRY_RUN === '1';
const NO_OPEN = flag('no-open') || process.env.ADMIN_NO_OPEN === '1';
const FIRST_PORT = Number(option('port') || process.env.ADMIN_PORT || 4321);
const MAX_BODY = 60 * 1024 * 1024;
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const CATEGORIES = ['industrial', 'residential', 'interiors', 'infrastructure'];
const STAGES = ['site', 'construction', 'finished'];
const MAX_W = 1600;
const OG = { w: 1200, h: 630 };
let PORT = FIRST_PORT;

/* ---------- errors with plain-language messages ---------- */
class UserError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}
const fail = (status, message, extra) => { throw new UserError(status, message, extra); };
const RELOAD = 'Reload the admin page (press F5) and try again.';

/* ---------- paths ---------- */
const rel = (abs) => path.relative(REPO, abs).split(path.sep).join('/');
const isInside = (base, p) => p === base || p.startsWith(base + path.sep);
function repoPath(relPath, mustStartWith = '') {
  const s = String(relPath ?? '');
  if (!s || s.includes('\0') || s.includes('\\') || path.isAbsolute(s) || !s.startsWith(mustStartWith)) fail(400, 'That file path is not allowed.', { fix: RELOAD });
  const abs = path.resolve(REPO, s);
  if (!isInside(REPO, abs) || s.split('/').includes('..')) fail(400, 'That file path points outside the website folder.', { fix: RELOAD });
  return abs;
}
const photoDir = (slug) => repoPath(`images/projects/${needSlug(slug)}`, 'images/projects/');
const ogPath = (slug) => repoPath(`images/og/${needSlug(slug)}.jpg`, 'images/og/');
const photoBase = (slug, n) => `images/projects/${slug}/${slug}-${String(n).padStart(2, '0')}`;
const variantPaths = (ph) => ph.sizes.map((w) => repoPath(`${ph.file}-${w}.webp`, 'images/'));
function needSlug(s, what = 'web address') {
  if (typeof s !== 'string' || !SLUG.test(s) || s.length > 80) fail(400, `The ${what} "${String(s ?? '').slice(0, 80)}" isn't valid.`, { fix: 'Use only lowercase letters, numbers and single dashes, like royal-green-homes.' });
  return s;
}

/* ---------- data files ---------- */
function readJSON(file, label) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { fail(500, `Couldn't read ${label} (${rel(file)}).`, { fix: `Get it back with: git checkout -- ${rel(file)}` }); }
  try { return JSON.parse(text); } catch (e) { fail(500, `${label} (${rel(file)}) has a typing mistake and can't be read: ${e.message}`, { fix: `If it was edited by hand, undo that with: git checkout -- ${rel(file)}` }); }
}
function loadProjects() {
  const p = readJSON(FILES.projects, 'The projects file');
  if (!Array.isArray(p)) fail(500, 'The projects file should hold a list of projects.', { fix: `Undo hand edits with: git checkout -- ${rel(FILES.projects)}` });
  for (const x of p) if (!Array.isArray(x.photos)) x.photos = [];
  return p;
}
const loadSite = () => readJSON(FILES.site, 'The site settings file');
// Same format as the existing files: 1-space indent, real UTF-8 characters (₹, é), no trailing newline.
const toJSON = (data) => JSON.stringify(data, null, 1);
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.admin-tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}
const exists = (p) => { try { fs.accessSync(p); return true; } catch { return false; } };
const readMaybe = (p) => { try { return fs.readFileSync(p); } catch { return null; } };

/* ---------- running commands ---------- */
function run(cmd, args, { timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd: REPO, timeout, maxBuffer: 20 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      const output = `${stdout || ''}${stderr ? (stdout ? '\n' : '') + stderr : ''}`.trim();
      resolve({ ok: !err, missing: err?.code === 'ENOENT', timedOut: !!err?.killed, stdout: String(stdout || ''), output });
    });
  });
}
const runBuild = () => run(process.execPath, [FILES.build]);

function explainBuild(output) {
  const line = output.split('\n').find((l) => /Error|error:/.test(l)) || output.split('\n').filter(Boolean).pop() || 'no message';
  const hints = [
    [/reading 'slug'/, 'The page generator (build.mjs) uses this project by its web address in a fixed spot on the home page. Keep this project and its web address as they are, or ask your developer to update build.mjs first.'],
    [/reading 'size'/, 'The home page shows the largest building, so at least one project needs a built-up area in square feet.'],
    [/reading 'value'/, 'The home page shows the largest contract, so at least one project needs a contract value.'],
    [/reading 'name'/, 'Every project needs at least one type of work ticked.'],
    [/reading 'p'\)/, 'The home page needs at least one hero slide. Add one in Site settings.'],
  ];
  const hint = hints.find(([re]) => re.test(output));
  return `${hint ? hint[1] + ' ' : ''}The page generator stopped with: ${line.trim()}`;
}

/* ---------- one change at a time, with rollback if the site can't be built ---------- */
let queue = Promise.resolve();
function exclusive(fn) { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; }

async function commit({ projects, site }, { undo, after } = {}) {
  const before = { projects: fs.readFileSync(FILES.projects, 'utf8'), site: fs.readFileSync(FILES.site, 'utf8') };
  const restore = () => { writeAtomic(FILES.projects, before.projects); writeAtomic(FILES.site, before.site); };
  try {
    if (projects) { const t = toJSON(projects); if (t !== before.projects) writeAtomic(FILES.projects, t); }
    if (site) { const t = toJSON(site); if (t !== before.site) writeAtomic(FILES.site, t); }
  } catch (e) {
    restore(); if (undo) await quietly(undo);
    fail(500, `Couldn't save the data files: ${e.message}`, { fix: 'Check that the website folder is not read-only and that no other program has the files locked, then try again.' });
  }
  const build = await runBuild();
  if (!build.ok) {
    restore();
    if (undo) await quietly(undo);
    await runBuild();
    fail(422, "The website couldn't be rebuilt with this change, so nothing was saved.", { fix: explainBuild(build.output), details: build.output });
  }
  if (after) await quietly(after);
  return build.output;
}
async function quietly(fn) { try { await fn(); } catch (e) { console.error('[admin] cleanup step failed:', e.message); } }

// Hero slides point at [slug, photoIndex]. When photos move, are renamed or deleted, keep them on the same picture.
function remapHero(site, oldProjects, newProjects, renamed = new Map()) {
  const oldBy = new Map(oldProjects.map((p) => [p.slug, p]));
  const where = new Map();
  newProjects.forEach((p) => p.photos.forEach((ph, i) => where.set(ph.file, [p.slug, i])));
  const slides = [];
  for (const s of site.heroSlides || []) {
    const ph = Array.isArray(s) ? oldBy.get(s[0])?.photos?.[s[1]] : null;
    const loc = ph && where.get(renamed.get(ph.file) || ph.file);
    if (loc && !slides.some(([a, b]) => a === loc[0] && b === loc[1])) slides.push(loc);
  }
  if (!slides.length) fail(409, 'The home page needs at least one hero slide, and this change would remove the last one.', { fix: 'Go to Site settings, add another hero slide from a different project, save, then try this again.' });
  return JSON.stringify(slides) === JSON.stringify(site.heroSlides) ? null : { ...site, heroSlides: slides };
}

/* ---------- image checks (the browser does the resizing; the server checks what arrives) ---------- */
function webpSize(b) {
  if (!b || b.length < 30 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return null;
  const kind = b.toString('ascii', 12, 16);
  if (kind === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (kind === 'VP8L' && b[20] === 0x2f) { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
  if (kind === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
  return null;
}
function jpegSize(b) {
  if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}
const sizesFor = (w) => [480, 960].filter((s) => s < w).concat(Math.min(w, MAX_W));
const fromBase64 = (s) => (typeof s === 'string' && s.length ? Buffer.from(s, 'base64') : null);
function ogImage(b64) {
  const b = fromBase64(b64);
  const d = jpegSize(b);
  if (!d) fail(400, 'The share image (for WhatsApp/Facebook previews) was missing or not a JPEG.', { fix: RELOAD });
  if (d.w !== OG.w || d.h !== OG.h) fail(400, `The share image is ${d.w}×${d.h}; it must be ${OG.w}×${OG.h}.`, { fix: RELOAD });
  return b;
}
const coverOf = (p) => p.photos.find((x) => x.cover) || p.photos[0] || null;
function setCover(photos, file) { for (const ph of photos) { delete ph.cover; if (ph.file === file) ph.cover = true; } }
function nextPhotoNumber(p) {
  const re = new RegExp(`^${p.slug}-(\\d+)(?:-\\d+\\.webp)?$`);
  let max = 0;
  for (const ph of p.photos) { const m = path.posix.basename(ph.file).match(re); if (m) max = Math.max(max, +m[1]); }
  try { for (const f of fs.readdirSync(photoDir(p.slug))) { const m = f.match(re); if (m) max = Math.max(max, +m[1]); } } catch { /* no folder yet */ }
  return max + 1;
}
// Replace a file now, with a way to put the old one back.
function replaceFile(abs, data) {
  const old = readMaybe(abs);
  writeAtomic(abs, data);
  return () => (old ? writeAtomic(abs, old) : fs.rmSync(abs, { force: true }));
}

/* ---------- reading the page generator's fixed photo spots (read-only) ---------- */
function fixedRefs() {
  let src = '';
  try { src = fs.readFileSync(FILES.build, 'utf8'); } catch { return { photos: [], slugs: [] }; }
  const photos = [...new Set([...src.matchAll(/\[\s*'([a-z0-9-]+)'\s*,\s*(\d+)\s*\]/g)].map((m) => `${m[1]}:${m[2]}`))].map((k) => { const [s, i] = k.split(':'); return [s, +i]; });
  const slugs = [...new Set([...src.matchAll(/bySlug\[\s*'([a-z0-9-]+)'\s*\]/g)].map((m) => m[1]))];
  return { photos, slugs };
}

/* ---------- consistency check: JSON vs files on disk ---------- */
function checkFiles(projects) {
  const problems = [];
  const known = new Set();
  for (const p of projects) {
    known.add(p.slug);
    const want = new Set();
    for (const ph of p.photos) for (const w of ph.sizes || []) {
      const f = `${ph.file}-${w}.webp`;
      want.add(path.posix.basename(f));
      if (!exists(path.join(REPO, f))) problems.push(`${p.title}: the photo file ${f} is missing.`);
    }
    if (p.photos.filter((x) => x.cover).length > 1) problems.push(`${p.title}: more than one photo is marked as the cover.`);
    if (p.photos.length && !exists(path.join(REPO, `images/og/${p.slug}.jpg`))) problems.push(`${p.title}: the share image images/og/${p.slug}.jpg is missing. Choose the cover photo again to make it.`);
    let onDisk = [];
    try { onDisk = fs.readdirSync(path.join(REPO, 'images/projects', p.slug)); } catch { /* none */ }
    for (const f of onDisk) if (!want.has(f)) problems.push(`${p.title}: images/projects/${p.slug}/${f} is on disk but not used by any photo.`);
  }
  try { for (const d of fs.readdirSync(path.join(REPO, 'images/projects'))) if (!known.has(d)) problems.push(`The folder images/projects/${d} doesn't belong to any project.`); } catch { /* none */ }
  return problems;
}
function listLogos() {
  try { return fs.readdirSync(path.join(REPO, 'images/clients')).filter((f) => /\.(webp|png|jpe?g|svg)$/i.test(f)).sort().map((f) => `images/clients/${f}`); } catch { return []; }
}
const snapshot = () => { const projects = loadProjects(); return { projects, site: loadSite(), problems: checkFiles(projects), logos: listLogos() }; };

/* ---------- validating a project ---------- */
const text = (v, max) => { if (v === null || v === undefined) return null; const s = String(v).replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
const para = (v, max) => { const s = String(v ?? '').replace(/[ \t]+/g, ' ').trim(); return s.slice(0, max); };
function wholeNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s₹]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : NaN;
}

function cleanProject(input, errors) {
  const f = input && typeof input === 'object' ? input : {};
  const out = {};
  out.title = text(f.title, 120);
  if (!out.title) errors.title = 'Give the project a name.';
  out.slug = typeof f.slug === 'string' ? f.slug.trim() : '';
  if (!SLUG.test(out.slug) || out.slug.length > 80) errors.slug = 'Use only lowercase letters, numbers and single dashes, like royal-green-homes.';
  out.client = text(f.client, 120);
  out.clientLogo = text(f.clientLogo, 200);
  if (out.clientLogo && (!/^images\/clients\/[a-z0-9][a-z0-9._-]*\.(webp|png|jpe?g|svg)$/i.test(out.clientLogo) || !exists(path.join(REPO, out.clientLogo)))) errors.clientLogo = 'That logo file was not found. Pick one from the list or upload it again.';
  out.categories = Array.isArray(f.categories) ? CATEGORIES.filter((c) => f.categories.includes(c)) : [];
  if (!out.categories.length) errors.categories = 'Tick at least one type of work.';
  out.town = text(f.town, 80);
  if (!out.town) errors.town = 'Enter the town or area, for example Baddi or Sector 115, Mohali.';
  out.state = text(f.state, 60);
  if (!out.state) errors.state = 'Enter the state, for example Haryana.';
  out.status = f.status === 'ongoing' ? 'ongoing' : f.status === 'completed' ? 'completed' : null;
  if (!out.status) errors.status = 'Choose whether the work is completed or still going on.';
  out.start = text(f.start, 7);
  if (out.start && !MONTH.test(out.start)) errors.start = 'Pick the month work started.';
  out.end = out.status === 'ongoing' ? null : text(f.end, 7);
  if (out.end && !MONTH.test(out.end)) errors.end = 'Pick the month work finished.';
  if (out.start && out.end && out.end < out.start) errors.end = 'The finish month is before the start month.';
  out.scope = text(f.scope, 160);
  out.size = wholeNumber(f.size);
  if (Number.isNaN(out.size) || (out.size !== null && (out.size < 1 || out.size > 1e8))) errors.size = 'Enter the area as a number of square feet, like 25000, or leave it empty.';
  out.sizePlus = !!f.sizePlus && !!out.size;
  out.units = text(f.units, 120);
  out.value = wholeNumber(f.value);
  if (Number.isNaN(out.value) || (out.value !== null && (out.value < 1 || out.value > 1e12))) errors.value = 'Enter the contract value in rupees, like 2500000 or "25 lakh", or leave it empty.';
  out.architect = text(f.architect, 120);
  out.summary = text(f.summary, 300);
  if (!out.summary) errors.summary = 'Write one sentence about the project. It appears under the title and on Google.';
  const desc = Array.isArray(f.description) ? f.description : typeof f.description === 'string' ? f.description.split(/\n\s*\n/) : [];
  out.description = desc.map((d) => para(d, 4000)).filter(Boolean).slice(0, 30);
  out.featured = wholeNumber(f.featured);
  if (Number.isNaN(out.featured) || (out.featured !== null && (out.featured < 1 || out.featured > 99))) errors.featured = 'Use a number from 1 to 99, or leave it empty to keep the project off the home page.';
  const t = f.testimonial;
  if (t && typeof t === 'object' && (t.text || t.name || t.role)) {
    out.testimonial = { text: text(t.text, 600), name: text(t.name, 80), role: text(t.role, 80) };
    if (!out.testimonial.text) errors['testimonial.text'] = 'Type what the client said.';
    if (!out.testimonial.name) errors['testimonial.name'] = 'Who said it?';
    if (!out.testimonial.role) errors['testimonial.role'] = 'Their role, for example Owner, Back To Source.';
  } else out.testimonial = null;
  return out;
}
const PROJECT_KEYS = ['slug', 'title', 'client', 'clientLogo', 'categories', 'town', 'state', 'status', 'start', 'end', 'scope', 'size', 'units', 'value', 'architect', 'summary', 'description', 'featured', 'sizePlus', 'photos', 'testimonial'];

// Picking a home-page position that's taken moves that project (and any right behind it) down one place.
function makeRoomForFeatured(projects, self, n) {
  const moved = [];
  if (!n) return moved;
  let at = n;
  for (const o of projects.filter((p) => p !== self && p.featured && p.featured >= n).sort((a, b) => a.featured - b.featured)) {
    if (o.featured > at) break;
    o.featured = at + 1; at = o.featured; moved.push(`${o.title} moved to home-page position ${o.featured}.`);
  }
  return moved;
}

/* ---------- API handlers ---------- */
async function saveProject(body) {
  const projects = loadProjects();
  const site = loadSite();
  const original = body.originalSlug ? needSlug(body.originalSlug) : null;
  const errors = {};
  const clean = cleanProject(body.project, errors);
  const target = original ? projects.find((p) => p.slug === original) : null;
  if (original && !target) fail(404, 'This project no longer exists. It may have been deleted or renamed.', { fix: 'Go back to the Projects list and open it again.' });
  if (!errors.slug && projects.some((p) => p !== target && p.slug === clean.slug)) errors.slug = 'Another project already uses this web address. Add something to make it different, like the town.';
  if (Object.keys(errors).length) fail(400, 'Some details need fixing before this can be saved. They are marked in red.', { fields: errors });

  const next = projects.map((p) => ({ ...p, photos: p.photos.map((ph) => ({ ...ph })) }));
  const self = target ? next[projects.indexOf(target)] : null;
  let undo = null;
  let after = null;
  let renamed = new Map();
  let record;
  if (!self) {
    if (exists(photoDir(clean.slug)) && fs.readdirSync(photoDir(clean.slug)).length) fail(409, `There are already photo files in images/projects/${clean.slug}.`, { fix: 'Pick a different web address, or remove that leftover folder first.' });
    record = Object.fromEntries(PROJECT_KEYS.map((k) => [k, k === 'photos' ? [] : clean[k]]));
    next.push(record);
  } else {
    record = self;
    if (clean.slug !== original) {
      const plan = planRename(self, clean.slug);
      renamed = plan.renamed;
      undo = applyMoves(plan.moves);
      self.photos = plan.photos;
      after = () => { try { if (!fs.readdirSync(plan.oldDir).length) fs.rmdirSync(plan.oldDir); } catch { /* gone or not empty */ } };
    }
    for (const k of PROJECT_KEYS) if (k !== 'photos') record[k] = clean[k];
  }
  const notes = makeRoomForFeatured(next, record, clean.featured);
  const newSite = remapHero(site, projects, next, renamed);
  const output = await commit({ projects: next, site: newSite }, { undo, after });
  if (renamed.size || (original && clean.slug !== original)) notes.push(`Web address changed to /projects/${clean.slug}/ and the photos were renamed to match.`);
  return { ok: true, slug: clean.slug, notes, output };
}

function planRename(p, newSlug) {
  const oldDir = photoDir(p.slug);
  const newDir = photoDir(newSlug);
  if (exists(newDir)) fail(409, `There's already a photo folder called images/projects/${newSlug}.`, { fix: 'Pick a different web address, or remove that leftover folder first.' });
  const moves = [];
  const renamed = new Map();
  const photos = p.photos.map((ph, i) => {
    const file = photoBase(newSlug, i + 1); // renamed files are numbered cleanly in their current order
    renamed.set(ph.file, file);
    ph.sizes.forEach((w) => moves.push([repoPath(`${ph.file}-${w}.webp`, 'images/'), repoPath(`${file}-${w}.webp`, 'images/projects/')]));
    return { ...ph, file };
  });
  if (exists(ogPath(p.slug))) {
    if (exists(ogPath(newSlug))) fail(409, `There's already a share image called images/og/${newSlug}.jpg.`, { fix: 'Pick a different web address.' });
    moves.push([ogPath(p.slug), ogPath(newSlug)]);
  }
  return { photos, moves, renamed, oldDir };
}
function applyMoves(moves) {
  const done = [];
  const back = () => { for (const [a, b] of [...done].reverse()) { fs.mkdirSync(path.dirname(a), { recursive: true }); fs.renameSync(b, a); } };
  try {
    for (const [a, b] of moves) {
      if (!exists(a)) throw new Error(`${rel(a)} is missing`);
      if (exists(b)) throw new Error(`${rel(b)} already exists`);
      fs.mkdirSync(path.dirname(b), { recursive: true });
      fs.renameSync(a, b);
      done.push([a, b]);
    }
  } catch (e) {
    back();
    fail(500, `Couldn't rename the photo files: ${e.message}.`, { fix: 'Close any program that has these photos open, check the Projects list for missing files, then try again.' });
  }
  return () => { back(); for (const [, b] of moves) { try { fs.rmdirSync(path.dirname(b)); } catch { /* not empty */ } } };
}

async function deleteProject(body) {
  const slug = needSlug(body.slug);
  const projects = loadProjects();
  const site = loadSite();
  const p = projects.find((x) => x.slug === slug) || fail(404, 'This project is already gone.', { fix: 'Go back to the Projects list.' });
  const next = projects.filter((x) => x !== p);
  const newSite = remapHero(site, projects, next);
  const output = await commit({ projects: next, site: newSite }, {
    after: () => { fs.rmSync(photoDir(slug), { recursive: true, force: true }); fs.rmSync(ogPath(slug), { force: true }); },
  });
  return { ok: true, notes: [`Deleted ${p.title} and its ${p.photos.length} photo${p.photos.length === 1 ? '' : 's'}.`], output };
}

async function uploadPhoto(body) {
  const slug = needSlug(body.slug);
  const projects = loadProjects();
  const p = projects.find((x) => x.slug === slug) || fail(404, 'This project no longer exists.', { fix: 'Save the project first, then add photos.' });
  const w = Number(body.w);
  const h = Number(body.h);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 16 || h < 16 || w > MAX_W || h > 10000) fail(400, `The processed photo has an unexpected size (${body.w}×${body.h}).`, { fix: RELOAD });
  const sizes = sizesFor(w);
  const files = body.files && typeof body.files === 'object' ? body.files : {};
  const got = Object.keys(files).map(Number).sort((a, b) => a - b);
  if (got.join() !== sizes.join()) fail(400, `Expected versions ${sizes.join(', ')} px wide, but got ${got.join(', ') || 'none'}.`, { fix: RELOAD });
  const data = sizes.map((s) => {
    const b = fromBase64(files[s]);
    const d = webpSize(b);
    if (!d) fail(400, 'A processed photo arrived but is not a WebP picture.', { fix: 'Use Google Chrome or Microsoft Edge. Other browsers may not be able to make WebP pictures.' });
    if (d.w !== s || Math.abs(d.h - Math.round((h * s) / w)) > 2 || (s === w && d.h !== h)) fail(400, `A processed photo is ${d.w}×${d.h}, which doesn't match the expected ${s} px width.`, { fix: RELOAD });
    return [s, b];
  });
  const first = p.photos.length === 0;
  const og = first ? ogImage(body.og) : null;
  const caption = text(body.caption, 200) || '';
  const stage = STAGES.includes(body.stage) ? body.stage : p.status === 'ongoing' ? 'construction' : 'finished';
  const file = photoBase(slug, nextPhotoNumber(p));
  const written = [];
  const undos = [];
  try {
    for (const [s, b] of data) {
      const abs = repoPath(`${file}-${s}.webp`, 'images/projects/');
      if (exists(abs)) throw new Error(`${rel(abs)} already exists`);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, b, { flag: 'wx' });
      written.push(abs);
    }
    if (og) undos.push(replaceFile(ogPath(slug), og));
  } catch (e) {
    written.forEach((f) => fs.rmSync(f, { force: true }));
    undos.forEach((u) => u());
    fail(500, `Couldn't save the photo files: ${e.message}`, { fix: 'Check there is free disk space, then try again.' });
  }
  const entry = { file, w, h, sizes, stage, caption };
  if (first) entry.cover = true;
  const next = projects.map((x) => (x === p ? { ...x, photos: [...x.photos, entry] } : x));
  const output = await commit({ projects: next }, { undo: () => { written.forEach((f) => fs.rmSync(f, { force: true })); undos.forEach((u) => u()); } });
  return { ok: true, photo: entry, output };
}

async function arrangePhotos(body) {
  const slug = needSlug(body.slug);
  const projects = loadProjects();
  const site = loadSite();
  const p = projects.find((x) => x.slug === slug) || fail(404, 'This project no longer exists.', { fix: 'Go back to the Projects list.' });
  const list = Array.isArray(body.photos) ? body.photos : [];
  const byFile = new Map(p.photos.map((ph) => [ph.file, ph]));
  if (list.length !== p.photos.length || new Set(list.map((x) => x?.file)).size !== list.length || !list.every((x) => byFile.has(x?.file))) {
    fail(409, 'The photos on screen are out of date (they were changed somewhere else).', { fix: RELOAD });
  }
  const oldCover = coverOf(p)?.file;
  const cover = body.cover ?? oldCover;
  if (list.length && !byFile.has(cover)) fail(400, 'The chosen cover photo is not part of this project.', { fix: RELOAD });
  const og = cover !== oldCover ? ogImage(body.og) : null;
  const photos = list.map((x) => {
    const ph = { ...byFile.get(x.file) };
    ph.caption = text(x.caption, 200) || '';
    if (!STAGES.includes(x.stage)) fail(400, 'Each photo needs a stage: bare site, during construction or finished.', { fix: RELOAD });
    ph.stage = x.stage;
    return ph;
  });
  if (photos.length) setCover(photos, cover);
  const next = projects.map((x) => (x === p ? { ...x, photos } : x));
  const newSite = remapHero(site, projects, next);
  const undo = og ? replaceFile(ogPath(slug), og) : null;
  const output = await commit({ projects: next, site: newSite }, { undo });
  return { ok: true, output, notes: og ? ['New cover photo set. The share image was updated too.'] : [] };
}

async function deletePhoto(body) {
  const slug = needSlug(body.slug);
  const projects = loadProjects();
  const site = loadSite();
  const p = projects.find((x) => x.slug === slug) || fail(404, 'This project no longer exists.', { fix: 'Go back to the Projects list.' });
  const ph = p.photos.find((x) => x.file === body.file) || fail(404, 'That photo is already gone.', { fix: RELOAD });
  const files = variantPaths(ph);
  const rest = p.photos.filter((x) => x !== ph).map((x) => ({ ...x }));
  const wasCover = coverOf(p) === ph;
  let undo = null;
  const notes = ['Photo deleted.'];
  if (rest.length && wasCover) {
    setCover(rest, rest[0].file);
    undo = replaceFile(ogPath(slug), ogImage(body.og));
    notes.push('It was the cover, so the next photo is now the cover.');
  }
  const next = projects.map((x) => (x === p ? { ...x, photos: rest } : x));
  const newSite = remapHero(site, projects, next);
  if (newSite && newSite.heroSlides.length < site.heroSlides.length) notes.push('It was also a home-page hero slide, so that slide was removed.');
  const output = await commit({ projects: next, site: newSite }, {
    undo,
    after: () => { files.forEach((f) => fs.rmSync(f, { force: true })); if (!rest.length) fs.rmSync(ogPath(slug), { force: true }); },
  });
  return { ok: true, notes, output };
}

const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
function cleanSite(input, current, errors) {
  const f = input && typeof input === 'object' ? input : {};
  const a = f.address && typeof f.address === 'object' ? f.address : {};
  const so = f.social && typeof f.social === 'object' ? f.social : {};
  const req = (key, v, msg) => { if (!v) errors[key] = msg; return v; };
  const url = (key, v, optional = true) => { const s = text(v, 500); if (!s) { if (!optional) errors[key] = 'Paste the full web address, starting with https://'; return null; } if (!URL_RE.test(s)) errors[key] = 'This should be a full web address starting with https://'; return s; };
  const out = { ...current };
  out.name = req('name', text(f.name, 80), 'Enter the company name.');
  out.shortName = req('shortName', text(f.shortName, 40), 'Enter a short name, for example Dream Heights.');
  out.legalName = text(f.legalName, 120);
  const founded = wholeNumber(f.founded);
  if (Number.isNaN(founded) || (founded !== null && (founded < 1900 || founded > new Date().getFullYear()))) errors.founded = 'Enter the year the company started, like 2016.';
  out.founded = Number.isNaN(founded) ? null : founded;
  out.gstin = text(f.gstin, 20)?.toUpperCase().replace(/\s/g, '') || null;
  if (out.gstin && !/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(out.gstin)) errors.gstin = 'A GSTIN has 15 characters, like 06ABCDE1234F1Z5. Check it against the GST certificate.';
  out.udyam = text(f.udyam, 30)?.toUpperCase().replace(/\s/g, '') || null;
  if (out.udyam && !/^UDYAM-[A-Z]{2}-\d{2}-\d{7}$/.test(out.udyam)) errors.udyam = 'An Udyam number looks like UDYAM-HR-03-0012345.';
  out.url = url('url', f.url, false);
  out.phone = text(f.phone, 20)?.replace(/[\s-]/g, '') || null;
  if (!out.phone || !/^\+\d{8,15}$/.test(out.phone)) errors.phone = 'Use the full number with country code and no spaces, like +917015684122.';
  out.phoneDisplay = req('phoneDisplay', text(f.phoneDisplay, 30), 'How the number should look on the site, like +91 70156 84122.');
  out.whatsapp = text(f.whatsapp, 20)?.replace(/[\s+-]/g, '') || null;
  if (!out.whatsapp || !/^\d{8,15}$/.test(out.whatsapp)) errors.whatsapp = 'Digits only, with the country code and no +, like 917015684122.';
  out.email = text(f.email, 120);
  if (!out.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) errors.email = 'Enter a valid email address.';
  out.address = { ...(current.address || {}) };
  for (const [k, msg] of [['line1', 'Enter the first address line.'], ['line2', 'Enter the second address line.'], ['locality', 'Enter the town, like Pinjore.'], ['district', 'Enter the district, like Panchkula.'], ['region', 'Enter the state, like Haryana.']]) out.address[k] = req(`address.${k}`, text(a[k], 120), msg);
  out.address.postalCode = text(a.postalCode, 10);
  if (!out.address.postalCode || !/^\d{6}$/.test(out.address.postalCode)) errors['address.postalCode'] = 'A PIN code has 6 digits, like 134102.';
  out.address.country = (text(a.country, 2) || 'IN').toUpperCase();
  if (!/^[A-Z]{2}$/.test(out.address.country)) errors['address.country'] = 'Use the two-letter country code, IN for India.';
  out.mapsUrl = url('mapsUrl', f.mapsUrl, false);
  const lat = f.geo?.lat === '' || f.geo?.lat == null ? null : Number(f.geo.lat);
  const lng = f.geo?.lng === '' || f.geo?.lng == null ? null : Number(f.geo.lng);
  if (lat === null && lng === null) out.geo = null;
  else if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) { errors['geo.lat'] = 'Enter both latitude and longitude as numbers (like 30.7983 and 76.9180), or leave both empty.'; out.geo = current.geo ?? null; }
  else out.geo = { lat, lng };
  out.hours = text(f.hours, 120);
  out.social = { ...(current.social || {}), facebook: url('social.facebook', so.facebook), instagram: url('social.instagram', so.instagram) };
  out.formEndpoint = url('formEndpoint', f.formEndpoint);
  return out;
}

async function saveSite(body) {
  const projects = loadProjects();
  const current = loadSite();
  const errors = {};
  const site = cleanSite(body.site, current, errors);
  const slides = Array.isArray(body.site?.heroSlides) ? body.site.heroSlides : [];
  const by = new Map(projects.map((p) => [p.slug, p]));
  const clean = [];
  for (const s of slides) {
    const ok = Array.isArray(s) && typeof s[0] === 'string' && Number.isInteger(s[1]) && by.get(s[0])?.photos[s[1]];
    if (!ok) { errors.heroSlides = 'One of the hero slides points at a photo that no longer exists. Remove it and pick again.'; break; }
    if (!clean.some(([a, b]) => a === s[0] && b === s[1])) clean.push([s[0], s[1]]);
  }
  if (!clean.length && !errors.heroSlides) errors.heroSlides = 'Pick at least one hero slide for the top of the home page.';
  if (clean.length > 12) errors.heroSlides = 'Use at most 12 hero slides; the home page rotates through them.';
  site.heroSlides = clean;
  if (Object.keys(errors).length) fail(400, 'Some settings need fixing before they can be saved. They are marked in red.', { fields: errors });
  const output = await commit({ site });
  return { ok: true, notes: [], output };
}

async function uploadLogo(body) {
  const name = needSlug(body.name, 'logo name');
  const b = fromBase64(body.data);
  const d = webpSize(b);
  if (!d) fail(400, 'The processed logo is not a WebP picture.', { fix: 'Use Google Chrome or Microsoft Edge.' });
  if (d.w > 1000 || d.h > 1000) fail(400, 'The processed logo is larger than expected.', { fix: RELOAD });
  const file = `images/clients/${name}.webp`;
  const abs = repoPath(file, 'images/clients/');
  if (exists(abs)) fail(409, `A logo called ${name}.webp already exists.`, { fix: 'Pick it from the list instead, or delete the old file first.' });
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, b, { flag: 'wx' });
  return { ok: true, path: file };
}

async function build() {
  const r = await runBuild();
  if (!r.ok) fail(500, 'The website could not be rebuilt.', { fix: explainBuild(r.output), details: r.output });
  return { ok: true, output: r.output };
}

/* ---------- git ---------- */
function explainGit(step, r) {
  const o = r.output;
  if (r.missing) return ['Git is not installed on this computer, so the site cannot be published from here.', 'Install Git from git-scm.com, restart the admin, and try again.'];
  if (/index\.lock/.test(o)) return ['Another Git program is busy with this folder right now.', 'Close GitHub Desktop or any Git window, wait a few seconds and try again.'];
  if (/tell me who you are|empty ident|user\.email/i.test(o)) return ['Git needs your name and email before it can save a version.', 'Open a terminal and run: git config --global user.name "Your Name" and then: git config --global user.email "you@example.com". Then press Publish again.'];
  if (/not a git repository/i.test(o)) return ['This folder is not connected to GitHub (it is not a Git checkout).', 'Run the admin from the dhinfratech folder you cloned from GitHub.'];
  if (step === 'push') {
    const saved = ' Your changes are already saved on this laptop, so after fixing this just press Publish again.';
    if (/could not read Username|Authentication failed|Permission denied|terminal prompts disabled|403|denied to/i.test(o)) return ['GitHub did not accept the login from this laptop.', `Sign in once: open a terminal in the website folder and run git push origin main (or push with GitHub Desktop).${saved}`];
    if (/rejected|fetch first|non-fast-forward/i.test(o)) return ['The live site has newer changes that are not on this laptop yet (maybe someone edited it on GitHub).', `Open a terminal in the website folder and run: git pull --rebase origin main.${saved}`];
    if (/Could not resolve host|unable to access|Failed to connect|timed out|Connection reset/i.test(o) || r.timedOut) return ['Could not reach GitHub. Check the internet connection.', `Connect to the internet and try again.${saved}`];
    return ['GitHub refused the upload.', `See the details below.${saved}`];
  }
  return [`Git stopped with an error while running "git ${step}".`, 'See the details below. Nothing you saved in the admin has been lost.'];
}
async function gitInfo() {
  const s = await run('git', ['status', '--short']);
  if (!s.ok) { const [m, fix] = explainGit('status', s); fail(500, m, { fix, details: s.output }); }
  const files = s.stdout.split('\n').filter(Boolean).map((l) => ({ code: l.slice(0, 2), path: l.slice(3).replace(/^"|"$/g, '') }));
  const b = await run('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
  const a = await run('git', ['rev-list', '--count', 'origin/main..HEAD']);
  const last = await run('git', ['log', '-1', '--format=%s (%cr)']);
  return { branch: b.ok ? b.stdout.trim() : '?', files, ahead: a.ok ? Number(a.stdout.trim()) || 0 : 0, last: last.ok ? last.stdout.trim() : '', dryRun: DRY_RUN };
}
async function publish(body) {
  const message = String(body.message ?? '').replace(/\s+/g, ' ').trim();
  if (!message) fail(400, 'Write a short note about what changed before publishing.', { fields: { message: 'For example: Added photos of Royal Green Homes.' } });
  if (message.length > 200) fail(400, 'The note is too long.', { fields: { message: 'Keep it under 200 characters.' } });
  const st = await gitInfo();
  if (st.branch !== 'main') fail(409, `This folder is on the "${st.branch}" branch, not "main", so publishing would not reach the live site.`, { fix: 'Ask your developer, or open a terminal in the website folder and run: git checkout main' });
  if (!st.files.length && !st.ahead) fail(409, 'There is nothing new to publish. Everything is already live.');
  const steps = [];
  if (st.files.length) steps.push(['add', '-A'], ['commit', '-m', message]);
  steps.push(['push', 'origin', 'main']);
  const show = (s) => `git ${s.map((x) => (/\s/.test(x) ? JSON.stringify(x) : x)).join(' ')}`;
  if (DRY_RUN || body.dryRun === true) {
    const preview = await run('git', ['add', '-A', '--dry-run']);
    return { ok: true, dryRun: true, output: `Practice run: nothing was committed or sent.\n\nWould run:\n${steps.map((s) => '  ' + show(s)).join('\n')}\n\nFiles that would be included:\n${preview.output || '(only the commit that is waiting to be sent)'}` };
  }
  let log = '';
  for (const s of steps) {
    const r = await run('git', s, { timeout: s[0] === 'push' ? 180000 : 60000 });
    log += `$ ${show(s)}\n${r.output}\n\n`;
    if (!r.ok) { const [m, fix] = explainGit(s[0], r); fail(500, m, { fix, details: log.trim() }); }
  }
  return { ok: true, output: log.trim() };
}

/* ---------- HTTP ---------- */
const ROUTES = {
  'GET /api/data': async () => ({ ok: true, ...snapshot(), fixed: fixedRefs(), dryRun: DRY_RUN }),
  'GET /api/check': async () => ({ ok: true, problems: checkFiles(loadProjects()) }),
  'GET /api/git': async () => ({ ok: true, ...(await gitInfo()) }),
  'POST /api/projects/save': saveProject,
  'POST /api/projects/delete': deleteProject,
  'POST /api/photos/upload': uploadPhoto,
  'POST /api/photos/arrange': arrangePhotos,
  'POST /api/photos/delete': deletePhoto,
  'POST /api/site/save': saveSite,
  'POST /api/logos/upload': uploadLogo,
  'POST /api/build': build,
  'POST /api/publish': publish,
};
const CHANGES_DATA = new Set(['POST /api/projects/save', 'POST /api/projects/delete', 'POST /api/photos/upload', 'POST /api/photos/arrange', 'POST /api/photos/delete', 'POST /api/site/save', 'POST /api/logos/upload']);
const HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
const ADMIN_CSP = "default-src 'self'; img-src 'self' blob: data:; script-src 'self' https://cdn.jsdelivr.net blob: 'unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
// The admin UI lives at /admin/. Everything else is a read-only preview of the generated site (never _dev or .git).
const ADMIN_FILES = { '/admin/': 'index.html', '/admin/index.html': 'index.html', '/admin/admin.css': 'admin.css', '/admin/admin.js': 'admin.js' };
const SITE_TOP = new Set(['index.html', '404.html', 'projects', 'gallery', 'services', 'about', 'contact', 'css', 'js', 'images', 'fonts', 'favicon.ico', 'sitemap.xml', 'robots.txt', 'gallery.html', 'projects.html', 'services.html']);

const localHosts = () => new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
function hostOk(req) { return localHosts().has(String(req.headers.host || '').toLowerCase()); }
function originOk(req, required) {
  const o = req.headers.origin;
  if (!o) return !required;
  try { const u = new URL(o); return u.protocol === 'http:' && localHosts().has(u.host.toLowerCase()); } catch { return false; }
}
function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { ...HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function sendText(res, status, msg) { res.writeHead(status, { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' }); res.end(msg); }
function sendError(res, e) {
  if (res.headersSent) { res.end(); return; }
  if (e instanceof UserError) return sendJSON(res, e.status, { ok: false, error: e.message, fix: e.fix, fields: e.fields, details: e.details });
  console.error('[admin]', e);
  sendJSON(res, 500, { ok: false, error: 'Something unexpected went wrong in the admin.', fix: 'Look at the terminal window where the admin is running for details. Restarting it (Ctrl+C, then npm run admin) usually helps.', details: String(e?.stack || e) });
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const tooBig = () => new UserError(413, 'That upload is too big (over 60 MB at once).', { fix: 'Add fewer photos at a time.' });
    if (Number(req.headers['content-length']) > MAX_BODY) { req.resume(); return reject(tooBig()); }
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) over = true; else chunks.push(c); });
    req.on('end', () => (over ? reject(tooBig()) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

async function handleApi(req, res, url) {
  const key = `${req.method} ${url.pathname}`;
  const fn = ROUTES[key];
  if (!fn) fail(404, 'Unknown admin action.', { fix: RELOAD });
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') fail(403, 'Requests from other websites are not allowed.');
  if (req.method === 'GET') { if (!originOk(req, false)) fail(403, 'Requests from other websites are not allowed.'); return sendJSON(res, 200, await exclusive(fn)); }
  if (!originOk(req, true)) { req.resume(); fail(403, 'Requests from other websites are not allowed.', { fix: 'Open the admin from the address shown in the terminal.' }); }
  if (!/^application\/json\b/i.test(String(req.headers['content-type'] || ''))) { req.resume(); fail(415, 'The admin only accepts JSON data.'); }
  const raw = await readBody(req);
  let body;
  try { body = JSON.parse(raw.toString('utf8') || '{}'); } catch { fail(400, 'The data sent to the admin was damaged.', { fix: RELOAD }); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'The data sent to the admin was damaged.', { fix: RELOAD });
  const result = await exclusive(async () => {
    const r = await fn(body);
    return CHANGES_DATA.has(key) ? { ...r, ...snapshot() } : r;
  });
  if (result.output) console.log(`[admin] ${key.slice(5)} → ${result.output.split('\n').pop()}`);
  sendJSON(res, 200, result);
}

function serveFile(req, res, abs, status = 200, admin = false) {
  fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) return sendText(res, 404, 'Not found');
    const headers = { ...HEADERS, 'Content-Type': TYPES[path.extname(abs).toLowerCase()] || 'application/octet-stream', 'Content-Length': st.size };
    if (admin) headers['Content-Security-Policy'] = ADMIN_CSP;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(abs).on('error', () => res.destroy()).pipe(res);
  });
}
function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed');
  if (pathname === '/admin') { res.writeHead(302, { ...HEADERS, Location: '/admin/' }); return res.end(); }
  if (ADMIN_FILES[pathname]) return serveFile(req, res, path.join(ADMIN, ADMIN_FILES[pathname]), 200, true);
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch { return sendText(res, 400, 'Bad address'); }
  const parts = decoded.split('/').filter(Boolean);
  if (decoded.includes('\0') || decoded.includes('\\') || parts.some((s) => s === '..' || s.startsWith('.') || s.startsWith('_'))) return sendText(res, 403, 'Not allowed');
  if (parts[0] === 'admin' || (parts.length && !SITE_TOP.has(parts[0]))) return serveFile(req, res, path.join(REPO, '404.html'), 404);
  let abs = path.resolve(REPO, ...parts);
  if (!isInside(REPO, abs)) return sendText(res, 403, 'Not allowed');
  fs.stat(abs, (err, st) => {
    if (!err && st.isDirectory()) {
      if (!pathname.endsWith('/')) { res.writeHead(301, { ...HEADERS, Location: pathname + '/' }); return res.end(); }
      abs = path.join(abs, 'index.html');
    }
    fs.realpath(abs, (e2, real) => {
      if (e2) return serveFile(req, res, path.join(REPO, '404.html'), 404);
      if (!isInside(fs.realpathSync(REPO), real)) return sendText(res, 403, 'Not allowed');
      serveFile(req, res, real);
    });
  });
}

const server = http.createServer(async (req, res) => {
  try {
    if (!hostOk(req)) return sendText(res, 403, 'This admin only answers on 127.0.0.1 / localhost.');
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    serveStatic(req, res, url.pathname);
  } catch (e) { sendError(res, e); }
});
server.requestTimeout = 10 * 60 * 1000;

function openBrowser(url) {
  const tryRun = (cmd, args, onFail) => {
    try {
      const c = spawn(cmd, args, { stdio: 'ignore', detached: true, windowsVerbatimArguments: process.platform === 'win32' });
      c.on('error', () => onFail?.());
      c.on('exit', (code) => { if (code) onFail?.(); });
      c.unref();
    } catch { onFail?.(); }
  };
  if (process.platform === 'darwin') tryRun('open', ['-a', 'Google Chrome', url], () => tryRun('open', [url]));
  else if (process.platform === 'win32') tryRun('cmd', ['/c', 'start', '""', `"${url}"`]);
  else tryRun('xdg-open', [url]);
}

// Try one port; if it is busy, try the next. Each attempt has its own one-shot handlers, removed when the other fires.
function listen(port, triesLeft) {
  PORT = port;
  const onError = (e) => {
    server.off('listening', onListening);
    if (e.code === 'EADDRINUSE' && triesLeft > 0) return listen(port + 1, triesLeft - 1);
    console.error(e.code === 'EADDRINUSE' ? `Ports ${FIRST_PORT}-${port} are all busy. Close the other program or start with --port=5000.` : `Could not start the admin: ${e.message}`);
    process.exit(1);
  };
  const onListening = () => {
    server.off('error', onError);
    server.on('error', (e) => console.error('[admin] server error:', e.message));
    const url = `http://127.0.0.1:${port}/admin/`;
    console.log(`\n  Dream Heights admin is running${DRY_RUN ? ' (practice mode: Publish will not send anything)' : ''}.\n\n  Open:  ${url}\n\n  Only this computer can open it. Use Chrome or Edge. Press Ctrl+C here to stop.\n`);
    if (!NO_OPEN) openBrowser(url);
  };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(port, '127.0.0.1');
}
for (const f of [FILES.projects, FILES.site, FILES.build]) if (!exists(f)) { console.error(`Missing ${rel(f)}. Run this from the dhinfratech website folder.`); process.exit(1); }
listen(FIRST_PORT, 20);
