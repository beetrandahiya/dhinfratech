// Runs the local admin's end-to-end test (e2e.cjs) against a throwaway copy of the website, never the real one.
//   npm run test:admin                      (from the website folder)
//   KEEP=1 npm run test:admin               keep the copy afterwards, to look at it
// It copies the working tree (tracked and new files, not ignored ones like node_modules) into a temp folder, commits
// it there as a baseline, starts the admin in practice mode (--no-open --dry-run) in that copy and drives it with
// Playwright's Chromium. Playwright is not a dependency of the website: it must be installed (npm i -g playwright,
// then npx playwright install chromium). Node 18+.
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../..');
const HEIC_VERSION = '0.0.4'; // the version admin.js loads from jsDelivr
const say = (m) => console.log(`[test:admin] ${m}`);

try { createRequire(path.join(HERE, 'e2e.cjs')).resolve('playwright'); } catch {
  console.error('[test:admin] Playwright is not installed. Install it with: npm i -g playwright && npx playwright install chromium');
  process.exit(2);
}

// 1. A fresh copy of the website with a baseline commit, so the test can check what changed and Publish has a branch.
const TMP = fs.mkdtempSync(path.join(process.env.E2E_TMP || os.tmpdir(), 'dh-admin-e2e-'));
const COPY = path.join(TMP, 'repo');
const OUT = path.join(TMP, 'out');
fs.mkdirSync(OUT, { recursive: true });
const list = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], { cwd: REPO, maxBuffer: 64 * 1024 * 1024 }).toString('utf8').split('\0').filter(Boolean);
let copied = 0;
for (const rel of list) {
  if (rel.split('/').includes('node_modules')) continue;
  const src = path.join(REPO, rel);
  let st;
  try { st = fs.lstatSync(src); } catch { continue; } // deleted but not staged
  if (!st.isFile()) continue;
  fs.mkdirSync(path.dirname(path.join(COPY, rel)), { recursive: true });
  fs.copyFileSync(src, path.join(COPY, rel));
  copied++;
}
const git = (...a) => execFileSync('git', ['-c', 'user.name=Admin test', '-c', 'user.email=admin-test@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: COPY, stdio: 'pipe' });
git('init', '-q');
git('checkout', '-q', '-b', 'main');
git('add', '-A');
git('commit', '-q', '-m', 'Baseline for the admin test');
say(`copied ${copied} files to ${COPY} and committed a baseline`);

// 2. heic2any, so the HEIC upload can be tested without the browser reaching jsDelivr (cached between runs).
async function heic2any() {
  if (process.env.HEIC2ANY_JS) return process.env.HEIC2ANY_JS;
  const cache = path.join(process.env.E2E_TMP || os.tmpdir(), 'dh-admin-test-cache');
  const file = path.join(cache, `heic2any-${HEIC_VERSION}.min.js`);
  if (fs.existsSync(file)) return file;
  try {
    fs.mkdirSync(cache, { recursive: true });
    const work = fs.mkdtempSync(path.join(cache, 'pack-'));
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const tgz = execFileSync(npm, ['pack', `heic2any@${HEIC_VERSION}`, '--silent'], { cwd: work, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' }).toString().trim().split('\n').pop();
    execFileSync('tar', ['xzf', tgz, 'package/dist/heic2any.min.js'], { cwd: work });
    fs.renameSync(path.join(work, 'package/dist/heic2any.min.js'), file);
    fs.rmSync(work, { recursive: true, force: true });
    return file;
  } catch (e) {
    say(`could not fetch heic2any ${HEIC_VERSION} from npm (${String(e.message).split('\n')[0]}); the HEIC upload checks will be skipped`);
    return '';
  }
}

// 3. The admin, in practice mode, on a free port.
const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const port = await freePort();
const server = spawn(process.execPath, [path.join(COPY, '_dev/admin/server.mjs'), '--no-open', '--dry-run', `--port=${port}`], { cwd: COPY, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
server.stdout.on('data', (d) => { log += d; });
server.stderr.on('data', (d) => { log += d; });
let child = null;
const stop = () => { try { server.kill(); } catch { /* gone */ } try { child?.kill(); } catch { /* gone */ } };
process.on('exit', stop);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stop(); process.exit(130); });
let url = null;
for (let i = 0; i < 100 && !url; i++) { url = log.match(/Open:\s+(http:\/\/127\.0\.0\.1:\d+)\/admin\//)?.[1]; if (!url) await new Promise((r) => setTimeout(r, 100)); }
if (!url) { console.error(log); stop(); process.exit(2); }
say(`admin running at ${url}/admin/ (practice mode)`);

// 4. The test itself.
const heic = await heic2any();
child = spawn(process.execPath, [path.join(HERE, 'e2e.cjs')], { stdio: 'inherit', env: { ...process.env, E2E_REPO: COPY, ADMIN_URL: url, E2E_OUT: OUT, HEIC2ANY_JS: heic } });
const code = await new Promise((resolve) => child.on('exit', (c) => resolve(c ?? 1)));
stop();
if (code) console.error(`\n[test:admin] admin server log:\n${log.slice(-4000)}`);
if (process.env.KEEP === '1') say(`kept the copy and screenshots in ${TMP}`);
else { fs.rmSync(COPY, { recursive: true, force: true }); say(`screenshots in ${OUT}`); }
process.exit(code);
