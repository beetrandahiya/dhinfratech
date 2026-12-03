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

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(HERE, '../..');
const PORT = Number(process.env.UI_PORT || 8799);
const B = `http://127.0.0.1:${PORT}`;
const USER = 'owner@example.com';
const NAME = 'Prakrisht';
const OUT = fs.mkdtempSync(path.join(process.env.UI_TMP || os.tmpdir(), 'dh-admin-ui-'));
const { chromium } = createRequire(import.meta.url)('playwright');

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

  browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
  const waitToast = async (re) => { await page.waitForFunction((src) => { const t = document.querySelector('#toast'); return t && !t.hidden && new RegExp(src).test(t.textContent); }, re.source, { timeout: 30000 }); return page.textContent('#toast'); };
  const hideToast = () => page.evaluate(() => { document.querySelector('#toast').hidden = true; });

  // Test pictures, painted in the browser.
  await page.goto(`${B}/`);
  const fx = await page.evaluate(async () => {
    const paint = (w, h, hue) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = `hsl(${hue},55%,50%)`; x.fillRect(0, 0, w, h); x.fillStyle = '#fff'; x.fillRect(w * 0.1, h * 0.1, w * 0.3, h * 0.3); return c; };
    const toB64 = async (blob) => { const u = new Uint8Array(await blob.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
    const blob = (c, t) => new Promise((r) => c.toBlob(r, t, 0.9));
    return { 'wide.jpg': await toB64(await blob(paint(2400, 1600, 30), 'image/jpeg')), 'medium.png': await toB64(await blob(paint(1200, 900, 200), 'image/png')) };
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

  // Site settings.
  await hideToast();
  await page.click('a[data-nav="settings"]');
  await page.waitForSelector('#sform');
  await page.fill('#f-hours', 'Mon–Sat, 9:30 am – 6:30 pm');
  await page.click('#sform [data-save]');
  await waitToast(/Saved\. Live on/);
  const site = json('_dev/data/site.json');
  pass('Settings saved; hero, sectionPhotos and placeholders kept', site.hours === 'Mon–Sat, 9:30 am – 6:30 pm' && !!site.hero && !!site.sectionPhotos && !!site.placeholders && fake.readText('contact/index.html').includes('Mon–Sat, 9:30 am – 6:30 pm'));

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
