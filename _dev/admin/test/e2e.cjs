// End-to-end test of the local admin (_dev/admin), in Chromium with Playwright. Run it with `npm run test:admin`,
// which makes a throwaway copy of the website, starts the admin there in practice mode and passes:
//   E2E_REPO      the copy (never the real website folder)
//   ADMIN_URL     where that admin answers, like http://127.0.0.1:4400
//   E2E_OUT       a folder for made-up test pictures and screenshots
//   HEIC2ANY_JS   a local copy of heic2any 0.0.4 (served in place of jsDelivr); empty to skip the HEIC upload checks
// Expectations are worked out from the copy's own data, so the test keeps working as projects and photos change.
const { chromium, devices } = require('playwright');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const REPO = process.env.E2E_REPO;
const B = process.env.ADMIN_URL;
if (!REPO || !B || path.resolve(REPO) === path.resolve(__dirname, '../../..')) {
  console.error('Run this through `npm run test:admin` (it needs E2E_REPO, a copy of the website, and ADMIN_URL).');
  process.exit(2);
}
const OUT = process.env.E2E_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'dh-admin-e2e-out-'));
const FX = path.join(__dirname, 'fixtures'); // pictures kept in the repo (the HEIC photo)
const GEN = path.join(OUT, 'pictures'); // pictures made by this test
const SHOTS = path.join(OUT, 'shots');
const HEIC = process.env.HEIC2ANY_JS || '';
const SAFARI = path.join(__dirname, 'safari-like.js');
const IOS_LIMIT = 16777216;
fs.mkdirSync(GEN, { recursive: true });
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const pass = (name, cond, info = '') => { results.push([name, !!cond]); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? `  [${info}]` : ''}`); };
const skip = (name, why) => console.log(`SKIP  ${name}  [${why}]`);
const readJSON = (f) => JSON.parse(fs.readFileSync(path.join(REPO, f), 'utf8'));
const readText = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const exists = (f) => fs.existsSync(path.join(REPO, f));
const hash = (f) => crypto.createHash('sha1').update(fs.readFileSync(path.join(REPO, f))).digest('hex');
const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isStock = (r) => typeof r === 'string' && r.startsWith('placeholder:');
const SECTION_KEYS = ['industrial', 'residential', 'interiors', 'infrastructure', 'renovation', 'design', 'statement', 'interiors-tile'];
function webpSize(b) {
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WEBP') return null;
  const k = b.toString('ascii', 12, 16);
  if (k === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  if (k === 'VP8L') { const v = b.readUInt32LE(21); return [(v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1]; }
  if (k === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  return null;
}
function jpegSize(b) {
  let i = 2;
  while (i < b.length) { if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1]; if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)]; i += 2 + b.readUInt16BE(i + 2); }
  return null;
}
const projects = () => readJSON('_dev/data/projects.json');
const project = (slug) => projects().find((p) => p.slug === slug);
const site = () => readJSON('_dev/data/site.json');
const place = (p) => (p.town === p.state || !p.state ? p.town : `${p.town}, ${p.state}`);
const homeRefs = (s) => [...(s.hero?.window || []), ...(s.hero?.pills || []).flat(), ...Object.values(s.sectionPhotos || {})];
const check = async () => (await (await fetch(`${B}/api/check`)).json()).problems;
// Every photo's files exist with the right pixel sizes, and nothing extra is in the folder.
function filesMatch(slug, legacy = false) {
  const p = project(slug);
  const want = new Set();
  for (const ph of p.photos) {
    for (const w of ph.sizes) {
      const f = `${ph.file}-${w}.webp`;
      want.add(path.basename(f));
      if (!exists(f)) return `missing ${f}`;
      const d = webpSize(fs.readFileSync(path.join(REPO, f)));
      if (!d) return `${f} is not a WebP picture`;
      const eh = w === ph.w ? ph.h : Math.round((ph.h * w) / ph.w);
      if (d[0] !== w || Math.abs(d[1] - eh) > 2) return `${f} is ${d}, expected ${w}x${eh}`;
    }
    const exp = [480, 960].filter((s) => s < ph.w).concat(ph.w);
    if (exp.join() !== ph.sizes.join()) return `sizes ${ph.sizes} for w=${ph.w}`;
  }
  const dir = path.join(REPO, 'images/projects', slug);
  const onDisk = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const extra = onDisk.filter((f) => !want.has(f));
  if (extra.length) return `extra files ${extra}`;
  if (p.photos.length) {
    if (!exists(`images/og/${slug}.jpg`)) return 'og missing';
    const og = jpegSize(fs.readFileSync(path.join(REPO, `images/og/${slug}.jpg`)));
    if (og.join() !== '1200,630') return `og is ${og}`;
    const covers = p.photos.filter((x) => x.cover).length;
    if (legacy ? covers > 1 : covers !== 1) return `covers=${covers}`; // older projects have no flag: the first photo is the cover
  }
  return 'ok';
}
// What makeRoomForFeatured does: taking position n moves the projects at n, n+1, … (with no gap) down one place.
function featuredAfter(before, slug, n) {
  const out = { ...before };
  let at = n;
  for (const [s, f] of Object.entries(before).filter(([, f]) => f >= n).sort((a, b) => a[1] - b[1])) { if (f > at) break; out[s] = at + 1; at++; }
  out[slug] = n;
  return out;
}

(async () => {
  const headBefore = git('rev-parse', 'HEAD').trim();
  const P0 = projects();
  const browser = await chromium.launch();
  const consoleErrors = [];
  const dialogs = [];
  const watch = (pg, allowed = null) => {
    pg.on('console', (m) => { if (m.type() === 'error' && !allowed?.test(m.text())) consoleErrors.push(m.text()); });
    pg.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
    pg.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  };
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  watch(page);
  // Serve the exact CDN URL from a local copy of heic2any 0.0.4 (the test browser has no internet).
  let heicRequests = 0;
  if (HEIC) await page.route('https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js', (r) => { heicRequests++; r.fulfill({ path: HEIC, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' } }); });
  const vendorRequests = [];
  page.on('request', (r) => { if (r.url().includes('/admin/vendor/')) vendorRequests.push(r.url()); });
  const toastIn = (pg) => async (re) => { await pg.waitForFunction((src) => { const t = document.querySelector('#toast'); return t && !t.hidden && new RegExp(src).test(t.textContent); }, re.source, { timeout: 30000 }); return pg.textContent('#toast'); };
  const waitToast = toastIn(page);
  const freshToast = (pg = page) => pg.evaluate(() => { document.querySelector('#toast').hidden = true; });
  const photosSaved = (pg = page) => pg.waitForFunction(() => /All photo changes saved/.test(document.querySelector('[data-pstate]')?.textContent || ''), null, { timeout: 30000 });
  const reloadAt = async (pg, hash) => { await pg.goto(`${B}/admin/${hash}`); await pg.reload(); };

  /* ---------- 0. test pictures, made in the browser ---------- */
  await page.goto(`${B}/admin/`);
  const fx = await page.evaluate(async () => {
    const toB64 = async (blob) => { const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
    const paint = (w, h, label, hue) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
      const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, `hsl(${hue},55%,60%)`); g.addColorStop(1, `hsl(${hue + 40},55%,35%)`);
      x.fillStyle = g; x.fillRect(0, 0, w, h); x.fillStyle = 'rgb(230,20,20)'; x.fillRect(0, 0, w, Math.round(h * 0.12));
      x.fillStyle = 'rgb(20,20,230)'; x.fillRect(0, Math.round(h * 0.88), w, h - Math.round(h * 0.88));
      x.fillStyle = '#fff'; x.font = `bold ${Math.round(h / 4)}px sans-serif`; x.fillText(label, w * 0.1, h * 0.65); return c;
    };
    const logo = () => { const c = document.createElement('canvas'); c.width = 600; c.height = 240; const x = c.getContext('2d'); x.fillStyle = '#c1a45b'; x.beginPath(); x.arc(120, 120, 100, 0, Math.PI * 2); x.fill(); x.fillStyle = '#161515'; x.font = 'bold 90px sans-serif'; x.fillText('DH', 260, 150); return c; };
    const blob = (c, t, q) => new Promise((r) => c.toBlob(r, t, q));
    return {
      'wide.jpg': await toB64(await blob(paint(2400, 1600, 'A wide', 30), 'image/jpeg', 0.9)),
      'medium.png': await toB64(await blob(paint(1200, 900, 'B medium', 200), 'image/png')),
      'portrait-exif6.jpg': await toB64(await blob(paint(1000, 600, 'C rotated', 120), 'image/jpeg', 0.9)),
      'small.webp': await toB64(await blob(paint(400, 300, 'D', 280), 'image/webp', 0.9)),
      // An iPhone 48 MP photo is 8064×6048: more than twice the 16.7 million pixels an iPhone canvas may have.
      'iphone-48mp.jpg': await toB64(await blob(paint(8064, 6048, 'E 48 MP', 60), 'image/jpeg', 0.8)),
      'big-exif6.jpg': await toB64(await blob(paint(3200, 2000, 'F turned', 160), 'image/jpeg', 0.85)),
      'logo.png': await toB64(await blob(logo(), 'image/png')),
    };
  });
  // An EXIF block saying "rotate 90° clockwise" (orientation 6), like a phone photo held upright.
  const EXIF6 = Buffer.from([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  for (const [n, b] of Object.entries(fx)) {
    let buf = Buffer.from(b, 'base64');
    if (/exif6/.test(n)) buf = Buffer.concat([buf.subarray(0, 2), EXIF6, buf.subarray(2)]);
    fs.writeFileSync(path.join(GEN, n), buf);
  }
  fs.writeFileSync(path.join(GEN, 'notes.txt'), 'not a photo');
  const pic = (n) => (n === 'iphone-test.heic' ? path.join(FX, n) : path.join(GEN, n));

  /* ---------- 1. projects list ---------- */
  await page.waitForSelector('.prow');
  pass(`Projects list shows all ${P0.length} projects`, (await page.$$('.prow')).length === P0.length);
  const thumbsOk = await page.evaluate(async () => { const imgs = [...document.querySelectorAll('.prow .thumb img')]; await Promise.all(imgs.map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })))); return imgs.length && imgs.every((i) => i.naturalWidth > 0); });
  pass('Cover thumbnails load for projects with photos', thumbsOk);
  const rowP = P0.find((p) => p.status === 'ongoing') || P0[0];
  const rowText = await page.textContent(`a.prow[data-slug="${rowP.slug}"]`);
  pass('Row shows title, town and status', rowText.includes(rowP.title) && rowText.includes(place(rowP)) && rowText.includes(rowP.status === 'ongoing' ? 'On site now' : 'Completed'), rowText.replace(/\s+/g, ' ').slice(0, 80));
  const fontOk = await page.evaluate(async () => { await document.fonts.ready; return document.fonts.check('600 16px "General Sans"'); });
  pass('General Sans brand font loads from /fonts', fontOk);
  pass('No browser warning on load (photos work in this browser)', !(await page.$('#main > .alert--warn')));
  await page.screenshot({ path: path.join(SHOTS, '01-projects.png'), fullPage: true });

  /* ---------- 2. edit a field ---------- */
  const EDIT = P0.find((p) => p.photos.length) || P0[0];
  await page.click(`a.prow[data-slug="${EDIT.slug}"]`);
  await page.waitForSelector('#pform');
  await page.fill('#f-architect', 'Test Architect Studio');
  pass('Save bar shows "Unsaved changes" after typing', (await page.textContent('[data-state]')).includes('Unsaved'));
  await page.click('a[data-nav="settings"]');
  await page.waitForSelector('.modal');
  pass('Leaving with unsaved changes shows an in-page "Leave without saving?" dialog', /Leave without saving/.test(await page.textContent('.modal')));
  await page.click('.modal [data-no]');
  pass('"Stay on this page" keeps the typed value', (await page.inputValue('#f-architect')) === 'Test Architect Studio' && (await page.evaluate(() => location.hash)) === `#/project/${EDIT.slug}`);
  await page.click('[data-save]');
  const t2 = await waitToast(/Changes saved/);
  pass('Edit saved, toast shows build output', /built live site/.test(t2), t2.trim().slice(0, 90));
  pass('projects.json has the new architect', project(EDIT.slug).architect === 'Test Architect Studio');
  pass('Generated page shows the new architect', readText(`projects/${EDIT.slug}/index.html`).includes('Test Architect Studio'));
  const diff = git('diff', '--numstat', '_dev/data/projects.json').trim();
  pass('JSON diff is exactly one line (format, ₹/é and key order preserved)', diff.startsWith('1\t1\t'), diff);
  await page.fill('#f-town', '');
  await page.click('[data-save]');
  await page.waitForSelector('[data-field="town"].invalid');
  pass('Empty town is flagged in red with a plain message', /Enter the town/.test(await page.textContent('[data-field="town"] .err')));
  const bad = await page.evaluate(async (slug) => (await fetch('/api/projects/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ originalSlug: slug, project: { title: '', slug: 'Bad Slug!', categories: [], town: '', state: '', status: 'x', summary: '' } }) })).json(), EDIT.slug);
  pass('Server rejects bad data with per-field messages', bad.ok === false && bad.fields && bad.fields.slug && bad.fields.categories && bad.fields.summary, Object.keys(bad.fields || {}).join(','));
  await page.fill('#f-town', EDIT.town);

  /* ---------- 3. add a test project ---------- */
  const TW = 'test-warehouse-pinjore';
  const featBefore = Object.fromEntries(projects().filter((p) => p.featured).map((p) => [p.slug, p.featured]));
  await page.goto(`${B}/admin/#/projects`);
  await page.click('[data-add-project]');
  await page.waitForSelector('#pform');
  await page.fill('#f-title', 'Test Warehouse, Pinjoré');
  pass('Web address is generated from the name', (await page.inputValue('#f-slug')) === TW, await page.inputValue('#f-slug'));
  await page.check('input[name="categories"][value="industrial"]');
  await page.fill('#f-town', 'Pinjore');
  await page.fill('#f-state', 'Haryana');
  await page.fill('#f-start', '2024-01');
  await page.fill('#f-end', '2024-09');
  await page.fill('#f-scope', 'Warehouse and loading bay');
  await page.fill('#f-size', '12,500');
  await page.fill('#f-value', '2.5 crore');
  pass('Contract value readout understands "2.5 crore"', /₹2\.5 crore/.test(await page.textContent('[data-valueread]')));
  await page.fill('#f-summary', 'A test warehouse made by the admin test.');
  await page.fill('#f-description', 'First paragraph about the warehouse.\n\nSecond paragraph, with ₹ and é.');
  await page.fill('#f-featured', '2');
  await page.check('[data-hasquote]');
  await page.fill('#f-testimonial-text', 'Finished on time and tidy.');
  await page.fill('#f-testimonial-name', 'A. Tester');
  await page.fill('#f-testimonial-role', 'Owner, Test Co.');
  await page.screenshot({ path: path.join(SHOTS, '02-new-project.png'), fullPage: true });
  await page.click('[data-save]');
  await page.waitForFunction((tw) => location.hash === `#/project/${tw}`, TW, { timeout: 15000 });
  const t3 = await waitToast(/Project created/);
  let tp = project(TW);
  pass('New project saved to projects.json', !!tp && tp.value === 25000000 && tp.size === 12500 && tp.description.length === 2 && tp.testimonial?.name === 'A. Tester' && tp.end === '2024-09');
  const feats = Object.fromEntries(projects().filter((p) => p.featured).map((p) => [p.slug, p.featured]));
  pass('Home-page position 2 inserted; the projects from there on moved down one place', same(Object.entries(feats).sort(), Object.entries(featuredAfter(featBefore, TW, 2)).sort()), JSON.stringify(feats));
  if (Object.values(featBefore).includes(2)) pass('Toast explains who moved', /moved to home-page position 3/.test(t3));
  const page3 = readText(`projects/${TW}/index.html`);
  pass('New project page generated (value, quote)', page3.includes('₹2.5 crore') && page3.includes('Finished on time and tidy.'));

  /* ---------- 4. upload photos in Chrome (JPEG, PNG, EXIF-rotated JPEG, WebP, HEIC, and a non-photo) ---------- */
  const uploads = ['wide.jpg', 'medium.png', 'portrait-exif6.jpg', 'small.webp', 'notes.txt'].concat(HEIC ? ['iphone-test.heic'] : []);
  if (!HEIC) skip('HEIC upload', 'heic2any not available (no internet for npm?)');
  await page.setInputFiles('[data-files]', uploads.map(pic));
  await page.waitForSelector('.queue li');
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(SHOTS, '03-uploading.png') });
  await page.waitForFunction(() => /added/.test(document.querySelector('[data-qsum]')?.textContent || ''), null, { timeout: 120000 });
  const qsum = await page.textContent('[data-qsum]');
  const nUp = HEIC ? 5 : 4;
  pass('Upload queue finishes with a summary', new RegExp(`${nUp} photos added, 1 could not be added`).test(qsum), qsum);
  pass('Non-photo file gets a plain error', /notes\.txt” is not a photo/.test(await page.textContent('.queue li.failed')));
  tp = project(TW);
  const dims = tp.photos.map((p) => `${p.w}x${p.h}:${p.sizes.join('/')}`);
  pass('Sizes follow the rules (480/960 only if smaller, top = min(w,1600))', same(dims, ['1600x1067:480/960/1600', '1200x900:480/960/1200', '600x1000:480/600', '400x300:400'].concat(HEIC ? ['1600x1200:480/960/1600'] : [])), dims.join(' '));
  pass('All photo files on disk match the JSON (pixel sizes, no extras, one cover, 1200x630 share image)', filesMatch(TW) === 'ok', filesMatch(TW));
  pass('First photo became the cover', tp.photos[0].cover === true && tp.photos.filter((x) => x.cover).length === 1);
  pass('New photos got the chosen stage', tp.photos.every((x) => x.stage === 'finished'));
  if (HEIC) pass('HEIC converter was lazy-loaded from the jsDelivr URL', heicRequests === 1, `requests=${heicRequests}`);
  pass('Chrome makes WebP itself: the WebAssembly encoder was not downloaded', vendorRequests.length === 0, vendorRequests.join(' '));
  const px = await page.evaluate(async ({ files, heic }) => {
    const sample = async (url, pts) => { const b = await (await fetch(url)).blob(); const bm = await createImageBitmap(b); const c = new OffscreenCanvas(bm.width, bm.height); const x = c.getContext('2d'); x.drawImage(bm, 0, 0); return pts.map(([a, z]) => Array.from(x.getImageData(a, z, 1, 1).data.slice(0, 3))); };
    return { portrait: await sample(`/${files[2]}-480.webp`, [[470, 400], [10, 400]]), heic: heic ? await sample(`/${files[4]}-480.webp`, [[240, 15], [240, 345]]) : null };
  }, { files: tp.photos.map((p) => p.file), heic: !!HEIC });
  const red = ([r, g, b]) => r > 180 && g < 80 && b < 80;
  const blue = ([r, g, b]) => b > 150 && r < 80;
  pass('EXIF orientation applied (red top band now on the right after 90° turn)', red(px.portrait[0]) && !red(px.portrait[1]), JSON.stringify(px.portrait));
  if (HEIC) pass('HEIC photo decoded the right way up (red at top, blue at bottom)', red(px.heic[0]) && px.heic[1][2] > 150 && px.heic[1][0] < 80, JSON.stringify(px.heic));
  await page.screenshot({ path: path.join(SHOTS, '04-photos.png'), fullPage: true });

  /* ---------- 5. reorder by dragging and with the arrow buttons ---------- */
  const order0 = project(TW).photos.map((p) => p.file.slice(-2));
  let resp = page.waitForResponse((r) => r.url().endsWith('/api/photos/arrange'));
  await page.dragAndDrop('.photo-grid li[data-i="2"] .pimg', '.photo-grid li[data-i="0"] .pimg', { targetPosition: { x: 10, y: 60 } });
  await resp;
  await photosSaved();
  const order1 = project(TW).photos.map((p) => p.file.slice(-2));
  pass('Drag and drop moved photo 3 to the front', same(order1, [order0[2], order0[0], order0[1], ...order0.slice(3)]), `${order0} -> ${order1}`);
  resp = page.waitForResponse((r) => r.url().endsWith('/api/photos/arrange'));
  await page.click('.photo-grid li[data-i="0"] [data-act="right"]');
  await resp;
  await photosSaved();
  const order2 = project(TW).photos.map((p) => p.file.slice(-2));
  pass('Arrow button swaps photos 1 and 2', same(order2, [order1[1], order1[0], ...order1.slice(2)]), `${order2}`);
  pass('Files untouched by reordering (stable names), JSON still matches disk', filesMatch(TW) === 'ok');

  /* ---------- 6. set the cover ---------- */
  const ogBefore = hash(`images/og/${TW}.jpg`);
  resp = page.waitForResponse((r) => r.url().endsWith('/api/photos/arrange'));
  await page.click('.photo-grid li[data-i="3"] [data-act="cover"]');
  await resp;
  await waitToast(/Cover photo changed/);
  tp = project(TW);
  pass('Exactly one cover, on the chosen photo', tp.photos.filter((x) => x.cover).length === 1 && tp.photos[3].cover === true);
  pass('Share image regenerated at 1200x630', hash(`images/og/${TW}.jpg`) !== ogBefore && jpegSize(fs.readFileSync(path.join(REPO, `images/og/${TW}.jpg`))).join() === '1200,630');
  pass('Cover tile is highlighted', (await page.getAttribute('.photo-grid li[data-i="3"]', 'class')).includes('is-cover'));

  /* ---------- 7. caption and stage ---------- */
  resp = page.waitForResponse((r) => r.url().endsWith('/api/photos/arrange'));
  await page.fill('.photo-grid li[data-i="0"] [data-cap]', 'Loading bay, west side');
  await page.selectOption('.photo-grid li[data-i="1"] [data-stage]', 'construction');
  await resp;
  await photosSaved();
  tp = project(TW);
  pass('Caption and stage saved', tp.photos[0].caption === 'Loading bay, west side' && tp.photos[1].stage === 'construction');

  /* ---------- 8. Home page photos (Site settings) ---------- */
  await page.click('a[data-nav="settings"]');
  await page.waitForSelector('#sform [data-home] .slot-list');
  const s0 = site();
  const s0Text = readText('_dev/data/site.json');
  const W = (s0.hero?.window || []).map((r) => r);
  const PL = [0, 1, 2].map((i) => [...(s0.hero?.pills?.[i] || [])]);
  const SP = { ...(s0.sectionPhotos || {}) };
  const placeholders = Object.keys(s0.placeholders || {});
  pass('The old hero slides picker is gone; "Home page photos" is there', !(await page.$('[data-addslide]')) && (await page.textContent('#home-photos h2')) === 'Home page photos');
  pass('Big house window lists its photos in order', (await page.$$('[data-list="window"] .slot-row')).length === W.length && (await page.textContent('[data-count]')) === `${W.length} of 8`);
  const badges = await page.evaluate(() => ['.slot-row', '.pill-slot', '.section-card'].map((s) => document.querySelectorAll(`#home-photos ${s} .badge--stock`).length));
  pass('Every stock photo in the slots carries a Stock badge', same(badges, [W.filter(isStock).length, PL.flat().filter(isStock).length, Object.values(SP).filter(isStock).length]), JSON.stringify(badges));
  pass('Three headline rows: Homes, Factories, Interiors', same(await page.$$eval('.pill-name', (l) => l.map((x) => x.firstChild.textContent)), ['Homes', 'Factories', 'Interiors']));
  const labels = await page.textContent('[data-sections]');
  pass('Eight section photos with plain labels', (await page.$$('.section-card')).length === 8 && /Industrial buildings\s*\(services page and home tile\)/.test(labels) && labels.includes('Roof-shaped photo on the home page') && labels.includes('Interiors tile on the home page'));
  // Room for two more photos in the window, whatever the data holds.
  while (W.length > 6) { await page.click(`[data-list="window"] li[data-i="${W.length - 1}"] [data-remove]`); W.pop(); }
  // The chooser.
  const refSel = (r) => `.choose[data-ref='${JSON.stringify(r)}']`;
  await page.click('[data-add="window"]');
  await page.waitForSelector('.sheet');
  const withPhotos = projects().filter((p) => p.photos.length);
  const ch = await page.evaluate(() => ({ groups: [...document.querySelectorAll('.choose-group h3')].map((h) => h.firstChild.textContent.trim()), photos: document.querySelectorAll('.choose-group:not(.choose-group--stock) .choose').length, stock: document.querySelectorAll('.choose-group--stock .choose').length, stockBadges: document.querySelectorAll('.choose-group--stock .choose .badge--stock').length, otherBadges: document.querySelectorAll('.choose-group:not(.choose-group--stock) .badge--stock').length, modal: document.querySelector('.sheet-wrap').getAttribute('aria-modal') }));
  pass('Chooser groups every project photo by project, then "Stock placeholders"', same(ch.groups, withPhotos.map((p) => p.title).concat(placeholders.length ? ['Stock placeholders'] : [])) && ch.photos === withPhotos.reduce((n, p) => n + p.photos.length, 0) && ch.modal === 'true', ch.groups.join(' | '));
  pass('Every stock photo in the chooser has a Stock badge (and no project photo has one)', ch.stock === placeholders.length && ch.stockBadges === ch.stock && ch.otherBadges === 0, `${ch.stockBadges}/${ch.stock}`);
  for (const r of [[TW, 1], [TW, 2]]) { await page.click(refSel(r)); W.push(r); }
  pass('Photos picked in the chooser are numbered in order', (await page.textContent(`${refSel([TW, 2])} .on`)) === String(W.length));
  const extras = [];
  while (W.length + extras.length < 8) {
    const r = JSON.parse(await page.getAttribute('.choose[aria-pressed="false"]', 'data-ref'));
    await page.click(refSel(r));
    extras.push(r);
  }
  await page.click('.choose[aria-pressed="false"]');
  pass('A ninth photo is refused with a plain message', /at most 8 photos/.test(await page.textContent('[data-msg]')), await page.textContent('[data-msg]'));
  for (const r of extras) await page.click(refSel(r)); // tapping again takes them out
  pass('Tapping a chosen photo again takes it out', (await page.$$('.choose[aria-pressed="true"]')).length === W.length);
  await page.screenshot({ path: path.join(SHOTS, '05-chooser.png') });
  await page.click('.sheet-foot [data-close]');
  await page.waitForSelector('.sheet', { state: 'detached' });
  pass('Done closes the chooser; the window list shows the new photos', (await page.$$('[data-list="window"] .slot-row')).length === W.length && (await page.textContent(`[data-list="window"] li[data-i="${W.length - 1}"] .slot-text`)).includes('Test Warehouse'));
  // Reorder: up button, drag (vertical), remove.
  const last = W.length - 1;
  await page.click(`[data-list="window"] li[data-i="${last}"] [data-move="up"]`);
  W.splice(last - 1, 0, W.splice(last, 1)[0]);
  pass('Up button moves a photo one place earlier (and keeps focus on the moved photo)', (await page.evaluate(() => document.activeElement?.closest('li')?.dataset.i)) === String(last - 1));
  const row1 = await page.locator('[data-list="window"] li[data-i="1"]').boundingBox();
  await page.dragAndDrop('[data-list="window"] li[data-i="0"] .slot-thumb', '[data-list="window"] li[data-i="1"]', { targetPosition: { x: 40, y: row1.height - 6 } });
  W.splice(1, 0, W.splice(0, 1)[0]);
  const uiWindow = await page.$$eval('[data-list="window"] .slot-text b', (l) => l.map((x) => x.textContent));
  const nameOf = (r) => (isStock(r) ? s0.placeholders[r.slice(12)].caption : projects().find((p) => p.slug === r[0]).title);
  pass('Dragging a photo down the list moves it', same(uiWindow, W.map(nameOf)), uiWindow.join(' | '));
  await page.click('[data-list="window"] li[data-i="0"] [data-remove]');
  W.splice(0, 1);
  pass('Remove takes a photo out of the window', (await page.$$('[data-list="window"] .slot-row')).length === W.length);
  // Headline photos: take one out of Homes, add a project photo; fill Factories to the limit.
  if (PL[0].length) { await page.click('[data-list="pill-0"] li[data-i="0"] .pill-x'); PL[0].splice(0, 1); }
  await page.click('[data-add="pill-0"]');
  await page.click(refSel([TW, 0]));
  PL[0].push([TW, 0]);
  await page.click('.sheet-foot [data-close]');
  await page.click('[data-add="pill-1"]');
  while (PL[1].length < 4) {
    const r = JSON.parse(await page.getAttribute(`.choose-group:not(.choose-group--stock) .choose[aria-pressed="false"]`, 'data-ref'));
    await page.click(refSel(r));
    PL[1].push(r);
  }
  await page.click('.choose[aria-pressed="false"]');
  pass('Each headline word holds at most 4 photos', /at most 4 photos/.test(await page.textContent('[data-msg]')));
  await page.click('.sheet-foot [data-close]');
  pass('Headline rows show what was picked', (await page.$$('[data-list="pill-0"] .pill-slot')).length === PL[0].length && (await page.$$('[data-list="pill-1"] .pill-slot')).length === 4);
  // Section photos: pick one (the chooser closes by itself), use a stock photo for another, clear a third.
  await page.click('[data-pick="statement"]');
  await page.click(refSel([TW, 3]));
  await page.waitForSelector('.sheet', { state: 'detached' });
  SP.statement = [TW, 3];
  const stockRef = placeholders.length ? `placeholder:${placeholders[0]}` : null;
  if (stockRef) { await page.click('[data-pick="interiors-tile"]'); await page.click(refSel(stockRef)); SP['interiors-tile'] = stockRef; }
  const clearKey = SECTION_KEYS.find((k) => SP[k] && k !== 'statement' && k !== 'interiors-tile');
  if (clearKey) { await page.click(`[data-clear="${clearKey}"]`); delete SP[clearKey]; }
  pass('Section cards show the picks (stock one badged, cleared one "Automatic")', (await page.textContent('[data-key="statement"]')).includes('Test Warehouse') && (!stockRef || !!(await page.$('[data-key="interiors-tile"] .badge--stock'))) && (!clearKey || (await page.textContent(`[data-key="${clearKey}"] .section-thumb`)).includes('Automatic')));
  pass('Save bar shows "Unsaved changes"', (await page.textContent('#sform [data-state]')).includes('Unsaved'));
  pass('Nothing is written before Save settings', readText('_dev/data/site.json') === s0Text);
  await page.screenshot({ path: path.join(SHOTS, '06-home-photos.png'), fullPage: true });
  await freshToast();
  await page.click('#sform [data-save]');
  await waitToast(/Settings saved/);
  let s1 = site();
  const spKeys = Object.keys(s0.sectionPhotos || {}).filter((k) => k in SP).concat(SECTION_KEYS.filter((k) => !(k in (s0.sectionPhotos || {})) && k in SP));
  pass('Saved: big house window in the chosen order', same(s1.hero.window, W), JSON.stringify(s1.hero.window));
  pass('Saved: headline photos', same(s1.hero.pills, PL), JSON.stringify(s1.hero.pills));
  pass('Saved: section photos (key order kept, cleared spot removed)', same(s1.sectionPhotos, Object.fromEntries(spKeys.map((k) => [k, SP[k]]))), JSON.stringify(s1.sectionPhotos));
  pass('Every other site.json key is untouched (heroSlides, placeholders, hero._note, contact details)', Object.keys(s0).every((k) => k === 'hero' || k === 'sectionPhotos' || same(s0[k], s1[k])) && same(Object.keys(s0), Object.keys(s1)) && s1.hero._note === s0.hero?._note);
  pass('Home page rebuilt with the picked project photos', readText('index.html').includes(`images/projects/${TW}/${TW}-`));
  // The server checks what arrives, whatever the page sends.
  const v = await page.evaluate(async ({ tw }) => {
    const d = await (await fetch('/api/data')).json();
    const all = d.projects.flatMap((p) => p.photos.map((_, i) => [p.slug, i])).concat(Object.keys(d.site.placeholders || {}).map((k) => `placeholder:${k}`));
    const save = async (extra) => { const r = await fetch('/api/site/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ site: { ...d.site, ...extra } }) }); return { status: r.status, ...(await r.json()) }; };
    const pills = d.site.hero.pills;
    return {
      badRef: await save({ hero: { window: [[tw, 99]], pills } }),
      unknownStock: await save({ hero: { window: ['placeholder:not-a-stock-photo'], pills } }),
      nine: await save({ hero: { window: all.slice(0, 9), pills } }),
      twoPills: await save({ hero: { window: [], pills: pills.slice(0, 2) } }),
      fivePill: await save({ hero: { window: [], pills: [all.slice(0, 5), [], []] } }),
      unknownKey: await save({ sectionPhotos: { ...d.site.sectionPhotos, homepage: all[0] } }),
      badSection: await save({ sectionPhotos: { statement: ['no-such-project', 0] } }),
    };
  }, { tw: TW });
  pass('Server refuses a photo that does not exist', v.badRef.status === 400 && /no longer exists/.test(v.badRef.fields?.['hero.window'] || ''), JSON.stringify(v.badRef.fields));
  pass('Server refuses an unknown stock photo', v.unknownStock.status === 400 && !!v.unknownStock.fields?.['hero.window']);
  pass('Server refuses more than 8 window photos', v.nine.status === 400 && /at most 8/.test(v.nine.fields?.['hero.window'] || ''));
  pass('Server refuses anything but 3 headline lists, and more than 4 photos in one', v.twoPills.status === 400 && !!v.twoPills.fields?.['hero.pills'] && v.fivePill.status === 400 && /at most 4/.test(v.fivePill.fields?.['hero.pills'] || ''));
  pass('Server refuses section photo spots it does not know, and missing photos there', v.unknownKey.status === 400 && !!v.unknownKey.fields?.sectionPhotos && v.badSection.status === 400 && !!v.badSection.fields?.['sectionPhotos.statement']);
  pass('Refused saves change nothing', same(site(), s1));
  // The project's photos show which are on the home page, and pointers follow their photos when photos move.
  await page.goto(`${B}/admin/#/project/${TW}`);
  await page.waitForSelector('.photo-grid li');
  const usedIdx = [...new Set(homeRefs(s1).filter((r) => Array.isArray(r) && r[0] === TW).map((r) => r[1]))].sort();
  const badged = (await page.$$eval('.photo-grid li', (l) => l.map((li, i) => (li.querySelector('.badge--hero') ? i : -1)).filter((i) => i >= 0)));
  pass('Photos used on the home page carry a "Home page" badge', same(badged, usedIdx), `${badged} vs ${usedIdx}`);
  tp = project(TW);
  const mover = usedIdx.find((i) => i < tp.photos.length - 1);
  const moverFile = tp.photos[mover].file;
  resp = page.waitForResponse((r) => r.url().endsWith('/api/photos/arrange'));
  await page.click(`.photo-grid li[data-i="${mover}"] [data-act="right"]`);
  await resp;
  await photosSaved();
  const s2 = site();
  tp = project(TW);
  const expectMoved = (r) => (Array.isArray(r) && r[0] === TW && r[1] === mover ? [TW, mover + 1] : Array.isArray(r) && r[0] === TW && r[1] === mover + 1 ? [TW, mover] : r);
  pass('Home page photos follow their photo when photos are reordered', same(homeRefs(s2), homeRefs(s1).map(expectMoved)) && tp.photos[mover + 1].file === moverFile, `photo ${mover + 1} -> ${mover + 2}`);

  /* ---------- 9. delete photos ---------- */
  tp = project(TW);
  const victimIdx = s2.sectionPhotos.statement[1];
  const victim = tp.photos[victimIdx];
  await freshToast();
  await page.click(`.photo-grid li[data-i="${victimIdx}"] [data-act="delete"]`);
  await page.waitForSelector('.modal');
  pass('Delete asks in an in-page dialog', new RegExp(`Delete photo ${victimIdx + 1}\\?`).test(await page.textContent('.modal')));
  await page.click('.modal [data-yes]');
  const t9a = await waitToast(/Photo deleted/);
  pass('Deleted photo removed from JSON and its files removed from disk', !project(TW).photos.some((p) => p.file === victim.file) && victim.sizes.every((w) => !exists(`${victim.file}-${w}.webp`)) && filesMatch(TW) === 'ok');
  pass('A deleted home page photo is dropped from site.json, with a note', !('statement' in site().sectionPhotos) && /one of the home page photos/.test(t9a), t9a.replace(/\s+/g, ' ').slice(0, 140));
  tp = project(TW);
  const coverIdx = tp.photos.findIndex((p) => p.cover);
  const ogB = hash(`images/og/${TW}.jpg`);
  await freshToast();
  await page.click(`.photo-grid li[data-i="${coverIdx}"] [data-act="delete"]`);
  resp = page.waitForResponse((r) => r.url().endsWith('/api/photos/delete'));
  await page.click('.modal [data-yes]');
  await resp;
  const t9 = await waitToast(/Photo deleted/);
  tp = project(TW);
  pass('Deleting the cover makes the first photo the cover and remakes the share image', tp.photos[0].cover === true && tp.photos.filter((x) => x.cover).length === 1 && hash(`images/og/${TW}.jpg`) !== ogB && /next photo is now the cover/.test(t9));
  pass('JSON matches disk after deletions', filesMatch(TW) === 'ok', filesMatch(TW));

  /* ---------- 10. rename the web address ---------- */
  const before10 = homeRefs(site());
  await page.fill('#f-slug', 'test-warehouse');
  pass('Rename warning appears', await page.isVisible('[data-slugwarn]'));
  await page.click('[data-save]');
  await page.waitForFunction(() => location.hash === '#/project/test-warehouse', null, { timeout: 15000 });
  const rp = project('test-warehouse');
  pass('Rename: JSON paths point to the new folder, numbered 01.. in order', !!rp && rp.photos.every((p, i) => p.file === `images/projects/test-warehouse/test-warehouse-${String(i + 1).padStart(2, '0')}`));
  pass('Rename: old folder and share image gone, new ones match JSON', !exists(`images/projects/${TW}`) && !exists(`images/og/${TW}.jpg`) && filesMatch('test-warehouse') === 'ok', filesMatch('test-warehouse'));
  pass('Rename: home page photos follow the new address', same(homeRefs(site()), before10.map((r) => (Array.isArray(r) && r[0] === TW ? ['test-warehouse', r[1]] : r))));
  pass('Rename: new page generated, old page removed', exists('projects/test-warehouse/index.html') && !exists(`projects/${TW}/index.html`));

  /* ---------- 11. a change that would break the build is rolled back; photo pointers follow a rename ---------- */
  // The page generator has no hard-coded projects, so the build is made to fail on purpose (site.js hidden).
  const s11 = site();
  const X = [...Object.values(s11.sectionPhotos || {}), ...homeRefs(s11), ...(s11.heroSlides || [])].find((r) => Array.isArray(r) && !r[0].startsWith('test-warehouse'))?.[0] || P0.find((p) => p.photos.length).slug;
  const pBefore = readText('_dev/data/projects.json');
  const sBefore = readText('_dev/data/site.json');
  const xDir = path.join(REPO, 'images/projects', X);
  const xFiles = fs.readdirSync(xDir).join();
  await page.goto(`${B}/admin/#/project/${X}`);
  await page.waitForSelector('#pform');
  pass('No fixed-spot warning (the page generator no longer hard-codes projects)', !/Used in a fixed spot/.test(await page.textContent('#view')));
  const siteJs = path.join(REPO, '_dev/src/js/site.js');
  fs.renameSync(siteJs, `${siteJs}.hidden`);
  await page.fill('#f-slug', `${X}-x`);
  await page.click('[data-save]');
  await page.waitForSelector('.alert[role="alert"]');
  const alertText = await page.textContent('.alert[role="alert"]');
  fs.renameSync(`${siteJs}.hidden`, siteJs);
  await page.screenshot({ path: path.join(SHOTS, '07-rollback-error.png') });
  pass('Build failure shows a plain message with how to fix', /couldn't be rebuilt/.test(alertText) && /How to fix it/.test(alertText), alertText.replace(/\s+/g, ' ').slice(0, 160));
  pass('Rollback: JSON files unchanged', readText('_dev/data/projects.json') === pBefore && readText('_dev/data/site.json') === sBefore);
  pass('Rollback: photo files moved back, pages intact', fs.readdirSync(xDir).join() === xFiles && !exists(`images/projects/${X}-x`) && exists(`projects/${X}/index.html`) && exists('index.html'));
  await page.click('[data-save]');
  await page.waitForFunction((x) => location.hash === `#/project/${x}-x`, X, { timeout: 15000 });
  const st = site();
  const follow = (r) => (Array.isArray(r) && r[0] === X ? [`${X}-x`, r[1]] : r);
  pass('Rename: every photo pointer in site.json follows the project (heroSlides too)', same(homeRefs(st), homeRefs(s11).map(follow)) && same(st.heroSlides || [], (s11.heroSlides || []).map(follow)), X);
  await page.fill('#f-slug', X);
  await page.click('[data-save]');
  await page.waitForFunction((x) => location.hash === `#/project/${x}`, X, { timeout: 15000 });
  pass('Renamed back: data and files exactly as before', readText('_dev/data/site.json') === sBefore && readText('_dev/data/projects.json') === pBefore && fs.readdirSync(xDir).join() === xFiles && !exists(`images/projects/${X}-x`));
  await page.fill('#f-slug', `${X}-unsaved`); // leave an unsaved edit

  /* ---------- 12. site settings ---------- */
  await page.click('a[data-nav="settings"]');
  await page.waitForSelector('.modal');
  await page.click('.modal [data-yes]'); // leave the unsaved slug edit
  await page.waitForSelector('#sform');
  await page.fill('#f-hours', 'Mon–Sat, 9:30 am – 6:30 pm');
  await page.fill('#f-address-postalCode', '13410');
  const s12 = readText('_dev/data/site.json');
  await page.click('#sform [data-save]');
  await page.waitForSelector('[data-field="address.postalCode"].invalid');
  pass('Bad PIN code flagged in red; nothing saved', /6 digits/.test(await page.textContent('[data-field="address.postalCode"] .err')) && readText('_dev/data/site.json') === s12);
  await page.fill('#f-address-postalCode', '134102');
  await page.fill('#f-gstin', '06abcde1234f1z5');
  await freshToast();
  await page.click('#sform [data-save]');
  await waitToast(/Settings saved/);
  const sx = site();
  pass('Settings saved (hours, GSTIN uppercased); other keys kept', sx.hours === 'Mon–Sat, 9:30 am – 6:30 pm' && sx.gstin === '06ABCDE1234F1Z5' && 'geo' in sx && sx.address.country === 'IN' && same(sx.hero, JSON.parse(s12).hero) && same(sx.placeholders, s0.placeholders));
  pass('Contact page shows the new hours', readText('contact/index.html').includes('Mon–Sat, 9:30 am – 6:30 pm'));

  /* ---------- 12b. remove all stock photos ---------- */
  await page.waitForSelector('#home-photos .slot-list');
  if (!(await page.$('[data-stockall]'))) { // make sure there is one, whatever the data says
    await page.click('[data-add="window"]');
    await page.click(`.choose-group--stock .choose`);
    await page.click('.sheet-foot [data-close]');
  }
  const stockBefore = await page.$$eval('#home-photos .slot-row .badge--stock, #home-photos .pill-slot .badge--stock, #home-photos .section-card .badge--stock', (l) => l.length);
  await page.click('[data-stockall]');
  await page.waitForSelector('[data-stockconfirm]:not([hidden])');
  pass('"Remove all stock photos" asks first, in the page', (await page.getAttribute('[data-stockconfirm]', 'role')) === 'alertdialog' && /Remove all \d+ stock photos?\?/.test(await page.textContent('[data-stockconfirm]')) && dialogs.length === 0);
  await page.click('[data-stockno]');
  pass('"Keep them" changes nothing', (await page.$$eval('#home-photos .badge--stock', (l) => l.length)) >= stockBefore && (await page.isVisible('[data-stockall]')));
  await page.click('[data-stockall]');
  await page.click('[data-stockyes]');
  await page.waitForSelector('[data-stockdone]');
  pass('After removing: a plain message that empty spots use project cover photos', /Empty spots will use project cover photos automatically/.test(await page.textContent('[data-stockdone]')));
  pass('No stock photos left in the slots', (await page.$$eval('#home-photos .slot-row .badge--stock, #home-photos .pill-slot .badge--stock, #home-photos .section-card .badge--stock', (l) => l.length)) === 0 && stockBefore > 0, `${stockBefore} before`);
  await page.click('[data-add="pill-2"]');
  pass('Stock photos can still be chosen afterwards', (await page.$$('.choose-group--stock .choose')).length === placeholders.length);
  await page.click('.sheet-foot [data-close]');
  await page.screenshot({ path: path.join(SHOTS, '08-stock-removed.png'), fullPage: true });
  const sBeforeStock = site();
  await freshToast();
  await page.click('#sform [data-save]');
  await waitToast(/Settings saved/);
  const sNoStock = site();
  pass('Saved without any stock photo in hero.window, hero.pills or sectionPhotos', !JSON.stringify([sNoStock.hero.window, sNoStock.hero.pills, sNoStock.sectionPhotos]).includes('placeholder:') && same(sNoStock.hero.window, sBeforeStock.hero.window.filter((r) => !isStock(r))) && same(sNoStock.hero.pills, sBeforeStock.hero.pills.map((l) => l.filter((r) => !isStock(r)))));
  pass('Stock photo details and files are kept', same(sNoStock.placeholders, s0.placeholders) && placeholders.every((k) => s0.placeholders[k].sizes.every((w) => exists(`${s0.placeholders[k].file}-${w}.webp`))));
  pass('heroSlides kept as it was', same(sNoStock.heroSlides, sBeforeStock.heroSlides));

  /* ---------- 13. publish (practice mode) ---------- */
  await page.click('a[data-nav="publish"]');
  await page.waitForSelector('[data-files] li');
  const nFiles = (await page.$$('[data-files] li')).length;
  const gitN = git('status', '--short').trim().split('\n').length;
  pass('Publish panel lists the changed files from git status --short', nFiles === gitN, `${nFiles} listed, git says ${gitN}`);
  pass('Commit message is pre-filled from this session', /Add project|Update/.test(await page.inputValue('#f-message')), await page.inputValue('#f-message'));
  await page.fill('#f-message', '');
  await page.click('[data-publish]');
  pass('Empty note is flagged', await page.isVisible('[data-field="message"].invalid'));
  await page.fill('#f-message', 'Admin test run (practice)');
  await page.click('[data-publish]');
  await page.waitForSelector('[data-confirm]:not([hidden])');
  pass('In-page confirmation appears before publishing', /Publish now\?/.test(await page.textContent('[data-confirm]')));
  pass('Fixed note is no longer marked red', !(await page.getAttribute('[data-field="message"]', 'class')).includes('invalid'));
  await page.click('[data-confirm] [data-no]');
  pass('"Not yet" cancels', await page.isHidden('[data-confirm]') && await page.isVisible('[data-publish]'));
  await page.click('[data-publish]');
  await page.click('[data-confirm] [data-yes]');
  await page.waitForSelector('[data-done]');
  const done = await page.textContent('[data-done]');
  await page.screenshot({ path: path.join(SHOTS, '09-publish-dry.png'), fullPage: true });
  pass('Practice publish shows the exact git commands', /git add -A[\s\S]*git commit -m "Admin test run \(practice\)"[\s\S]*git push origin main/.test(done));
  pass('Nothing was committed or pushed (HEAD unchanged, files still changed)', git('rev-parse', 'HEAD').trim() === headBefore && git('status', '--short').trim().split('\n').length === gitN);

  /* ---------- 14. delete the test project ---------- */
  await page.goto(`${B}/admin/#/project/test-warehouse`);
  await page.waitForSelector('[data-delete]');
  await page.click('[data-delete]');
  await page.waitForSelector('.modal');
  await freshToast();
  await page.click('.modal [data-yes]');
  await page.waitForFunction(() => location.hash === '#/projects', null, { timeout: 15000 });
  await waitToast(/Project deleted/);
  pass('Test project removed from JSON', !project('test-warehouse'));
  pass('Its photo folder, share image and page are gone', !exists('images/projects/test-warehouse') && !exists('images/og/test-warehouse.jpg') && !exists('projects/test-warehouse/index.html'));
  pass('Its home page photos were removed from site.json automatically', !JSON.stringify(site()).includes('"test-warehouse"'));
  pass('Consistency check finds no problems', (await check()).length === 0, JSON.stringify(await check()));

  /* ---------- 15. HEIC converter offline: plain error ---------- */
  const HP = P0.find((p) => p.photos.length);
  const hpFiles = fs.readdirSync(path.join(REPO, 'images/projects', HP.slug)).join();
  const p2 = await ctx.newPage();
  watch(p2, /net::ERR_FAILED/); // the converter download is blocked on purpose here
  await p2.route('https://cdn.jsdelivr.net/**', (r) => r.abort());
  await p2.goto(`${B}/admin/#/project/${HP.slug}`);
  await p2.waitForSelector('[data-files]', { state: 'attached' });
  await p2.setInputFiles('[data-files]', [pic('iphone-test.heic')]);
  await p2.waitForSelector('.queue li.failed', { timeout: 30000 });
  pass('HEIC without internet: plain error that suggests the iPhone setting', /needs an internet connection[\s\S]*Most Compatible/.test(await p2.textContent('.queue li.failed')));
  pass('Failed upload left nothing behind', project(HP.slug).photos.length === HP.photos.length && fs.readdirSync(path.join(REPO, 'images/projects', HP.slug)).join() === hpFiles);
  await p2.close();

  /* ---------- 16. iPhone: Safari-style photo uploads (no canvas WebP, 16.7 MP canvas limit) ---------- */
  // Chromium made to behave like Safari on an iPhone (safari-like.js), with the iPhone 13's screen and touch.
  const iphone = async (sim) => {
    const c = await browser.newContext({ ...devices['iPhone 13'] });
    await c.addInitScript({ content: `self.__safariSim = ${JSON.stringify(sim)};` });
    await c.addInitScript({ path: SAFARI });
    const pg = await c.newPage();
    watch(pg);
    const wasm = [];
    pg.on('response', (r) => { if (r.url().includes('/admin/vendor/')) wasm.push({ url: r.url().split('/admin/vendor/')[1], status: r.status(), type: r.headers()['content-type'] }); });
    return { c, pg, wasm };
  };
  const IP = 'iphone-test';
  const A = await iphone({});
  const ipToast = toastIn(A.pg);
  await A.pg.goto(`${B}/admin/#/new`);
  await A.pg.waitForSelector('#pform');
  pass('iPhone: no "can\'t add photos" warning', !(await A.pg.$('#main > .alert--warn')));
  await A.pg.fill('#f-title', 'iPhone Test');
  await A.pg.check('input[name="categories"][value="residential"]');
  await A.pg.fill('#f-town', 'Pinjore');
  await A.pg.fill('#f-state', 'Haryana');
  await A.pg.fill('#f-summary', 'Photos added the way an iPhone does it.');
  await A.pg.click('[data-save]');
  await A.pg.waitForFunction((ip) => location.hash === `#/project/${ip}`, IP, { timeout: 15000 });
  pass('iPhone: the WebAssembly encoder is not downloaded until it is needed', A.wasm.length === 0);
  await A.pg.evaluate(() => { // remember every progress message
    self.__seen = '';
    new MutationObserver(() => { self.__seen += ` ${document.querySelector('[data-queuebox]')?.textContent || ''}`; }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await A.pg.setInputFiles('[data-files]', ['iphone-48mp.jpg', 'big-exif6.jpg', 'medium.png'].map(pic));
  await A.pg.waitForFunction(() => /added/.test(document.querySelector('[data-qsum]')?.textContent || ''), null, { timeout: 180000 });
  const ipSum = await A.pg.textContent('[data-qsum]');
  pass('iPhone: all three photos added, including a 48 MP one', /3 photos added\.$/.test(ipSum.trim()), ipSum);
  const seen = await A.pg.evaluate(() => self.__seen);
  pass('iPhone: progress says the slower encoder takes a few seconds', /takes a few seconds/.test(seen) && /Making the 1600 px version/.test(seen));
  const wasmFiles = A.wasm.filter((x) => x.url.endsWith('.wasm'));
  pass('iPhone: the self-hosted WebP encoder was loaded once, as application/wasm', wasmFiles.length === 1 && wasmFiles[0].status === 200 && wasmFiles[0].type === 'application/wasm' && A.wasm.every((x) => x.status === 200 && x.url.startsWith('jsquash-webp/')), JSON.stringify(A.wasm));
  let ip = project(IP);
  const ipDims = ip.photos.map((p) => `${p.w}x${p.h}:${p.sizes.join('/')}`);
  pass('iPhone: sizes follow the rules (48 MP → 1600×1200, rotated 3200×2000 → 1600×2560)', same(ipDims, ['1600x1200:480/960/1600', '1600x2560:480/960/1600', '1200x900:480/960/1200']), ipDims.join(' '));
  pass('iPhone: every file on disk is a real WebP of the right size; cover and 1200×630 share image made', filesMatch(IP) === 'ok', filesMatch(IP));
  const simA = await A.pg.evaluate(() => self.__sim);
  pass('iPhone: no canvas or decoded picture went over the 16.7 MP limit', simA.overLimit.length === 0 && simA.maxCanvas <= IOS_LIMIT && simA.maxBitmap <= IOS_LIMIT, JSON.stringify(simA));
  const ipPx = await A.pg.evaluate(async (files) => {
    const sample = async (url, pts) => { const b = await (await fetch(url)).blob(); const bm = await createImageBitmap(b); const c = document.createElement('canvas'); c.width = bm.width; c.height = bm.height; const x = c.getContext('2d'); x.drawImage(bm, 0, 0); return { size: [bm.width, bm.height], px: pts.map(([a, z]) => Array.from(x.getImageData(Math.round(a * bm.width), Math.round(z * bm.height), 1, 1).data.slice(0, 3))) }; };
    return { big: await sample(`/${files[0]}-480.webp`, [[0.5, 0.03], [0.5, 0.97]]), turned: await sample(`/${files[1]}-480.webp`, [[0.97, 0.5], [0.03, 0.5]]) };
  }, ip.photos.map((p) => p.file));
  pass('iPhone: the 48 MP photo is whole (red band at the top, blue at the bottom)', red(ipPx.big.px[0]) && blue(ipPx.big.px[1]), JSON.stringify(ipPx.big));
  pass('iPhone: EXIF orientation applied while shrinking (top band now on the right)', red(ipPx.turned.px[0]) && blue(ipPx.turned.px[1]) && same(ipPx.turned.size, [480, 768]), JSON.stringify(ipPx.turned));
  const ipOg = hash(`images/og/${IP}.jpg`);
  await freshToast(A.pg);
  await A.pg.click('.photo-grid li[data-i="1"] [data-act="cover"]');
  await ipToast(/Cover photo changed/);
  pass('iPhone: a new cover makes a new 1200×630 share image', project(IP).photos[1].cover === true && hash(`images/og/${IP}.jpg`) !== ipOg && filesMatch(IP) === 'ok');
  await freshToast(A.pg);
  await A.pg.setInputFiles('[data-logofile]', pic('logo.png'));
  const logoToast = await ipToast(/Logo added/);
  const logoPath = logoToast.match(/images\/clients\/[a-z0-9-]+\.webp/)?.[0];
  const logoSize = logoPath && webpSize(fs.readFileSync(path.join(REPO, logoPath)));
  pass('iPhone: a logo is made as WebP too (at most 320 px)', !!logoSize && same(logoSize, [320, 128]), `${logoPath} ${logoSize}`);
  pass('iPhone: project page fits the screen (no sideways scrolling)', (await A.pg.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);
  await A.pg.screenshot({ path: path.join(SHOTS, '10-iphone-photos.png'), fullPage: true });
  await A.c.close();
  // An older browser: createImageBitmap can't shrink while decoding, so the photo is shrunk in steps from an <img>.
  const Bk = await iphone({ noResize: true });
  await reloadAt(Bk.pg, `#/project/${IP}`);
  await Bk.pg.waitForSelector('[data-files]', { state: 'attached' });
  await Bk.pg.setInputFiles('[data-files]', [pic('iphone-48mp.jpg')]);
  await Bk.pg.waitForFunction(() => /added/.test(document.querySelector('[data-qsum]')?.textContent || ''), null, { timeout: 180000 });
  ip = project(IP);
  const simB = await Bk.pg.evaluate(() => self.__sim);
  pass('Older browser: the 48 MP photo is shrunk in steps (1600×1200, valid WebP files)', /1 photo added/.test(await Bk.pg.textContent('[data-qsum]')) && ip.photos.length === 4 && `${ip.photos[3].w}x${ip.photos[3].h}` === '1600x1200' && filesMatch(IP) === 'ok', filesMatch(IP));
  pass('Older browser: never over the limit, even in the steps', simB.resizeIgnored > 0 && simB.overLimit.length === 0 && simB.maxCanvas <= IOS_LIMIT && simB.maxCanvas > 4096000, JSON.stringify(simB));
  // Clean up through the admin (so the consistency check below covers it).
  await Bk.pg.click('[data-delete]');
  await Bk.pg.click('.modal [data-yes]');
  await Bk.pg.waitForFunction(() => location.hash === '#/projects', null, { timeout: 15000 });
  await Bk.c.close();
  pass('iPhone test project deleted; consistency check finds no problems', !project(IP) && (await check()).length === 0, JSON.stringify(await check()));

  /* ---------- 17. phone layout (iPhone 13) ---------- */
  const mc = await browser.newContext({ ...devices['iPhone 13'] });
  const m = await mc.newPage();
  watch(m);
  await m.goto(`${B}/admin/#/projects`);
  await m.waitForSelector('.prow');
  pass('Phone width: no sideways scrolling on the projects list', (await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);
  await m.screenshot({ path: path.join(SHOTS, '11-phone.png') });
  await m.goto(`${B}/admin/#/settings`);
  await m.waitForSelector('#home-photos .slot-list');
  pass('Phone width: Site settings with Home page photos fits (no sideways scrolling)', (await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);
  const vis = await m.evaluate(() => [...document.querySelectorAll('#home-photos [data-move], #home-photos [data-remove], #home-photos [data-add], #home-photos [data-pick]')].every((b) => { const r = b.getBoundingClientRect(); return r.width >= 26 && r.height >= 26 && r.right <= window.innerWidth && r.left >= 0; }));
  pass('Phone width: every button in the picker is on screen and big enough to tap', vis);
  await m.screenshot({ path: path.join(SHOTS, '12-phone-home-photos.png'), fullPage: true });
  await m.tap('[data-add="pill-0"]');
  await m.waitForSelector('.sheet');
  await m.waitForTimeout(400); // the sheet slides up
  const sheet = await m.evaluate(() => { const r = document.querySelector('.sheet').getBoundingClientRect(); const b = [...document.querySelectorAll('.choose')].slice(0, 4).map((x) => x.getBoundingClientRect()); return { left: r.left, width: r.width, bottom: Math.round(r.bottom), vw: window.innerWidth, vh: window.innerHeight, row: b.slice(0, 3).every((x) => Math.abs(x.top - b[0].top) < 1) && b[3].top > b[0].top }; });
  pass('Phone width: the chooser is a full-width sheet at the bottom, three photos to a row', sheet.left === 0 && sheet.width === sheet.vw && Math.abs(sheet.bottom - sheet.vh) <= 1 && sheet.row, JSON.stringify(sheet));
  await m.screenshot({ path: path.join(SHOTS, '13-phone-chooser.png') });
  await m.tap('.choose-group--stock .choose');
  await m.tap('.sheet-foot [data-close]');
  pass('Phone: picking by tapping works', (await m.textContent('[data-list="pill-0"]')).length > 0 && !!(await m.$('[data-list="pill-0"] .badge--stock')));
  await mc.close();

  const expected = (e) => /Failed to load resource: the server responded with a status of (400|422)/.test(e);
  const unexpected = consoleErrors.filter((e) => !expected(e));
  pass('No unexpected console errors', unexpected.length === 0, unexpected.join(' | ').slice(0, 300) || `${consoleErrors.length} expected 4xx logs`);
  pass('No browser pop-up dialogs (alert/confirm) at any point', dialogs.length === 0, dialogs.join(' | '));
  await browser.close();
  const failed = results.filter(([, ok]) => !ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error('TEST CRASHED:', e); process.exit(2); });
