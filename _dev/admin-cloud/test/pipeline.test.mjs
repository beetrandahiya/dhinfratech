// The online admin's save pipeline, end to end through the Worker, against an in-memory fake GitHub seeded
// from the real working tree. Nothing here talks to the real GitHub.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FakeGitHub, workingTreeFiles } from './fake-github.mjs';
import { createWorker } from '../src/app.mjs';
import { GitHub } from '../src/github.mjs';
import { commitChange, isGenerated } from '../src/repo.mjs';
import { render, GENERATED } from '../../tools/render.mjs';
import { b64url, utf8 } from '../src/util.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const USER = 'owner@example.com';
const NAME = 'Prakrisht';

// The working tree, with the generated pages made to match its data (so "changed pages" means changed by the test).
const SEED = workingTreeFiles(REPO);
const pagesFor = (files) => render({
  site: JSON.parse(files.get('_dev/data/site.json')), projects: JSON.parse(files.get('_dev/data/projects.json')),
  siteCss: files.get('_dev/src/css/site.css').toString(), siteJs: files.get('_dev/src/js/site.js').toString(),
  fontUrl: (w) => `/fonts/general-sans-${w}.woff2`, year: new Date().getFullYear(),
});
for (const p of [...SEED.keys()]) if (GENERATED.includes(p.split('/')[0])) SEED.delete(p);
for (const [p, c] of Object.entries(pagesFor(SEED))) SEED.set(p, Buffer.from(c));

let n = 0;
function setup(extraEnv = {}, { now } = {}) {
  const fake = new FakeGitHub({ base: `http://gh${++n}.test` });
  fake.seed(SEED);
  const env = { GITHUB_REPO: fake.repo, GITHUB_BRANCH: 'main', GITHUB_API_BASE: fake.base, GITHUB_TOKEN: fake.token, DEV_BYPASS_AUTH: '1', DEV_EMAIL: USER, ALLOWED_EMAILS: `${USER}=${NAME}`, LIVE_URL: 'https://www.dhinfratech.in', ...extraEnv };
  const other = new Map();
  const worker = createWorker({ fetch: (url, init) => (String(url).startsWith(fake.base) ? fake.fetch(url, init) : other.get(new URL(url).host)(url, init)), ...(now ? { now } : {}) });
  const call = async (method, p, body, headers = {}) => {
    const h = body === undefined ? {} : { 'Content-Type': 'application/json', Origin: 'http://localhost' };
    const res = await worker.fetch(new Request(`http://localhost${p}`, { method, headers: { ...h, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, json, text, headers: res.headers };
  };
  return { fake, env, call, other, worker };
}
const blobPosts = (fake) => fake.log.filter((x) => x.method === 'POST' && x.path.endsWith('/git/blobs')).length;
const json = (fake, p, sha) => JSON.parse(fake.readText(p, sha));

// Tiny but valid picture headers (the Worker reads only the header for type and size).
let uniq = 0;
function webp(w, h) {
  const b = Buffer.alloc(64);
  b.write('RIFF', 0); b.writeUInt32LE(56, 4); b.write('WEBP', 8); b.write('VP8X', 12); b.writeUInt32LE(10, 16);
  b.writeUIntLE(w - 1, 24, 3); b.writeUIntLE(h - 1, 27, 3); b.writeUInt32LE(++uniq, 40);
  return b;
}
const jpeg = (w, h) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, ++uniq & 255, 0xff, 0xd9]);
async function upload(call, kind, buf) {
  const r = await call('POST', '/api/blobs', { kind, data: buf.toString('base64') });
  assert.equal(r.status, 200, r.text);
  return { sha: r.json.sha, ticket: r.json.ticket };
}
async function photo(call, w, h) {
  const files = {};
  for (const s of [480, 960].filter((x) => x < w).concat(Math.min(w, 1600))) files[s] = await upload(call, 'photo', webp(s, Math.round((h * s) / w)));
  return { w, h, files };
}
const project = (data, slug) => data.projects.find((p) => p.slug === slug);
const NEW = { title: 'Test Warehouse, Pinjoré', slug: 'test-warehouse-pinjore', categories: ['industrial'], town: 'Pinjore', state: 'Haryana', status: 'completed', summary: 'A test warehouse made by the admin test.', description: ['First paragraph.', 'Second, with ₹ and é.'] };

test('edit a project field: one commit with the data file and only the pages that changed', async () => {
  const { fake, call } = setup();
  const before = fake.head();
  const d = (await call('GET', '/api/data')).json;
  assert.equal(d.mode, 'cloud');
  assert.equal(d.user.email, USER);
  assert.equal(d.rendererCurrent, true);
  assert.deepEqual(d.problems, []);
  const p = project(d, 'sun-industries');
  const blobs0 = blobPosts(fake);
  const r = await call('POST', '/api/projects/save', { originalSlug: 'sun-industries', project: { ...p, architect: 'Test Architect Studio' }, base: d.versions.projects['sun-industries'] });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.commit.message, `Admin: update Sun Industries (by ${NAME})`);
  assert.equal(r.json.pagesBy, 'admin');
  const after = fake.head();
  assert.equal(r.json.commit.sha, after);
  assert.deepEqual(fake.objects.get(after).parents, [before], 'exactly one new commit on top of the old head');
  const diff = fake.diff(before, after);
  assert.deepEqual([diff.added, diff.removed], [[], []]);
  assert.ok(diff.changed.includes('_dev/data/projects.json'));
  assert.ok(diff.changed.includes('projects/sun-industries/index.html'));
  assert.ok(diff.changed.every((f) => f === '_dev/data/projects.json' || isGenerated(f)), diff.changed.join());
  assert.ok(diff.changed.length < 6, `only a few pages should change: ${diff.changed}`);
  assert.equal(blobPosts(fake) - blobs0, diff.changed.length, 'blobs are made only for files that changed');
  // The JSON keeps its exact format: one line differs, ₹/é and key order untouched, no trailing newline added.
  const a = fake.readText('_dev/data/projects.json', before).split('\n');
  const b = fake.readText('_dev/data/projects.json', after).split('\n');
  assert.equal(a.length, b.length);
  assert.deepEqual(a.map((l, i) => [l, b[i]]).filter(([x, y]) => x !== y), [['  "architect": null,', '  "architect": "Test Architect Studio",']]);
  assert.equal(fake.readText('_dev/data/projects.json', after).endsWith('\n'), fake.readText('_dev/data/projects.json', before).endsWith('\n'));
  // Pages are byte-identical to what the build CLI makes from the same data, so the GitHub Action has nothing to redo.
  const files = new Map([...fake.filesAt(after)].map(([k, e]) => [k, fake.objects.get(e.sha).data]));
  for (const [f, c] of Object.entries(pagesFor(files))) assert.equal(fake.readText(f, after), c, `${f} matches the build CLI`);
  assert.ok(fake.readText('projects/sun-industries/index.html', after).includes('Test Architect Studio'));
  // The response carries the new data, so the page can show it without reloading.
  assert.equal(project(r.json, 'sun-industries').architect, 'Test Architect Studio');
  assert.notEqual(r.json.versions.projects['sun-industries'], d.versions.projects['sun-industries']);
});

test('add a project with two uploaded photos: blobs first, then one commit with photos, share image, data and the new page', async () => {
  const { fake, call } = setup();
  const before = fake.head();
  const ph1 = await photo(call, 1600, 1067);
  const ph2 = await photo(call, 1200, 900);
  const og = await upload(call, 'og', jpeg(1200, 630));
  assert.equal(fake.head(), before, 'uploading pictures does not commit anything');
  const r = await call('POST', '/api/projects/save', { originalSlug: null, project: NEW, newPhotos: { stage: 'finished', photos: [ph1, ph2], og } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.slug, 'test-warehouse-pinjore');
  assert.equal(r.json.commit.message, `Admin: add project Test Warehouse, Pinjoré with 2 photos (by ${NAME})`);
  const after = fake.head();
  assert.deepEqual(fake.objects.get(after).parents, [before]);
  const files = fake.filesAt(after);
  const base = 'images/projects/test-warehouse-pinjore/test-warehouse-pinjore';
  const expected = { [`${base}-01-480.webp`]: ph1.files[480].sha, [`${base}-01-960.webp`]: ph1.files[960].sha, [`${base}-01-1600.webp`]: ph1.files[1600].sha, [`${base}-02-480.webp`]: ph2.files[480].sha, [`${base}-02-960.webp`]: ph2.files[960].sha, [`${base}-02-1200.webp`]: ph2.files[1200].sha, 'images/og/test-warehouse-pinjore.jpg': og.sha };
  for (const [f, sha] of Object.entries(expected)) assert.equal(files.get(f)?.sha, sha, f);
  const diff = fake.diff(before, after);
  assert.ok(diff.added.includes('projects/test-warehouse-pinjore/index.html'));
  assert.ok(diff.changed.includes('_dev/data/projects.json'));
  assert.deepEqual(diff.removed, []);
  assert.deepEqual(diff.added.filter((f) => f.startsWith('images/')).sort(), Object.keys(expected).sort());
  const tp = project({ projects: json(fake, '_dev/data/projects.json', after) }, 'test-warehouse-pinjore');
  assert.deepEqual(tp.photos.map((x) => [x.file.split('/').pop(), x.w, x.h, x.sizes.join('/'), x.stage, !!x.cover]), [['test-warehouse-pinjore-01', 1600, 1067, '480/960/1600', 'finished', true], ['test-warehouse-pinjore-02', 1200, 900, '480/960/1200', 'finished', false]]);
  assert.deepEqual(tp.description, NEW.description);
  assert.ok(fake.readText('projects/test-warehouse-pinjore/index.html', after).includes('Test Warehouse, Pinjoré'));
  assert.deepEqual(r.json.problems, []);
});

test('add photos to an existing project (what the admin page does): one commit for the whole batch', async () => {
  const { fake, call } = setup();
  await call('POST', '/api/projects/save', { originalSlug: null, project: NEW });
  const before = fake.head();
  const items = [await photo(call, 1600, 900), await photo(call, 400, 300)];
  const og = await upload(call, 'og', jpeg(1200, 630));
  const r = await call('POST', '/api/photos/add', { slug: NEW.slug, stage: 'construction', photos: items, og });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.commit.message, `Admin: add 2 photos to ${NEW.title} (by ${NAME})`);
  assert.deepEqual(fake.objects.get(fake.head()).parents, [before]);
  assert.deepEqual(r.json.photos.map((x) => x.sizes.join('/')), ['480/960/1600', '400']);
  assert.deepEqual(r.json.problems, []);
  // A second batch continues the numbering and needs no share image.
  const r2 = await call('POST', '/api/photos/add', { slug: NEW.slug, photos: [await photo(call, 960, 640)] });
  assert.equal(r2.status, 200, r2.text);
  assert.equal(r2.json.photos[0].file.split('/').pop(), 'test-warehouse-pinjore-03');
  assert.equal(r2.json.photos[0].stage, 'finished', 'stage defaults from the project status');
});

test('delete a project: its photos, share image and page go in the same commit, and photo pointers in site.json are dropped', async () => {
  const { fake, call } = setup();
  const before = fake.head();
  const imgs = [...fake.filesAt(before).keys()].filter((f) => f.startsWith('images/projects/axenic-print-pack/'));
  assert.ok(imgs.length >= 3);
  assert.deepEqual(json(fake, '_dev/data/site.json').sectionPhotos.renovation, ['axenic-print-pack', 2]);
  const r = await call('POST', '/api/projects/delete', { slug: 'axenic-print-pack' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.commit.message, `Admin: delete project Axenic Print Pack (by ${NAME})`);
  const after = fake.head();
  assert.deepEqual(fake.objects.get(after).parents, [before]);
  const diff = fake.diff(before, after);
  for (const f of [...imgs, 'images/og/axenic-print-pack.jpg', 'projects/axenic-print-pack/index.html']) assert.ok(diff.removed.includes(f), `${f} removed`);
  assert.ok(diff.removed.every((f) => f.startsWith('images/projects/axenic-print-pack/') || f === 'images/og/axenic-print-pack.jpg' || isGenerated(f)), diff.removed.join());
  assert.ok(diff.changed.includes('_dev/data/projects.json') && diff.changed.includes('_dev/data/site.json'));
  const site = json(fake, '_dev/data/site.json', after);
  assert.equal(site.sectionPhotos.renovation, undefined, 'the pointer to the deleted photo is gone (the page falls back)');
  assert.deepEqual(site.sectionPhotos.industrial, ['vasudev-print-pack', 0], 'other pointers are untouched');
  assert.ok(site.placeholders && site.hero, 'keys the admin does not edit are kept');
  assert.equal(fake.readText('_dev/data/site.json', after).endsWith('\n'), fake.readText('_dev/data/site.json', before).endsWith('\n'), 'trailing newline kept as it was');
});

test('rename a project: photo files move (same blobs), renumbered, and every photo pointer follows', async () => {
  const { fake, call } = setup();
  const before = fake.head();
  const d = (await call('GET', '/api/data')).json;
  const p = project(d, 'royal-green-homes');
  const old = fake.filesAt(before);
  const r = await call('POST', '/api/projects/save', { originalSlug: 'royal-green-homes', project: { ...p, slug: 'royal-green-homes-bahadurgarh' } });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.notes.join(' '), /Web address changed to \/projects\/royal-green-homes-bahadurgarh\//);
  const after = fake.head();
  const files = fake.filesAt(after);
  p.photos.forEach((ph, i) => ph.sizes.forEach((w) => {
    const to = `images/projects/royal-green-homes-bahadurgarh/royal-green-homes-bahadurgarh-${String(i + 1).padStart(2, '0')}-${w}.webp`;
    assert.equal(files.get(to)?.sha, old.get(`${ph.file}-${w}.webp`).sha, to);
    assert.ok(!files.has(`${ph.file}-${w}.webp`));
  }));
  assert.equal(files.get('images/og/royal-green-homes-bahadurgarh.jpg')?.sha, old.get('images/og/royal-green-homes.jpg').sha);
  assert.ok(!files.has('projects/royal-green-homes/index.html') && files.has('projects/royal-green-homes-bahadurgarh/index.html'));
  const site = json(fake, '_dev/data/site.json', after);
  assert.deepEqual(site.sectionPhotos.residential, ['royal-green-homes-bahadurgarh', 0]);
  assert.deepEqual(site.sectionPhotos.statement, ['royal-green-homes-bahadurgarh', 0]);
  assert.ok(site.heroSlides.some(([s]) => s === 'royal-green-homes-bahadurgarh') && !site.heroSlides.some(([s]) => s === 'royal-green-homes'));
  assert.deepEqual(site.hero.window, json(fake, '_dev/data/site.json', before).hero.window, 'placeholder pointers untouched');
});

test('photos: reorder keeps pointers on the same picture; new cover replaces the share image; deleting the cover moves it', async () => {
  const { fake, call } = setup();
  const d = (await call('GET', '/api/data')).json;
  const p = project(d, 'cafe-well-being-back-to-source');
  const site0 = json(fake, '_dev/data/site.json');
  assert.deepEqual(site0.sectionPhotos['interiors-tile'], ['cafe-well-being-back-to-source', 1]);
  // Move photo 2 (index 1) to the front.
  const order = [p.photos[1], p.photos[0], ...p.photos.slice(2)].map(({ file, caption, stage }) => ({ file, caption, stage }));
  let r = await call('POST', '/api/photos/arrange', { slug: p.slug, photos: order, cover: p.photos.find((x) => x.cover).file });
  assert.equal(r.status, 200, r.text);
  let site = json(fake, '_dev/data/site.json');
  assert.deepEqual(site.sectionPhotos['interiors-tile'], ['cafe-well-being-back-to-source', 0], 'follows its photo to the front');
  assert.deepEqual(site.sectionPhotos.interiors, ['cafe-well-being-back-to-source', 10], 'untouched photo keeps its place');
  assert.deepEqual(site.hero.pills[2][0], ['cafe-well-being-back-to-source', 10]);
  // A new cover needs a new share image.
  const cover = order[3].file;
  r = await call('POST', '/api/photos/arrange', { slug: p.slug, photos: order, cover });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /could not be matched/);
  const og = await upload(call, 'og', jpeg(1200, 630));
  const head = fake.head();
  r = await call('POST', '/api/photos/arrange', { slug: p.slug, photos: order, cover, og });
  assert.equal(r.status, 200, r.text);
  assert.equal(fake.filesAt().get('images/og/cafe-well-being-back-to-source.jpg').sha, og.sha);
  assert.deepEqual(fake.diff(head, fake.head()).changed.filter((f) => f.startsWith('images/')), ['images/og/cafe-well-being-back-to-source.jpg']);
  // Delete the cover photo: its files go, the next photo becomes the cover with a new share image.
  const victim = project(r.json, p.slug).photos.find((x) => x.cover);
  const og2 = await upload(call, 'og', jpeg(1200, 630));
  const h2 = fake.head();
  r = await call('POST', '/api/photos/delete', { slug: p.slug, file: victim.file, og: og2 });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.notes.join(' '), /next photo is now the cover/);
  const diff = fake.diff(h2, fake.head());
  assert.deepEqual(diff.removed.filter((f) => f.startsWith('images/')), victim.sizes.map((w) => `${victim.file}-${w}.webp`).sort());
  assert.equal(fake.filesAt().get('images/og/cafe-well-being-back-to-source.jpg').sha, og2.sha);
  assert.equal(project(r.json, p.slug).photos[0].cover, true);
  assert.deepEqual(r.json.problems, []);
});

test('site settings: saved with the same rules, unknown keys and the file format kept', async () => {
  const { fake, call } = setup();
  const d = (await call('GET', '/api/data')).json;
  const s = d.site;
  const form = { ...s, hours: 'Mon–Sat, 9:30 am – 6:30 pm', gstin: '06abcde1234f1z5', address: { ...s.address, postalCode: '13410' } };
  let r = await call('POST', '/api/site/save', { site: form, base: d.versions.site });
  assert.equal(r.status, 400);
  assert.match(r.json.fields['address.postalCode'], /6 digits/);
  const head = fake.head();
  r = await call('POST', '/api/site/save', { site: { ...form, address: s.address }, base: d.versions.site });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.commit.message, `Admin: update site settings (by ${NAME})`);
  const site = json(fake, '_dev/data/site.json');
  assert.equal(site.hours, 'Mon–Sat, 9:30 am – 6:30 pm');
  assert.equal(site.gstin, '06ABCDE1234F1Z5');
  assert.deepEqual(Object.keys(site), Object.keys(s), 'same keys in the same order (hero, sectionPhotos, placeholders kept)');
  assert.deepEqual([site.hero, site.sectionPhotos, site.placeholders], [s.hero, s.sectionPhotos, s.placeholders]);
  assert.ok(fake.readText('contact/index.html').includes('Mon–Sat, 9:30 am – 6:30 pm'));
  assert.notEqual(fake.head(), head);
});

test('someone else saved at the same moment: the save starts again on their version and keeps both changes', async () => {
  const { fake, call } = setup();
  const d = (await call('GET', '/api/data')).json;
  let other = null;
  fake.beforeRefUpdate = (f) => {
    if (other) return;
    const site = JSON.parse(f.readText('_dev/data/site.json'));
    site.hours = 'Open on Sundays';
    other = f.commitFiles({ '_dev/data/site.json': `${JSON.stringify(site, null, 1)}\n` }, 'The brother saved site settings');
  };
  const r = await call('POST', '/api/projects/save', { originalSlug: 'sun-industries', project: { ...project(d, 'sun-industries'), architect: 'Concurrent Architect' } });
  assert.equal(r.status, 200, r.text);
  const head = fake.head();
  assert.deepEqual(fake.objects.get(head).parents, [other], 'our commit sits on top of theirs');
  assert.equal(json(fake, '_dev/data/site.json', head).hours, 'Open on Sundays');
  assert.equal(project({ projects: json(fake, '_dev/data/projects.json', head) }, 'sun-industries').architect, 'Concurrent Architect');
  assert.ok(fake.readText('contact/index.html', head).includes('Open on Sundays'), 'pages are rendered from the combined data');
  assert.equal(fake.log.filter((x) => x.method === 'PATCH' && x.status === 422).length, 1, 'one refused move, then success');
});

test('if the branch keeps moving, the save gives up after 3 retries with a plain message and commits nothing', async () => {
  const { fake, call } = setup();
  const d = (await call('GET', '/api/data')).json;
  let moves = 0;
  fake.beforeRefUpdate = (f) => { moves++; f.commitFiles({ [`images/clients/noise-${moves}.txt`]: 'x' }, `Someone else ${moves}`); };
  const r = await call('POST', '/api/projects/save', { originalSlug: 'sun-industries', project: { ...project(d, 'sun-industries'), architect: 'Never' } });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /Someone else saved a change at the same moment/);
  assert.match(r.json.fix, /press Save again/);
  assert.equal(moves, 4, 'first try + 3 retries');
  assert.equal(fake.objects.get(fake.head()).message, 'Someone else 4');
});

test('editing a project someone else changed meanwhile is refused instead of overwriting their change', async () => {
  const { call } = setup();
  const d = (await call('GET', '/api/data')).json;
  const p = project(d, 'sun-industries');
  assert.equal((await call('POST', '/api/projects/save', { originalSlug: p.slug, project: { ...p, scope: 'Changed by the brother' }, base: d.versions.projects[p.slug] })).status, 200);
  const r = await call('POST', '/api/projects/save', { originalSlug: p.slug, project: { ...p, architect: 'Stale edit' }, base: d.versions.projects[p.slug] });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /Someone else changed this project while you were editing it/);
});

test('invalid slugs and path tricks are refused, and nothing is committed', async () => {
  const { fake, call, env } = setup();
  const head = fake.head();
  const d = (await call('GET', '/api/data')).json;
  let r = await call('POST', '/api/projects/save', { originalSlug: null, project: { ...NEW, slug: 'Bad Slug!' } });
  assert.equal(r.status, 400);
  assert.match(r.json.fields.slug, /lowercase letters/);
  r = await call('POST', '/api/projects/save', { originalSlug: null, project: { ...NEW, slug: '../../.github/workflows' } });
  assert.equal(r.status, 400);
  assert.ok(r.json.fields.slug);
  r = await call('POST', '/api/projects/save', { originalSlug: '../sun-industries', project: project(d, 'sun-industries') });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/projects/delete', { slug: '../_dev' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /isn't valid/);
  r = await call('POST', '/api/photos/delete', { slug: 'sun-industries', file: 'images/projects/sun-industries/../../../.git/config' });
  assert.equal(r.status, 404);
  const logo = await upload(call, 'logo', webp(200, 100));
  r = await call('POST', '/api/logos/upload', { name: '../../index', blob: logo });
  assert.equal(r.status, 400);
  r = await call('POST', '/api/projects/save', { originalSlug: 'sun-industries', project: { ...project(d, 'sun-industries'), clientLogo: 'images/clients/../../_dev/data/site.json' } });
  assert.equal(r.status, 400);
  assert.ok(r.json.fields.clientLogo);
  for (const p of ['/images/..%2F_dev%2Fdata%2Fsite.json', '/images/projects/.hidden.webp', '/images/projects/a%5Cb.webp', '/images/og/x.jpg%00.png']) assert.equal((await call('GET', p)).status, 403, p);
  // The URL parser itself turns %2e%2e into "..", so this one never even reaches the photo route: refused all the same.
  for (const p of ['/images/%2e%2e/.git/config', '/images/../_dev/data/site.json']) assert.equal((await call('GET', p)).status, 404, p);
  assert.equal((await call('GET', '/_dev/data/site.json')).status, 404);
  // The commit builder itself only writes inside images/ (data files and generated pages are its own).
  const gh = new GitHub(env, fake.fetch);
  for (const bad of ['_dev/admin-cloud/wrangler.toml', 'images/../.github/workflows/x.yml', '.github/workflows/rebuild-pages.yml', '/etc/passwd']) {
    await assert.rejects(commitChange(gh, { email: USER }, async () => ({ add: new Map([[bad, 'a'.repeat(40)]]), message: 'x' })), (e) => e.status === 400, bad);
    await assert.rejects(commitChange(gh, { email: USER }, async () => ({ remove: new Set([bad]), message: 'x' })), (e) => e.status === 400, bad);
  }
  assert.equal(fake.head(), head, 'nothing was committed');
});

test('uploads: only WebP/JPEG/PNG, under 15 MB, and each kind checked (photo WebP, share image 1200×630 JPEG, logo WebP)', async () => {
  const { call } = setup();
  const up = (kind, data) => call('POST', '/api/blobs', { kind, data });
  let r = await up('photo', Buffer.from('GIF89a not allowed').toString('base64'));
  assert.equal(r.status, 415);
  assert.match(r.json.error, /not a WebP, JPEG or PNG/);
  r = await up('photo', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>').toString('base64'));
  assert.equal(r.status, 415);
  r = await up('photo', jpeg(800, 600).toString('base64'));
  assert.equal(r.status, 400);
  assert.match(r.json.error, /not a WebP/);
  r = await up('photo', webp(2400, 1600).toString('base64'));
  assert.equal(r.status, 400);
  r = await up('og', jpeg(1200, 600).toString('base64'));
  assert.equal(r.status, 400);
  assert.match(r.json.error, /must be 1200×630/);
  r = await up('logo', webp(1200, 300).toString('base64'));
  assert.equal(r.status, 400);
  r = await up('photo', 'not base64!');
  assert.equal(r.status, 400);
  r = await up('photo', Buffer.alloc(15 * 1024 * 1024 + 10).toString('base64'));
  assert.equal(r.status, 413);
  assert.match(r.json.error, /limit is 15 MB/);
  const png = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).copy(png);
  png.write('IHDR', 12); png.writeUInt32BE(300, 16); png.writeUInt32BE(200, 20);
  r = await up('logo', png.toString('base64'));
  assert.equal(r.status, 400, 'logos must be WebP, like the local admin');
  r = await up('mystery', webp(100, 100).toString('base64'));
  assert.equal(r.status, 400);
});

test('upload tickets: a forged, reused-for-another-kind or expired ticket is refused', async () => {
  let clock = Date.now();
  const { call } = setup({}, { now: () => clock });
  await call('POST', '/api/projects/save', { originalSlug: null, project: NEW });
  const ph = await photo(call, 960, 640);
  const og = await upload(call, 'og', jpeg(1200, 630));
  const refused = async (body) => { const r = await call('POST', '/api/photos/add', { slug: NEW.slug, ...body }); assert.equal(r.status, 400, r.text); assert.match(r.json.error, /could not be matched/); };
  await refused({ photos: [ph], og: { sha: og.sha, ticket: ph.files[960].ticket } }); // photo ticket used as share image
  const [body, sig] = og.ticket.split('.');
  const t = JSON.parse(Buffer.from(body, 'base64url').toString());
  await refused({ photos: [ph], og: { sha: og.sha, ticket: `${b64url(utf8(JSON.stringify({ ...t, w: 1200, h: 630, s: 'b'.repeat(40) })))}.${sig}` } });
  await refused({ photos: [{ ...ph, files: { ...ph.files, 960: { sha: 'c'.repeat(40), ticket: ph.files[960].ticket } } }], og });
  clock += 25 * 60 * 60 * 1000;
  await refused({ photos: [ph], og });
});

test('a photo whose sizes do not match the rules is refused', async () => {
  const { call } = setup();
  await call('POST', '/api/projects/save', { originalSlug: null, project: NEW });
  const og = await upload(call, 'og', jpeg(1200, 630));
  const ph = await photo(call, 1600, 1067);
  let r = await call('POST', '/api/photos/add', { slug: NEW.slug, photos: [{ ...ph, files: { 480: ph.files[480], 1600: ph.files[1600] } }], og });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /Expected versions 480, 960, 1600/);
  r = await call('POST', '/api/photos/add', { slug: NEW.slug, photos: [{ ...ph, h: 800 }], og });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /doesn't match the expected/);
});

test('request checks: Origin must be the admin itself, POSTs must be JSON, and bodies are capped', async () => {
  const { call } = setup();
  let r = await call('POST', '/api/site/save', { site: {} }, { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  r = await call('POST', '/api/site/save', { site: {} }, { Origin: '' });
  assert.equal(r.status, 403);
  r = await call('POST', '/api/site/save', { site: {} }, { 'Content-Type': 'text/plain' });
  assert.equal(r.status, 415);
  r = await call('POST', '/api/site/save', { site: 'x'.repeat(2 * 1024 * 1024 + 10) });
  assert.equal(r.status, 413);
  r = await call('GET', '/api/data', undefined, { 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(r.status, 403);
  r = await call('POST', '/api/publish', { message: 'x' });
  assert.equal(r.status, 404);
  assert.match(r.json.error, /only works in the admin on the laptop/);
});

test('GitHub key problems are explained in plain words', async () => {
  const { fake, call } = setup();
  fake.auth = 'expired';
  let r = await call('GET', '/api/data');
  assert.equal(r.status, 502);
  assert.match(r.json.error, /The GitHub key has expired/);
  assert.match(r.json.fix, /Ask Prakrisht to make a new one; the steps are in SETUP\.md/);
  fake.auth = 'forbidden';
  r = await call('GET', '/api/data');
  assert.match(r.json.error, /isn't allowed to read or change the website repository/);
  assert.match(r.json.fix, /Contents: Read and write/);
  const { call: call2 } = setup({ GITHUB_TOKEN: '' });
  r = await call2('GET', '/api/data');
  assert.match(r.json.error, /doesn't have its GitHub key yet/);
  assert.match(r.json.fix, /wrangler secret put GITHUB_TOKEN/);
});

test('if render.mjs on GitHub is newer than the deployed Worker, only data is committed and the pages are left to the GitHub Action', async () => {
  const { fake, call } = setup();
  fake.commitFiles({ '_dev/tools/render.mjs': `${fake.readText('_dev/tools/render.mjs')}\n// a newer design\n` }, 'New design');
  const before = fake.head();
  const d = (await call('GET', '/api/data')).json;
  assert.equal(d.rendererCurrent, false);
  const r = await call('POST', '/api/projects/save', { originalSlug: 'sun-industries', project: { ...project(d, 'sun-industries'), architect: 'Data Only' } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.pagesBy, 'github');
  assert.deepEqual(fake.diff(before, fake.head()), { added: [], changed: ['_dev/data/projects.json'], removed: [] });
});

test('saving without any change makes no commit', async () => {
  const { fake, call } = setup();
  const d = (await call('GET', '/api/data')).json;
  const head = fake.head();
  const r = await call('POST', '/api/projects/save', { originalSlug: 'sun-industries', project: project(d, 'sun-industries') });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.unchanged, true);
  assert.equal(r.json.commit, null);
  assert.equal(fake.head(), head);
});

test('history lists recent admin commits; photo previews come from the repo, including ones saved a moment ago', async () => {
  const { fake, call } = setup();
  await call('POST', '/api/projects/save', { originalSlug: null, project: NEW });
  const ph = await photo(call, 960, 640);
  const og = await upload(call, 'og', jpeg(1200, 630));
  const r = await call('POST', '/api/photos/add', { slug: NEW.slug, photos: [ph], og });
  const h = (await call('GET', '/api/history')).json;
  assert.deepEqual(h.items.slice(0, 2).map((x) => [x.title, x.by]), [[`add 1 photo to ${NEW.title}`, NAME], [`add project ${NEW.title}`, NAME]]);
  assert.match(h.items[0].url, /\/commit\/[0-9a-f]{40}$/);
  const file = `/${r.json.photos[0].file}-960.webp`;
  const img = await call('GET', file);
  assert.equal(img.status, 200);
  assert.equal(img.headers.get('content-type'), 'image/webp');
  assert.match(img.headers.get('cache-control'), /private, max-age=60/);
  const again = await call('GET', file, undefined, { 'If-None-Match': img.headers.get('etag') });
  assert.equal(again.status, 304);
  assert.equal((await call('GET', '/images/projects/nope/nope-01-480.webp')).status, 404);
  assert.equal((await call('GET', '/images/og/test-warehouse-pinjore.jpg')).headers.get('content-type'), 'image/jpeg');
  // A photo another isolate committed a second ago is found too (the cached head is refreshed on a miss).
  fake.commitFiles({ 'images/projects/sun-industries/fresh-480.webp': webp(480, 320) });
  assert.equal((await call('GET', '/images/projects/sun-industries/fresh-480.webp')).status, 200);
});

test('with real sign-in: the API and photo previews need a valid Cloudflare Access token', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'k1' };
  const TEAM = 'pipeline.cloudflareaccess.com';
  const { call, other } = setup({ DEV_BYPASS_AUTH: '', TEAM_DOMAIN: TEAM, ACCESS_AUD: 'aud-123', ALLOWED_EMAILS: `${USER}=${NAME},brother@example.com` });
  other.set(TEAM, async () => new Response(JSON.stringify({ keys: [jwk] })));
  const now = Math.floor(Date.now() / 1000);
  const sign = async (claims) => {
    const h = b64url(utf8(JSON.stringify({ alg: 'RS256', kid: 'k1' })));
    const b = b64url(utf8(JSON.stringify({ aud: ['aud-123'], iss: `https://${TEAM}`, exp: now + 600, nbf: now - 5, ...claims })));
    return `${h}.${b}.${b64url(new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, utf8(`${h}.${b}`))))}`;
  };
  let r = await call('GET', '/api/data');
  assert.equal(r.status, 401);
  assert.match(r.json.error, /not signed in/);
  r = await call('GET', '/api/data', undefined, { 'Cf-Access-Jwt-Assertion': await sign({ email: 'stranger@example.com' }) });
  assert.equal(r.status, 401);
  assert.match(r.json.error, /not on the list/);
  r = await call('GET', '/api/data', undefined, { 'Cf-Access-Jwt-Assertion': await sign({ email: 'brother@example.com' }) });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.user.email, 'brother@example.com');
  r = await call('GET', '/images/og/sun-industries.jpg');
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('content-type'), 'text/plain; charset=utf-8');
  r = await call('GET', '/images/og/sun-industries.jpg', undefined, { 'Cf-Access-Jwt-Assertion': await sign({ email: USER }) });
  assert.equal(r.status, 200);
});

/* ---------- home page photos, and photos from iPhones ---------- */
const photoRefs = (projects) => projects.flatMap((p) => p.photos.map((_, i) => [p.slug, i]));
const stockRefs = (site) => Object.keys(site.placeholders || {}).map((k) => `placeholder:${k}`);
const hasStock = (site) => JSON.stringify([site.hero?.window, site.hero?.pills, site.sectionPhotos]).includes('placeholder:');

test('home page photos: saved with the site settings in one commit, checked by the shared rules, everything else untouched', async () => {
  const { fake, call } = setup();
  const d = (await call('GET', '/api/data')).json;
  const s = d.site;
  const refs = photoRefs(d.projects);
  const stock = stockRefs(s);
  assert.ok(refs.length >= 9 && stock.length >= 1, 'enough photos in the repo for this test');
  const hero = { window: [refs[3], stock[0], refs[0]], pills: [[refs[1]], [], [stock[0], refs[2]]] };
  const sectionPhotos = { statement: refs[4], industrial: stock[0] };
  const head = fake.head();
  // Refused, with a message for the right part of the page, and nothing committed.
  const refused = async (site, field, re) => {
    const r = await call('POST', '/api/site/save', { site: { ...s, ...site }, base: d.versions.site });
    assert.equal(r.status, 400, r.text);
    assert.match(r.json.fields?.[field] || '', re, `${field}: ${r.text}`);
  };
  await refused({ hero: { ...hero, window: [[refs[0][0], 999]] } }, 'hero.window', /no longer exists/);
  await refused({ hero: { ...hero, window: ['placeholder:not-a-stock-photo'] } }, 'hero.window', /no longer exists/);
  await refused({ hero: { ...hero, window: refs.slice(0, 9) } }, 'hero.window', /at most 8/);
  await refused({ hero: { ...hero, pills: [[], []] } }, 'hero.pills', /exactly three/);
  await refused({ hero: { ...hero, pills: [refs.slice(0, 5), [], []] } }, 'hero.pills', /at most 4/);
  await refused({ sectionPhotos: { ...sectionPhotos, homepage: refs[0] } }, 'sectionPhotos', /no photo spot called/);
  await refused({ sectionPhotos: { statement: ['no-such-project', 0] } }, 'sectionPhotos.statement', /no longer exists/);
  assert.equal(fake.head(), head, 'nothing was committed');
  // Saved.
  const r = await call('POST', '/api/site/save', { site: { ...s, hero, sectionPhotos }, base: d.versions.site });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.commit.message, `Admin: update site settings (by ${NAME})`);
  const site = json(fake, '_dev/data/site.json');
  assert.deepEqual(site.hero, { ...s.hero, ...hero }, 'window and pills saved; _note and any other hero keys kept');
  assert.deepEqual(Object.keys(site.hero), Object.keys(s.hero));
  const keys = Object.keys(s.sectionPhotos).filter((k) => k in sectionPhotos).concat(Object.keys(sectionPhotos).filter((k) => !(k in s.sectionPhotos)));
  assert.deepEqual(site.sectionPhotos, Object.fromEntries(keys.map((k) => [k, sectionPhotos[k]])), 'spots left out fall back to project covers; key order kept');
  for (const k of Object.keys(s)) if (k !== 'hero' && k !== 'sectionPhotos') assert.deepEqual(site[k], s[k], `${k} untouched`);
  assert.deepEqual(Object.keys(site), Object.keys(s));
  const diff = fake.diff(head, fake.head());
  assert.ok(diff.changed.includes('_dev/data/site.json') && diff.changed.includes('index.html'), diff.changed.join(' '));
  assert.ok(diff.changed.every((f) => f === '_dev/data/site.json' || isGenerated(f)), 'only site.json and pages');
  // A request without the home page photos (an older admin page) leaves them alone.
  const v2 = (await call('GET', '/api/data')).json.versions.site;
  const { hero: _h, sectionPhotos: _s, ...plain } = site;
  const r2 = await call('POST', '/api/site/save', { site: { ...plain, hours: 'Mon–Sat' }, base: v2 });
  assert.equal(r2.status, 200, r2.text);
  const after = json(fake, '_dev/data/site.json');
  assert.deepEqual([after.hero, after.sectionPhotos, after.hours], [site.hero, site.sectionPhotos, 'Mon–Sat']);
});

test('remove all stock photos: every placeholder pointer goes, the stock photo details and files stay, pages use project covers', async () => {
  const { fake, call } = setup();
  const d = (await call('GET', '/api/data')).json;
  const s = d.site;
  // Make sure there is something to remove, whatever the repo holds right now.
  const stock = stockRefs(s);
  const withStock = { ...s, hero: { ...s.hero, window: [stock[0], ...(s.hero?.window || []).filter((r) => r !== stock[0])].slice(0, 8), pills: s.hero?.pills || [[], [], []] }, sectionPhotos: { ...s.sectionPhotos, 'interiors-tile': stock[0] } };
  let r = await call('POST', '/api/site/save', { site: withStock, base: d.versions.site });
  assert.equal(r.status, 200, r.text);
  assert.ok(fake.readText('index.html').includes('images/placeholder/'), 'the home page shows a stock photo');
  const cur = json(fake, '_dev/data/site.json');
  assert.ok(hasStock(cur));
  const noStock = (l) => l.filter((x) => !(typeof x === 'string' && x.startsWith('placeholder:')));
  const form = { ...cur, hero: { window: noStock(cur.hero.window), pills: cur.hero.pills.map(noStock) }, sectionPhotos: Object.fromEntries(Object.entries(cur.sectionPhotos).filter(([, x]) => !(typeof x === 'string' && x.startsWith('placeholder:')))) };
  const head = fake.head();
  r = await call('POST', '/api/site/save', { site: form, base: r.json.versions.site });
  assert.equal(r.status, 200, r.text);
  const site = json(fake, '_dev/data/site.json');
  assert.equal(hasStock(site), false);
  assert.deepEqual(site.placeholders, s.placeholders, 'stock photo details kept');
  const files = fake.filesAt();
  for (const p of Object.values(s.placeholders)) for (const w of p.sizes) assert.ok(files.has(`${p.file}-${w}.webp`), `${p.file}-${w}.webp kept`);
  assert.deepEqual(site.heroSlides, s.heroSlides, 'heroSlides kept');
  assert.equal(fake.readText('index.html').includes('images/placeholder/'), false, 'empty spots now use project cover photos');
  assert.ok(fake.diff(head, fake.head()).changed.includes('index.html'));
});

test('heroSlides is only a fallback now: deleting the photo of the last hero slide, or its project, is allowed', async () => {
  const { fake, call } = setup();
  const d0 = (await call('GET', '/api/data')).json;
  const p = d0.projects.find((x) => x.photos.length >= 2);
  const i = p.photos.findIndex((x) => !x.cover && x !== p.photos[0]);
  const site = { ...d0.site, heroSlides: [[p.slug, i]] };
  fake.commitFiles({ '_dev/data/site.json': `${JSON.stringify(site, null, 1)}\n` }, 'Only one hero slide');
  let r = await call('POST', '/api/photos/delete', { slug: p.slug, file: p.photos[i].file });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(json(fake, '_dev/data/site.json').heroSlides, [], 'the last hero slide went without a fuss');
  const q = (await call('GET', '/api/data')).json.projects.find((x) => x.photos.length && x.slug !== p.slug);
  fake.commitFiles({ '_dev/data/site.json': `${JSON.stringify({ ...json(fake, '_dev/data/site.json'), heroSlides: [[q.slug, 0]] }, null, 1)}\n` }, 'Another single slide');
  r = await call('POST', '/api/projects/delete', { slug: q.slug });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(json(fake, '_dev/data/site.json').heroSlides, []);
});

test('deleting a photo the home page uses: it is dropped from site.json and the note says so', async () => {
  const { fake, call } = setup();
  const d = (await call('GET', '/api/data')).json;
  const p = d.projects.find((x) => x.photos.length >= 2);
  const i = p.photos.findIndex((x) => !x.cover && x !== p.photos[0]);
  let r = await call('POST', '/api/site/save', { site: { ...d.site, sectionPhotos: { ...d.site.sectionPhotos, statement: [p.slug, i] } }, base: d.versions.site });
  assert.equal(r.status, 200, r.text);
  r = await call('POST', '/api/photos/delete', { slug: p.slug, file: p.photos[i].file });
  assert.equal(r.status, 200, r.text);
  assert.match(r.json.notes.join(' '), /one of the home page photos/);
  assert.equal(json(fake, '_dev/data/site.json').sectionPhotos.statement, undefined);
});

test('the WebP encoder for Safari is copied into the Worker assets, and both admins use the same CSP with wasm-unsafe-eval', () => {
  const PUBLIC = path.join(REPO, '_dev/admin-cloud/public');
  const VENDOR = path.join(REPO, '_dev/admin/vendor');
  const walk = (dir, pre = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), `${pre}${e.name}/`) : [`${pre}${e.name}`]));
  const files = walk(VENDOR);
  for (const f of ['jsquash-webp/LICENSE', 'jsquash-webp/codec/LICENSE.codec.md', 'jsquash-webp/meta.js', 'jsquash-webp/utils.js', 'jsquash-webp/codec/enc/webp_enc.js', 'jsquash-webp/codec/enc/webp_enc.wasm', 'jsquash-webp/codec/enc/webp_enc_simd.js', 'jsquash-webp/codec/enc/webp_enc_simd.wasm']) assert.ok(files.includes(f), `${f} is in _dev/admin/vendor`);
  for (const f of files) assert.ok(fs.readFileSync(path.join(PUBLIC, 'admin/vendor', f)).equals(fs.readFileSync(path.join(VENDOR, f))), `public/admin/vendor/${f} matches`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(VENDOR, 'jsquash-webp/package.json'), 'utf8')).version, '1.5.0');
  const cloudCsp = fs.readFileSync(path.join(PUBLIC, '_headers'), 'utf8').match(/Content-Security-Policy: (.*)/)[1];
  const localCsp = fs.readFileSync(path.join(REPO, '_dev/admin/server.mjs'), 'utf8').match(/const ADMIN_CSP = "([^"]+)"/)[1];
  assert.equal(cloudCsp, localCsp, 'the same policy in both admins');
  assert.match(cloudCsp, /script-src 'self' https:\/\/cdn\.jsdelivr\.net blob: 'unsafe-eval' 'wasm-unsafe-eval';/);
  assert.match(cloudCsp, /default-src 'self';.*connect-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'$/);
});
