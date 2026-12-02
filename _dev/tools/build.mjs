// Dream Heights Infratech — build CLI. Node 18+, no dependencies.
// Reads _dev/data/*.json, renders every page with _dev/tools/render.mjs and writes them.
//   npm run build      → writes the live site into the repo root (what GitHub Pages serves)
//   npm run preview    → writes a self-contained copy to _dev/out/preview (relative links, CSS/JS/fonts inlined)
// Sources live in _dev/ (GitHub Pages skips folders that start with "_"). Photos and fonts live in images/ and fonts/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, GENERATED } from './render.mjs';

const DEV = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(DEV, '..');
const PREVIEW = process.argv.includes('--preview');
const OUT = PREVIEW ? path.join(DEV, 'out/preview') : REPO;
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');

const files = render({
  site: JSON.parse(read('_dev/data/site.json')),
  projects: JSON.parse(read('_dev/data/projects.json')),
  siteCss: read('_dev/src/css/site.css'),
  siteJs: read('_dev/src/js/site.js'),
  fontUrl: (w) => PREVIEW ? `data:font/woff2;base64,${fs.readFileSync(path.join(REPO, `fonts/general-sans-${w}.woff2`)).toString('base64')}` : `/fonts/general-sans-${w}.woff2`,
  preview: PREVIEW,
});

// Only generated paths are removed; photos, fonts, CNAME and _dev are never touched.
if (PREVIEW) fs.rmSync(OUT, { recursive: true, force: true });
else for (const g of GENERATED) fs.rmSync(path.join(OUT, g), { recursive: true, force: true });
for (const [rel, content] of Object.entries(files)) {
  const file = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}
if (PREVIEW) {
  for (const d of ['images/projects', 'images/brand', 'images/placeholder']) if (fs.existsSync(path.join(REPO, d))) fs.cpSync(path.join(REPO, d), path.join(OUT, d), { recursive: true });
  fs.copyFileSync(path.join(REPO, 'favicon.ico'), path.join(OUT, 'favicon.ico'));
}
console.log(`built ${PREVIEW ? 'preview → _dev/out/preview' : 'live site → repo root'} (${Object.keys(files).length} files)`);
