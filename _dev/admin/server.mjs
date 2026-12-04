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
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile, spawn } from 'node:child_process';

import {
  STAGES, DATA_FILES, PROJECT_KEYS, UserError, fail, RELOAD, needSlug, checkRepoPath, photoBase, coverOf, setCover,
  nextPhotoNumber as nextNumber, renamedPhotos, toJSON, versionsOf, webpSize, jpegSize, photoSizes, checkVariant, checkOg, checkLogo,
  text, cleanProject as cleanProjectRules, makeRoomForFeatured, remapRefs, cleanSite, cleanHomePhotos, homeRefs, findProblems, logosFrom, fixedRefsFrom, explainBuild,
} from './shared/rules.mjs';

const ADMIN = path.dirname(fileURLToPath(import.meta.url));
// Third-party files the admin page loads itself (the WebP encoder for Safari), served at /admin/vendor/.
const VENDOR = path.join(ADMIN, 'vendor');
const REPO = path.resolve(ADMIN, '..', '..');
const FILES = {
  projects: path.join(REPO, DATA_FILES.projects),
  site: path.join(REPO, DATA_FILES.site),
  build: path.join(REPO, '_dev/tools/build.mjs'),
  render: path.join(REPO, '_dev/tools/render.mjs'),
};
const ARGS = process.argv.slice(2);
const flag = (n) => ARGS.includes(`--${n}`);
const option = (n) => ARGS.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const DRY_RUN = flag('dry-run') || process.env.ADMIN_DRY_RUN === '1';
const NO_OPEN = flag('no-open') || process.env.ADMIN_NO_OPEN === '1';
const FIRST_PORT = Number(option('port') || process.env.ADMIN_PORT || 4321);
const MAX_BODY = 60 * 1024 * 1024;
let PORT = FIRST_PORT;
// The validation rules, image checks and messages live in ./shared/rules.mjs, shared with the online admin (_dev/admin-cloud).

/* ---------- paths ---------- */
const rel = (abs) => path.relative(REPO, abs).split(path.sep).join('/');
const isInside = (base, p) => p === base || p.startsWith(base + path.sep);
function repoPath(relPath, mustStartWith = '') {
  const s = checkRepoPath(relPath, mustStartWith);
  const abs = path.resolve(REPO, s);
  if (!isInside(REPO, abs)) fail(400, 'That file path points outside the website folder.', { fix: RELOAD });
  return abs;
}
const photoDir = (slug) => repoPath(`images/projects/${needSlug(slug)}`, 'images/projects/');
const ogPath = (slug) => repoPath(`images/og/${needSlug(slug)}.jpg`, 'images/og/');
const variantPaths = (ph) => ph.sizes.map((w) => repoPath(`${ph.file}-${w}.webp`, 'images/'));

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

/* ---------- one change at a time, with rollback if the site can't be built ---------- */
let queue = Promise.resolve();
function exclusive(fn) { const next = queue.then(fn, fn); queue = next.catch(() => {}); return next; }

async function commit({ projects, site }, { undo, after } = {}) {
  const before = { projects: fs.readFileSync(FILES.projects, 'utf8'), site: fs.readFileSync(FILES.site, 'utf8') };
  const restore = () => { writeAtomic(FILES.projects, before.projects); writeAtomic(FILES.site, before.site); };
  try {
    if (projects) { const t = toJSON(projects, before.projects); if (t !== before.projects) writeAtomic(FILES.projects, t); }
    if (site) { const t = toJSON(site, before.site); if (t !== before.site) writeAtomic(FILES.site, t); }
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

/* ---------- image checks (the browser does the resizing; the server checks what arrives) ---------- */
const fromBase64 = (s) => (typeof s === 'string' && s.length ? Buffer.from(s, 'base64') : null);
function ogImage(b64) {
  const b = fromBase64(b64);
  checkOg(jpegSize(b));
  return b;
}
function nextPhotoNumber(p) {
  let names = [];
  try { names = fs.readdirSync(photoDir(p.slug)); } catch { /* no folder yet */ }
  return nextNumber(p, names);
}
// Replace a file now, with a way to put the old one back.
function replaceFile(abs, data) {
  const old = readMaybe(abs);
  writeAtomic(abs, data);
  return () => (old ? writeAtomic(abs, old) : fs.rmSync(abs, { force: true }));
}

/* ---------- reading the page generator's fixed photo spots (read-only) ---------- */
function fixedRefs() {
  const src = [FILES.render, FILES.build].map((f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }).join('\n');
  return fixedRefsFrom(src);
}

/* ---------- consistency check: JSON vs files on disk ---------- */
const listDir = (relDir) => { try { return fs.readdirSync(path.join(REPO, relDir)); } catch { return []; } };
const checkFiles = (projects) => findProblems(projects, { has: (f) => exists(path.join(REPO, f)), list: listDir });
const listLogos = () => logosFrom(listDir('images/clients'));
const snapshot = () => { const projects = loadProjects(); const site = loadSite(); return { projects, site, problems: checkFiles(projects), logos: listLogos(), versions: versionsOf(projects, site) }; };

/* ---------- validating a project ---------- */
const cleanProject = (input, errors) => cleanProjectRules(input, errors, { logoExists: (f) => exists(path.join(REPO, f)) });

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
  const newSite = remapRefs(site, projects, next, renamed);
  const output = await commit({ projects: next, site: newSite }, { undo, after });
  if (renamed.size || (original && clean.slug !== original)) notes.push(`Web address changed to /projects/${clean.slug}/ and the photos were renamed to match.`);
  return { ok: true, slug: clean.slug, notes, output };
}

function planRename(p, newSlug) {
  const oldDir = photoDir(p.slug);
  const newDir = photoDir(newSlug);
  if (exists(newDir)) fail(409, `There's already a photo folder called images/projects/${newSlug}.`, { fix: 'Pick a different web address, or remove that leftover folder first.' });
  const plan = renamedPhotos(p, newSlug); // renamed files are numbered cleanly in their current order
  const { photos, renamed } = plan;
  const moves = plan.moves.map(([a, b]) => [repoPath(a, 'images/'), repoPath(b, 'images/projects/')]);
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
  const newSite = remapRefs(site, projects, next);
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
  const files = body.files && typeof body.files === 'object' ? body.files : {};
  const sizes = photoSizes(w, h, Object.keys(files));
  const data = sizes.map((s) => {
    const b = fromBase64(files[s]);
    checkVariant(s, w, h, webpSize(b));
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
  const newSite = remapRefs(site, projects, next);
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
  const newSite = remapRefs(site, projects, next);
  if (newSite && homeRefs(newSite).length < homeRefs(site).length) notes.push('It was also one of the home page photos, so that spot now shows another photo.');
  const output = await commit({ projects: next, site: newSite }, {
    undo,
    after: () => { files.forEach((f) => fs.rmSync(f, { force: true })); if (!rest.length) fs.rmSync(ogPath(slug), { force: true }); },
  });
  return { ok: true, notes, output };
}

async function saveSite(body) {
  const projects = loadProjects();
  const current = loadSite();
  const errors = {};
  const site = Object.assign(cleanSite(body.site, current, errors), cleanHomePhotos(body.site, current, projects, errors));
  if (Object.keys(errors).length) fail(400, 'Some settings need fixing before they can be saved. They are marked in red.', { fields: errors });
  const output = await commit({ site });
  return { ok: true, notes: [], output };
}

async function uploadLogo(body) {
  const name = needSlug(body.name, 'logo name');
  const b = fromBase64(body.data);
  checkLogo(webpSize(b));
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
  if (step === 'push' || step === 'pull') {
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
// The online admin (_dev/admin-cloud) commits to main too, so publishing first takes in what is new on GitHub.
// If both sides changed the generated pages, those clash while the data usually merges cleanly: the pages are
// rebuilt from the combined data and the rebase carries on. If the data itself clashes, everything is put back.
let generatedTop = null;
async function generatedPaths() {
  if (!generatedTop) {
    try { generatedTop = new Set((await import(pathToFileURL(FILES.render).href)).GENERATED); } catch { generatedTop = new Set(['index.html', '404.html', '404', 'projects', 'gallery', 'services', 'about', 'contact', 'css', 'js', 'sitemap.xml', 'robots.txt', 'gallery.html', 'projects.html', 'services.html']); }
  }
  return generatedTop;
}
async function rebaseInProgress() {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    const r = await run('git', ['rev-parse', '--git-path', name]);
    if (r.ok && exists(path.resolve(REPO, r.stdout.trim()))) return true;
  }
  return false;
}
async function finishRebase(say) {
  const generated = await generatedPaths();
  for (let i = 0; i < 30; i++) {
    if (!(await rebaseInProgress())) return true;
    const u = await run('git', ['diff', '--name-only', '--diff-filter=U']);
    const clashes = u.stdout.split('\n').filter(Boolean);
    say(`Clashing files: ${clashes.join(', ') || '(none listed)'}`);
    if (!clashes.length || clashes.some((f) => !generated.has(f.split('/')[0]))) return false;
    const b = await runBuild();
    say(`$ node _dev/tools/build.mjs\n${b.output}`);
    if (!b.ok) return false;
    const a = await run('git', ['add', '-A']);
    if (!a.ok) return false;
    const c = await run('git', ['-c', 'core.editor=true', 'rebase', '--continue'], { timeout: 60000 });
    say(`$ git rebase --continue\n${c.output}`);
    if (!c.ok && !(await rebaseInProgress())) return false;
  }
  return false;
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
  steps.push(['pull', '--rebase', 'origin', 'main'], ['push', 'origin', 'main']);
  const show = (s) => `git ${s.map((x) => (/\s/.test(x) ? JSON.stringify(x) : x)).join(' ')}`;
  if (DRY_RUN || body.dryRun === true) {
    const preview = await run('git', ['add', '-A', '--dry-run']);
    return { ok: true, dryRun: true, output: `Practice run: nothing was committed or sent.\n\nWould run:\n${steps.map((s) => '  ' + show(s)).join('\n')}\n\nFiles that would be included:\n${preview.output || '(only the commit that is waiting to be sent)'}` };
  }
  let log = '';
  for (const s of steps) {
    const r = await run('git', s, { timeout: s[0] === 'push' || s[0] === 'pull' ? 180000 : 60000 });
    log += `$ ${show(s)}\n${r.output}\n\n`;
    if (!r.ok && s[0] === 'pull' && (await rebaseInProgress())) {
      if (await finishRebase((line) => { log += `${line}\n\n`; })) continue;
      const abort = await run('git', ['rebase', '--abort']);
      log += `$ git rebase --abort\n${abort.output}\n\n`;
      fail(409, 'Someone changed the same details somewhere else (probably in the online admin), and they clash with the changes on this laptop. Nothing was sent.', { fix: 'Your changes are still saved on this laptop. Ask your developer to combine the two, or open a terminal in the website folder, run git pull --rebase origin main and sort out the clash, then press Publish again.', details: log.trim() });
    }
    if (!r.ok) { const [m, fix] = explainGit(s[0], r); fail(500, m, { fix, details: log.trim() }); }
  }
  return { ok: true, output: log.trim() };
}

/* ---------- HTTP ---------- */
const ROUTES = {
  'GET /api/data': async () => ({ ok: true, mode: 'local', ...snapshot(), fixed: fixedRefs(), dryRun: DRY_RUN }),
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
// 'wasm-unsafe-eval' lets the page compile the WebP encoder in vendor/ (used where the browser can't make WebP, like Safari).
const ADMIN_CSP = "default-src 'self'; img-src 'self' blob: data:; script-src 'self' https://cdn.jsdelivr.net blob: 'unsafe-eval' 'wasm-unsafe-eval'; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.md': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8' };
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
// Files in _dev/admin/vendor only: no hidden files, nothing outside the folder (links included).
function serveVendor(req, res, relPath) {
  let decoded;
  try { decoded = decodeURIComponent(relPath); } catch { return sendText(res, 400, 'Bad address'); }
  const parts = decoded.split('/');
  if (!decoded || decoded.includes('\0') || decoded.includes('\\') || parts.some((s) => !s || s === '..' || s.startsWith('.'))) return sendText(res, 403, 'Not allowed');
  const abs = path.resolve(VENDOR, ...parts);
  if (!isInside(VENDOR, abs)) return sendText(res, 403, 'Not allowed');
  fs.realpath(abs, (err, real) => {
    if (err) return sendText(res, 404, 'Not found');
    let base;
    try { base = fs.realpathSync(VENDOR); } catch { return sendText(res, 404, 'Not found'); }
    if (!isInside(base, real)) return sendText(res, 403, 'Not allowed');
    serveFile(req, res, real, 200, true);
  });
}
function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendText(res, 405, 'Method not allowed');
  if (pathname === '/admin') { res.writeHead(302, { ...HEADERS, Location: '/admin/' }); return res.end(); }
  if (ADMIN_FILES[pathname]) return serveFile(req, res, path.join(ADMIN, ADMIN_FILES[pathname]), 200, true);
  if (pathname.startsWith('/admin/vendor/')) return serveVendor(req, res, pathname.slice('/admin/vendor/'.length));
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
    console.log(`\n  Dream Heights admin is running${DRY_RUN ? ' (practice mode: Publish will not send anything)' : ''}.\n\n  Open:  ${url}\n\n  Only this computer can open it. Press Ctrl+C here to stop.\n`);
    if (!NO_OPEN) openBrowser(url);
  };
  server.once('error', onError);
  server.once('listening', onListening);
  server.listen(port, '127.0.0.1');
}
for (const f of [FILES.projects, FILES.site, FILES.build]) if (!exists(f)) { console.error(`Missing ${rel(f)}. Run this from the dhinfratech website folder.`); process.exit(1); }
listen(FIRST_PORT, 20);
