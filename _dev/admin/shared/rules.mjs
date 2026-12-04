// Dream Heights admin — the rules both admins follow: the local one (_dev/admin/server.mjs, Node) and the
// online one (_dev/admin-cloud, a Cloudflare Worker). Plain JavaScript: no Node, browser or Worker APIs.
// Everything here is pure: data in, data out, or a UserError with a plain-language message.

export const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const CATEGORIES = ['industrial', 'residential', 'interiors', 'infrastructure'];
export const STAGES = ['site', 'construction', 'finished'];
export const MAX_W = 1600;
export const OG = { w: 1200, h: 630 };
export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
export const IMAGE_TYPES = ['image/webp', 'image/jpeg', 'image/png'];
export const DATA_FILES = { projects: '_dev/data/projects.json', site: '_dev/data/site.json' };
// The only folders an admin may write to. Generated pages are written by the page renderer, not from requests.
export const WRITABLE = ['images/', '_dev/data/'];
export const LOGO_PATH = /^images\/clients\/[a-z0-9][a-z0-9._-]*\.(webp|png|jpe?g|svg)$/i;
export const PROJECT_KEYS = ['slug', 'title', 'client', 'clientLogo', 'categories', 'town', 'state', 'status', 'start', 'end', 'scope', 'size', 'units', 'value', 'architect', 'summary', 'description', 'featured', 'sizePlus', 'photos', 'testimonial'];

/* ---------- errors with plain-language messages ---------- */
export class UserError extends Error {
  constructor(status, message, extra = {}) { super(message); this.status = status; Object.assign(this, extra); }
}
export const fail = (status, message, extra) => { throw new UserError(status, message, extra); };
export const RELOAD = 'Reload the admin page (press F5) and try again.';

export function needSlug(s, what = 'web address') {
  if (typeof s !== 'string' || !SLUG.test(s) || s.length > 80) fail(400, `The ${what} "${String(s ?? '').slice(0, 80)}" isn't valid.`, { fix: 'Use only lowercase letters, numbers and single dashes, like royal-green-homes.' });
  return s;
}

// A repo-relative path with no tricks: no "..", no hidden or empty parts, no backslashes, not absolute,
// and starting with the given folder. Both admins check every path they touch with this.
export function checkRepoPath(p, mustStartWith = '') {
  const s = String(p ?? '');
  const parts = s.split('/');
  if (parts.includes('..')) fail(400, 'That file path points outside the website folder.', { fix: RELOAD });
  if (!s || s.length > 300 || /[\0\\]/.test(s) || s.startsWith('/') || /^[a-z]:/i.test(s) || !s.startsWith(mustStartWith)
    || parts.some((x) => !x || x === '.' || x.startsWith('.'))) fail(400, 'That file path is not allowed.', { fix: RELOAD });
  return s;
}
export const isWritable = (p) => WRITABLE.some((w) => p.startsWith(w));

export const photoBase = (slug, n) => `images/projects/${slug}/${slug}-${String(n).padStart(2, '0')}`;
export const ogFile = (slug) => `images/og/${slug}.jpg`;
export const sizesFor = (w) => [480, 960].filter((s) => s < w).concat(Math.min(w, MAX_W));
export const coverOf = (p) => p.photos.find((x) => x.cover) || p.photos[0] || null;
export function setCover(photos, file) { for (const ph of photos) { delete ph.cover; if (ph.file === file) ph.cover = true; } }
const baseName = (f) => String(f).split('/').pop();

// Next free photo number for a project, looking at both the data and the files already in its folder.
export function nextPhotoNumber(p, namesInFolder = []) {
  const re = new RegExp(`^${p.slug}-(\\d+)(?:-\\d+\\.webp)?$`);
  let max = 0;
  for (const ph of p.photos) { const m = baseName(ph.file).match(re); if (m) max = Math.max(max, +m[1]); }
  for (const f of namesInFolder) { const m = baseName(f).match(re); if (m) max = Math.max(max, +m[1]); }
  return max + 1;
}

// Renaming a project renumbers its photo files 01, 02, … in their current order.
export function renamedPhotos(p, newSlug) {
  const renamed = new Map();
  const moves = [];
  const photos = p.photos.map((ph, i) => {
    const file = photoBase(newSlug, i + 1);
    renamed.set(ph.file, file);
    ph.sizes.forEach((w) => moves.push([`${ph.file}-${w}.webp`, `${file}-${w}.webp`]));
    return { ...ph, file };
  });
  return { photos, renamed, moves };
}

/* ---------- data files ---------- */
// Same format as the files in the repo: 1-space indent, real UTF-8 (₹, é). A trailing newline is kept if the file had one.
export const toJSON = (data, previousText = '') => JSON.stringify(data, null, 1) + (String(previousText).endsWith('\n') ? '\n' : '');
// A short fingerprint of a project or the site settings, so the online admin can tell if someone else changed it meanwhile.
export function versionOf(value) {
  const s = JSON.stringify(value ?? null);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
export function versionsOf(projects, site) {
  return { site: versionOf(site), projects: Object.fromEntries(projects.map((p) => [p.slug, versionOf(p)])) };
}

/* ---------- picture headers (the browser does the resizing; the admins check what arrives) ---------- */
const u16le = (b, i) => b[i] | (b[i + 1] << 8);
const u24le = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32le = (b, i) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const u16be = (b, i) => (b[i] << 8) | b[i + 1];
const u32be = (b, i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));
export function webpSize(b) {
  if (!b || b.length < 30 || ascii(b, 0, 4) !== 'RIFF' || ascii(b, 8, 4) !== 'WEBP') return null;
  const kind = ascii(b, 12, 4);
  if (kind === 'VP8 ' && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a) return { w: u16le(b, 26) & 0x3fff, h: u16le(b, 28) & 0x3fff };
  if (kind === 'VP8L' && b[20] === 0x2f) { const v = u32le(b, 21); return { w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1 }; }
  if (kind === 'VP8X') return { w: 1 + u24le(b, 24), h: 1 + u24le(b, 27) };
  return null;
}
export function jpegSize(b) {
  if (!b || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; }
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: u16be(b, i + 5), w: u16be(b, i + 7) };
    i += 2 + u16be(b, i + 2);
  }
  return null;
}
export function pngSize(b) {
  if (!b || b.length < 24 || b[0] !== 0x89 || ascii(b, 1, 3) !== 'PNG' || ascii(b, 12, 4) !== 'IHDR') return null;
  return { w: u32be(b, 16), h: u32be(b, 20) };
}
// WebP, JPEG or PNG only. Returns { type, w, h } or null.
export function sniffImage(b) {
  let d;
  if ((d = webpSize(b))) return { type: 'image/webp', ...d };
  if ((d = jpegSize(b))) return { type: 'image/jpeg', ...d };
  if ((d = pngSize(b))) return { type: 'image/png', ...d };
  return null;
}

// A processed photo: its width and height, and the versions it must come in.
export function photoSizes(w, h, keys) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 16 || h < 16 || w > MAX_W || h > 10000) fail(400, `The processed photo has an unexpected size (${w}×${h}).`, { fix: RELOAD });
  const sizes = sizesFor(w);
  const got = keys.map(Number).sort((a, b) => a - b);
  if (got.join() !== sizes.join()) fail(400, `Expected versions ${sizes.join(', ')} px wide, but got ${got.join(', ') || 'none'}.`, { fix: RELOAD });
  return sizes;
}
// Every browser can make WebP pictures in the admin page (Safari with the built-in encoder in vendor/), so a picture
// that isn't WebP means the page is out of date or something went wrong on the way.
export const NOT_WEBP_FIX = 'Reload the admin page (press F5) and add the picture again. If it keeps happening, try another browser, like Google Chrome.';
// d: the WebP picture's real size ({ w, h }), or null if it isn't a WebP picture.
export function checkVariant(s, w, h, d) {
  if (!d) fail(400, 'A processed photo arrived but is not a WebP picture.', { fix: NOT_WEBP_FIX });
  if (d.w !== s || Math.abs(d.h - Math.round((h * s) / w)) > 2 || (s === w && d.h !== h)) fail(400, `A processed photo is ${d.w}×${d.h}, which doesn't match the expected ${s} px width.`, { fix: RELOAD });
}
// d: the share image's real size, or null if it isn't a JPEG.
export function checkOg(d) {
  if (!d) fail(400, 'The share image (for WhatsApp/Facebook previews) was missing or not a JPEG.', { fix: RELOAD });
  if (d.w !== OG.w || d.h !== OG.h) fail(400, `The share image is ${d.w}×${d.h}; it must be ${OG.w}×${OG.h}.`, { fix: RELOAD });
}
export function checkLogo(d) {
  if (!d) fail(400, 'The processed logo is not a WebP picture.', { fix: NOT_WEBP_FIX });
  if (d.w > 1000 || d.h > 1000) fail(400, 'The processed logo is larger than expected.', { fix: RELOAD });
}

/* ---------- validating a project ---------- */
export const text = (v, max) => { if (v === null || v === undefined) return null; const s = String(v).replace(/\s+/g, ' ').trim(); return s ? s.slice(0, max) : null; };
export const para = (v, max) => { const s = String(v ?? '').replace(/[ \t]+/g, ' ').trim(); return s.slice(0, max); };
export function wholeNumber(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s₹]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : NaN;
}

// logoExists(path) says whether a client logo file is in the repo.
export function cleanProject(input, errors, { logoExists = () => false } = {}) {
  const f = input && typeof input === 'object' ? input : {};
  const out = {};
  out.title = text(f.title, 120);
  if (!out.title) errors.title = 'Give the project a name.';
  out.slug = typeof f.slug === 'string' ? f.slug.trim() : '';
  if (!SLUG.test(out.slug) || out.slug.length > 80) errors.slug = 'Use only lowercase letters, numbers and single dashes, like royal-green-homes.';
  out.client = text(f.client, 120);
  out.clientLogo = text(f.clientLogo, 200);
  if (out.clientLogo && (!LOGO_PATH.test(out.clientLogo) || !logoExists(out.clientLogo))) errors.clientLogo = 'That logo file was not found. Pick one from the list or upload it again.';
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

// Picking a home-page position that's taken moves that project (and any right behind it) down one place.
export function makeRoomForFeatured(projects, self, n) {
  const moved = [];
  if (!n) return moved;
  let at = n;
  for (const o of projects.filter((p) => p !== self && p.featured && p.featured >= n).sort((a, b) => a.featured - b.featured)) {
    if (o.featured > at) break;
    o.featured = at + 1; at = o.featured; moved.push(`${o.title} moved to home-page position ${o.featured}.`);
  }
  return moved;
}

// site.json points at photos as ["project-slug", photoIndex] in heroSlides, hero.window, hero.pills and
// sectionPhotos. When photos move, are renamed or deleted, keep every pointer on the same picture.
// A pointer to a deleted photo is dropped (the page renderer then falls back to another photo).
// Anything that isn't a photo pointer, like "placeholder:villa-pool", is left exactly as it is.
// heroSlides is only a fallback for the page renderer now; it is kept up to date but may become empty.
// Returns the new site settings, or null if nothing changed.
export function remapRefs(site, oldProjects, newProjects, renamed = new Map()) {
  const oldBy = new Map(oldProjects.map((p) => [p.slug, p]));
  const where = new Map();
  newProjects.forEach((p) => p.photos.forEach((ph, i) => where.set(ph.file, [p.slug, i])));
  const locate = (r) => {
    const ph = Array.isArray(r) ? oldBy.get(r[0])?.photos?.[r[1]] : null;
    return ph ? where.get(renamed.get(ph.file) || ph.file) || null : undefined; // undefined: wasn't pointing at a photo before
  };
  const next = { ...site };
  if (Array.isArray(site.heroSlides)) {
    const slides = [];
    for (const s of site.heroSlides) {
      const loc = locate(s);
      if (loc && !slides.some(([a, b]) => a === loc[0] && b === loc[1])) slides.push(loc);
    }
    next.heroSlides = slides;
  }
  const follow = (r) => { const loc = locate(r); return loc === undefined ? r : loc; };
  const list = (a) => (Array.isArray(a) ? a.map(follow).filter((r) => r !== null) : a);
  if (site.hero && typeof site.hero === 'object' && !Array.isArray(site.hero)) {
    next.hero = { ...site.hero };
    if (Array.isArray(site.hero.window)) next.hero.window = list(site.hero.window);
    if (Array.isArray(site.hero.pills)) next.hero.pills = site.hero.pills.map(list);
  }
  if (site.sectionPhotos && typeof site.sectionPhotos === 'object' && !Array.isArray(site.sectionPhotos)) {
    next.sectionPhotos = {};
    for (const [k, r] of Object.entries(site.sectionPhotos)) { const n = follow(r); if (n !== null) next.sectionPhotos[k] = n; }
  }
  return JSON.stringify(next) === JSON.stringify(site) ? null : next;
}

/* ---------- home page photos (site.json: hero.window, hero.pills, sectionPhotos) ---------- */
// A photo reference is "placeholder:<name>" (a stock photo listed in site.placeholders) or ["project-slug", photoIndex].
export const SECTION_KEYS = ['industrial', 'residential', 'interiors', 'infrastructure', 'renovation', 'design', 'statement', 'interiors-tile'];
export const HOME_LIMITS = { window: 8, pills: 3, perPill: 4 };
const PILL_NAMES = ['Homes', 'Factories', 'Interiors'];
export const isStockRef = (r) => typeof r === 'string' && r.startsWith('placeholder:');
const objectOrNull = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
// Does this reference point at a photo that exists?
export function refOk(r, projects, placeholders) {
  if (typeof r === 'string') return isStockRef(r) && Object.hasOwn(objectOrNull(placeholders) || {}, r.slice(12));
  if (!Array.isArray(r) || r.length !== 2) return false;
  const [slug, i] = r;
  if (typeof slug !== 'string' || !SLUG.test(slug) || !Number.isInteger(i) || i < 0) return false;
  const p = projects.find((x) => x.slug === slug);
  return !!p && Array.isArray(p.photos) && i < p.photos.length;
}
// Every project photo the home page points at (stock photos left out).
export function homeRefs(site) {
  const hero = objectOrNull(site?.hero) || {};
  const all = [...(Array.isArray(hero.window) ? hero.window : []), ...(Array.isArray(hero.pills) ? hero.pills.flatMap((p) => (Array.isArray(p) ? p : [])) : []), ...Object.values(objectOrNull(site?.sectionPhotos) || {})];
  return all.filter((r) => Array.isArray(r));
}
// The "Home page photos" part of the site settings form. Only what is sent is changed: a request without
// `hero` or `sectionPhotos` leaves them as they are. Other keys inside hero (like _note), and section photo keys
// this admin doesn't know about, are kept untouched. Lists may be empty: the page renderer then uses project covers.
export function cleanHomePhotos(input, current, projects, errors) {
  const f = objectOrNull(input) || {};
  const placeholders = objectOrNull(current.placeholders) || {};
  const out = {};
  const copy = (r) => (typeof r === 'string' ? r : [r[0], r[1]]);
  const list = (v, max, key, where) => {
    if (!Array.isArray(v)) { errors[key] = `The photos ${where} arrived damaged. ${RELOAD}`; return []; }
    const clean = [];
    for (const r of v) {
      if (!refOk(r, projects, placeholders)) { errors[key] ||= `One of the photos ${where} no longer exists. Remove it and pick again.`; continue; }
      if (!clean.some((x) => JSON.stringify(x) === JSON.stringify(r))) clean.push(copy(r));
    }
    if (clean.length > max) errors[key] = `Use at most ${max} photos ${where}.`;
    return clean;
  };
  if (f.hero !== undefined) {
    const h = objectOrNull(f.hero);
    const hero = { ...(objectOrNull(current.hero) || {}) };
    if (!h) errors['hero.window'] = `The home page photos arrived damaged. ${RELOAD}`;
    else {
      if (h.window !== undefined) hero.window = list(h.window, HOME_LIMITS.window, 'hero.window', 'in the big house window');
      if (h.pills !== undefined) {
        if (!Array.isArray(h.pills) || h.pills.length !== HOME_LIMITS.pills) errors['hero.pills'] = `The headline needs exactly three groups of photos (${PILL_NAMES.join(', ')}). ${RELOAD}`;
        else hero.pills = h.pills.map((p, i) => list(p, HOME_LIMITS.perPill, 'hero.pills', `for “${PILL_NAMES[i]}” in the headline`));
      }
    }
    out.hero = hero;
  }
  if (f.sectionPhotos !== undefined) {
    const s = objectOrNull(f.sectionPhotos);
    if (!s) errors.sectionPhotos = `The section photos arrived damaged. ${RELOAD}`;
    else {
      const unknown = Object.keys(s).filter((k) => !SECTION_KEYS.includes(k));
      if (unknown.length) errors.sectionPhotos = `The website has no photo spot called “${unknown[0].slice(0, 40)}”. ${RELOAD}`;
      const cur = objectOrNull(current.sectionPhotos) || {};
      const pick = (k) => {
        const r = Object.hasOwn(s, k) ? s[k] : null;
        if (r === null || r === undefined) return undefined; // no photo chosen: the page picks a project cover
        if (!refOk(r, projects, placeholders)) { errors[`sectionPhotos.${k}`] = 'This photo no longer exists. Pick another one, or clear it.'; return undefined; }
        return copy(r);
      };
      const next = {};
      for (const k of Object.keys(cur)) {
        if (!SECTION_KEYS.includes(k)) { next[k] = cur[k]; continue; }
        const r = pick(k);
        if (r !== undefined) next[k] = r;
      }
      for (const k of SECTION_KEYS) if (!Object.hasOwn(cur, k)) { const r = pick(k); if (r !== undefined) next[k] = r; }
      out.sectionPhotos = next;
    }
  }
  return out;
}

/* ---------- validating the site settings ---------- */
const URL_RE = /^https?:\/\/[^\s/$.?#].[^\s]*$/i;
export function cleanSite(input, current, errors, year = new Date().getFullYear()) {
  const f = input && typeof input === 'object' ? input : {};
  const a = f.address && typeof f.address === 'object' ? f.address : {};
  const so = f.social && typeof f.social === 'object' ? f.social : {};
  const req = (key, v, msg) => { if (!v) errors[key] = msg; return v; };
  const url = (key, v, optional = true) => { const s = text(v, 500); if (!s) { if (!optional) errors[key] = 'Paste the full web address, starting with https://'; return null; } if (!URL_RE.test(s)) errors[key] = 'This should be a full web address starting with https://'; return s; };
  const out = { ...current }; // keys the form doesn't show (heroSlides, placeholders, …) are kept as they are; home page photos: cleanHomePhotos
  out.name = req('name', text(f.name, 80), 'Enter the company name.');
  out.shortName = req('shortName', text(f.shortName, 40), 'Enter a short name, for example Dream Heights.');
  out.legalName = text(f.legalName, 120);
  const founded = wholeNumber(f.founded);
  if (Number.isNaN(founded) || (founded !== null && (founded < 1900 || founded > year))) errors.founded = 'Enter the year the company started, like 2016.';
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

/* ---------- consistency check: data vs files ---------- */
// has(path) says whether a file exists; list(folder) returns the file names in a folder ([] if none).
export function findProblems(projects, { has, list }) {
  const problems = [];
  const known = new Set();
  for (const p of projects) {
    known.add(p.slug);
    const want = new Set();
    for (const ph of p.photos) for (const w of ph.sizes || []) {
      const f = `${ph.file}-${w}.webp`;
      want.add(baseName(f));
      if (!has(f)) problems.push(`${p.title}: the photo file ${f} is missing.`);
    }
    if (p.photos.filter((x) => x.cover).length > 1) problems.push(`${p.title}: more than one photo is marked as the cover.`);
    if (p.photos.length && !has(ogFile(p.slug))) problems.push(`${p.title}: the share image ${ogFile(p.slug)} is missing. Choose the cover photo again to make it.`);
    for (const f of list(`images/projects/${p.slug}`)) if (!want.has(f)) problems.push(`${p.title}: images/projects/${p.slug}/${f} is on disk but not used by any photo.`);
  }
  for (const d of list('images/projects')) if (!known.has(d)) problems.push(`The folder images/projects/${d} doesn't belong to any project.`);
  return problems;
}
export const logosFrom = (names) => names.filter((f) => /\.(webp|png|jpe?g|svg)$/i.test(f)).sort().map((f) => `images/clients/${f}`);

/* ---------- the page generator ---------- */
// Photos and projects the page generator source refers to by name ("fixed spots"), read from its source text.
export function fixedRefsFrom(src) {
  const photos = [...new Set([...src.matchAll(/\[\s*'([a-z0-9-]+)'\s*,\s*(\d+)\s*\]/g)].map((m) => `${m[1]}:${m[2]}`))].map((k) => { const [s, i] = k.split(':'); return [s, +i]; });
  const slugs = [...new Set([...src.matchAll(/bySlug\[\s*'([a-z0-9-]+)'\s*\]/g)].map((m) => m[1]))];
  return { photos, slugs };
}
export function explainBuild(output) {
  const line = output.split('\n').find((l) => /Error|error:/.test(l)) || output.split('\n').filter(Boolean).pop() || 'no message';
  const hints = [
    [/reading 'slug'/, 'The page generator uses this project by its web address in a fixed spot on the home page. Keep this project and its web address as they are, or ask your developer to update the page generator first.'],
    [/reading 'size'/, 'The home page shows the largest building, so at least one project needs a built-up area in square feet.'],
    [/reading 'value'/, 'The home page shows the largest contract, so at least one project needs a contract value.'],
    [/reading 'name'/, 'Every project needs at least one type of work ticked.'],
    [/reading '(p|label)'\)/, 'The home page needs at least one photo: add photos to a project, or choose some in Site settings under Home page photos.'],
  ];
  const hint = hints.find(([re]) => re.test(output));
  return `${hint ? hint[1] + ' ' : ''}The page generator stopped with: ${line.trim()}`;
}
