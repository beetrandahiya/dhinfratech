// The shared rules for the home page photos (_dev/admin/shared/rules.mjs), used by both admins. Pure: no Worker,
// no GitHub, no files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { refOk, cleanHomePhotos, remapRefs, homeRefs, SECTION_KEYS, explainBuild } from '../../admin/shared/rules.mjs';

const photos = (slug, n) => Array.from({ length: n }, (_, i) => ({ file: `images/projects/${slug}/${slug}-${String(i + 1).padStart(2, '0')}`, w: 1600, h: 1067, sizes: [480, 960, 1600] }));
const PROJECTS = [{ slug: 'alpha', photos: photos('alpha', 3) }, { slug: 'beta', photos: photos('beta', 1) }, { slug: 'empty', photos: [] }];
const SITE = {
  name: 'X',
  heroSlides: [['alpha', 0]],
  placeholders: { 'villa-pool': { file: 'images/placeholder/villa-pool', w: 1920, h: 1280, sizes: [480, 960, 1920] }, interior: { file: 'images/placeholder/interior', w: 1920, h: 1306, sizes: [480, 960, 1920] } },
  hero: { _note: 'stock photos stand in', window: ['placeholder:villa-pool', ['alpha', 1]], pills: [['placeholder:villa-pool'], [['beta', 0]], []], extra: 1 },
  sectionPhotos: { industrial: ['alpha', 2], statement: 'placeholder:interior', later: ['beta', 0] },
};
const clean = (input, current = SITE) => { const errors = {}; const out = cleanHomePhotos(input, current, PROJECTS, errors); return { out, errors }; };

test('refOk: a known stock photo, or an existing project photo', () => {
  const ok = (r) => refOk(r, PROJECTS, SITE.placeholders);
  assert.equal(ok('placeholder:villa-pool'), true);
  assert.equal(ok(['alpha', 0]), true);
  assert.equal(ok(['alpha', 2]), true);
  for (const bad of ['placeholder:nope', 'placeholder:constructor', 'placeholder:__proto__', 'villa-pool', ['alpha', 3], ['alpha', -1], ['alpha', 1.5], ['alpha', '1'], ['empty', 0], ['nope', 0], ['Bad Slug', 0], ['alpha', 0, 1], ['alpha'], null, 7, {}]) assert.equal(ok(bad), false, JSON.stringify(bad));
});

test('cleanHomePhotos: valid lists are kept in order; other hero keys and unknown section keys stay untouched', () => {
  const input = { hero: { window: [['beta', 0], 'placeholder:interior', ['alpha', 0]], pills: [[['alpha', 2]], [], ['placeholder:villa-pool', ['beta', 0]]] }, sectionPhotos: { statement: ['alpha', 1], design: 'placeholder:villa-pool' } };
  const before = JSON.stringify(input);
  const { out, errors } = clean(input);
  assert.deepEqual(errors, {});
  assert.deepEqual(out.hero, { _note: 'stock photos stand in', window: [['beta', 0], 'placeholder:interior', ['alpha', 0]], pills: [[['alpha', 2]], [], ['placeholder:villa-pool', ['beta', 0]]], extra: 1 });
  assert.deepEqual(Object.keys(out.hero), Object.keys(SITE.hero), 'key order kept');
  // industrial was left out, so it goes (the page falls back); "later" is not a key this admin knows, so it stays.
  assert.deepEqual(out.sectionPhotos, { statement: ['alpha', 1], later: ['beta', 0], design: 'placeholder:villa-pool' });
  assert.equal(JSON.stringify(input), before, 'the input is not changed');
  assert.equal(SITE.hero.window.length, 2, 'the current settings are not changed');
});

test('cleanHomePhotos: only what is sent is changed; empty lists are fine (the page uses project covers)', () => {
  assert.deepEqual(clean({}).out, {}, 'no hero or sectionPhotos sent: nothing changes');
  assert.deepEqual(clean({ name: 'Y', heroSlides: [] }).out, {});
  const { out, errors } = clean({ hero: { window: [] }, sectionPhotos: {} });
  assert.deepEqual(errors, {});
  assert.deepEqual(out.hero.window, []);
  assert.deepEqual(out.hero.pills, SITE.hero.pills, 'pills not sent: kept');
  assert.deepEqual(out.sectionPhotos, { later: ['beta', 0] });
  assert.deepEqual(clean({ hero: { window: [['alpha', 0], ['alpha', 0], 'placeholder:interior', 'placeholder:interior'] } }).out.hero.window, [['alpha', 0], 'placeholder:interior'], 'repeats are dropped');
});

test('cleanHomePhotos: refuses missing photos, more than 8 in the window, anything but 3 headline lists of at most 4, unknown spots', () => {
  const all = [...PROJECTS[0].photos.map((_, i) => ['alpha', i]), ['beta', 0], 'placeholder:villa-pool', 'placeholder:interior'];
  const many = { ...SITE.placeholders };
  for (let k = 0; k < 9; k++) many[`p${k}`] = SITE.placeholders.interior;
  let errors = {};
  cleanHomePhotos({ hero: { window: Object.keys(many).slice(0, 9).map((k) => `placeholder:${k}`) } }, { ...SITE, placeholders: many }, PROJECTS, errors);
  assert.match(errors['hero.window'], /at most 8/);
  assert.match(clean({ hero: { window: [['alpha', 9]] } }).errors['hero.window'], /no longer exists/);
  assert.match(clean({ hero: { window: ['placeholder:gone'] } }).errors['hero.window'], /no longer exists/);
  assert.match(clean({ hero: { window: 'placeholder:villa-pool' } }).errors['hero.window'], /arrived damaged/);
  assert.match(clean({ hero: [] }).errors['hero.window'], /arrived damaged/);
  assert.match(clean({ hero: { pills: [[], []] } }).errors['hero.pills'], /exactly three/);
  assert.match(clean({ hero: { pills: [[], [], [], []] } }).errors['hero.pills'], /exactly three/);
  assert.match(clean({ hero: { pills: [all.slice(0, 5), [], []] } }).errors['hero.pills'], /at most 4 photos for “Homes”/);
  assert.match(clean({ hero: { pills: [[], [['nope', 0]], []] } }).errors['hero.pills'], /“Factories”/);
  assert.match(clean({ sectionPhotos: { homepage: ['alpha', 0] } }).errors.sectionPhotos, /no photo spot called “homepage”/);
  assert.match(clean({ sectionPhotos: { statement: ['alpha', 7] } }).errors['sectionPhotos.statement'], /no longer exists/);
  assert.match(clean({ sectionPhotos: ['alpha', 0] }).errors.sectionPhotos, /arrived damaged/);
  errors = {};
  cleanHomePhotos({ sectionPhotos: JSON.parse('{"__proto__": ["alpha", 0]}') }, SITE, PROJECTS, errors);
  assert.match(errors.sectionPhotos, /no photo spot/);
  assert.deepEqual(SECTION_KEYS, ['industrial', 'residential', 'interiors', 'infrastructure', 'renovation', 'design', 'statement', 'interiors-tile']);
});

test('remapRefs: losing the last hero slide is fine now; stock photos are never touched; no heroSlides key is added', () => {
  const next = PROJECTS.map((p) => (p.slug === 'alpha' ? { ...p, photos: p.photos.slice(1) } : p)); // alpha's photo 1 deleted
  const s = remapRefs(SITE, PROJECTS, next);
  assert.deepEqual(s.heroSlides, [], 'the last hero slide went, without an error');
  assert.deepEqual(s.hero.window, ['placeholder:villa-pool', ['alpha', 0]], 'photo 2 is now photo 1');
  assert.deepEqual(s.hero.pills, SITE.hero.pills);
  assert.deepEqual(s.sectionPhotos, { industrial: ['alpha', 1], statement: 'placeholder:interior', later: ['beta', 0] });
  const { heroSlides, ...noSlides } = SITE;
  const t = remapRefs(noSlides, PROJECTS, next);
  assert.equal('heroSlides' in t, false);
  assert.equal(remapRefs(SITE, PROJECTS, PROJECTS), null, 'nothing moved: no change');
});

test('homeRefs counts the project photos the home page points at (for the "home page photo" note)', () => {
  assert.deepEqual(homeRefs(SITE), [['alpha', 1], ['beta', 0], ['alpha', 2], ['beta', 0]]);
  assert.deepEqual(homeRefs({}), []);
  assert.deepEqual(homeRefs({ hero: { pills: 'x' }, sectionPhotos: [] }), []);
});

test('a home page without any photo gets a plain explanation if the page generator stops', () => {
  assert.match(explainBuild("TypeError: Cannot read properties of undefined (reading 'label')\n    at home (render.mjs:1:1)"), /needs at least one photo/);
});
