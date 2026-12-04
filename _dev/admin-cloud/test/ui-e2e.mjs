// Drives the real online admin in Chromium: the Worker runs under `wrangler dev` (DEV_BYPASS_AUTH=1, localhost only)
// and talks to the in-memory fake GitHub over HTTP. Nothing touches the real GitHub repo.
//   npm run test:ui            (needs Playwright with Chromium installed; it is not a dependency of this package)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeGitHub, workingTreeFiles } from './fake-github.mjs';
import { render, GENERATED } from '../../tools/render.mjs';
import { webpSize, jpegSize } from '../../admin/shared/rules.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(HERE, '../..');
const PORT = Number(process.env.UI_PORT || 8799);
const B = `http://127.0.0.1:${PORT}`;
const USER = 'owner@example.com';
const NAME = 'Prakrisht';
const OUT = fs.mkdtempSync(path.join(process.env.UI_TMP || os.tmpdir(), 'dh-admin-ui-'));
const { chromium, devices } = createRequire(import.meta.url)('playwright');
// Makes Chromium behave like Safari on an iPhone for the photo code (no canvas WebP, 16.7 MP canvas limit).
const SAFARI = path.join(REPO, '_dev/admin/test/safari-like.js');
const IOS_LIMIT = 16777216;

const results = [];
const pass = (name, cond, info = '') => { results.push([name, !!cond]); console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${info ? `  [${info}]` : ''}`); };
const pagesFor = (files) => render({
  site: JSON.parse(files.get('_dev/data/site.json')), projects: JSON.parse(files.get('_dev/data/projects.json')),
  siteCss: files.get('_dev/src/css/site.css').toString(), siteJs: files.get('_dev/src/js/site.js').toString(),
  fontUrl: (w) => `/fonts/general-sans-${w}.woff2`, year: new Date().getFullYear(),
});

// 1. A fake GitHub holding the working tree (pages rebuilt to match its data).
const seed = workingTreeFiles(REPO);
for (const p of [...seed.keys()]) if (GENERATED.includes(p.split('/')[0])) seed.delete(p);
for (const [p, c] of Object.entries(pagesFor(seed))) seed.set(p, Buffer.from(c));
const fake = new FakeGitHub();
fake.seed(seed);
const ghServer = await fake.listen(0);
const json = (p) => JSON.parse(fake.readText(p));
const project = (slug) => json('_dev/data/projects.json').find((x) => x.slug === slug);
const headMessage = () => fake.objects.get(fake.head()).message;

// 2. The Worker under wrangler dev.
const wrangler = spawn(path.join(HERE, 'node_modules/.bin/wrangler'), ['dev', '--ip', '127.0.0.1', '--port', String(PORT), '--show-interactive-dev-session=false',
  '--var', `GITHUB_API_BASE:${fake.base}`, '--var', 'GITHUB_TOKEN:test-token', '--var', 'DEV_BYPASS_AUTH:1', '--var', `DEV_EMAIL:${USER}`, '--var', `ALLOWED_EMAILS:${USER}=${NAME}`], { cwd: HERE, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } });
let log = '';
wrangler.stdout.on('data', (d) => { log += d; });
wrangler.stderr.on('data', (d) => { log += d; });
const stop = () => { try { wrangler.kill('SIGTERM'); } catch { /* gone */ } ghServer.close(); };
process.on('exit', stop);
for (let i = 0; i < 120 && !/Ready on/.test(log); i++) await new Promise((r) => setTimeout(r, 500));
if (!/Ready on/.test(log)) { console.error(log); stop(); process.exit(2); }

let browser;
try {
  // Static files come from assets with the security headers from public/_headers.
  const home = await fetch(`${B}/`);
  pass('Admin page is served at / with a Content-Security-Policy', home.ok && /default-src 'self'/.test(home.headers.get('content-security-policy') || '') && (await home.text()).includes('data-mode="cloud"'));
  const robots = await (await fetch(`${B}/robots.txt`)).text();
  pass('robots.txt keeps search engines out', /Disallow: \//.test(robots));
  // DEV_BYPASS_AUTH must not work for any host but localhost.
  // (fetch() won't send a different Host header, so use node:http.)
  const spoof = await new Promise((resolve) => {
    const r = http.get({ host: '127.0.0.1', port: PORT, path: '/api/data', headers: { Host: 'admin.dhinfratech.in' } }, (res) => { let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve({ status: res.statusCode, text: t })); });
    r.on('error', (e) => resolve({ status: 0, text: String(e) }));
  });
  pass('DEV_BYPASS_AUTH is refused when the host is not localhost', spoof.status === 401 && /DEV_BYPASS_AUTH/.test(spoof.text), `${spoof.status} ${spoof.text.slice(0, 80)}`);
  // The WebP encoder for Safari is part of the Worker's own files (never a CDN), and the policy lets it compile.
  const wasmRes = await fetch(`${B}/admin/vendor/jsquash-webp/codec/enc/webp_enc_simd.wasm`);
  const wasmBytes = Buffer.from(await wasmRes.arrayBuffer());
  pass('The WebP encoder is served from the Worker assets as application/wasm', wasmRes.ok && wasmRes.headers.get('content-type') === 'application/wasm' && wasmBytes.equals(fs.readFileSync(path.join(REPO, '_dev/admin/vendor/jsquash-webp/codec/enc/webp_enc_simd.wasm'))), wasmRes.headers.get('content-type'));
  pass("The admin page's policy allows WebAssembly ('wasm-unsafe-eval') and nothing new besides", /script-src 'self' https:\/\/cdn\.jsdelivr\.net blob: 'unsafe-eval' 'wasm-unsafe-eval';/.test(home.headers.get('content-security-policy') || ''));
  pass('The encoder licence goes along with it', (await fetch(`${B}/admin/vendor/jsquash-webp/LICENSE`)).ok);

  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  const dialogs = [];
  const watch = (pg) => {
    pg.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    pg.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
    pg.on('dialog', (d) => { dialogs.push(d.message()); d.dismiss().catch(() => {}); });
  };
  watch(page);
  const waitToast = async (re) => { await page.waitForFunction((src) => { const t = document.querySelector('#toast'); return t && !t.hidden && new RegExp(src).test(t.textContent); }, re.source, { timeout: 30000 }); return page.textContent('#toast'); };
  const hideToast = () => page.evaluate(() => { document.querySelector('#toast').hidden = true; });

  // Test pictures, painted in the browser.
  await page.goto(`${B}/`);
  const fx = await page.evaluate(async () => {
    const paint = (w, h, hue) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = `hsl(${hue},55%,50%)`; x.fillRect(0, 0, w, h); x.fillStyle = '#fff'; x.fillRect(w * 0.1, h * 0.1, w * 0.3, h * 0.3); return c; };
    const toB64 = async (blob) => { const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
    const blob = (c, t) => new Promise((r) => c.toBlob(r, t, 0.9));
    const big = paint(8064, 6048, 90); // an iPhone 48 MP photo: more pixels than an iPhone canvas may have
    const x = big.getContext('2d'); x.fillStyle = 'rgb(230,20,20)'; x.fillRect(0, 0, 8064, 600); x.fillStyle = 'rgb(20,20,230)'; x.fillRect(0, 5448, 8064, 600);
    return { 'wide.jpg': await toB64(await blob(paint(2400, 1600, 30), 'image/jpeg')), 'medium.png': await toB64(await blob(paint(1200, 900, 200), 'image/png')), 'iphone-48mp.jpg': await toB64(await blob(big, 'image/jpeg')) };
  });
  for (const [n, b] of Object.entries(fx)) fs.writeFileSync(path.join(OUT, n), Buffer.from(b, 'base64'));

  // Open.
  await page.waitForSelector('.prow');
  pass('Projects list loads from GitHub (through the Worker)', (await page.$$('.prow')).length === json('_dev/data/projects.json').length);
  const thumbs = await page.evaluate(async () => { const imgs = [...document.querySelectorAll('.prow .thumb img')]; await Promise.all(imgs.map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })))); return imgs.length && imgs.every((i) => i.naturalWidth > 0); });
  pass('Cover thumbnails load from the repo through /images/', thumbs);
  pass('Header shows who is signed in and a Sign out link', (await page.textContent('.who')).includes(USER) && (await page.getAttribute('.who-out', 'href')) === '/cdn-cgi/access/logout');
  pass('"View live site" replaces the local preview button', (await page.textContent('.preview-btn')).includes('View live site') && (await page.getAttribute('.preview-btn', 'href')) === 'https://www.dhinfratech.in/');
  pass('Publish is called "Recent changes" online', (await page.textContent('[data-nav="publish"]')).includes('Recent changes'));
  pass('Lead text says saves go live by themselves', /Every save goes live on dhinfratech\.in/.test(await page.textContent('.page-head')));

  // Edit a field and save.
  const before = fake.head();
  await page.click('a.prow[data-slug="sun-industries"]');
  await page.waitForSelector('#pform');
  pass('"See the page" links to the live site', (await page.getAttribute('a:has-text("See the page")', 'href')) === 'https://www.dhinfratech.in/projects/sun-industries/');
  await page.fill('#f-architect', 'Online Architect Studio');
  await page.click('[data-save]');
  const t1 = await waitToast(/Saved\. Live on dhinfratech\.in in about a minute\./);
  pass('Save shows "Saved. Live on dhinfratech.in in about a minute."', true, t1.trim().slice(0, 90));
  const link = await page.getAttribute('#toast a', 'href');
  pass('…with a link to the commit', link === `https://github.com/${fake.repo}/commit/${fake.head()}`, link);
  pass('One commit on GitHub with the change', fake.objects.get(fake.head()).parents[0] === before && headMessage() === `Admin: update Sun Industries (by ${NAME})` && project('sun-industries').architect === 'Online Architect Studio');
  const d1 = fake.diff(before, fake.head());
  pass('The commit holds the data file and the changed page only', d1.changed.includes('_dev/data/projects.json') && d1.changed.includes('projects/sun-industries/index.html') && !d1.added.length && !d1.removed.length && d1.changed.length < 6, d1.changed.join(' '));

  // Add a project.
  await hideToast();
  await page.click('a[data-nav="projects"]');
  await page.click('[data-add-project]');
  await page.waitForSelector('#pform');
  await page.fill('#f-title', 'Online Test Shed');
  await page.check('input[name="categories"][value="industrial"]');
  await page.fill('#f-town', 'Pinjore');
  await page.fill('#f-state', 'Haryana');
  await page.fill('#f-summary', 'A shed made by the online admin test.');
  await page.click('[data-save]');
  await page.waitForFunction(() => location.hash === '#/project/online-test-shed', null, { timeout: 20000 });
  await waitToast(/Saved\. Live on/);
  pass('New project committed', !!project('online-test-shed') && headMessage() === `Admin: add project Online Test Shed (by ${NAME})`);

  // Add two photos: processed in the browser, uploaded as blobs, saved in one commit.
  const beforePhotos = fake.head();
  await hideToast();
  await page.setInputFiles('[data-files]', ['wide.jpg', 'medium.png'].map((f) => path.join(OUT, f)));
  await page.waitForFunction(() => /added/.test(document.querySelector('[data-qsum]')?.textContent || ''), null, { timeout: 120000 });
  const qsum = await page.textContent('[data-qsum]');
  pass('Both photos added', /2 photos added/.test(qsum), qsum);
  const shed = project('online-test-shed');
  const files = fake.filesAt();
  const wanted = shed.photos.flatMap((ph) => ph.sizes.map((w) => `${ph.file}-${w}.webp`)).concat('images/og/online-test-shed.jpg');
  pass('One commit with all photo files and the share image', fake.objects.get(fake.head()).parents[0] === beforePhotos && headMessage() === `Admin: add 2 photos to Online Test Shed (by ${NAME})` && wanted.every((f) => files.has(f)), wanted.length + ' files');
  pass('Sizes follow the rules', JSON.stringify(shed.photos.map((p) => `${p.w}x${p.h}:${p.sizes.join('/')}`)) === JSON.stringify(['1600x1067:480/960/1600', '1200x900:480/960/1200']) && shed.photos[0].cover === true);
  const webpOk = shed.photos.every((ph) => ph.sizes.every((w) => fake.read(`${ph.file}-${w}.webp`).toString('ascii', 8, 12) === 'WEBP'));
  pass('Stored files are real WebP pictures from the browser', webpOk);
  await page.waitForFunction(() => [...document.querySelectorAll('.photo-grid img')].length === 2 && [...document.querySelectorAll('.photo-grid img')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 20000 });
  pass('Just-saved photos show in the grid at once (served from the new commit)', true);

  // Make the second photo the cover (new share image uploaded as a blob first).
  const ogBefore = fake.filesAt().get('images/og/online-test-shed.jpg').sha;
  await hideToast();
  await page.click('.photo-grid li[data-i="1"] [data-act="cover"]');
  await waitToast(/Saved\. Live on/);
  pass('New cover saved with a new share image', project('online-test-shed').photos[1].cover === true && fake.filesAt().get('images/og/online-test-shed.jpg').sha !== ogBefore);

  // Caption: saved by itself after a pause.
  await page.fill('.photo-grid li[data-i="0"] [data-cap]', 'Loading bay');
  await page.waitForFunction(() => /All photo changes saved/.test(document.querySelector('[data-pstate]')?.textContent || ''), null, { timeout: 30000 });
  await page.waitForTimeout(300);
  pass('Caption saved by itself', project('online-test-shed').photos[0].caption === 'Loading bay' && headMessage() === `Admin: update photos of Online Test Shed (by ${NAME})`);

  // Delete a photo.
  await hideToast();
  await page.click('.photo-grid li[data-i="0"] [data-act="delete"]');
  await page.waitForSelector('.modal');
  pass('Delete warns that files are removed from the website', /removed from the website\./.test(await page.textContent('.modal')));
  await page.click('.modal [data-yes]');
  await waitToast(/Saved\. Live on/);
  const gone = shed.photos[0];
  pass('Photo deleted with its files in one commit', project('online-test-shed').photos.length === 1 && gone.sizes.every((w) => !fake.filesAt().has(`${gone.file}-${w}.webp`)));

  // Home page photos: pick a project photo for the house window and the roof-shaped photo, remove all stock photos.
  await hideToast();
  await page.click('a[data-nav="settings"]');
  await page.waitForSelector('#home-photos .slot-list');
  const site0 = json('_dev/data/site.json');
  const shedRef = ['online-test-shed', 0];
  const refSel = (r) => `.choose[data-ref='${JSON.stringify(r)}']`;
  await page.click('[data-add="window"]');
  await page.waitForSelector('.sheet');
  const groups = await page.$$eval('.choose-group h3', (l) => l.map((h) => h.firstChild.textContent.trim()));
  const stockN = Object.keys(site0.placeholders || {}).length;
  pass('Chooser lists project photos by project (the new one too) and the stock photos, each with a Stock badge', groups.includes('Online Test Shed') && groups.at(-1) === 'Stock placeholders' && (await page.$$('.choose-group--stock .choose .badge--stock')).length === stockN && stockN > 0, groups.join(' | '));
  const isStock = (r) => typeof r === 'string' && r.startsWith('placeholder:');
  const keep = (site0.hero?.window || []).filter((r) => !isStock(r));
  if (keep.length + 1 > 8) throw new Error('window too full for this test');
  await page.click(refSel(shedRef));
  await page.click('.sheet-foot [data-close]');
  await page.click('[data-pick="statement"]');
  await page.click(refSel(shedRef));
  await page.waitForSelector('.sheet', { state: 'detached' });
  const stockShown = await page.$$eval('#home-photos .slot-row .badge--stock, #home-photos .pill-slot .badge--stock, #home-photos .section-card .badge--stock', (l) => l.length);
  await page.click('[data-stockall]');
  await page.waitForSelector('[data-stockconfirm]:not([hidden])');
  await page.click('[data-stockyes]');
  await page.waitForSelector('[data-stockdone]');
  pass('"Remove all stock photos" asks in the page, then says empty spots use project covers', stockShown > 0 && /Empty spots will use project cover photos automatically/.test(await page.textContent('[data-stockdone]')) && dialogs.length === 0, `${stockShown} stock photos shown`);
  const beforeHome = fake.head();
  await page.click('#sform [data-save]');
  await waitToast(/Saved\. Live on/);
  const siteH = json('_dev/data/site.json');
  pass('Home page photos saved in one commit through the site settings save', fake.objects.get(fake.head()).parents[0] === beforeHome && headMessage() === `Admin: update site settings (by ${NAME})`);
  pass('…window, headline and section photos as picked, without any stock photo', JSON.stringify(siteH.hero.window) === JSON.stringify([...keep, shedRef]) && JSON.stringify(siteH.sectionPhotos.statement) === JSON.stringify(shedRef) && !JSON.stringify([siteH.hero.window, siteH.hero.pills, siteH.sectionPhotos]).includes('placeholder:'), JSON.stringify(siteH.hero.window));
  pass('…the stock photo details and every other setting kept', JSON.stringify(siteH.placeholders) === JSON.stringify(site0.placeholders) && Object.keys(site0).every((k) => ['hero', 'sectionPhotos'].includes(k) || JSON.stringify(site0[k]) === JSON.stringify(siteH[k])) && siteH.hero._note === site0.hero?._note);
  const homeHtml = fake.readText('index.html');
  pass('…and the home page in the same commit shows the project photo, no stock photos', homeHtml.includes('images/projects/online-test-shed/online-test-shed-') && !homeHtml.includes('images/placeholder/') && fake.diff(beforeHome, fake.head()).changed.includes('index.html'));
  const dNow = await (await fetch(`${B}/api/data`)).json();
  const vReq = await fetch(`${B}/api/site/save`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: B }, body: JSON.stringify({ site: { ...dNow.site, hero: { window: [['online-test-shed', 42]], pills: dNow.site.hero.pills } }, base: dNow.versions.site }) });
  const vRes = { status: vReq.status, body: await vReq.json() };
  pass('The Worker refuses a home page photo that does not exist', vRes.status === 400 && /no longer exists/.test(vRes.body.fields?.['hero.window'] || ''), JSON.stringify(vRes.body.fields));

  // Site settings.
  await hideToast();
  await page.click('a[data-nav="settings"]');
  await page.waitForSelector('#sform');
  await page.fill('#f-hours', 'Mon–Sat, 9:30 am – 6:30 pm');
  await page.click('#sform [data-save]');
  await waitToast(/Saved\. Live on/);
  const site = json('_dev/data/site.json');
  pass('Settings saved; hero, sectionPhotos and placeholders kept', site.hours === 'Mon–Sat, 9:30 am – 6:30 pm' && !!site.hero && !!site.sectionPhotos && !!site.placeholders && fake.readText('contact/index.html').includes('Mon–Sat, 9:30 am – 6:30 pm'));

  // iPhone: a 48 MP photo, made smaller and turned into WebP the way Safari has to (WebAssembly encoder).
  const ic = await browser.newContext({ ...devices['iPhone 13'] });
  await ic.addInitScript({ path: SAFARI });
  const ip = await ic.newPage();
  watch(ip);
  const vendor = [];
  ip.on('response', (r) => { if (r.url().includes('/admin/vendor/')) vendor.push(`${r.status()} ${r.headers()['content-type']} ${r.url().split('/admin/vendor/')[1]}`); });
  await ip.goto(`${B}/#/project/online-test-shed`);
  await ip.waitForSelector('.photo-grid li');
  pass('iPhone: no "can\'t add photos" warning online any more', !(await ip.$('#main > .alert--warn')));
  const beforeIp = fake.head();
  await ip.setInputFiles('[data-files]', path.join(OUT, 'iphone-48mp.jpg'));
  await ip.waitForFunction(() => /added/.test(document.querySelector('[data-qsum]')?.textContent || ''), null, { timeout: 180000 });
  const ipSum = await ip.textContent('[data-qsum]');
  const shedIp = project('online-test-shed');
  const added = shedIp.photos.at(-1);
  pass('iPhone: the 48 MP photo is added in one commit', /1 photo added/.test(ipSum) && fake.objects.get(fake.head()).parents[0] === beforeIp && headMessage() === `Admin: add 1 photo to Online Test Shed (by ${NAME})`, ipSum);
  const sizesOk = `${added.w}x${added.h}:${added.sizes.join('/')}` === '1600x1200:480/960/1600' && added.sizes.every((w) => { const d = webpSize(fake.read(`${added.file}-${w}.webp`)); return d && d.w === w && Math.abs(d.h - Math.round((1200 * w) / 1600)) <= 1; });
  pass('iPhone: the commit holds real WebP files at 480, 960 and 1600 px', sizesOk, `${added.w}x${added.h}`);
  pass('iPhone: the encoder came from the Worker itself, as application/wasm', vendor.some((v) => /^200 application\/wasm jsquash-webp\/codec\/enc\/webp_enc(_simd)?\.wasm$/.test(v)), vendor.join(' | '));
  const simIp = await ip.evaluate(() => self.__sim);
  pass('iPhone: no canvas or decoded picture over the 16.7 MP limit', simIp.overLimit.length === 0 && simIp.maxCanvas <= IOS_LIMIT && simIp.maxBitmap <= IOS_LIMIT, JSON.stringify(simIp));
  const ogShed = fake.filesAt().get('images/og/online-test-shed.jpg').sha;
  await ip.evaluate(() => { document.querySelector('#toast').hidden = true; });
  await ip.click(`.photo-grid li[data-i="${shedIp.photos.length - 1}"] [data-act="cover"]`);
  await ip.waitForFunction(() => { const t = document.querySelector('#toast'); return t && !t.hidden && /Saved\. Live on/.test(t.textContent); }, null, { timeout: 30000 });
  const ogNew = fake.read('images/og/online-test-shed.jpg');
  const ogD = jpegSize(ogNew);
  pass('iPhone: making it the cover commits a new 1200×630 share image', project('online-test-shed').photos.at(-1).cover === true && fake.filesAt().get('images/og/online-test-shed.jpg').sha !== ogShed && ogD?.w === 1200 && ogD?.h === 630);
  // Phone layout of the home page photos and the chooser.
  await ip.goto(`${B}/#/settings`);
  await ip.waitForSelector('#home-photos .slot-list');
  pass('iPhone: Site settings with Home page photos fits the screen', (await ip.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0);
  await ip.tap('[data-add="window"]');
  await ip.waitForSelector('.sheet');
  await ip.waitForTimeout(400);
  const sh = await ip.evaluate(() => { const r = document.querySelector('.sheet').getBoundingClientRect(); return { left: r.left, width: r.width, bottom: Math.round(r.bottom), vw: innerWidth, vh: innerHeight }; });
  pass('iPhone: the chooser is a full-width sheet at the bottom', sh.left === 0 && sh.width === sh.vw && Math.abs(sh.bottom - sh.vh) <= 1, JSON.stringify(sh));
  await ip.screenshot({ path: path.join(OUT, 'iphone-chooser.png') });
  await ic.close();

  // Recent changes instead of Publish.
  await page.click('a[data-nav="publish"]');
  await page.waitForSelector('[data-history-list] li');
  const hist = await page.textContent('[data-history-list]');
  pass('Recent changes lists the admin commits, newest first', /Update site settings[\s\S]*Delete a photo from Online Test Shed[\s\S]*Update photos of Online Test Shed/.test(hist) && hist.includes(`by ${NAME}`));
  pass('Recent changes has a "View live site" link', (await page.getAttribute('[data-live]', 'href')) === 'https://www.dhinfratech.in/');
  await page.screenshot({ path: path.join(OUT, 'recent-changes.png'), fullPage: true });

  // Delete the test project.
  await page.goto(`${B}/#/project/online-test-shed`);
  await page.waitForSelector('[data-delete]');
  await hideToast();
  await page.click('[data-delete]');
  await page.waitForSelector('.modal');
  pass('Delete project says it disappears from the live site in about a minute', /in about a minute/.test(await page.textContent('.modal')));
  await page.click('.modal [data-yes]');
  await page.waitForFunction(() => location.hash === '#/projects', null, { timeout: 20000 });
  await waitToast(/Saved\. Live on/);
  const after = fake.filesAt();
  pass('Project, photos, share image and page removed', !project('online-test-shed') && ![...after.keys()].some((f) => f.includes('online-test-shed')));
  pass('…and its photos are no longer on the home page (site.json follows)', !fake.readText('_dev/data/site.json').includes('online-test-shed'));

  // The pages the Worker made are byte-identical to the build CLI's (so the GitHub Action won't redo them).
  const all = new Map([...after].map(([k, e]) => [k, fake.objects.get(e.sha).data]));
  const expected = pagesFor(all);
  const mismatch = Object.entries(expected).filter(([f, c]) => fake.readText(f) !== c).map(([f]) => f);
  const extra = [...after.keys()].filter((f) => GENERATED.includes(f.split('/')[0]) && !(f in expected));
  pass('Pages made in the Worker match `node build.mjs` byte for byte', !mismatch.length && !extra.length, mismatch.concat(extra).join(' ') || `${Object.keys(expected).length} pages`);

  // Phone width.
  const m = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await m.goto(`${B}/#/projects`);
  await m.waitForSelector('.prow');
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  pass('Phone width: no sideways scrolling, Sign out visible', overflow <= 0 && (await m.isVisible('.who-out')), `overflow=${overflow}`);
  await m.screenshot({ path: path.join(OUT, 'phone.png') });
  await m.close();
  await page.screenshot({ path: path.join(OUT, 'projects.png'), fullPage: true });
  pass('No console errors', consoleErrors.length === 0, consoleErrors.join(' | ').slice(0, 300));
  pass('No browser pop-up dialogs (alert/confirm)', dialogs.length === 0, dialogs.join(' | '));
  console.log(`screenshots in ${OUT}`);
} catch (e) {
  console.error('TEST CRASHED:', e);
  console.error(log.slice(-3000));
  results.push(['crash', false]);
} finally {
  await browser?.close();
  stop();
}
const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
