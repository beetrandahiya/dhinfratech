// Assembles the five hero pages from src/h*.html, adding the shared header bar, switcher and the section below.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const DIR = path.dirname(fileURLToPath(import.meta.url));
export const OPTIONS = [
  ['h1', 'Drawing to done'],
  ['h2', 'Fly through the name'],
  ['h3', 'It builds itself'],
  ['h4', 'The gable window'],
  ['h5', 'Spec-sheet cinema'],
];
const UP = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>';
const MENU = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 8h16"/><path d="M4 16h16"/></svg>';
const bar = (dark) => `<header class="bar${dark ? ' dark' : ''}"><a class="brand" href="index.html"><img src="assets/img/mark-gold.png" alt="" width="24" height="27">Dream Heights <span>Infratech</span></a>
<nav aria-label="Main"><a href="#">Projects</a><a href="#">Services</a><a href="#">Gallery</a><a href="#">About</a><a href="#">Contact</a></nav>
<a class="cta" href="#">Get an estimate <i>${UP}</i></a><button class="burger" type="button" aria-label="Menu">${MENU}</button></header>`;
const sw = (i) => {
  const prev = OPTIONS[(i + OPTIONS.length - 1) % OPTIONS.length][0], next = OPTIONS[(i + 1) % OPTIONS.length][0];
  return `<nav class="switch" aria-label="Hero options"><a href="${prev}.html" aria-label="Previous option">&larr;</a><span class="now" title="${OPTIONS[i][1]}"><b>${i + 1}/5</b><em>${OPTIONS[i][1]}</em></span><a href="${next}.html" aria-label="Next option">&rarr;</a><a class="all" href="index.html" aria-label="All options" title="All options"><svg class="ic" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg></a></nav>`;
};
const after = `<section class="after" aria-label="What comes next on the page"><div class="card"><h2>The rest of the page <span>carries the same character.</span></h2><p>Under the hero sit the project cards, numbers, services and contact blocks you have already seen. Once you pick a hero, they get restyled to match it.</p></div>
<div class="row"><div class="gold"><span>Handed over</span><b>7</b></div><div class="ink"><span>Largest contract</span><b>₹2.5 cr</b></div><div><span>Largest building</span><b>1,00,000+</b></div></div></section>`;
OPTIONS.forEach(([id, name], i) => {
  let s = fs.readFileSync(path.join(DIR, 'src', id + '.html'), 'utf8');
  s = s.replace('<!--BAR-->', bar(s.includes('data-bar="dark"'))).replace('<!--BAR-DARK-->', bar(true)).replace('<!--SWITCH-->', sw(i)).replace('<!--AFTER-->', after).replaceAll('<!--UP-->', UP);
  fs.writeFileSync(path.join(DIR, 'out', id + '.html'), s);
});
console.log('built', OPTIONS.length, 'hero pages');

// Overview page + inline the shared CSS and fonts into every page, so each file is self-contained.
const UPI = UP.replace('class="ic"', 'class="ic"');
const INFO = [
  { wow: 'The architect’s drawing turns into the real building in front of you.', how: ['A white line drawing of the building sketches itself on a blueprint grid', 'A gold divider sweeps across and reveals the finished photo underneath', 'Drag it either way; the stages Drawing, Foundation, Structure and Finishing light up with a live "% built"'], best: 'Showing that you take a job from the first line on paper to handover.', needs: 'One strong photo of a finished building. The drawing is generated from the photo automatically, so any project can be the hero.', refs: ['Massif (drag to build)', 'Architecture sketch boards', 'PLANETVISION blueprint panel'], shot: 't1' },
  { wow: 'Your name in giant letters with a building inside them. Scroll and you fly through the "I" into the photo.', how: ['Gold outlines draw DREAM HEIGHTS, then the photo fills the letters', 'Scrolling zooms through a letter until the photo fills the whole screen', '"Built to stay." and the buttons arrive over the photo'], best: 'Brand presence. It feels like an award-winning site.', needs: 'One dramatic exterior photo; dusk or night shots with lights on work best.', refs: ['auren', 'baraka', 'High Haven'], shot: 't2', alt: 't2b' },
  { wow: 'A tower assembles itself floor by floor while a crane swings overhead.', how: ['Drawn live in the browser, no photo needed: columns rise, slabs drop, glass goes on', 'Floor and height counters tick up like a lift display', 'It tilts with the mouse; labels with real numbers pop up when it finishes'], best: 'The "Dream Heights" name, and it works today with zero photos.', needs: 'Nothing.', refs: ['HAVN isometric city', 'Aether floating island', '3D block concepts'], shot: 't3' },
  { wow: 'Photos inside the headline, and a house-shaped window that grows to fill the screen.', how: ['The words rise in while small photo pills cycle inside the sentence', 'A roof-gable window shows projects, with a rotating gold badge', 'Scroll and the gable opens into a full-screen photo with the closing line'], best: 'Warmth. Homes and families, premium but friendly.', needs: 'Six to nine good photos across homes, factories and interiors.', refs: ['Factura (arch window)', 'MOD-7 (notched photo)', 'Sway Estates'], shot: 't4', alt: 't4b' },
  { wow: 'Full-screen projects, names in giant letters, and a spec sheet that draws itself.', how: ['Every 7 seconds the photo wipes to the next project and the name rolls in letter by letter', 'A black panel sketches an elevation of the building and shows its size', 'Real status, dates and contract value, plus a next-project card with a countdown ring'], best: 'The luxury-builder look Indian clients already know. Shows real scale and money.', needs: 'Four to six great photos of featured projects.', refs: ['PLANETVISION', 'Guardians of Capital', 'Infinite precision of living'], shot: 't5' },
];
const optHtml = OPTIONS.map(([id, name], i) => { const o = INFO[i]; return `<article class="card opt" aria-label="Option ${i + 1}">
<a class="shot" href="${id}.html"><img src="assets/shots/${o.shot}.webp" alt="Option ${i + 1}, ${name}" loading="${i ? 'lazy' : 'eager'}" width="1200" height="750">${o.alt ? `<span class="alt"><img src="assets/shots/${o.alt}.webp" alt="" loading="lazy"></span>` : ''}<span class="play">Open full screen <i>${UP}</i></span></a>
<div class="txt"><div class="num"><b>0${i + 1}</b><span class="label">Option ${i + 1} of 5</span></div><h2>${name}</h2><p class="wow">${o.wow}</p><ul>${o.how.map((h) => `<li>${h}</li>`).join('')}</ul>
<dl class="meta" style="margin:0"><div><dt>Best for</dt><dd>${o.best}</dd></div><div><dt>Needs from you</dt><dd>${o.needs}</dd></div></dl>
<div><span class="label" style="display:block;margin-bottom:10px">Inspired by, on Dribbble</span><div class="refs">${o.refs.map((r, k) => `<figure><img src="assets/refs/${id}-${k}.webp" alt="${r}" loading="lazy"><figcaption>${r}</figcaption></figure>`).join('')}</div></div>
<div><a class="btn btn-ink" href="${id}.html">Open option ${i + 1} <i>${UP}</i></a></div></div></article>`; }).join('\n');
fs.writeFileSync(path.join(DIR, 'out', 'index.html'), fs.readFileSync(path.join(DIR, 'src', 'index.html'), 'utf8').replace('<!--OPTIONS-->', optHtml));
const fontData = (f) => 'data:font/woff2;base64,' + fs.readFileSync(path.join(DIR, 'assets', f)).toString('base64');
const BASE = fs.readFileSync(path.join(DIR, 'assets', 'base.css'), 'utf8').replace(/url\((fonts\/[^)]+)\)/g, (m, f) => `url(${fontData(f)})`);
for (const f of ['index.html', ...OPTIONS.map(([id]) => id + '.html')]) {
  const p = path.join(DIR, 'out', f);
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('<link rel="stylesheet" href="assets/base.css">', `<style>${BASE}</style>`));
}
console.log('overview + inlined css');
