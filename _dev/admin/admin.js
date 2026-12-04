/* Dream Heights admin — plain JavaScript. The only libraries are loaded on demand: the WebP encoder in vendor/ (for
   browsers that can't make WebP pictures, like Safari on iPhone and iPad) and heic2any (for HEIC photos).
   Two modes, one page: on the laptop it talks to server.mjs (local mode); online it talks to the Cloudflare Worker
   in _dev/admin-cloud (cloud mode), where every save is a commit that goes live by itself. The page knows which
   from <html data-mode="cloud"> (added when the online admin is built) and from /api/data's "mode". */
(() => {
  'use strict';

  const HEIC_URL = 'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js';
  const MAX_W = 1600;
  const CATS = {
    industrial: ['Industrial', 'Factories, plants, office blocks inside plants'],
    residential: ['Residential', 'Flats, villas, housing'],
    interiors: ['Commercial & interiors', 'Cafés, offices, receptions'],
    infrastructure: ['Water & infrastructure', 'Rainwater harvesting, drainage, site works'],
  };
  const STAGES = { site: 'Bare site', construction: 'During construction', finished: 'Finished' };

  /* ---------- small helpers ---------- */
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  const S = { projects: [], site: null, logos: [], problems: [], fixed: { photos: [], slugs: [] }, dryRun: false, log: [], mode: document.documentElement.dataset.mode === 'cloud' ? 'cloud' : 'local', user: null, versions: null, liveUrl: '' };
  const cloud = () => S.mode === 'cloud';
  try { S.log = JSON.parse(sessionStorage.getItem('dh-admin-log') || '[]'); } catch { /* private window */ }
  let dirtyCheck = null;
  let current = '';

  const ICONS = {
    up: '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    left: '<path d="m15 18-6-6 6-6"/>',
    right: '<path d="m9 18 6-6-6-6"/>',
    trash: '<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="m19 6-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>',
    star: '<path d="m12 2 3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z"/>',
    upload: '<path d="M12 16V4"/><path d="m6 10 6-6 6 6"/><path d="M4 20h16"/>',
    grip: '<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>',
    alert: '<circle cx="12" cy="12" r="10"/><path d="M12 7v6"/><path d="M12 17h.01"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
    chevUp: '<path d="m18 15-6-6-6 6"/>',
    chevDown: '<path d="m6 9 6 6 6-6"/>',
  };
  const ic = (k) => `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k]}</svg>`;
  const ring = (k = 'up') => `<span class="ring">${ic(k)}</span>`;

  // Same formatting as the public site (build.mjs).
  const inr = (v) => { if (!v) return ''; if (v >= 1e7) return `₹${+(v / 1e7).toFixed(2)} crore`; if (v >= 1e5) return `₹${+(v / 1e5).toFixed(2)} lakh`; return `₹${v.toLocaleString('en-IN')}`; };
  const place = (p) => (p.town === p.state || !p.state ? p.town : `${p.town}, ${p.state}`);
  const coverOf = (p) => p.photos.find((x) => x.cover) || p.photos[0] || null;
  const pickSize = (sizes, want) => sizes.reduce((best, w) => (w >= want && (best < want || w < best) ? w : best), sizes[0]);
  const thumbSrc = (ph, want = 480) => `/${ph.file}-${pickSize(ph.sizes, want)}.webp`;
  const largestSrc = (ph) => `/${ph.file}-${ph.sizes[ph.sizes.length - 1]}.webp`;
  const bySlug = (slug) => S.projects.find((p) => p.slug === slug);
  const slugify = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');
  const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
  function parseNumber(s) {
    const t = String(s ?? '').replace(/[,\s]/g, '');
    if (!t) return null;
    return /^\d+(\.\d+)?$/.test(t) ? Math.round(Number(t)) : NaN;
  }
  // Accepts 2500000, 25,00,000, ₹25 lakh, 2.5 crore, 2.5cr, 25L, 40k
  function parseINR(s) {
    let t = String(s ?? '').toLowerCase().replace(/[,\s]/g, '').replace(/^(₹|rs\.?|inr)/, '').replace(/\/-$/, '');
    if (!t) return null;
    const m = t.match(/^(\d+(?:\.\d+)?)(crores?|cr|lakhs?|lacs?|lac|l|k|thousand)?$/);
    if (!m) return NaN;
    const mult = !m[2] ? 1 : /^c/.test(m[2]) ? 1e7 : /^l/.test(m[2]) ? 1e5 : 1e3;
    t = Math.round(parseFloat(m[1]) * mult);
    return t > 0 ? t : NaN;
  }
  const sizesFor = (w) => [480, 960].filter((s) => s < w).concat(Math.min(w, MAX_W));

  /* ---------- talking to the server ---------- */
  async function api(path, body) {
    let res;
    try {
      res = await fetch(path, body === undefined ? { cache: 'no-store', redirect: 'manual' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual' });
    } catch {
      throw Object.assign(cloud() ? new Error("Couldn't reach the online admin, so nothing was saved.") : new Error("The admin isn't running any more, so nothing could be saved."), {
        fix: cloud() ? 'Check the internet connection and try again. If the page was open for a long time, your sign-in may have run out: reload the page (press F5) and sign in again.' : 'In the terminal (black window), run npm run admin again, then reload this page.',
      });
    }
    // Online, an expired sign-in shows up as a redirect to the Cloudflare sign-in page instead of an answer.
    if (res.type === 'opaqueredirect' || (cloud() && [401, 403].includes(res.status) && !/json/.test(res.headers.get('content-type') || ''))) {
      throw Object.assign(new Error('Your sign-in has run out, so nothing was saved.'), { fix: 'Copy anything you typed that you want to keep, then reload the page (press F5) and sign in again with your email code.', status: 401 });
    }
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || !data || data.ok === false) {
      throw Object.assign(new Error(data?.error || `The admin answered with an error (${res.status}).`), { fix: data?.fix, fields: data?.fields, details: data?.details, status: res.status });
    }
    return data;
  }
  function absorb(r) {
    if (r.versions) S.versions = r.versions;
    if (r.projects) S.projects = r.projects;
    if (r.site) S.site = r.site;
    if (r.problems) S.problems = r.problems;
    if (r.logos) S.logos = r.logos;
    refreshPublishCount();
  }
  async function load() {
    const r = await api('/api/data');
    absorb(r);
    S.fixed = r.fixed || S.fixed;
    S.dryRun = !!r.dryRun;
    S.mode = r.mode === 'cloud' ? 'cloud' : 'local';
    S.user = r.user || null;
    S.liveUrl = r.liveUrl || '';
    S.rendererCurrent = r.rendererCurrent !== false;
    S.logoutUrl = r.logoutUrl || '/cdn-cgi/access/logout';
  }
  /* ---------- online (cloud) mode ---------- */
  const liveBase = () => String(S.liveUrl || S.site?.url || '').replace(/\/+$/, '');
  const liveLink = (p = '') => `${liveBase()}/${p}`;
  const liveHost = () => { try { return new URL(liveBase()).host.replace(/^www\./, ''); } catch { return 'the live site'; } };
  const liveMessage = (r) => `Saved. Live on ${liveHost()} in about ${r?.pagesBy === 'github' ? 'two minutes' : 'a minute'}.`;
  // Pictures go up one by one as git blobs; a save then refers to them by id (with a signed ticket).
  async function uploadBlob(kind, data) { const r = await api('/api/blobs', { kind, data }); return { sha: r.sha, ticket: r.ticket }; }
  const ogField = async (blob) => { const data = await b64(blob); return cloud() ? uploadBlob('og', data) : data; };
  // After a change: on the laptop, "Changes saved" and the rebuild summary; online, "Saved. Live in about a minute" and a link to the commit.
  function done(title, r) {
    if (!cloud()) { toast(title, summary(r)); return; }
    if (r.unchanged) { toast('Nothing to save', 'The live site already has exactly this.'); return; }
    toast(liveMessage(r), [title, ...(r.notes || [])].join(' · '), r.commit?.url ? { href: r.commit.url, text: 'See the change on GitHub' } : null);
  }
  function setupChrome() {
    if (!cloud()) return;
    const who = $('.local-tag, .who');
    if (who) {
      who.className = 'who';
      who.removeAttribute('title');
      const email = S.user?.email;
      who.innerHTML = `${email ? `<span class="who-email" title="Signed in as ${esc(email)}">${esc(email)}</span>` : ''}<a class="who-out" href="${esc(S.logoutUrl || '/cdn-cgi/access/logout')}">Sign out</a>`;
    }
    const prev = $('.preview-btn');
    if (prev && liveBase()) { prev.href = liveLink(); prev.textContent = 'View live site'; prev.dataset.ready = ''; }
    const nav = $('[data-nav="publish"]');
    if (nav?.firstChild?.nodeType === 3) nav.firstChild.textContent = 'Recent changes ';
  }
  const summary = (r) => [r.output ? `Site rebuilt: ${r.output.split('\n').pop()}` : '', ...(r.notes || [])].filter(Boolean).join(' · ');
  function logAction(text) {
    S.log = S.log.filter((x) => x !== text).concat(text).slice(-12);
    try { sessionStorage.setItem('dh-admin-log', JSON.stringify(S.log)); } catch { /* ignore */ }
  }
  let countTimer;
  function refreshPublishCount() {
    if (cloud()) return; // online there is nothing waiting to publish: every save is live
    clearTimeout(countTimer);
    countTimer = setTimeout(async () => {
      try {
        const g = await api('/api/git');
        const n = g.files.length + (g.ahead && !g.files.length ? 1 : 0);
        const el = $('[data-publish-count]');
        el.textContent = n;
        el.hidden = !n;
        el.title = n ? `${plural(g.files.length, 'changed file')} not live yet` : '';
      } catch { /* git missing: the Publish page explains */ }
    }, 400);
  }

  /* ---------- messages ---------- */
  function showError(e, title = "That didn't work", scroll = true) {
    const box = document.createElement('section');
    box.className = 'card alert';
    box.setAttribute('role', 'alert');
    box.innerHTML = `<span class="alert-ic">${ic('alert')}</span><div><h2>${esc(title)}</h2><p>${esc(e?.message || e)}</p>
${e?.fix ? `<div class="fix"><span class="label">How to fix it</span>${esc(e.fix)}</div>` : ''}
${e?.details ? `<details><summary>Technical details (for your developer)</summary><pre>${esc(e.details)}</pre></details>` : ''}</div>
<button class="circle-btn" type="button" aria-label="Dismiss this message">${ic('x')}</button>`;
    box.querySelector('button').addEventListener('click', () => box.remove());
    $('#alerts').replaceChildren(box);
    if (scroll) box.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  const clearAlerts = () => $('#alerts').replaceChildren();
  let toastTimer;
  function toast(msg, sub = '', link = null) {
    const t = $('#toast');
    t.innerHTML = `<span class="tick">${ic('check')}</span><span>${esc(msg)}${sub ? `<small>${esc(sub)}</small>` : ''}${link ? `<a href="${esc(link.href)}" target="_blank" rel="noopener">${esc(link.text)}</a>` : ''}</span>`;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, link ? 9000 : 5500);
  }
  // In-page confirmation (never window.confirm).
  function confirmBox({ title, text, yes = 'Yes', no = 'Cancel', danger = false }) {
    return new Promise((resolve) => {
      const m = document.createElement('div');
      m.className = 'modal';
      m.setAttribute('role', 'dialog');
      m.setAttribute('aria-modal', 'true');
      m.setAttribute('aria-labelledby', 'modal-title');
      m.innerHTML = `<div class="card"><h2 id="modal-title">${esc(title)}</h2><p>${esc(text)}</p><div class="btn-row"><button class="btn btn--ghost" type="button" data-no>${esc(no)}</button><button class="btn ${danger ? 'btn--danger' : 'btn--ink'}" type="button" data-yes>${esc(yes)}</button></div></div>`;
      const before = document.activeElement;
      const done = (v) => { m.remove(); document.removeEventListener('keydown', onKey, true); before?.focus?.({ preventScroll: true }); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(false); } };
      m.addEventListener('click', (e) => { if (e.target === m) done(false); });
      m.querySelector('[data-no]').addEventListener('click', () => done(false));
      m.querySelector('[data-yes]').addEventListener('click', () => done(true));
      document.addEventListener('keydown', onKey, true);
      document.body.append(m);
      m.querySelector('[data-no]').focus();
    });
  }
  async function busy(btn, label, fn) {
    const html = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner" aria-hidden="true"></span> ${esc(label)}`;
    try { return await fn(); } finally { if (btn.isConnected) { btn.disabled = false; btn.innerHTML = html; } }
  }
  function markErrors(form, fields = {}) {
    $$('.invalid', form).forEach((f) => { f.classList.remove('invalid'); const e = f.querySelector(':scope > .err'); if (e) { e.hidden = true; e.textContent = ''; } });
    let first = null;
    for (const [k, msg] of Object.entries(fields || {})) {
      const f = form.querySelector(`[data-field="${CSS.escape(k)}"]`);
      if (!f) continue;
      f.classList.add('invalid');
      const e = f.querySelector(':scope > .err');
      if (e) { e.textContent = msg; e.hidden = false; }
      f.closest('details')?.setAttribute('open', '');
      first ||= f;
    }
    if (first) { first.scrollIntoView({ behavior: 'smooth', block: 'center' }); first.querySelector('input, select, textarea')?.focus({ preventScroll: true }); }
    return !!first;
  }
  const fieldId = (name) => `f-${name.replace(/\./g, '-')}`;
  function field(name, label, control, { hint = '', optional = false, cls = '' } = {}) {
    return `<div class="field ${cls}" data-field="${name}"><label for="${fieldId(name)}">${label}${optional ? ' <span class="opt">(optional)</span>' : ''}</label>${control}${hint ? `<p class="hint">${hint}</p>` : ''}<p class="err" hidden></p></div>`;
  }
  const input = (name, value, attrs = '') => `<input id="${fieldId(name)}" name="${name}" value="${esc(value ?? '')}" ${attrs || 'type="text"'}>`;
  const formSnapshot = (form, extra = '') => JSON.stringify([...new FormData(form).entries()]) + extra;

  /* ---------- image processing (all in the browser) ---------- */
  const isHeic = (f) => /image\/hei[cf]/i.test(f.type) || /\.(heic|heif)$/i.test(f.name);
  const looksLikeImage = (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif|tiff?)$/i.test(f.name);
  let heicLoading = null;
  function loadHeic2any() {
    if (window.heic2any) return Promise.resolve(window.heic2any);
    heicLoading ||= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = HEIC_URL;
      s.async = true;
      s.onload = () => (window.heic2any ? resolve(window.heic2any) : reject(new Error('converter missing')));
      s.onerror = () => { heicLoading = null; s.remove(); reject(new Error('converter not loaded')); };
      document.head.append(s);
    });
    return heicLoading;
  }
  async function heicToJpeg(file, progress) {
    progress('Converting the iPhone photo (HEIC)…', 10);
    let lib;
    try { lib = await loadHeic2any(); } catch {
      throw new Error(`“${file.name}” is an iPhone photo (HEIC). The converter for these couldn't be downloaded; it needs an internet connection. Or set the iPhone to save JPEGs: Settings → Camera → Formats → Most Compatible.`);
    }
    try { const out = await lib({ blob: file, toType: 'image/jpeg', quality: 0.92 }); return Array.isArray(out) ? out[0] : out; } catch {
      throw new Error(`“${file.name}” looks like an iPhone photo (HEIC) but couldn't be converted. Try sending it to yourself as a JPEG, or export it from the Photos app.`);
    }
  }
  // iPhones and iPads refuse canvases (and decoded pictures) bigger than about 16.7 million pixels, and a 48 MP
  // iPhone photo is 8064×6048. So a full-size photo is never drawn: it is decoded straight to the size needed, or
  // shrunk in steps from an <img>, and no canvas is ever bigger than this.
  const MAX_CANVAS = 16000000;
  function makeCanvas(w, h) {
    if (w * h > MAX_CANVAS) throw new Error(`This picture is too big for the browser to work on (${w}×${h}). Use a smaller copy.`);
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
  }
  // High-quality downscale: halve in steps until within 2x of the target, then one final smooth draw.
  // The first step is made smaller still if half the size would be over MAX_CANVAS (photos above 64 MP).
  function resample(src, sx, sy, sw, sh, tw, th, background) {
    let cur = src;
    let box = [sx, sy, sw, sh];
    while (box[2] > tw * 2 && box[3] > th * 2) {
      let nw = Math.round(box[2] / 2);
      let nh = Math.round(box[3] / 2);
      while (nw * nh > MAX_CANVAS && nw > tw * 2 && nh > th * 2) { nw = Math.round(nw / 2); nh = Math.round(nh / 2); }
      const c = makeCanvas(nw, nh);
      const x = c.getContext('2d');
      x.imageSmoothingEnabled = true;
      x.imageSmoothingQuality = 'high';
      x.drawImage(cur, ...box, 0, 0, nw, nh);
      cur = c;
      box = [0, 0, nw, nh];
    }
    const out = makeCanvas(tw, th);
    const x = out.getContext('2d');
    if (background) { x.fillStyle = background; x.fillRect(0, 0, tw, th); }
    x.imageSmoothingEnabled = true;
    x.imageSmoothingQuality = 'high';
    x.drawImage(cur, ...box, 0, 0, tw, th);
    return out;
  }
  // The picture as an <img> (not drawn yet): its size, the right way up, without decoding every pixel.
  function loadImg(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => (img.naturalWidth && img.naturalHeight ? resolve({ img, url, W: img.naturalWidth, H: img.naturalHeight }) : (URL.revokeObjectURL(url), reject(new Error('empty picture'))));
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unreadable picture')); };
      img.src = url;
    });
  }
  // Can createImageBitmap shrink while decoding (resizeWidth / resizeHeight)? Browsers that don't know the options
  // ignore them, so try it on a tiny picture.
  let resizeCheck = null;
  const resizeOnDecode = () => (resizeCheck ||= (async () => {
    try {
      const b = await createImageBitmap(new ImageData(8, 8), { resizeWidth: 2, resizeHeight: 3, resizeQuality: 'high' });
      const ok = b.width === 2 && b.height === 3;
      b.close();
      return ok;
    } catch { return false; }
  })());
  // Opens a photo the right way up (EXIF) at the size size(W, H) returns, where W × H is the original's size.
  // Returns { image, W, H, w, h, close }: image (an ImageBitmap or a canvas) is exactly w × h.
  async function openPhoto(file, size, progress = () => {}) {
    let src = file;
    let info;
    try { info = await loadImg(file); } catch {
      if (!isHeic(file)) throw new Error(`“${file.name}” couldn't be opened. It may be damaged, or a kind of file this browser can't read. Save it as a JPEG and try again.`);
      src = await heicToJpeg(file, progress);
      try { info = await loadImg(src); } catch { throw new Error(`“${file.name}” looks like an iPhone photo (HEIC) but couldn't be converted. Try sending it to yourself as a JPEG, or export it from the Photos app.`); }
    }
    try {
      const { W, H } = info;
      const [w, h] = size(W, H);
      const orient = { imageOrientation: 'from-image' };
      let image = null;
      try {
        if (w === W && h === H) image = await createImageBitmap(src, orient);
        else if (await resizeOnDecode()) image = await createImageBitmap(src, { ...orient, resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
        else if (W * H <= MAX_CANVAS) {
          const full = await createImageBitmap(src, orient);
          try { if (full.width === W && full.height === H) image = resample(full, 0, 0, W, H, w, h); } finally { full.close(); }
        }
        if (image && (image.width !== w || image.height !== h)) { image.close?.(); image = null; }
      } catch { image?.close?.(); image = null; }
      // Otherwise (an older browser, or a photo too big to decode whole): shrink it in steps from the <img>.
      if (!image) image = resample(info.img, 0, 0, W, H, w, h);
      return { image, W, H, w, h, close: () => image.close?.() };
    } finally { URL.revokeObjectURL(info.url); }
  }
  // The picture on a canvas (an ImageBitmap is drawn onto one and closed).
  function toCanvas(image) {
    if (typeof image.getContext === 'function') return image;
    const c = makeCanvas(image.width, image.height);
    c.getContext('2d').drawImage(image, 0, 0);
    image.close?.();
    return c;
  }

  // Can the browser's canvas make WebP pictures? Safari (so every browser on iPhone and iPad) can't. There the page
  // uses its own WebP encoder instead: @jsquash/webp 1.5.0 (libwebp built for WebAssembly, Apache-2.0), kept in
  // vendor/jsquash-webp exactly as published on npm and loaded only when needed. It is slower, so progress is shown.
  let webpCanvas = null;
  const canvasWebp = () => (webpCanvas ??= (() => { try { const c = document.createElement('canvas'); c.width = c.height = 2; return c.toDataURL('image/webp').startsWith('data:image/webp'); } catch { return false; } })());
  const VENDOR = '/admin/vendor/jsquash-webp/';
  // The WebAssembly SIMD check from wasm-feature-detect (Apache-2.0), as @jsquash/webp uses it to pick the faster build.
  const SIMD_PROBE = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11];
  let wasmEncoder = null;
  function loadWebpEncoder() {
    wasmEncoder ||= (async () => {
      let simd = false;
      try { simd = WebAssembly.validate(new Uint8Array(SIMD_PROBE)); } catch { /* no SIMD */ }
      const [meta, utils, codec] = await Promise.all([import(`${VENDOR}meta.js`), import(`${VENDOR}utils.js`), import(`${VENDOR}codec/enc/webp_enc${simd ? '_simd' : ''}.js`)]);
      return { module: await utils.initEmscriptenModule(codec.default), options: meta.defaultOptions };
    })();
    wasmEncoder.catch(() => { wasmEncoder = null; }); // try again next time
    return wasmEncoder;
  }
  async function encodeWebpWasm(canvas, quality) {
    let enc;
    try { enc = await loadWebpEncoder(); } catch {
      throw Object.assign(new Error("This browser makes WebP pictures with the admin's own encoder, and it couldn't be loaded."), { fix: cloud() ? 'Check the internet connection, then reload the page (press F5) and try again.' : 'Reload the page (press F5) and try again. If that doesn\'t help, restart the admin (npm run admin).' });
    }
    const { data, width, height } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
    const out = enc.module.encode(data, width, height, { ...enc.options, quality: Math.round(quality * 100) });
    if (!out) throw new Error('The picture could not be saved.');
    return new Blob([out], { type: 'image/webp' });
  }
  async function encode(canvas, type, quality) {
    const webp = type === 'image/webp';
    if (webp && !canvasWebp()) return encodeWebpWasm(canvas, quality);
    const blob = canvas.convertToBlob
      ? await canvas.convertToBlob({ type, quality })
      : await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('The picture could not be saved.'))), type, quality));
    if (blob.type === type) return blob;
    if (webp) return encodeWebpWasm(canvas, quality); // this canvas made something else after all
    throw new Error('This browser could not save the picture.');
  }
  const breathe = () => new Promise((r) => setTimeout(r, 30)); // lets the page show progress before slow work
  const b64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
  // 1200×630 share image (WhatsApp / Facebook preview): centre crop of the cover photo.
  function makeOg(src) {
    const sw = src.width;
    const sh = src.height;
    let cw = sw;
    let ch = Math.round((sw * 630) / 1200);
    if (ch > sh) { ch = sh; cw = Math.round((sh * 1200) / 630); }
    return encode(resample(src, Math.round((sw - cw) / 2), Math.round((sh - ch) / 2), cw, ch, 1200, 630, '#ffffff'), 'image/jpeg', 0.8);
  }
  async function ogFromPhoto(ph) {
    const res = await fetch(largestSrc(ph), { cache: 'no-store' });
    if (!res.ok) throw Object.assign(new Error('The photo file could not be loaded to make the share image.'), { fix: 'Its file may be missing from the website folder. Delete this photo and add it again.' });
    const bmp = await createImageBitmap(await res.blob());
    try { return await makeOg(bmp); } finally { bmp.close(); }
  }
  // Resize one photo to 480 / 960 (only if smaller than the original) + min(original, 1600), as WebP.
  async function processPhoto(file, progress) {
    if (!looksLikeImage(file)) throw new Error(`“${file.name}” is not a photo, so it was skipped.`);
    if (file.size > 100 * 1024 * 1024) throw new Error(`“${file.name}” is over 100 MB, which is too big. Use a smaller copy.`);
    const slow = !canvasWebp();
    if (slow) loadWebpEncoder().catch(() => { /* explained when it is needed */ });
    progress('Opening the photo…', 6);
    const photo = await openPhoto(file, (W, H) => {
      if (W < 16 || H < 16) throw new Error(`“${file.name}” is too small (${W}×${H}).`);
      if (W > 20000 || H > 20000) throw new Error(`“${file.name}” is unusually large (${W}×${H}). Use a smaller copy.`);
      const w = Math.min(W, MAX_W);
      const h = Math.max(1, Math.round((H * w) / W));
      if (h > 10000) throw new Error(`“${file.name}” is very tall and narrow (${W}×${H}). Crop it a little and try again.`);
      return [w, h];
    }, progress);
    try {
      const { W, H, w: top, h: topH } = photo;
      const sizes = sizesFor(top);
      const files = {};
      let src = toCanvas(photo.image);
      photo.image = src;
      const largestFirst = [...sizes].reverse();
      for (let k = 0; k < largestFirst.length; k++) {
        const s = largestFirst[k];
        const h = s === top ? topH : Math.max(1, Math.round((H * s) / W));
        progress(slow ? `Making the ${s} px version (this browser takes a few seconds)…` : `Making the ${s} px version…`, 15 + Math.round((65 * k) / largestFirst.length));
        if (slow) await breathe();
        const canvas = s === top ? src : resample(src, 0, 0, src.width, src.height, s, h); // each smaller size is made from the one above it
        files[s] = await b64(await encode(canvas, 'image/webp', s === 480 ? 0.7 : 0.74));
        src = canvas;
      }
      return { image: photo.image, w: top, h: topH, files, close: () => photo.close() };
    } catch (e) { photo.close(); throw e; }
  }

  /* ---------- drag to reorder (photo grid and home page photos) ---------- */
  // axis 'x': items side by side (drop on the left or right half); 'y': a list (top or bottom half).
  function sortable(list, onMove, axis = 'x') {
    let from = null;
    const clear = () => $$('.drop-before, .drop-after, .dragging', list).forEach((x) => x.classList.remove('drop-before', 'drop-after', 'dragging'));
    const target = (e) => {
      const li = e.target.closest?.('li[data-i]');
      if (!li || !list.contains(li)) return null;
      const r = li.getBoundingClientRect();
      return { li, after: axis === 'y' ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2 };
    };
    list.addEventListener('dragstart', (e) => {
      const li = e.target.closest?.('[draggable="true"]')?.closest('li[data-i]');
      if (!li) return;
      from = Number(li.dataset.i);
      li.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(from));
    });
    list.addEventListener('dragover', (e) => {
      if (from === null) return;
      const t = target(e);
      if (!t) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      $$('.drop-before, .drop-after', list).forEach((x) => x.classList.remove('drop-before', 'drop-after'));
      t.li.classList.add(t.after ? 'drop-after' : 'drop-before');
    });
    list.addEventListener('drop', (e) => {
      if (from === null) return;
      e.preventDefault();
      e.stopPropagation();
      const t = target(e);
      const f = from;
      from = null;
      clear();
      if (!t) return;
      let to = Number(t.li.dataset.i) + (t.after ? 1 : 0);
      if (f < to) to--;
      if (to !== f) onMove(f, to);
    });
    list.addEventListener('dragend', () => { from = null; clear(); });
  }
  const move = (arr, from, to) => { const [x] = arr.splice(from, 1); arr.splice(to, 0, x); };

  /* ---------- routing ---------- */
  function view(html, { keepScroll = false } = {}) {
    const y = window.scrollY;
    $('#view').innerHTML = html;
    window.scrollTo(0, keepScroll ? y : 0);
  }
  const ROUTES = [
    [/^#\/projects$/, () => viewProjects(), 'projects', 'Projects'],
    [/^#\/new$/, () => viewProject(null), 'projects', 'New project'],
    [/^#\/project\/([a-z0-9-]+)$/, (m) => viewProject(m[1]), 'projects', 'Project'],
    [/^#\/settings$/, () => viewSettings(), 'settings', 'Site settings'],
    [/^#\/publish$/, () => viewPublish(), 'publish', 'Publish'],
  ];
  async function route() {
    const hash = location.hash || '#/projects';
    if (hash === current) return;
    if (dirtyCheck?.()) {
      history.replaceState(null, '', current || '#/projects');
      const leave = await confirmBox({ title: 'Leave without saving?', text: 'Some changes on this page have not been saved yet. If you leave now they will be lost.', yes: 'Leave without saving', no: 'Stay on this page' });
      if (!leave) return;
      history.replaceState(null, '', hash);
    }
    render(hash);
  }
  function render(hash = current) {
    closeChooser?.();
    dirtyCheck = null;
    current = hash;
    clearAlerts();
    const r = ROUTES.find(([re]) => re.test(hash)) || ROUTES[0];
    $$('[data-nav]').forEach((a) => (a.dataset.nav === r[2] ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    document.title = `${cloud() && r[2] === 'publish' ? 'Recent changes' : r[3]} · Dream Heights admin`;
    r[1](hash.match(r[0]) || []);
  }
  window.addEventListener('hashchange', route);
  window.addEventListener('beforeunload', (e) => { if (dirtyCheck?.()) { e.preventDefault(); e.returnValue = ''; } });

  /* ---------- Projects list ---------- */
  function problemsCard() {
    if (!S.problems.length) return '';
    return `<section class="card alert alert--warn" role="status"><span class="alert-ic">${ic('alert')}</span><div><h2>Some files need tidying</h2>
<p>The website still works, but these don't match the project details:</p><ul>${S.problems.slice(0, 10).map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
${S.problems.length > 10 ? `<p class="hint">…and ${S.problems.length - 10} more.</p>` : ''}
<div class="fix"><span class="label">How to fix it</span>For a missing photo file, delete that photo in the project and add it again. For a missing share image, click “Make cover” on any photo. Extra files are harmless; your developer can remove them.</div></div><span></span></section>`;
  }
  function viewProjects() {
    const list = [...S.projects].sort((a, b) => (b.start || '').localeCompare(a.start || ''));
    const ongoing = list.filter((p) => p.status === 'ongoing').length;
    const photos = list.reduce((n, p) => n + p.photos.length, 0);
    const row = (p) => {
      const c = coverOf(p);
      return `<li><a class="prow" href="#/project/${esc(p.slug)}" data-slug="${esc(p.slug)}">
<span class="thumb">${c ? `<img src="${thumbSrc(c)}" alt="" loading="lazy" width="112" height="70">` : '<span class="no-photo">No photos yet</span>'}</span>
<span><b>${esc(p.title)}</b><small>${esc(p.client || 'No client name yet')}</small></span>
<span class="where">${esc(place(p))}</span>
<span class="status">${p.status === 'ongoing' ? '<span class="tag tag--live tag--sm">On site now</span>' : '<span class="tag tag--sm">Completed</span>'}<small>${plural(p.photos.length, 'photo')}${p.featured ? ` · Home page #${p.featured}` : ''}</small></span>
<span class="btn btn--ink btn--sm">Edit ${ring('right')}</span></a></li>`;
    };
    view(`<section class="card page-head"><div><span class="tag">Projects</span><h1>Your projects <span class="dim">(${list.length})</span></h1>
<p class="lead">${cloud() ? `Open a project to change its details or photos, or add a new one. Every save goes live on ${esc(liveHost())} about a minute later.` : "Open a project to change its details or photos, or add a new one. Saving updates this laptop's copy of the website straight away. It goes live when you publish."}</p></div>
<div class="side"><div class="stats"><div><b>${list.length - ongoing}</b><span>Completed</span></div><div><b>${ongoing}</b><span>On site</span></div><div><b>${photos}</b><span>Photos</span></div></div>
<a class="btn btn--gold" href="#/new" data-add-project>Add a project ${ring('plus')}</a></div></section>
${problemsCard()}
<section class="card" aria-label="All projects"><ul class="plist">${list.map(row).join('') || '<li class="empty-note">No projects yet.</li>'}</ul></section>`);
  }

  /* ---------- Project form ---------- */
  const BLANK = { slug: '', title: '', client: null, clientLogo: null, categories: [], town: '', state: '', status: 'completed', start: null, end: null, scope: null, size: null, sizePlus: false, units: null, value: null, architect: null, summary: '', description: [], featured: null, testimonial: null, photos: [] };

  function viewProject(slug) {
    const isNew = !slug;
    const p = isNew ? { ...BLANK } : bySlug(slug);
    if (!p) {
      view(`<section class="card page-head"><div><span class="tag">Not found</span><h1>That project isn't here.</h1><p class="lead">It may have been renamed or deleted.</p></div><div class="side"><a class="btn btn--ink" href="#/projects">Back to projects ${ring('left')}</a></div></section>`);
      return;
    }
    const others = S.projects.filter((x) => x.featured && x.slug !== p.slug).sort((a, b) => a.featured - b.featured);
    const fixedSlug = S.fixed.slugs.includes(p.slug);
    const fixedPhotos = S.fixed.photos.filter(([s]) => s === p.slug).map(([, i]) => i + 1).sort((x, y) => x - y);
    const logoOptions = (sel) => `<option value="">No logo</option>${S.logos.map((l) => `<option value="${esc(l)}"${l === sel ? ' selected' : ''}>${esc(l.split('/').pop())}</option>`).join('')}`;
    const t = p.testimonial || {};
    view(`<section class="card page-head"><div><ol class="crumbs"><li><a href="#/projects">Projects</a></li><li aria-current="page">${isNew ? 'New project' : esc(p.title)}</li></ol>
<h1>${isNew ? 'Add a project' : esc(p.title)}</h1>
<p class="lead">${isNew ? 'Fill in what you know; anything marked “optional” can wait. You can add photos after the first save.' : 'Change any detail, then press Save at the bottom. Photo changes further down save on their own.'}</p></div>
<div class="side">${isNew ? '' : `<a class="btn btn--ghost btn--sm" href="${cloud() ? esc(liveLink(`projects/${p.slug}/`)) : `/projects/${esc(p.slug)}/`}" target="_blank" rel="noopener">See the page ${ring('up')}</a><button class="btn btn--danger-ghost btn--sm" type="button" data-delete>Delete project</button>`}</div></section>
${fixedSlug ? `<section class="card alert alert--warn"><span class="alert-ic">${ic('alert')}</span><div><h2>Used in a fixed spot</h2><p>The page generator shows this project in a fixed place on the home page. Deleting it or changing its web address will be refused, because the site couldn't be built without it. Ask your developer if you need to.</p></div><span></span></section>` : ''}
<form class="form" id="pform" novalidate autocomplete="off">
<section class="card"><fieldset class="fieldset"><legend><h2>The basics</h2><p>The name and web address of the project page.</p></legend>
${field('title', 'Project name', input('title', p.title, 'type="text" maxlength="120" required'), { hint: 'As it should appear on the site, for example <b>Royal Green Homes</b>.' })}
${field('slug', 'Web address', `<div class="prefixed"><span>dhinfratech.in/projects/</span>${input('slug', p.slug, 'type="text" maxlength="80" spellcheck="false" autocapitalize="off"')}</div>`, { hint: isNew ? 'Made from the name automatically. Lowercase letters, numbers and dashes only.' : 'Lowercase letters, numbers and dashes only.' })}
<p class="warn-box" data-slugwarn hidden>Changing the web address renames this project's photo files and breaks links people have already shared (the old address stops working).${fixedSlug ? ' <b>This project is used in a fixed spot, so the change will be refused.</b>' : ''}</p>
<div class="grid-2">
${field('client', 'Client', input('client', p.client, 'type="text" maxlength="120"'), { optional: true, hint: 'The company or person you built it for.' })}
<div class="field" data-field="clientLogo"><label for="f-clientLogo">Client logo <span class="opt">(optional)</span></label>
<div class="logo-row"><span class="logo-prev" data-logoprev></span><select id="f-clientLogo" name="clientLogo">${logoOptions(p.clientLogo)}</select>
<label class="mini" title="Upload a logo">${ic('upload')} Upload<input type="file" accept="image/*,.svg" data-logofile hidden></label></div>
<p class="hint">Kept with the project for later. The current design doesn't show logos yet.</p><p class="err" hidden></p></div>
</div></fieldset></section>

<section class="card"><fieldset class="fieldset"><legend><h2>Type of work and place</h2></legend>
<div class="field" data-field="categories"><span class="flabel">Type of work</span><div class="checks">${Object.entries(CATS).map(([k, [name, sub]]) => `<label class="check" title="${esc(sub)}"><input type="checkbox" name="categories" value="${k}"${p.categories.includes(k) ? ' checked' : ''}><span>${esc(name)}</span></label>`).join('')}</div>
<p class="hint">Tick all that apply. The first ticked one is shown on the project card.</p><p class="err" hidden></p></div>
<div class="grid-2">
${field('town', 'Town or area', input('town', p.town, 'type="text" maxlength="80"'), { hint: 'For example <b>Baddi</b> or <b>Sector 115, Mohali</b>.' })}
${field('state', 'State', input('state', p.state, 'type="text" maxlength="60" list="state-list"'), { hint: 'For example Haryana, Punjab, Himachal Pradesh or Chandigarh.' })}
</div><datalist id="state-list">${[...new Set(S.projects.map((x) => x.state).concat(['Haryana', 'Punjab', 'Himachal Pradesh', 'Chandigarh']))].filter(Boolean).map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
</fieldset></section>

<section class="card"><fieldset class="fieldset"><legend><h2>Status and dates</h2></legend>
<div class="field" data-field="status"><span class="flabel">Status</span><div class="checks">
<label class="check"><input type="radio" name="status" value="completed"${p.status !== 'ongoing' ? ' checked' : ''}><span>Completed</span></label>
<label class="check"><input type="radio" name="status" value="ongoing"${p.status === 'ongoing' ? ' checked' : ''}><span>Still under construction</span></label></div>
<p class="hint">Projects under construction get an “On site now” label and appear in the “Under construction” list.</p><p class="err" hidden></p></div>
<div class="grid-2">
${field('start', 'Month work started', input('start', p.start, 'type="month"'), { optional: true })}
${field('end', 'Month work finished', input('end', p.end, 'type="month"'), { optional: true, hint: '<span data-endhint>Leave empty if you are not sure.</span>' })}
</div></fieldset></section>

<section class="card"><fieldset class="fieldset"><legend><h2>Size and value</h2><p>Shown in the project details box. Anything left empty is simply left out on the live site.</p></legend>
${field('scope', 'Scope of work', input('scope', p.scope, 'type="text" maxlength="160"'), { optional: true, hint: 'In a few words, for example <b>Civil construction</b> or <b>Interior design and fit-out</b>.' })}
<div class="grid-2">
<div class="field" data-field="size"><label for="f-size">Built-up area in square feet <span class="opt">(optional)</span></label>${input('size', p.size ? p.size.toLocaleString('en-IN') : '', 'type="text" inputmode="numeric" maxlength="14"')}
<label class="inline-check"><input type="checkbox" name="sizePlus"${p.sizePlus ? ' checked' : ''}> Show as “or more” (like 1,00,000+ sq ft)</label><p class="readout" data-sizeread></p><p class="err" hidden></p></div>
${field('units', 'Units', input('units', p.units, 'type="text" maxlength="120"'), { optional: true, hint: 'For housing, for example <b>40 flats (3BHK)</b>.' })}
<div class="field" data-field="value"><label for="f-value">Contract value in rupees <span class="opt">(optional)</span></label>${input('value', p.value ? p.value.toLocaleString('en-IN') : '', 'type="text" inputmode="decimal" maxlength="24"')}
<p class="hint">Type it any way you like: <b>2500000</b>, <b>25 lakh</b> or <b>2.5 crore</b>.</p><p class="readout" data-valueread></p><p class="err" hidden></p></div>
${field('architect', 'Architect', input('architect', p.architect, 'type="text" maxlength="120"'), { optional: true })}
</div></fieldset></section>

<section class="card"><fieldset class="fieldset"><legend><h2>Words on the page</h2></legend>
${field('summary', 'Short summary', `<textarea id="f-summary" name="summary" maxlength="300" rows="2" style="min-height:84px">${esc(p.summary)}</textarea>`, { hint: '<span data-sumcount></span> One sentence. It appears under the title, on Google and in WhatsApp previews.' })}
${field('description', 'Full description', `<textarea id="f-description" name="description" class="tall">${esc((p.description || []).join('\n\n'))}</textarea>`, { optional: true, hint: '<span data-paracount></span> Leave an empty line between paragraphs.' })}
</fieldset></section>

<section class="card"><fieldset class="fieldset"><legend><h2>Home page and client quote</h2></legend>
${field('featured', 'Position on the home page', input('featured', p.featured, 'type="number" min="1" max="99" step="1" inputmode="numeric" style="max-width:180px"'), { optional: true, hint: `1 shows first in the home-page “Recent projects” slider. Leave empty to keep this project off the home page. Picking a number that's taken moves that project down one place.<br>Now on the home page: ${others.map((x) => `<b>${x.featured}</b> ${esc(x.title)}`).join(', ') || 'none'}.` })}
<label class="inline-check"><input type="checkbox" name="hasQuote" data-hasquote${p.testimonial ? ' checked' : ''}> Show a quote from the client on the project page</label>
<div class="grid-2" data-quote${p.testimonial ? '' : ' hidden'}>
${field('testimonial.text', 'What the client said', `<textarea id="f-testimonial-text" name="testimonial.text" maxlength="600" rows="3">${esc(t.text)}</textarea>`)}
<div class="grid-2" style="align-content:start">${field('testimonial.name', 'Their name', input('testimonial.name', t.name, 'type="text" maxlength="80"'))}
${field('testimonial.role', 'Their role', input('testimonial.role', t.role, 'type="text" maxlength="80"'), { hint: 'For example <b>Owner, Back To Source</b>.' })}</div>
</div></fieldset></section>

<div class="savebar"><span class="state" data-state>No unsaved changes</span><a class="btn btn--ghost btn--sm" href="#/projects">Back to projects</a>
<button class="btn btn--ink" type="submit" data-save>${isNew ? 'Create project' : 'Save changes'} ${ring('check')}</button></div>
</form>
${isNew ? `<section class="card"><div class="section-head"><div><span class="tag">Photos</span><h2 style="margin-top:16px">Photos</h2></div></div><p class="empty-note">Create the project first. Then you can add photos here.</p></section>`
    : '<section class="card" id="photos" aria-label="Photos"></section>'}`);

    const form = $('#pform');
    const el = form.elements;
    let slugTouched = !isNew;
    const stateEl = $('[data-state]', form);
    let initial = '';
    const photos = isNew ? null : photosPanel($('#photos'), p.slug, fixedPhotos);
    const update = () => {
      const ongoing = el.status.value === 'ongoing';
      el.end.disabled = ongoing;
      $('[data-endhint]', form).textContent = ongoing ? 'Not needed while work is still going on.' : 'Leave empty if you are not sure.';
      const v = parseINR(el.value.value);
      const vr = $('[data-valueread]', form);
      vr.className = `readout${Number.isNaN(v) ? ' bad' : ''}`;
      vr.textContent = v === null ? '' : Number.isNaN(v) ? "Couldn't read this amount. Type it like 2500000, 25 lakh or 2.5 crore." : `Shows on the site as ${inr(v)} (₹${v.toLocaleString('en-IN')})`;
      const sz = parseNumber(el.size.value);
      const sr = $('[data-sizeread]', form);
      sr.className = `readout${Number.isNaN(sz) ? ' bad' : ''}`;
      sr.textContent = sz === null ? '' : Number.isNaN(sz) ? 'Use digits only, like 25000.' : `Shows as ${sz.toLocaleString('en-IN')}${el.sizePlus.checked ? '+' : ''} sq ft`;
      const n = el.summary.value.trim().length;
      $('[data-sumcount]', form).textContent = `${n} characters${n > 160 ? ' (a little long; under 160 reads best on Google).' : '.'}`;
      const paras = el.description.value.split(/\n\s*\n/).filter((x) => x.trim()).length;
      $('[data-paracount]', form).textContent = paras ? `${plural(paras, 'paragraph')}.` : '';
      $('[data-quote]', form).hidden = !el.hasQuote.checked;
      $('[data-slugwarn]', form).hidden = isNew || el.slug.value === p.slug;
      const logo = el.clientLogo.value;
      $('[data-logoprev]', form).innerHTML = logo ? `<img src="/${esc(logo)}" alt="">` : '';
      const dirty = formSnapshot(form) !== initial;
      stateEl.textContent = dirty ? 'Unsaved changes' : 'No unsaved changes';
      stateEl.classList.toggle('dirty', dirty);
    };
    form.addEventListener('input', (e) => {
      if (e.target === el.title && !slugTouched) el.slug.value = slugify(el.title.value);
      if (e.target === el.slug) {
        slugTouched = true;
        const pos = el.slug.selectionStart;
        el.slug.value = el.slug.value.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
        el.slug.setSelectionRange(pos, pos);
      }
      update();
    });
    form.addEventListener('change', update);
    el.slug.addEventListener('blur', () => { el.slug.value = el.slug.value.replace(/-{2,}/g, '-').replace(/^-+|-+$/g, ''); update(); });
    update(); // sets up disabled fields first, so the starting snapshot matches what a save would send
    initial = formSnapshot(form);
    update();
    dirtyCheck = () => formSnapshot(form) !== initial || !!photos?.pending();

    $('[data-logofile]', form).addEventListener('change', async (e) => {
      const f = e.target.files[0];
      e.target.value = '';
      if (!f) return;
      try {
        const logo = await openPhoto(f, (W, H) => { const k = Math.min(1, 320 / W, 320 / H); return [Math.max(1, Math.round(W * k)), Math.max(1, Math.round(H * k))]; });
        const data = await b64(await encode(toCanvas(logo.image), 'image/webp', 0.86));
        let name = slugify(el.client.value || f.name.replace(/\.[^.]+$/, '')) || 'client-logo';
        for (let k = 2; S.logos.includes(`images/clients/${name}.webp`); k++) name = `${name.replace(/-\d+$/, '')}-${k}`;
        const r = await api('/api/logos/upload', cloud() ? { name, blob: await uploadBlob('logo', data) } : { name, data });
        absorb(r);
        el.clientLogo.innerHTML = logoOptions(r.path);
        update();
        toast('Logo added', `Saved as ${r.path}. Press Save to keep it with this project.`);
      } catch (err) { showError(err, "Couldn't add the logo"); }
    });

    const read = () => {
      const v = (n) => (el[n]?.value ?? '').trim();
      return {
        title: v('title'), slug: v('slug'), client: v('client') || null, clientLogo: v('clientLogo') || null,
        categories: $$('input[name="categories"]:checked', form).map((i) => i.value),
        town: v('town'), state: v('state'), status: el.status.value || null,
        start: v('start') || null, end: el.status.value === 'ongoing' ? null : v('end') || null,
        scope: v('scope') || null, size: parseNumber(v('size')), sizePlus: el.sizePlus.checked, units: v('units') || null,
        value: parseINR(v('value')), architect: v('architect') || null, summary: el.summary.value.trim(),
        description: el.description.value.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean),
        featured: v('featured') ? Number(v('featured')) : null,
        testimonial: el.hasQuote.checked ? { text: v('testimonial.text'), name: v('testimonial.name'), role: v('testimonial.role') } : null,
      };
    };
    const check = (d) => {
      const e = {};
      if (!d.title) e.title = 'Give the project a name.';
      if (!SLUG_RE.test(d.slug)) e.slug = 'Use only lowercase letters, numbers and single dashes, like royal-green-homes.';
      else if (S.projects.some((x) => x.slug === d.slug && x.slug !== p.slug)) e.slug = 'Another project already uses this web address. Add something to make it different, like the town.';
      if (!d.categories.length) e.categories = 'Tick at least one type of work.';
      if (!d.town) e.town = 'Enter the town or area.';
      if (!d.state) e.state = 'Enter the state.';
      if (!d.status) e.status = 'Choose completed or still under construction.';
      if (d.start && d.end && d.end < d.start) e.end = 'The finish month is before the start month.';
      if (Number.isNaN(d.size)) e.size = 'Use digits only, like 25000, or leave it empty.';
      if (Number.isNaN(d.value)) e.value = "Couldn't read this amount. Type it like 2500000, 25 lakh or 2.5 crore.";
      if (!d.summary) e.summary = 'Write one sentence about the project.';
      if (d.featured !== null && !(Number.isInteger(d.featured) && d.featured >= 1 && d.featured <= 99)) e.featured = 'Use a whole number from 1 to 99, or leave it empty.';
      if (d.testimonial) {
        if (!d.testimonial.text) e['testimonial.text'] = 'Type what the client said, or untick the quote box.';
        if (!d.testimonial.name) e['testimonial.name'] = 'Who said it?';
        if (!d.testimonial.role) e['testimonial.role'] = 'Their role, for example Owner.';
      }
      return e;
    };
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      clearAlerts();
      const d = read();
      if (markErrors(form, check(d))) { showError({ message: 'Some details need fixing first. They are marked in red.' }, 'Not saved yet', false); return; }
      if (photos?.busyUploading()) { showError({ message: 'Photos are still being added.', fix: 'Wait until the photo list says all photos are done, then press Save again.' }, 'Not saved yet'); return; }
      await busy($('[data-save]', form), 'Saving…', async () => {
        try {
          await photos?.flush();
          const r = await api('/api/projects/save', { originalSlug: isNew ? null : p.slug, project: d, base: isNew ? undefined : S.versions?.projects?.[p.slug] });
          absorb(r);
          logAction(isNew ? `Add project ${d.title}` : `Update ${d.title}`);
          dirtyCheck = null;
          done(isNew ? 'Project created' : 'Changes saved', r);
          if (isNew || r.slug !== p.slug) location.hash = `#/project/${r.slug}`;
          else render(current);
        } catch (err) {
          markErrors(form, err.fields);
          showError(err, isNew ? "Couldn't create the project" : "Couldn't save the changes", !err.fields);
        }
      });
    });

    $('[data-delete]')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const ok = await confirmBox({ title: `Delete “${p.title}”?`, text: `This removes the project, its ${plural(p.photos.length, 'photo')} and its page. It disappears from the live site ${cloud() ? 'in about a minute' : 'when you next publish'}. This can't be undone from the admin.`, yes: 'Delete project', no: 'Keep it', danger: true });
      if (!ok) return;
      await busy(btn, 'Deleting…', async () => {
        try {
          await photos?.flush();
          const r = await api('/api/projects/delete', { slug: p.slug });
          absorb(r);
          logAction(`Remove project ${p.title}`);
          dirtyCheck = null;
          done('Project deleted', r);
          location.hash = '#/projects';
        } catch (err) { showError(err, "Couldn't delete the project"); }
      });
    });
  }

  /* ---------- Photos for one project ---------- */
  function photosPanel(root, slug, fixedPositions) {
    const proj = () => bySlug(slug);
    let local = proj().photos.map((ph) => ({ ...ph }));
    let coverFile = coverOf(proj())?.file;
    let chain = Promise.resolve();
    let inFlight = 0;
    let timer = null;
    let uploading = 0;
    let lastError = null;
    const enqueue = (fn) => {
      inFlight++;
      setState();
      const run = chain.then(fn).finally(() => { inFlight--; setState(); });
      chain = run.catch(() => {});
      return run;
    };
    root.innerHTML = `<div class="section-head"><div><span class="tag">Photos</span><h2 style="margin-top:16px">Photos <span class="dim" data-count></span></h2>
<p>Drag photos (or use the arrows) to change their order on the project page. The <b>cover</b> is used on project cards, at the top of the page and in WhatsApp previews. Photo changes save on their own.</p></div>
<span class="save-state" data-pstate aria-live="polite"></span></div>
${fixedPositions.length ? `<p class="warn-box" style="margin-bottom:16px">Position${fixedPositions.length > 1 ? 's' : ''} ${fixedPositions.join(' and ')} in this list ${fixedPositions.length > 1 ? 'are' : 'is'} also used in fixed spots on the home or services page (set by your developer). Whatever photo sits there is shown in that spot.</p>` : ''}
<div class="dropzone" data-drop>
<span class="dz-ic">${ic('upload')}</span><b>Drag photos here</b>
<div class="row"><label class="btn btn--ink btn--sm" tabindex="0">Choose photos ${ring('plus')}<input type="file" multiple accept="image/*,.heic,.heif" data-files hidden></label>
<label class="hint">New photos are marked <select data-newstage>${Object.entries(STAGES).map(([k, l]) => `<option value="${k}"${k === (proj().status === 'ongoing' ? 'construction' : 'finished') ? ' selected' : ''}>${l}</option>`).join('')}</select></label></div>
<p class="hint">JPEG, PNG, WebP or iPhone HEIC. Pick as many as you like. Big photos are shrunk automatically to at most 1600 px wide.</p></div>
<div data-queuebox hidden><ol class="queue" data-queue></ol><p class="queue-summary" data-qsum></p></div>
<ol class="photo-grid" data-grid></ol>`;
    const grid = $('[data-grid]', root);
    const fixedIdx = new Set(fixedPositions.map((n) => n - 1));

    function setState() {
      const elx = $('[data-pstate]', root);
      if (!elx) return;
      if (uploading) { elx.className = 'save-state busy'; elx.innerHTML = '<span class="spinner"></span> Adding photos…'; }
      else if (inFlight || timer) { elx.className = 'save-state busy'; elx.innerHTML = '<span class="spinner"></span> Saving…'; }
      else if (lastError) { elx.className = 'save-state bad'; elx.textContent = 'The last change was not saved'; }
      else { elx.className = 'save-state'; elx.innerHTML = `${ic('check')} All photo changes saved`; }
    }
    function homeFiles() {
      return new Set(homeRefsOf(S.site).map(([s, i]) => bySlug(s)?.photos[i]?.file).filter(Boolean));
    }
    function draw() {
      const hero = homeFiles();
      $('[data-count]', root).textContent = `(${local.length})`;
      grid.innerHTML = local.length ? local.map((ph, i) => {
        const isCover = ph.file === coverFile;
        return `<li class="ptile${isCover ? ' is-cover' : ''}" data-i="${i}" data-file="${esc(ph.file)}">
<div class="pimg" draggable="true" title="Drag to move"><img src="${thumbSrc(ph)}" alt="" width="320" height="240"><span class="pos">${i + 1}</span>
<span class="badges">${isCover ? `<span class="badge badge--cover">Cover</span>` : ''}${hero.has(ph.file) ? '<span class="badge badge--hero" title="Chosen in Site settings, under Home page photos">Home page</span>' : ''}${fixedIdx.has(i) ? '<span class="badge" title="Used in a fixed spot on the home or services page">Fixed spot</span>' : ''}</span>
<span class="dims">${ph.w}×${ph.h}</span><span class="grip" aria-hidden="true">${ic('grip')}</span></div>
<div class="pbody">
<input type="text" data-cap value="${esc(ph.caption)}" placeholder="Add a caption, e.g. Slab before the pour" aria-label="Caption for photo ${i + 1}" maxlength="200" class="${ph.caption ? '' : 'missing'}">
<select data-stage aria-label="Stage of photo ${i + 1}">${Object.entries(STAGES).map(([k, l]) => `<option value="${k}"${ph.stage === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
<div class="pactions"><button class="mini mini--icon" type="button" data-act="left" aria-label="Move photo ${i + 1} earlier"${i === 0 ? ' disabled' : ''}>${ic('left')}</button>
<button class="mini mini--icon" type="button" data-act="right" aria-label="Move photo ${i + 1} later"${i === local.length - 1 ? ' disabled' : ''}>${ic('right')}</button>
<button class="mini${isCover ? ' mini--on' : ''}" type="button" data-act="cover" aria-pressed="${isCover}">${ic('star')} ${isCover ? 'Cover' : 'Make cover'}</button>
<button class="mini mini--icon mini--danger push" type="button" data-act="delete" aria-label="Delete photo ${i + 1}" title="Delete photo">${ic('trash')}</button></div></div></li>`;
      }).join('') : '<li class="empty-note" style="grid-column:1/-1">No photos yet. Add some above.</li>';
      setState();
    }
    function resync() {
      local = proj().photos.map((ph) => ({ ...ph }));
      coverFile = coverOf(proj())?.file;
      draw();
    }
    async function sendArrange(extra = {}) {
      try {
        const r = await api('/api/photos/arrange', { slug, photos: local.map(({ file, caption, stage }) => ({ file, caption, stage })), cover: coverFile, ...extra });
        absorb(r);
        lastError = null;
        logAction(`Update photos of ${proj().title}`);
        if (extra.og) done('Cover photo changed', r);
        draw();
      } catch (e) {
        lastError = e;
        showError(e, "Couldn't save the photo change");
        resync();
      }
    }
    function schedule(delay) {
      clearTimeout(timer);
      timer = setTimeout(() => { timer = null; enqueue(() => sendArrange()); }, delay);
      setState();
    }
    async function flush() {
      if (timer) { clearTimeout(timer); timer = null; enqueue(() => sendArrange()); }
      await chain;
    }
    function reorder(from, to) {
      move(local, from, to);
      draw();
      schedule(cloud() ? 1500 : 250);
    }
    async function makeCover(file) {
      if (file === coverFile) return;
      await flush();
      const prev = coverFile;
      coverFile = file;
      draw();
      await enqueue(async () => {
        let og;
        try { og = await ogField(await ogFromPhoto(local.find((x) => x.file === file))); } catch (e) { coverFile = prev; draw(); showError(e, "Couldn't make the share image"); return; }
        await sendArrange({ og });
      });
    }
    async function remove(file) {
      const i = local.findIndex((x) => x.file === file);
      const ok = await confirmBox({ title: `Delete photo ${i + 1}?`, text: `${local[i].caption ? `“${local[i].caption}”. ` : ''}Its files are removed from the ${cloud() ? 'website' : 'website folder'}. This can't be undone from the admin.`, yes: 'Delete photo', no: 'Keep it', danger: true });
      if (!ok) return;
      await flush(); // the server must have the same order before we work out the next cover
      await enqueue(async () => {
        const rest = local.filter((x) => x.file !== file);
        try {
          const og = file === coverFile && rest.length ? await ogField(await ogFromPhoto(rest[0])) : undefined;
          const r = await api('/api/photos/delete', { slug, file, og });
          absorb(r);
          lastError = null;
          local = rest;
          if (file === coverFile) coverFile = rest[0]?.file;
          logAction(`Update photos of ${proj().title}`);
          done('Photo deleted', r);
          draw();
        } catch (e) { lastError = e; showError(e, "Couldn't delete the photo"); resync(); }
      });
    }
    async function addFiles(list) {
      const files = [...list];
      if (!files.length) return;
      clearAlerts();
      const box = $('[data-queuebox]', root);
      const q = $('[data-queue]', root);
      box.hidden = false;
      const stage = $('[data-newstage]', root).value;
      const rows = files.map((f) => {
        const li = document.createElement('li');
        li.innerHTML = `<span class="qname">${esc(f.name)}</span><span class="bar"><span></span></span><span class="qmsg">Waiting…</span>`;
        q.append(li);
        return {
          set: (msg, pct) => { $('.qmsg', li).textContent = msg; if (pct != null) $('.bar span', li).style.width = `${pct}%`; },
          done: (msg) => { li.className = 'done'; $('.qmsg', li).textContent = msg; $('.bar span', li).style.width = '100%'; },
          fail: (msg) => { li.className = 'failed'; $('.qmsg', li).textContent = msg; },
        };
      });
      uploading++;
      setState();
      let ok = 0;
      let bad = 0;
      const batch = []; // online: photos uploaded and waiting for the one commit at the end
      let batchOg;
      for (let k = 0; k < files.length; k++) {
        const row = rows[k];
        $('[data-qsum]', root).textContent = `Photo ${k + 1} of ${files.length}…${canvasWebp() ? '' : ' This browser makes the pictures more slowly, so each photo takes a few seconds.'}`;
        let done = null;
        try {
          done = await processPhoto(files[k], row.set);
          if (cloud()) {
            row.set('Uploading…', 86);
            const item = { w: done.w, h: done.h, files: {} };
            for (const [s, data] of Object.entries(done.files)) item.files[s] = await uploadBlob('photo', data);
            if (!proj().photos.length && !batchOg) batchOg = await uploadBlob('og', await b64(await makeOg(done.image)));
            batch.push({ item, row, label: `Added (${done.w}×${done.h}, ${sizesFor(done.w).join(' / ')} px)` });
            row.set('Uploaded. Saving with the others…', 95);
            continue;
          }
          row.set('Saving into the website folder…', 88);
          await enqueue(async () => {
            const first = proj().photos.length === 0;
            const og = first ? await b64(await makeOg(done.image)) : undefined;
            const r = await api('/api/photos/upload', { slug, caption: '', stage, w: done.w, h: done.h, files: done.files, og });
            absorb(r);
            local.push({ ...r.photo });
            if (r.photo.cover) coverFile = r.photo.file;
            draw();
          });
          row.done(`Added (${done.w}×${done.h}, ${sizesFor(done.w).join(' / ')} px)`);
          ok++;
        } catch (e) {
          row.fail(`${e.message}${e.fix ? ' ' + e.fix : ''}`);
          bad++;
        } finally { done?.close(); }
      }
      let saved = null;
      if (batch.length) {
        $('[data-qsum]', root).textContent = `Saving ${plural(batch.length, 'photo')} to the live site…`;
        try {
          await enqueue(async () => {
            saved = await api('/api/photos/add', { slug, stage, photos: batch.map((b) => b.item), og: batchOg });
            absorb(saved);
            local.push(...saved.photos.map((ph) => ({ ...ph })));
            coverFile = coverOf(proj())?.file;
            draw();
          });
          batch.forEach((b) => b.row.done(b.label));
          ok += batch.length;
        } catch (e) {
          batch.forEach((b) => b.row.fail(`${e.message}${e.fix ? ' ' + e.fix : ''}`));
          bad += batch.length;
          showError(e, "Couldn't add the photos");
        }
      }
      uploading--;
      setState();
      $('[data-qsum]', root).textContent = `${plural(ok, 'photo')} added${bad ? `, ${bad} could not be added (see the red lines above)` : ''}.`;
      if (ok) {
        logAction(`Add photos to ${proj().title}`);
        if (saved) done(`${plural(ok, 'photo')} added`, { ...saved, notes: [bad ? `${bad} could not be added. See the list.` : 'Now add a caption to each one.'] });
        else toast(`${plural(ok, 'photo')} added`, bad ? `${bad} could not be added. See the list.` : 'Now add a caption to each one so visitors know what they are looking at.');
      }
    }

    grid.addEventListener('input', (e) => {
      const li = e.target.closest('li[data-i]');
      if (!li || !e.target.matches('[data-cap]')) return;
      local[Number(li.dataset.i)].caption = e.target.value;
      e.target.classList.toggle('missing', !e.target.value.trim());
      schedule(cloud() ? 2500 : 900);
    });
    grid.addEventListener('change', (e) => {
      const li = e.target.closest('li[data-i]');
      if (!li || !e.target.matches('[data-stage]')) return;
      local[Number(li.dataset.i)].stage = e.target.value;
      schedule(cloud() ? 1200 : 0);
    });
    grid.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const i = Number(b.closest('li').dataset.i);
      const act = b.dataset.act;
      if (act === 'left' || act === 'right') {
        const to = act === 'left' ? i - 1 : i + 1;
        reorder(i, to);
        grid.querySelector(`li[data-i="${to}"] [data-act="${act}"]:not([disabled])`)?.focus();
      } else if (act === 'cover') makeCover(local[i].file);
      else if (act === 'delete') remove(local[i].file);
    });
    sortable(grid, reorder);
    const zone = $('[data-drop]', root);
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    root.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); zone.classList.add('over'); } });
    root.addEventListener('dragleave', (e) => { if (!root.contains(e.relatedTarget)) zone.classList.remove('over'); });
    root.addEventListener('drop', (e) => { if (hasFiles(e)) { e.preventDefault(); zone.classList.remove('over'); addFiles(e.dataTransfer.files); } });
    $('[data-files]', root).addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    $('label.btn', zone).addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('[data-files]', root).click(); } });
    draw();
    return { pending: () => !!(timer || inFlight || uploading), busyUploading: () => uploading > 0, flush };
  }

  /* ---------- Home page photos (in Site settings) ---------- */
  // site.json: hero.window (the big house-shaped window), hero.pills (the small photos inside the headline) and
  // sectionPhotos. A photo is "placeholder:<name>" (a stock photo from site.placeholders) or ["project-slug", index].
  // Spots left empty fall back to project cover photos in the page generator.
  const HOME_MAX = { window: 8, pill: 4 };
  const PILLS = [['Homes', 'next to “homes”'], ['Factories', 'next to “factories”'], ['Interiors', 'next to “interiors”']];
  const SECTIONS = [
    ['industrial', 'Industrial buildings', 'services page and home tile'],
    ['residential', 'Housing', 'services page and home tile'],
    ['interiors', 'Commercial buildings and interiors', 'services page'],
    ['infrastructure', 'Water and infrastructure', 'services page and home tile'],
    ['renovation', 'Renovation and maintenance', 'services page and home tile'],
    ['design', 'Design and approvals', 'services page and home tile'],
    ['statement', 'Roof-shaped photo on the home page', ''],
    ['interiors-tile', 'Interiors tile on the home page', ''],
  ];
  const isStock = (r) => typeof r === 'string' && r.startsWith('placeholder:');
  const sameRef = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const copyRef = (r) => (Array.isArray(r) ? [r[0], r[1]] : r);
  // Project photos the home page points at (for the "Home page" badge in a project's photos).
  const homeRefsOf = (site) => {
    const h = site?.hero && typeof site.hero === 'object' ? site.hero : {};
    return [...(Array.isArray(h.window) ? h.window : []), ...(Array.isArray(h.pills) ? h.pills.filter(Array.isArray).flat() : []), ...Object.values(site?.sectionPhotos || {})].filter((r) => Array.isArray(r));
  };
  function stockInfo(name) {
    const m = Object.hasOwn(S.site.placeholders || {}, name) ? S.site.placeholders[name] : null;
    if (!m || !m.file || !Array.isArray(m.sizes) || !m.sizes.length) return null;
    return { stock: true, src: `/${m.file}-${pickSize(m.sizes, 480)}.webp`, title: m.caption || name, sub: `Stock photo${m.label ? ` · ${m.label}` : ''}`, tall: m.h > m.w };
  }
  function refInfo(r) {
    if (isStock(r)) return stockInfo(r.slice(12)) || { stock: true, missing: true, title: `Stock photo “${r.slice(12)}”`, sub: 'Not found. Remove it and pick another.' };
    const p = Array.isArray(r) ? bySlug(r[0]) : null;
    const ph = p?.photos?.[r[1]];
    if (ph) return { src: thumbSrc(ph, 480), title: p.title, sub: `Photo ${r[1] + 1}${ph.caption ? ` · ${ph.caption}` : ''}`, tall: ph.h > ph.w };
    return { missing: true, title: p?.title || (Array.isArray(r) ? String(r[0]) : 'Unknown photo'), sub: 'This photo no longer exists. Remove it and pick another.' };
  }
  const refThumb = (f) => `${f.src ? `<img src="${esc(f.src)}" alt="" loading="lazy">` : `<span class="gone" title="Missing photo">${ic('alert')}</span>`}${f.stock ? '<span class="badge badge--stock">Stock</span>' : ''}`;

  // The photo chooser: every project photo, grouped by project, then the stock photos. A sheet from the bottom on
  // phones, a dialog on bigger screens. multiple: toggle photos in and out of a list; otherwise pick one and close.
  let closeChooser = null;
  function openChooser({ title, multiple, chosenAt, toggle, pick, status, onClose }) {
    const groups = S.projects.filter((p) => p.photos.length).map((p) => ({
      title: p.title, note: plural(p.photos.length, 'photo'),
      items: p.photos.map((ph, i) => ({ ref: [p.slug, i], src: thumbSrc(ph, 480), label: `${p.title}, photo ${i + 1}${ph.caption ? `: ${ph.caption}` : ''}`, tall: ph.h > ph.w })),
    }));
    const stock = Object.keys(S.site.placeholders || {}).map((k) => [k, stockInfo(k)]).filter(([, f]) => f)
      .map(([k, f]) => ({ ref: `placeholder:${k}`, src: f.src, label: `Stock photo: ${f.title}`, tall: f.tall, stock: true }));
    if (stock.length) groups.push({ title: 'Stock placeholders', note: 'library photos standing in until you have your own', items: stock, stock: true });
    const m = document.createElement('div');
    m.className = 'modal sheet-wrap';
    m.setAttribute('role', 'dialog');
    m.setAttribute('aria-modal', 'true');
    m.setAttribute('aria-labelledby', 'chooser-title');
    m.innerHTML = `<div class="sheet"><div class="sheet-head"><div><h2 id="chooser-title">${esc(title)}</h2><p class="hint" data-status></p></div><button class="circle-btn" type="button" data-close aria-label="Close">${ic('x')}</button></div>
<div class="sheet-body">${groups.length ? groups.map((g) => `<section class="choose-group${g.stock ? ' choose-group--stock' : ''}"><h3>${esc(g.title)} <span class="dim">${esc(g.note)}</span></h3>
<div class="choose-grid">${g.items.map((it) => `<button class="choose" type="button" data-ref="${esc(JSON.stringify(it.ref))}" aria-pressed="false" aria-label="${esc(it.label)}" title="${esc(it.label)}"><img src="${esc(it.src)}" alt="" loading="lazy"><span class="on" aria-hidden="true"></span>${it.stock ? '<span class="badge badge--stock">Stock</span>' : ''}${it.tall ? '<span class="tall">Tall</span>' : ''}</button>`).join('')}</div></section>`).join('') : '<p class="empty-note">No photos yet. Add photos to a project first.</p>'}</div>
<div class="sheet-foot"><p class="sheet-msg" role="status" aria-live="polite" data-msg></p><button class="btn btn--ink btn--sm" type="button" data-close>${multiple ? 'Done' : 'Cancel'}</button></div></div>`;
    const refresh = () => {
      for (const b of $$('.choose', m)) {
        const at = chosenAt(JSON.parse(b.dataset.ref));
        b.setAttribute('aria-pressed', String(at >= 0));
        $('.on', b).textContent = at < 0 ? '' : multiple ? String(at + 1) : 'Chosen';
      }
      $('[data-status]', m).textContent = status ? status() : '';
    };
    const close = () => {
      if (!m.isConnected) return;
      m.remove();
      closeChooser = null;
      document.documentElement.classList.remove('sheet-open');
      document.removeEventListener('keydown', onKey, true);
      onClose?.();
    };
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); return; }
      if (e.key !== 'Tab') return;
      const all = $$('button:not([disabled])', m);
      if (!all.length) return;
      if (e.shiftKey && document.activeElement === all[0]) { e.preventDefault(); all.at(-1).focus(); } else if (!e.shiftKey && document.activeElement === all.at(-1)) { e.preventDefault(); all[0].focus(); }
    };
    m.addEventListener('click', (e) => {
      if (e.target === m || e.target.closest('[data-close]')) { close(); return; }
      const b = e.target.closest('.choose');
      if (!b) return;
      const ref = JSON.parse(b.dataset.ref);
      if (!multiple) { pick(ref); close(); return; }
      $('[data-msg]', m).textContent = toggle(ref) || '';
      refresh();
    });
    closeChooser?.();
    closeChooser = close;
    document.addEventListener('keydown', onKey, true);
    document.documentElement.classList.add('sheet-open');
    document.body.append(m);
    refresh();
    $('[data-close]', m).focus();
  }

  // The "Home page photos" part of Site settings. Changes stay on the page until Save settings is pressed.
  function homePhotosEditor(root, onChange) {
    const site = S.site;
    const hero = site.hero && typeof site.hero === 'object' && !Array.isArray(site.hero) ? site.hero : {};
    const st = {
      window: (Array.isArray(hero.window) ? hero.window : []).map(copyRef),
      pills: [0, 1, 2].map((i) => (Array.isArray(hero.pills?.[i]) ? hero.pills[i] : []).map(copyRef)),
      section: Object.fromEntries(SECTIONS.map(([k]) => [k, site.sectionPhotos?.[k] ?? null])),
    };
    let removed = false;
    root.innerHTML = `<fieldset class="fieldset home-photos"><legend><h2 id="home-photos-title">Home page photos</h2><p>Choose the photos visitors see on the home page, and the photo for each kind of work on the services page. Any spot left empty uses a project's cover photo automatically.</p></legend>
<div class="stock-area" data-stock></div>
<div class="home-block field" data-field="hero.window"><div class="home-head"><div><h3>Big house window</h3><p class="hint">The large photo at the top of the home page, inside the house shape. Up to ${HOME_MAX.window} photos, shown one after another in this order. Drag them, or use the arrows, to change the order. Wide photos look best.</p></div><span class="count" data-count></span></div>
<p class="err" hidden></p><ol class="slot-list" data-list="window"></ol>
<div class="btn-row"><button class="btn btn--ghost btn--sm" type="button" data-add="window">Choose photos ${ring('plus')}</button></div></div>
<div class="home-block field" data-field="hero.pills"><div class="home-head"><div><h3>Photos inside the headline</h3><p class="hint">The small rounded photos in “We build homes, factories &amp; interiors”. Up to ${HOME_MAX.pill} for each word; they take turns.</p></div></div>
<p class="err" hidden></p><div class="pill-rows">${PILLS.map(([name, sub], i) => `<div class="pill-row"><span class="pill-name">${esc(name)}<small>${esc(sub)}</small></span><ol class="pill-list" data-list="pill-${i}" aria-label="Photos ${esc(sub)}"></ol></div>`).join('')}</div></div>
<div class="home-block field" data-field="sectionPhotos"><div class="home-head"><div><h3>Section photos</h3><p class="hint">One photo for each spot. “Automatic” uses the cover photo of a project of that kind.</p></div></div>
<p class="err" hidden></p><ul class="section-grid" data-sections></ul></div></fieldset>`;
    const listOf = (name) => (name === 'window' ? st.window : st.pills[Number(name.slice(5))]);
    const maxOf = (name) => (name === 'window' ? HOME_MAX.window : HOME_MAX.pill);
    const stockCount = () => [...st.window, ...st.pills.flat(), ...Object.values(st.section)].filter(isStock).length;

    function drawStock() {
      const n = stockCount();
      if (n) removed = false;
      $('[data-stock]', root).innerHTML = (n ? `<div class="stockbar" data-stockbar><p><b>${plural(n, 'stock photo')}</b> ${n === 1 ? 'is' : 'are'} in use, marked <span class="badge badge--stock">Stock</span>. They are library photos standing in until you have your own.</p><button class="btn btn--danger-ghost btn--sm" type="button" data-stockall>Remove all stock photos</button></div>
<div class="confirm-inline card--gold" data-stockconfirm hidden role="alertdialog" aria-labelledby="stock-title" aria-describedby="stock-text"><h3 id="stock-title">Remove all ${plural(n, 'stock photo')}?</h3><p id="stock-text">They come out of the house window, the headline and the section photos. Empty spots then use your project cover photos automatically. The stock pictures stay on file, so they can be added back later.</p>
<div class="btn-row"><button class="btn btn--ink btn--sm" type="button" data-stockyes>Yes, remove them</button><button class="btn btn--white btn--sm" type="button" data-stockno>Keep them</button></div></div>` : '')
        + (removed ? '<p class="note-box" role="status" tabindex="-1" data-stockdone><b>Stock photos removed.</b> Empty spots will use project cover photos automatically. Press <b>Save settings</b> at the bottom to put this on the website.</p>' : '');
    }
    function drawWindow() {
      const n = st.window.length;
      $('[data-list="window"]', root).innerHTML = n ? st.window.map((r, k) => {
        const f = refInfo(r);
        return `<li class="slot-row${f.missing ? ' is-missing' : ''}" data-i="${k}"><div class="slot-thumb" draggable="true" title="Drag to move">${refThumb(f)}<span class="pos">${k + 1}</span></div>
<div class="slot-text"><b>${esc(f.title)}</b><small>${esc(f.sub)}</small></div>
<div class="slot-actions"><button class="mini mini--icon" type="button" data-move="up" aria-label="Move photo ${k + 1} earlier"${k === 0 ? ' disabled' : ''}>${ic('chevUp')}</button><button class="mini mini--icon" type="button" data-move="down" aria-label="Move photo ${k + 1} later"${k === n - 1 ? ' disabled' : ''}>${ic('chevDown')}</button><button class="mini mini--icon mini--danger" type="button" data-remove aria-label="Remove photo ${k + 1} from the house window" title="Remove">${ic('x')}</button></div></li>`;
      }).join('') : '<li class="empty-note">No photos chosen. The home page shows the cover photos of your home-page projects here.</li>';
      $('[data-count]', root).textContent = `${n} of ${HOME_MAX.window}`;
    }
    function drawPills() {
      st.pills.forEach((list, i) => {
        $(`[data-list="pill-${i}"]`, root).innerHTML = list.map((r, k) => {
          const f = refInfo(r);
          return `<li class="pill-slot${f.missing ? ' is-missing' : ''}" data-i="${k}" title="${esc(`${f.title} · ${f.sub}`)}"><div class="pill-thumb" draggable="true">${refThumb(f)}</div><button class="pill-x" type="button" data-remove aria-label="Remove ${esc(f.title)} (${esc(PILLS[i][0])})">${ic('x')}</button></li>`;
        }).join('') + (list.length ? '' : '<li class="pill-auto">Automatic</li>')
          + `<li class="pill-add-li"><button class="pill-add" type="button" data-add="pill-${i}" aria-label="Choose photos for ${esc(PILLS[i][0])}" title="Choose photos">${ic('plus')}</button></li>`;
      });
    }
    function drawSections() {
      $('[data-sections]', root).innerHTML = SECTIONS.map(([k, name, where]) => {
        const r = st.section[k];
        const f = r ? refInfo(r) : null;
        return `<li class="section-card field${f?.missing ? ' is-missing' : ''}" data-field="sectionPhotos.${k}" data-key="${k}"><div class="section-thumb">${f ? refThumb(f) : '<span class="auto">Automatic</span>'}</div>
<div class="section-text"><b>${esc(name)}</b>${where ? `<small>(${esc(where)})</small>` : ''}<small class="what">${f ? esc(`${f.title} · ${f.sub}`) : 'A project cover photo, picked by the website'}</small>
<div class="btn-row"><button class="mini" type="button" data-pick="${k}">${f ? 'Change' : 'Choose'}</button>${f ? `<button class="mini" type="button" data-clear="${k}">Use automatic</button>` : ''}</div></div><p class="err" hidden></p></li>`;
      }).join('');
    }
    const draw = () => { drawStock(); drawWindow(); drawPills(); drawSections(); onChange(); };

    function openList(name) {
      const list = listOf(name);
      const max = maxOf(name);
      const i = Number(name.slice(5));
      openChooser({
        title: name === 'window' ? 'Photos for the big house window' : `Photos next to “${PILLS[i][0].toLowerCase()}”`,
        multiple: true,
        chosenAt: (r) => list.findIndex((x) => sameRef(x, r)),
        status: () => `${list.length} of ${max} chosen. Tap a photo to add it, tap it again to take it out.`,
        toggle: (r) => {
          const at = list.findIndex((x) => sameRef(x, r));
          if (at >= 0) list.splice(at, 1);
          else if (list.length >= max) return `${name === 'window' ? 'The house window' : 'Each word in the headline'} holds at most ${max} photos. Take one out first.`;
          else list.push(copyRef(r));
          draw();
          return '';
        },
        onClose: () => { draw(); $(`[data-add="${name}"]`, root)?.focus(); },
      });
    }
    function openSection(k) {
      openChooser({
        title: `Photo for: ${SECTIONS.find(([x]) => x === k)[1]}`,
        multiple: false,
        chosenAt: (r) => (sameRef(st.section[k], r) ? 0 : -1),
        status: () => 'Tap a photo to use it here.',
        pick: (r) => { st.section[k] = copyRef(r); },
        onClose: () => { draw(); $(`[data-pick="${k}"]`, root)?.focus(); },
      });
    }
    function removeStock() {
      st.window = st.window.filter((r) => !isStock(r));
      st.pills = st.pills.map((l) => l.filter((r) => !isStock(r)));
      for (const k of Object.keys(st.section)) if (isStock(st.section[k])) st.section[k] = null;
      draw();
      removed = true;
      drawStock();
      $('[data-stockdone]', root)?.focus();
    }
    root.addEventListener('click', (e) => {
      const t = e.target.closest('button');
      if (!t || !root.contains(t)) return;
      if (t.matches('[data-stockall]')) { $('[data-stockbar]', root).hidden = true; $('[data-stockconfirm]', root).hidden = false; $('[data-stockno]', root).focus(); return; }
      if (t.matches('[data-stockno]')) { drawStock(); $('[data-stockall]', root)?.focus(); return; }
      if (t.matches('[data-stockyes]')) { removeStock(); return; }
      if (t.dataset.add) { openList(t.dataset.add); return; }
      if (t.dataset.pick) { openSection(t.dataset.pick); return; }
      if (t.dataset.clear) { st.section[t.dataset.clear] = null; draw(); $(`[data-pick="${t.dataset.clear}"]`, root)?.focus(); return; }
      const li = t.closest('li[data-i]');
      const ol = t.closest('[data-list]');
      if (!li || !ol) return;
      const name = ol.dataset.list;
      const list = listOf(name);
      const k = Number(li.dataset.i);
      if (t.dataset.move) {
        const to = t.dataset.move === 'up' ? k - 1 : k + 1;
        if (to < 0 || to >= list.length) return;
        move(list, k, to);
        draw();
        const row = $(`[data-list="${name}"] li[data-i="${to}"]`, root);
        (row?.querySelector(`[data-move="${t.dataset.move}"]:not([disabled])`) || row?.querySelector('[data-move]:not([disabled])'))?.focus();
      } else if (t.matches('[data-remove]')) {
        list.splice(k, 1);
        draw();
        const next = $(`[data-list="${name}"] li[data-i="${Math.min(k, list.length - 1)}"] [data-remove]`, root);
        (next || $(`[data-add="${name}"]`, root))?.focus();
      }
    });
    sortable($('[data-list="window"]', root), (from, to) => { move(st.window, from, to); draw(); }, 'y');
    st.pills.forEach((_, i) => sortable($(`[data-list="pill-${i}"]`, root), (from, to) => { move(st.pills[i], from, to); draw(); }));
    drawStock(); drawWindow(); drawPills(); drawSections();
    return {
      key: () => JSON.stringify(st),
      payload: () => ({ hero: { window: st.window, pills: st.pills }, sectionPhotos: Object.fromEntries(Object.entries(st.section).filter(([, r]) => r !== null)) }),
    };
  }

  /* ---------- Site settings ---------- */
  function viewSettings() {
    const s = S.site;
    const a = s.address || {};
    const so = s.social || {};
    view(`<section class="card page-head"><div><span class="tag">Site settings</span><h1>Contact details <span class="dim">and home page.</span></h1>
<p class="lead">These appear in the header, footer, contact page and Google listing. Optional fields left empty are simply left out on the live site.</p></div></section>
<form class="form" id="sform" novalidate autocomplete="off">
<section class="card"><fieldset class="fieldset"><legend><h2>Company</h2></legend>
<div class="grid-2">${field('name', 'Company name', input('name', s.name, 'type="text" maxlength="80"'))}
${field('shortName', 'Short name', input('shortName', s.shortName, 'type="text" maxlength="40"'), { hint: 'Used where space is tight.' })}
${field('legalName', 'Registered name', input('legalName', s.legalName, 'type="text" maxlength="120"'), { optional: true, hint: 'As on the registration certificate, for example <b>Dream Heights Infratech Pvt. Ltd.</b>' })}
${field('founded', 'Year started', input('founded', s.founded, 'type="number" min="1900" max="2100" inputmode="numeric"'), { optional: true })}
${field('gstin', 'GSTIN', input('gstin', s.gstin, 'type="text" maxlength="20" spellcheck="false" style="text-transform:uppercase"'), { optional: true, hint: '15 characters, from the GST certificate.' })}
${field('udyam', 'Udyam (MSME) number', input('udyam', s.udyam, 'type="text" maxlength="30" spellcheck="false" style="text-transform:uppercase"'), { optional: true, hint: 'Looks like UDYAM-HR-03-0012345.' })}</div>
</fieldset></section>
<section class="card"><fieldset class="fieldset"><legend><h2>Phone, WhatsApp and email</h2></legend>
<div class="grid-2">${field('phoneDisplay', 'Phone number as shown', input('phoneDisplay', s.phoneDisplay, 'type="text" maxlength="30"'), { hint: 'How visitors see it, for example <b>+91 70156 84122</b>.' })}
${field('phone', 'Phone number for calling', input('phone', s.phone, 'type="tel" maxlength="20"'), { hint: 'With +91 and no spaces, for example <b>+917015684122</b>. Used by the Call buttons.' })}
${field('whatsapp', 'WhatsApp number', input('whatsapp', s.whatsapp, 'type="tel" maxlength="20"'), { hint: 'Digits only, starting with 91, for example <b>917015684122</b>.' })}
${field('email', 'Email', input('email', s.email, 'type="email" maxlength="120"'))}
${field('hours', 'Office hours', input('hours', s.hours, 'type="text" maxlength="120"'), { optional: true, hint: 'For example <b>Mon–Sat, 9:30 am – 6:30 pm</b>.' })}</div>
</fieldset></section>
<section class="card"><fieldset class="fieldset"><legend><h2>Office address</h2></legend>
<div class="grid-2">${field('address.line1', 'Address line 1', input('address.line1', a.line1, 'type="text" maxlength="120"'))}
${field('address.line2', 'Address line 2', input('address.line2', a.line2, 'type="text" maxlength="120"'))}</div>
<div class="grid-3">${field('address.locality', 'Town', input('address.locality', a.locality, 'type="text" maxlength="120"'))}
${field('address.district', 'District', input('address.district', a.district, 'type="text" maxlength="120"'))}
${field('address.region', 'State', input('address.region', a.region, 'type="text" maxlength="120"'))}</div>
<div class="grid-2">${field('address.postalCode', 'PIN code', input('address.postalCode', a.postalCode, 'type="text" inputmode="numeric" maxlength="6"'))}
${field('mapsUrl', 'Google Maps link', input('mapsUrl', s.mapsUrl, 'type="url" maxlength="500"'), { hint: 'In Google Maps, find the office, press Share and copy the link.' })}</div>
</fieldset></section>
<section class="card"><fieldset class="fieldset"><legend><h2>Social media</h2></legend>
<div class="grid-2">${field('social.facebook', 'Facebook page', input('social.facebook', so.facebook, 'type="url" maxlength="500"'), { optional: true })}
${field('social.instagram', 'Instagram profile', input('social.instagram', so.instagram, 'type="url" maxlength="500"'), { optional: true })}</div>
</fieldset></section>
<section class="card" id="home-photos" aria-labelledby="home-photos-title" data-home></section>
<section class="card"><details><summary class="label" style="cursor:pointer">Advanced settings</summary>
<fieldset class="fieldset" style="margin-top:20px"><div class="grid-2">
${field('url', 'Website address', input('url', s.url, 'type="url" maxlength="200"'), { hint: 'Only change this if the domain changes.' })}
${field('formEndpoint', 'Enquiry form service', input('formEndpoint', s.formEndpoint, 'type="url" maxlength="500"'), { optional: true, hint: 'Leave empty: enquiries then go to WhatsApp or email.' })}
${field('geo.lat', 'Office latitude', input('geo.lat', s.geo?.lat, 'type="text" inputmode="decimal" maxlength="20"'), { optional: true, hint: 'Helps Google place the office. Right-click the office in Google Maps to copy it.' })}
${field('geo.lng', 'Office longitude', input('geo.lng', s.geo?.lng, 'type="text" inputmode="decimal" maxlength="20"'), { optional: true })}
${field('address.country', 'Country code', input('address.country', a.country || 'IN', 'type="text" maxlength="2" style="max-width:120px;text-transform:uppercase"'))}
</div></fieldset></details></section>
<div class="savebar"><span class="state" data-state>No unsaved changes</span><button class="btn btn--ink" type="submit" data-save>Save settings ${ring('check')}</button></div>
</form>`);
    const form = $('#sform');
    let home = null;
    let initial = '';
    const stateEl = $('[data-state]', form);
    const snap = () => formSnapshot(form, home ? home.key() : '');
    const update = () => {
      const dirty = snap() !== initial;
      stateEl.textContent = dirty ? 'Unsaved changes' : 'No unsaved changes';
      stateEl.classList.toggle('dirty', dirty);
    };
    home = homePhotosEditor($('[data-home]', form), update);
    form.addEventListener('input', update);
    form.addEventListener('change', update);
    initial = snap();
    update();
    dirtyCheck = () => snap() !== initial;

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      clearAlerts();
      const el = form.elements;
      const v = (n) => (el[n]?.value ?? '').trim();
      const site = {
        name: v('name'), shortName: v('shortName'), legalName: v('legalName') || null, founded: v('founded') || null,
        gstin: v('gstin') || null, udyam: v('udyam') || null, url: v('url'),
        phone: v('phone'), phoneDisplay: v('phoneDisplay'), whatsapp: v('whatsapp'), email: v('email'), hours: v('hours') || null,
        address: { line1: v('address.line1'), line2: v('address.line2'), locality: v('address.locality'), district: v('address.district'), region: v('address.region'), postalCode: v('address.postalCode'), country: v('address.country') },
        mapsUrl: v('mapsUrl'), geo: { lat: v('geo.lat'), lng: v('geo.lng') },
        social: { facebook: v('social.facebook') || null, instagram: v('social.instagram') || null },
        formEndpoint: v('formEndpoint') || null,
        ...home.payload(),
      };
      markErrors(form, {});
      await busy($('[data-save]', form), 'Saving…', async () => {
        try {
          const r = await api('/api/site/save', { site, base: S.versions?.site });
          absorb(r);
          logAction('Update site settings');
          dirtyCheck = null;
          done('Settings saved', r);
          render(current);
        } catch (err) {
          markErrors(form, err.fields);
          showError(err, "Couldn't save the settings", !err.fields);
        }
      });
    });
  }

  /* ---------- Publish ---------- */
  function describeFile(p) {
    const title = (slug) => bySlug(slug)?.title || slug;
    let m;
    if (p === '_dev/data/projects.json') return 'Project details';
    if (p === '_dev/data/site.json') return 'Site settings';
    if ((m = p.match(/^images\/projects\/([a-z0-9-]+)/))) return `Photos of ${title(m[1])}`;
    if ((m = p.match(/^images\/og\/([a-z0-9-]+)\.jpg/))) return `Share image for ${title(m[1])}`;
    if (p.startsWith('images/clients/')) return 'Client logo';
    if (/^(index\.html|404\.html|projects|gallery|services|about|contact|sitemap\.xml|robots\.txt|css|js)\b/.test(p)) return 'Web page (rebuilt automatically)';
    if (p.startsWith('_dev/')) return 'Behind-the-scenes file (never public)';
    return 'Other file';
  }
  function fileRow(f) {
    const c = f.code.trim();
    const [label, cls] = c === '??' || c.includes('A') ? ['New', 'new'] : c.includes('D') ? ['Deleted', 'del'] : c.includes('R') ? ['Renamed', 'mod'] : ['Changed', 'mod'];
    return `<li><span class="code ${cls}">${label}</span><span class="what">${esc(describeFile(f.path))}</span><span class="path">${esc(f.path)}</span></li>`;
  }
  // Online there is nothing to publish: every save is already a commit on GitHub. Show the recent ones instead.
  const ago = (iso) => {
    const t = Date.parse(iso);
    if (!t) return '';
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    if (m < 24 * 60) return `${Math.round(m / 60)} h ago`;
    return new Date(t).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  };
  async function viewHistory() {
    const host = liveHost();
    view(`<section class="card page-head"><div><span class="tag">Recent changes</span><h1>What changed <span class="dim">on the live site.</span></h1>
<p class="lead">Online, there is no publish step: every save goes live on ${esc(host)} by itself, about a minute later. If the site still looks old after that, refresh it.</p></div>
<div class="side"><a class="btn btn--gold" href="${esc(liveLink())}" target="_blank" rel="noopener" data-live>View live site ${ring('up')}</a></div></section>
${S.rendererCurrent ? '' : `<section class="card alert alert--warn"><span class="alert-ic">${ic('alert')}</span><div><h2>The admin needs updating</h2><p>The website's page design is newer than this admin. Saving still works, but the pages are rebuilt on GitHub, so changes take about two minutes to appear.</p><div class="fix"><span class="label">How to fix it</span>Ask Prakrisht to run npm run deploy in the _dev/admin-cloud folder (SETUP.md, step 2).</div></div><span></span></section>`}
<section class="card" data-history><p class="loading"><span class="spinner"></span> Loading the recent changes…</p></section>`);
    const hash = current;
    let h;
    try { h = await api('/api/history'); } catch (e) {
      if (current !== hash) return;
      $('[data-history]').innerHTML = '<p class="muted">The list of recent changes is not available right now.</p>';
      showError(e, "Couldn't load the recent changes");
      return;
    }
    if (current !== hash) return;
    const row = (x) => `<li><span class="code mod">${esc(ago(x.date))}</span><span class="what"><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title.charAt(0).toUpperCase() + x.title.slice(1))}</a></span><span class="path">${esc(x.by ? `by ${x.by}` : '')}</span></li>`;
    $('[data-history]').innerHTML = `<div class="section-head"><div><h2>Saved with the admin <span class="dim">(${h.items.length})</span></h2><p>Newest first. Each line is one save; open it to see exactly what changed.</p></div>
<div class="btn-row"><button class="btn btn--ghost btn--sm" type="button" data-refresh>${ic('refresh')} Check again</button></div></div>
${h.items.length ? `<ul class="files" data-history-list>${h.items.map(row).join('')}</ul>` : '<p class="empty-note">Nothing has been saved with the online admin yet.</p>'}`;
    $('[data-refresh]').addEventListener('click', () => render(current));
  }
  async function viewPublish() {
    if (cloud()) { await viewHistory(); return; }
    const host = (S.site?.url || 'the live site').replace(/^https?:\/\//, '');
    view(`<section class="card page-head"><div><span class="tag">Publish</span><h1>Put your changes <span class="dim">on the live site.</span></h1>
<p class="lead">Everything saved in the admin changes this laptop's copy of the website. Publishing sends it to ${esc(host)} for everyone to see. Check the preview first if you like.</p></div>
<div class="side"><a class="btn btn--ghost" href="/" target="_blank" rel="noopener">Preview the site ${ring('up')}</a></div></section>
<section class="card" data-gitcard><p class="loading"><span class="spinner"></span> Checking what has changed…</p></section>`);
    const hash = current;
    let info;
    try { info = await api('/api/git'); } catch (e) {
      if (current !== hash) return;
      $('[data-gitcard]').innerHTML = '<p class="muted">The list of changes is not available.</p>';
      showError(e, "Couldn't check what has changed");
      return;
    }
    if (current !== hash) return;
    drawPublish(info, host);
  }
  function drawPublish(info, host, keep = null) {
    const card = $('[data-gitcard]');
    if (!card) return;
    const n = info.files.length;
    const canPublish = (n || info.ahead) && info.branch === 'main';
    const suggestion = S.log.length ? S.log.join('; ').slice(0, 190) : 'Update website content';
    card.innerHTML = `${info.dryRun ? '<p class="warn-box" style="margin-bottom:20px"><b>Practice mode.</b> The admin was started with --dry-run, so Publish only shows what it would do. Nothing is sent.</p>' : ''}
<div class="section-head"><div><h2>Changed files <span class="dim">(${n})</span></h2>
<p>${n ? 'These files are different from what is on the live site.' : info.ahead ? `Nothing new here, but ${plural(info.ahead, 'saved version')} still ${info.ahead === 1 ? 'needs' : 'need'} to be sent.` : 'Nothing has changed since the last publish. Everything is live.'}${info.last ? ` Last saved version: ${esc(info.last)}.` : ''}</p></div>
<div class="btn-row"><button class="btn btn--ghost btn--sm" type="button" data-rebuild title="Regenerate every page from the project data">Rebuild pages</button><button class="btn btn--ghost btn--sm" type="button" data-refresh>${ic('refresh')} Check again</button></div></div>
${n ? `<ul class="files" data-files>${info.files.map(fileRow).join('')}</ul>` : ''}
${info.branch !== 'main' ? `<p class="warn-box" style="margin-top:18px">This folder is on the <b>${esc(info.branch)}</b> branch, not <b>main</b>, so publishing is switched off. Ask your developer to switch it back to main.</p>` : ''}
${canPublish ? `<div class="form" style="margin-top:26px" data-pubform>
${field('message', 'What changed? <span class="opt">(a short note kept in the site history)</span>', input('message', keep?.message ?? suggestion, 'type="text" maxlength="200"'))}
<div class="btn-row" data-pubrow><button class="btn btn--gold" type="button" data-publish>Publish to the live site ${ring('up')}</button></div>
<div class="confirm-inline card--gold" data-confirm hidden role="alertdialog" aria-labelledby="confirm-title"><h3 id="confirm-title">Publish now?</h3>
<p>This puts ${n ? `<b>${plural(n, 'changed file')}</b>` : 'your saved changes'} on <b>${esc(host)}</b> for everyone to see.${info.dryRun ? ' (Practice mode: nothing will actually be sent.)' : ''}</p>
<div class="btn-row"><button class="btn btn--ink" type="button" data-yes>Yes, publish now ${ring('up')}</button><button class="btn btn--white" type="button" data-no>Not yet</button></div></div>
</div>` : ''}
<div data-result>${keep?.result || ''}</div>`;
    const reload = async () => {
      try { const fresh = await api('/api/git'); drawPublish(fresh, host, { message: $('#f-message')?.value, result: $('[data-result]', card).innerHTML }); refreshPublishCount(); } catch (e) { showError(e, "Couldn't check what has changed"); }
    };
    $('[data-refresh]', card).addEventListener('click', reload);
    $('[data-rebuild]', card).addEventListener('click', (e) => busy(e.currentTarget, 'Rebuilding…', async () => {
      try { const r = await api('/api/build', {}); toast('Pages rebuilt', r.output); await reload(); } catch (err) { showError(err, "Couldn't rebuild the pages"); }
    }));
    if (!canPublish) return;
    const form = $('[data-pubform]', card);
    const row = $('[data-pubrow]', card);
    const box = $('[data-confirm]', card);
    $('[data-publish]', card).addEventListener('click', () => {
      clearAlerts();
      if (!$('#f-message').value.trim()) { markErrors(form, { message: 'Write a short note, for example: Added photos of Royal Green Homes.' }); return; }
      markErrors(form, {});
      row.hidden = true;
      box.hidden = false;
      $('[data-no]', box).focus();
    });
    $('[data-no]', box).addEventListener('click', () => { box.hidden = true; row.hidden = false; $('[data-publish]', card).focus(); });
    $('[data-yes]', box).addEventListener('click', (e) => busy(e.currentTarget, 'Publishing…', async () => {
      try {
        const r = await api('/api/publish', { message: $('#f-message').value });
        const result = r.dryRun
          ? `<div class="done-card" style="margin-top:26px" data-done><span class="label">Practice run finished</span><p class="big">Nothing was sent.</p><p class="muted">This is what a real publish would do:</p><pre class="output">${esc(r.output)}</pre></div>`
          : `<div class="done-card" style="margin-top:26px" data-done><span class="label">Published</span><p class="big">Done. Live in about a minute.</p><p>Open <a href="${esc(S.site.url)}" target="_blank" rel="noopener">${esc(host)}</a> in a minute to see it. If it looks unchanged, refresh the page.</p><details><summary class="muted" style="cursor:pointer">What Git said</summary><pre class="output">${esc(r.output)}</pre></details></div>`;
        if (!r.dryRun) { S.log = []; try { sessionStorage.removeItem('dh-admin-log'); } catch { /* ignore */ } }
        const fresh = await api('/api/git').catch(() => info);
        drawPublish(fresh, host, { message: r.dryRun ? $('#f-message').value : '', result });
        refreshPublishCount();
        toast(r.dryRun ? 'Practice run finished' : 'Published. Live in about a minute.');
      } catch (err) {
        box.hidden = true;
        row.hidden = false;
        showError(err, 'Publishing did not finish');
      }
    }));
  }

  /* ---------- start ---------- */
  // Photos are made in the browser: every current browser can do it (Safari with the admin's own WebP encoder).
  // Only a very old browser can't, so say so up front instead of after someone picks photos.
  const canMakePhotos = () => typeof createImageBitmap === 'function' && typeof ImageData === 'function' && (canvasWebp() || (typeof WebAssembly === 'object' && typeof WebAssembly.validate === 'function'));
  async function init() {
    setupChrome();
    try { await load(); } catch (e) {
      $('#view').innerHTML = '';
      showError(e, "The admin couldn't load the website data");
      return;
    }
    setupChrome();
    if (!canMakePhotos()) {
      const w = document.createElement('section');
      w.className = 'card alert alert--warn';
      w.innerHTML = `<span class="alert-ic">${ic('alert')}</span><div><h2>Photos can't be added from this browser</h2><p>Changing details and settings works here, but this browser is too old to prepare photos for the website. Update it (on an iPhone or iPad: Settings → General → Software Update), or use a recent Chrome, Edge, Firefox or Safari.</p></div><span></span>`;
      $('#main').prepend(w);
    }
    if (!location.hash) history.replaceState(null, '', '#/projects');
    render(location.hash);
  }
  init();
})();
