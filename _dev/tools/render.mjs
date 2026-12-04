// Dream Heights Infratech — page renderer. Pure function, no file system: data in, pages out.
// Used by the build CLI (_dev/tools/build.mjs) and by the online admin (Cloudflare Worker).
export const GENERATED = ['index.html', '404.html', '404', 'projects', 'gallery', 'services', 'about', 'contact', 'css', 'js', 'sitemap.xml', 'robots.txt', 'gallery.html', 'projects.html', 'services.html'];

/**
 * input: { site, projects, siteCss, siteJs, fontUrl(weight) => url, preview?, year? }
 * returns: { [repoRelativePath]: fileContents }
 */
export function render({ site, projects, siteCss, siteJs, fontUrl, preview = false, year = new Date().getFullYear() }) {
  const PREVIEW = preview;
  const GAPS = preview; // placeholder boxes and "to be added" lines appear only in the preview build
  const files = {};
  projects = JSON.parse(JSON.stringify(projects));
  const WEIGHTS = [400, 500, 600];
  const FACES = WEIGHTS.map((w) => `@font-face{font-family:"General Sans";font-style:normal;font-weight:${w};font-display:swap;src:url(${fontUrl(w)}) format("woff2")}`).join('\n');
  const CSS = FACES + '\n' + siteCss;
  const JS = siteJs;
  const YEAR = year;

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthYear = (ym) => { if (!ym) return ''; const [y, m] = ym.split('-'); return `${MONTHS[+m - 1]} ${y}`; };
const years = (p) => { const a = p.start?.slice(0, 4); const b = p.end?.slice(0, 4); if (!a) return ''; if (p.status === 'ongoing' || !b) return `${a}–now`; return a === b ? a : `${a}–${b.slice(2)}`; };
const period = (p) => p.status === 'ongoing' ? `Since ${monthYear(p.start)}` : [monthYear(p.start), monthYear(p.end)].filter(Boolean).join(' – ');
const inr = (v) => { if (!v) return ''; if (v >= 1e7) return `₹${+(v / 1e7).toFixed(2)} crore`; if (v >= 1e5) return `₹${+(v / 1e5).toFixed(2)} lakh`; return `₹${v.toLocaleString('en-IN')}`; };
const inrShort = (v) => inr(v).replace(' crore', ' cr').replace(' lakh', ' L');
const sqft = (p) => p.size ? `${p.size.toLocaleString('en-IN')}${p.sizePlus ? '+' : ''} sq ft` : '';
const place = (p) => (p.town === p.state || !p.state) ? p.town : `${p.town}, ${p.state}`;
const town = (p) => p.town.replace(/^Sector \d+,\s*/, '');
const pad2 = (n) => String(n).padStart(2, '0');
const months = (a, b) => { const [y1, m1] = a.split('-').map(Number); const [y2, m2] = b.split('-').map(Number); return (y2 - y1) * 12 + (m2 - m1) + 1; };
const duration = (p) => { if (!p.start) return '—'; if (p.status === 'ongoing') return `Since ${p.start.slice(0, 4)}`; if (!p.end) return '—'; const n = months(p.start, p.end); return n >= 24 ? `${+(n / 12).toFixed(1)} years` : `${n} months`; };
const CATS = {
  industrial: { name: 'Industrial', blurb: 'Factory buildings, print and packaging plants, office blocks inside plants.' },
  residential: { name: 'Residential', blurb: 'Apartment blocks, villas and housing for developers.' },
  interiors: { name: 'Commercial & interiors', blurb: 'Cafés, offices and receptions, from layout to final finishes.' },
  infrastructure: { name: 'Water & infrastructure', blurb: 'Rainwater harvesting, drainage, water supply and site works.' },
};
const STATES = [...new Set(projects.map((p) => p.state))].sort((a, b) => projects.filter((p) => p.state === b).length - projects.filter((p) => p.state === a).length || (a === 'Chandigarh') - (b === 'Chandigarh'));
const listJoin = (a) => a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
projects.sort((a, b) => (b.start || '').localeCompare(a.start || ''));
const bySlug = Object.fromEntries(projects.map((p) => [p.slug, p]));
const cover = (p) => p.photos.find((x) => x.cover) || p.photos[0];
const done = projects.filter((p) => p.status === 'completed');
const ongoing = projects.filter((p) => p.status === 'ongoing');
const featured = projects.filter((p) => p.featured).sort((a, b) => a.featured - b.featured);
const biggest = projects.filter((p) => p.size).sort((a, b) => b.size - a.size)[0];
const topValue = projects.filter((p) => p.value).sort((a, b) => b.value - a.value)[0];
const TOWNS = [...new Set(projects.map(town))];
const PROCESS = [
  ['Site visit', 'We visit the plot or building, take measurements and listen to what you need.'],
  ['Drawings and estimate', 'Drawings and an itemised estimate (BOQ), so the cost is clear before work starts.'],
  ['Agreement', 'Scope, schedule and payment stages written down and signed.'],
  ['Construction', 'Our engineers run the site and send you regular photo updates.'],
  ['Handover', 'We walk the finished work with you, fix any snags and hand over the keys.'],
];
const STAGE = { n: 4, of: PROCESS.length, name: PROCESS[3][0] }; // ongoing projects are in construction

/* Paths */
let DEPTH = 0;
const asset = (p) => PREVIEW ? '../'.repeat(DEPTH) + p : '/' + p;
const link = (p) => PREVIEW ? '../'.repeat(DEPTH) + p + 'index.html' : '/' + p;
const abs = (p) => site.url + '/' + p;
const plink = (p) => link(`projects/${p.slug}/`);

const srcset = (ph) => ph.sizes.map((w) => `${asset(ph.file)}-${w}.webp ${w}w`).join(', ');
const pick = (ph, want) => ph.sizes.reduce((best, w) => (w >= want && (best < want || w < best)) ? w : best, ph.sizes[0]);
const largest = (ph) => `${asset(ph.file)}-${ph.sizes[ph.sizes.length - 1]}.webp`;
function img(ph, { sizes = '100vw', alt = '', eager = false, want = 960, lazySwap = false } = {}) {
  if (!ph) return '';
  const src = `${asset(ph.file)}-${pick(ph, want)}.webp`;
  const a = `alt="${esc(alt || ph.caption)}" width="${ph.w}" height="${ph.h}" decoding="async"`;
  if (lazySwap) return `<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="${src}" data-srcset="${srcset(ph)}" sizes="${sizes}" ${a}>`;
  return `<img src="${src}" srcset="${srcset(ph)}" sizes="${sizes}" ${a}${eager ? ' fetchpriority="high"' : ' loading="lazy"'}>`;
}
const noPhoto = () => `<div class="no-photo"><img src="${asset('images/brand/mark-gold.png')}" alt="" width="46" height="51"><span>Photos coming soon</span></div>`;

/* ---------- icons (Lucide, ISC; WhatsApp glyph from Simple Icons, CC0) ---------- */
const ICONS = {
  phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
  mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  arrow: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  up: '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
  menu: '<path d="M4 8h16"/><path d="M4 16h16"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  facebook: '<path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"/>',
  instagram: '<rect width="20" height="20" x="2" y="2" rx="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><path d="M17.5 6.5h.01"/>',
};
const WA = '<path fill="currentColor" stroke="none" d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z"/>';
const sprite = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${Object.entries(ICONS).map(([k, v]) => `<symbol id="i-${k}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${v}</symbol>`).join('')}<symbol id="i-wa" viewBox="0 0 24 24">${WA}</symbol></defs></svg>`;
const ic = (k, cls = 'icon') => `<svg class="${cls}" aria-hidden="true"><use href="#i-${k}"/></svg>`;
const ring = (k = 'up') => `<span class="ring">${ic(k)}</span>`;
const BIG_ARROW = '<svg class="arrow" viewBox="0 0 100 100" aria-hidden="true"><path d="M22 6h72v72H74V40.1L17.1 97 3 82.9 59.9 26H22z" fill="currentColor"/></svg>';

const waLink = (text = 'Hello, I would like to discuss a construction project.') => `https://wa.me/${site.whatsapp}?text=${encodeURIComponent(text)}`;
const tel = `tel:${site.phone}`;
const phoneTxt = esc(site.phoneDisplay).replace(/ /g, '&nbsp;');
const fullAddress = () => { const a = site.address; return `${a.line1}, ${a.line2}, ${a.district}, ${a.region} ${a.postalCode}`; };

/* ---------- shared header, footer, page shell ---------- */
const NAV = [['projects/', 'Projects'], ['services/', 'Services'], ['gallery/', 'Gallery'], ['about/', 'About'], ['contact/', 'Contact']];
const brand = () => `<a class="brand" href="${link('')}" aria-label="${esc(site.name)}, home"><img src="${asset('images/brand/mark-gold.png')}" alt="" width="26" height="29"><span class="brand-name">Dream Heights <span>Infratech</span></span></a>`;

function header(current) {
  return `<header class="site-header"><div class="header-bar">
${brand()}
<nav class="nav" aria-label="Main">${NAV.map(([p, l]) => `<a href="${link(p)}"${current === p ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
${ongoing.length ? `<a class="tag tag--live header-status" href="${link('projects/')}?status=ongoing">${ongoing.length} sites live</a>` : ''}
<a class="btn btn--gold btn--sm header-cta" href="${link('contact/')}#enquiry">Get an estimate ${ring()}</a>
<a class="call-btn" href="${tel}" aria-label="Call&nbsp;${phoneTxt}">${ic('phone')}</a>
<button class="menu-btn" type="button" data-menu-open aria-controls="menu" aria-expanded="false" aria-label="Open menu">${ic('menu')}</button>
<span class="scroll-line" aria-hidden="true"></span>
</div></header>
<div class="menu" id="menu" hidden role="dialog" aria-modal="true" aria-label="Menu">
<div class="header-bar">${brand()}<button class="menu-btn" type="button" data-menu-close aria-label="Close menu">${ic('x')}</button></div>
<nav aria-label="Mobile">${[['', 'Home'], ...NAV].map(([p, l]) => `<a href="${link(p)}"${current === p ? ' aria-current="page"' : ''}>${l}${ic('up')}</a>`).join('')}</nav>
<div class="menu-foot"><a class="btn btn--gold" href="${waLink()}">WhatsApp us ${ring('wa')}</a><a class="btn btn--ink" href="${tel}">Call&nbsp;${phoneTxt} ${ring('phone')}</a><p>${esc(fullAddress())}</p></div>
</div>`;
}

const ctaCard = (title = 'Have a site in mind?', text = 'Send us the location and a rough size. We will visit, talk it through and send you a written estimate.') => `<section class="card card--gold cta-card reveal" aria-label="Start a project"><div><span class="label">Start a project</span><h2 style="margin-top:18px">${title === 'Have a site in mind?' ? `Have a ${pillOf(featuredCovers().slice().reverse(), .1)} site in mind?` : esc(title)}</h2><p>${esc(text)}</p></div>
<div class="cta-side">${badge(link('contact/') + '#enquiry', 'Start a project', 'TALK TO AN ENGINEER · FREE SITE VISIT · ')}<div class="btn-row"><a class="btn btn--ink" href="${waLink()}">WhatsApp us ${ring('wa')}</a><a class="btn btn--white" href="${tel}">${phoneTxt} ${ring('phone')}</a></div></div></section>`;

function footer() {
  const cats = Object.entries(CATS).map(([k, c]) => `<li><a href="${link('projects/')}?category=${k}">${esc(c.name)}</a></li>`).join('');
  return `<footer class="card card--ink site-footer on-ink">
<div class="footer-grid">
<div>${brand()}<p class="intro">Civil and interior contractors from Pinjore, building across ${esc(listJoin(STATES))}.</p>
<div class="social">${site.social.facebook ? `<a href="${esc(site.social.facebook)}" aria-label="Facebook">${ic('facebook')}</a>` : ''}${site.social.instagram ? `<a href="${esc(site.social.instagram)}" aria-label="Instagram">${ic('instagram')}</a>` : ''}<a href="${waLink()}" aria-label="WhatsApp">${ic('wa')}</a></div></div>
<div><h2>Contact</h2><ul><li><a href="${tel}">${phoneTxt}</a></li><li><a href="${waLink()}">WhatsApp</a></li><li><a href="mailto:${esc(site.email)}">${esc(site.email)}</a></li>${site.hours ? `<li>${esc(site.hours)}</li>` : (GAPS ? '<li><span class="gap">Office hours: to be added</span></li>' : '')}</ul></div>
<div><h2>Office</h2><address>${esc(site.address.line1)}<br>${esc(site.address.line2)}<br>${esc(site.address.district)}, ${esc(site.address.region)} ${esc(site.address.postalCode)}</address><p style="margin-top:12px"><a class="text-link" href="${esc(site.mapsUrl)}">Google Maps ${ic('up')}</a></p></div>
<div><h2>Work</h2><ul>${cats}<li><a href="${link('gallery/')}">Gallery</a></li></ul></div>
</div>
<div><div class="wordmark" aria-hidden="true">Dream Heights</div>
<div class="footer-base"><span>&copy; <span data-year>${YEAR}</span> ${esc(site.name)}</span>${site.gstin ? `<span>GSTIN ${esc(site.gstin)}</span>` : (GAPS ? '<span class="gap">GSTIN: to be added</span>' : '')}</div></div>
</footer>`;
}

const lightbox = () => `<div class="lightbox" id="lightbox" hidden role="dialog" aria-modal="true" aria-label="Photo viewer">
<div class="lb-top"><span class="lb-count"></span><button class="lb-btn lb-close" type="button" aria-label="Close">${ic('x')}</button></div>
<div class="lb-stage"><button class="lb-btn lb-prev" type="button" aria-label="Previous photo">${ic('left')}</button><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""><button class="lb-btn lb-next" type="button" aria-label="Next photo">${ic('right')}</button></div>
<div class="lb-bar"><p><span class="label" data-lb-title></span><span data-lb-caption></span></p><a class="btn btn--gold btn--sm" data-lb-link href="#" hidden>View project ${ring()}</a></div>
</div>`;

const orgLD = () => ({
  '@context': 'https://schema.org', '@type': 'GeneralContractor', '@id': site.url + '/#business',
  name: site.name, url: site.url + '/', telephone: site.phone, email: site.email,
  logo: abs('images/brand/mark-gold.png'), image: abs('images/og/default.jpg'),
  address: { '@type': 'PostalAddress', streetAddress: `${site.address.line1}, ${site.address.line2}`, addressLocality: site.address.locality, addressRegion: site.address.region, postalCode: site.address.postalCode, addressCountry: site.address.country },
  areaServed: STATES.map((s) => ({ '@type': 'State', name: s })),
  sameAs: Object.values(site.social).filter(Boolean),
  ...(site.mapsUrl ? { hasMap: site.mapsUrl } : {}),
  ...(site.geo ? { geo: { '@type': 'GeoCoordinates', latitude: site.geo.lat, longitude: site.geo.lng } } : {}),
  ...(site.founded ? { foundingDate: String(site.founded) } : {}),
});

function shell({ path: p, title, description, body, current = '', og = 'images/og/default.jpg', ld = [], type = 'website', cta = true }) {
  DEPTH = p ? p.split('/').filter(Boolean).length : 0;
  const fontsHead = PREVIEW ? '' : WEIGHTS.filter((w) => w !== 400).concat(400).slice(-2).map((w) => `<link rel="preload" href="/fonts/general-sans-${w}.woff2" as="font" type="font/woff2" crossorigin>`).join('');
  const css = PREVIEW ? `<style>${CSS}</style>` : `<link rel="stylesheet" href="/css/site.css">`;
  const js = PREVIEW ? `<script>${JS}</script>` : `<script src="/js/site.js" defer></script>`;
  const html = `<!DOCTYPE html>
<html lang="en-IN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${p === '404/' ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${abs(p)}">`}
<meta property="og:type" content="${type}"><meta property="og:site_name" content="${esc(site.name)}"><meta property="og:locale" content="en_IN">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${abs(p === '404/' ? '' : p)}"><meta property="og:image" content="${abs(og)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#e8e7e2">
<link rel="icon" href="${asset('favicon.ico')}" sizes="any"><link rel="apple-touch-icon" href="${asset('images/brand/apple-touch-icon.png')}">
${fontsHead}
${css}
${ld.map((o) => `<script type="application/ld+json">${JSON.stringify(o)}</script>`).join('\n')}
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
${sprite}
${header(current)}
<main id="main" class="frame">
${body}
${cta ? ctaCard() : ''}
${footer()}
</main>
<nav class="dock" aria-label="Quick contact"><a href="${tel}">${ic('phone')}Call</a><a href="${waLink()}">${ic('wa')}WhatsApp</a></nav>
${lightbox()}
<div class="cursor" aria-hidden="true">View</div>
${js}
</body>
</html>`;
  files[p + 'index.html'] = html;
}

/* ---------- shared blocks ---------- */
const crumbs = (items) => `<ol class="crumbs">${items.map(([href, label]) => href ? `<li><a href="${href}">${esc(label)}</a></li>` : `<li aria-current="page">${esc(label)}</li>`).join('')}</ol>`;
const head = ({ label, title, text = '', more = '' }) => `<div class="head"><div>${label ? `<span class="tag">${esc(label)}</span>` : ''}<h2 style="margin-top:${label ? '20px' : '0'}">${title}</h2></div>${text || more ? `<div class="aside">${text ? `<p>${text}</p>` : ''}${more}</div>` : ''}</div>`;
const stageBar = (dark = false) => `<div class="stage"><div class="stage-track"><span class="stage-fill" style="--w:${Math.round((STAGE.n - .5) / STAGE.of * 100)}%"></span></div><div class="stage-labels"><span>Stage ${STAGE.n} of ${STAGE.of}</span><strong>${STAGE.name}</strong></div></div>`;
const metaLine = (p) => [town(p), years(p), inr(p.value)].filter(Boolean).join(' · ');

function pcard(p, n, { cls = '', sizes = '(min-width: 1100px) 33vw, (min-width: 640px) 50vw, 90vw', want = 960, heading = 'h3' } = {}) {
  const ph = cover(p);
  return `<a class="pcard ${cls} reveal" href="${plink(p)}" data-item data-category="${p.categories.join(' ')}" data-status="${p.status}" data-cursor>
${ph ? img(ph, { sizes, alt: `${p.title}, ${place(p)}`, want }) : noPhoto()}
${p.status === 'ongoing' ? '<span class="tag tag--live tag--glass">On site now</span>' : ''}
<div class="plabel"><span class="index">${pad2(n)} · ${esc(CATS[p.categories[0]].name)}</span><${heading}>${esc(p.title)}</${heading}><p>${esc(metaLine(p))}</p><span class="ring-link">${ic('up')}</span></div>
</a>`;
}

const faqHtml = (items) => `<div class="faq">${items.filter(([, , todo]) => GAPS || !todo).map(([q, a, todo]) => `<details><summary>${esc(q)}</summary><div>${todo ? `<div class="placeholder">${esc(a)}</div>` : `<p>${esc(a)}</p>`}</div></details>`).join('')}</div>`;
const FAQ = [
  ['Which areas do you work in?', `Our office is in Pinjore, and we have built in ${listJoin(STATES)}. Ask us about sites further away.`, false],
  ['Do you take turnkey projects?', 'To be answered by Dream Heights.', true],
  ['How do you price a job?', 'To be answered by Dream Heights: per square foot, by itemised estimate (BOQ), or both.', true],
  ['Can you prepare drawings and get the building plan approved?', 'Yes. We prepare architectural drawings and 3D views and handle building plan approvals.', false],
  ['How long does a factory building take?', 'To be answered by Dream Heights, ideally with a typical range.', true],
  ['How do we get started?', 'Call or WhatsApp us with the site location and a rough size. We arrange a site visit, then send drawings and an estimate.', false],
];

const numGrid = () => {
  const cells = [
    [String(projects.length), 'Projects'], [String(done.length), 'Handed over'], [String(ongoing.length), 'On site now'],
    topValue ? [inrShort(topValue.value).replace(/ (cr|L)$/, '<small>$1</small>'), 'Largest contract'] : null,
    [String(STATES.length), 'States and UTs'], [String(TOWNS.length), 'Towns'],
  ].filter(Boolean);
  return `<div class="card num-grid reveal">${cells.map(([v, l]) => `<div><b data-count>${v}</b><span>${esc(l)}</span></div>`).join('')}</div>`;
};

const placesHtml = () => {
  const rows = TOWNS.map((t) => { const ps = projects.filter((p) => town(p) === t); return { t, ps, state: ps[0].state }; }).sort((a, b) => b.ps.length - a.ps.length);
  return `<section class="places reveal" aria-label="Where we work">
<div class="card card--ink on-ink"><span class="tag">Where we work</span><h2 style="margin-top:20px">Sites across <span class="dim">the region.</span></h2>
<ul class="state-list">${STATES.map((st) => `<li><span>${esc(st)}</span><span>${projects.filter((p) => p.state === st).length}</span></li>`).join('')}</ul></div>
<div class="card towns">${rows.map(({ t, ps, state }) => `<a class="town" href="${ps.length === 1 ? plink(ps[0]) : link('projects/')}"><span>${esc(t)}<small>${esc(state === t ? 'Union territory' : state)}</small></span><small>${ps.length === 1 ? esc(ps[0].title) : `${ps.length} projects`}</small></a>`).join('')}</div>
</section>`;
};

const SERVICES = [
  { id: 'industrial', cat: 'industrial', title: 'Industrial buildings', text: 'Factory and plant buildings for manufacturers in the Pinjore, Baddi and Dera Bassi industrial belts, with the offices and utilities that go with them.', items: ['Factory buildings', 'Warehouses', 'Office blocks inside plants', 'Pump stations', 'Water treatment plants', 'Water storage tanks'] },
  { id: 'residential', cat: 'residential', title: 'Residential construction', text: 'Housing for developers and private owners, from apartment blocks to villas.', items: ['Apartment blocks', 'Villas and row houses', 'Independent houses', 'Hotels'] },
  { id: 'interiors', cat: 'interiors', title: 'Commercial buildings and interiors', text: 'Shops, offices, cafés and receptions, designed and fitted out by the same team that builds the shell.', items: ['Commercial and office buildings', 'Café and restaurant fit-outs', 'Interior design', 'Exterior design', 'Painting', 'Electrical works'] },
  { id: 'infrastructure', cat: 'infrastructure', title: 'Water and infrastructure', text: 'The services and site works that keep a building or campus running.', items: ['Rainwater harvesting', 'Water supply', 'Sewerage', 'Storm water drainage', 'Street lighting', 'Fire fighting', 'Earthwork and grading', 'Roads and paving'] },
  { id: 'renovation', cat: null, title: 'Renovation and maintenance', text: 'Repairs and upgrades to existing buildings, roads and services, and upkeep after handover.', items: ['Building renovation', 'Industrial building upgrades', 'Road and drainage repairs', 'Waterproofing', 'Post-construction repairs', 'Maintenance contracts'] },
  { id: 'design', cat: null, title: 'Design and approvals', text: 'Drawings, 3D views and building plan approvals, plus the finishing work around the building.', items: ['Architectural design', '3D modelling', 'Building plan approvals', 'Landscaping', 'Plantation', 'Fencing'] },
];
/* ---------- photo references from site.json (never hard-coded, never crash) ---------- */
const PH = site.placeholders || {};
const byFeat = projects.filter((p) => p.photos.length).sort((a, b) => (a.featured || 99) - (b.featured || 99));
// A ref is "placeholder:<name>" or ["project-slug", photoIndex]. Unknown refs resolve to null.
const resolve = (ref) => {
  if (typeof ref === 'string' && ref.startsWith('placeholder:')) { const m = PH[ref.slice(12)]; return m ? { ph: m, label: m.label, alt: m.caption, p: null } : null; }
  if (Array.isArray(ref)) { const p = bySlug[ref[0]]; const ph = p && p.photos[ref[1]]; return ph ? { ph, label: CATS[p.categories[0]] ? CATS[p.categories[0]].name : '', alt: `${p.title}, ${place(p)}`, p } : null; }
  return null;
};
const catCover = (cat) => { const p = byFeat.find((x) => x.categories[0] === cat) || byFeat.find((x) => x.categories.includes(cat)) || byFeat[0]; return p ? { ph: cover(p), p, alt: `${p.title}, ${place(p)}` } : null; };
const sectionPhoto = (key, cat) => resolve((site.sectionPhotos || {})[key]) || catCover(cat || key);
const photoOf = (key, cat) => { const r = sectionPhoto(key, cat); return r && r.ph; };
const refs = (list) => (list || []).map(resolve).filter(Boolean);
const pillOf = (list, delay = 0) => list.length ? `<span class="ip" aria-hidden="true" style="animation-delay:${delay}s">${list.map((r, i) => `<img ${i ? `src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src` : 'src'}="${asset(r.ph.file)}-${pick(r.ph, 480)}.webp" alt="" width="480" height="${Math.round(480 * r.ph.h / r.ph.w)}"${i === 0 ? ' class="on"' : ''}>`).join('')}</span>` : '';
const badge = (href, label, text = 'DREAM HEIGHTS · FOUNDATION TO FINISH · ') => `<div class="badge"><svg class="badge-ring" viewBox="0 0 132 132" aria-hidden="true"><defs><path id="bc-${label.length}" d="M66 66m-52 0a52 52 0 1 1 104 0a52 52 0 1 1-104 0"/></defs><text><textPath href="#bc-${label.length}" textLength="325" lengthAdjust="spacing">${esc(text)}</textPath></text></svg><a href="${href}" aria-label="${esc(label)}">${ic('up')}</a></div>`;
const gableMini = (list) => list.length ? `<div class="gable-mini" aria-hidden="true">${list.slice(0, 4).map((r, i) => `<img ${i ? `src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src` : 'src'}="${asset(r.ph.file)}-${pick(r.ph, 960)}.webp" alt="" width="960" height="${Math.round(960 * r.ph.h / r.ph.w)}"${i ? '' : ' loading="lazy"'}${i === 0 ? ' class="on"' : ''}>`).join('')}</div>` : '';
const featuredCovers = () => byFeat.slice(0, 4).map((p) => ({ ph: cover(p), p }));
const processCard = () => `<section class="card reveal" aria-label="How we work">${head({ label: 'How we work', title: 'From first visit <span class="dim">to handover.</span>', text: 'Every job follows the same five steps, whatever its size.' })}
<ol class="process" data-process>${PROCESS.map(([t, d]) => `<li><h3>${esc(t)}</h3><p>${esc(d)}</p></li>`).join('')}</ol></section>`;

const QUOTED = projects.filter((p) => p.testimonial && p.testimonial.text);
const quoteSection = () => {
  const q = QUOTED[0];
  const quote = q ? `<div class="card quote-card reveal"><div><span class="tag">From our clients</span></div><figure style="margin:0"><div class="quote-mark" aria-hidden="true">&ldquo;</div><blockquote>${esc(q.testimonial.text)}</blockquote><figcaption class="muted" style="margin-top:14px">${esc(q.testimonial.name)}${q.testimonial.role ? `, ${esc(q.testimonial.role)}` : ''} · <a href="${plink(q)}">${esc(q.title)}</a></figcaption></figure></div>`
    : GAPS ? `<div class="card quote-card reveal"><div><span class="tag">From our clients</span></div><div><div class="quote-mark" aria-hidden="true">&ldquo;</div><div class="placeholder"><strong>Client quote goes here.</strong> One or two lines from a client, with their name and company, used only with their permission.</div></div></div>` : '';
  const faq = `<div class="card reveal">${head({ label: 'Questions', title: 'Good to know.', more: quote ? '' : `<a class="btn btn--ghost btn--sm" href="${link('services/')}#questions">All questions ${ring()}</a>` })}${faqHtml(FAQ.slice(0, quote ? 4 : 6))}</div>`;
  return quote ? `<section class="duo" aria-label="Clients and questions">${quote}${faq}</section>` : `<section aria-label="Questions">${faq}</section>`;
};

/* ---------- pages ---------- */
function home() {
  DEPTH = 0;
  const hero = site.hero || {};
  let windowRefs = refs(hero.window);
  if (!windowRefs.length) windowRefs = refs(site.heroSlides);
  if (!windowRefs.length) windowRefs = featuredCovers();
  const fallbackPills = [featuredCovers().filter((r) => r.p.categories.includes('residential')), featuredCovers().filter((r) => r.p.categories.includes('industrial')), featuredCovers().filter((r) => r.p.categories.includes('interiors'))];
  const pills = [0, 1, 2].map((i) => { const r = refs((hero.pills || [])[i]); return r.length ? r : fallbackPills[i]; });
  const clients = [...new Set(projects.map((p) => p.client))];
  const wb = [
    ['Factories', 'industrial', photoOf('industrial'), 'industrial'],
    ['Housing', 'residential', photoOf('residential'), 'residential'],
    ['Interiors', 'interiors', photoOf('interiors-tile', 'interiors'), 'interiors'],
    ['Water & drainage', 'infrastructure', photoOf('infrastructure'), 'infrastructure'],
    ['Renovation', 'renovation', photoOf('renovation', 'industrial'), null],
    ['Design & approvals', 'design', photoOf('design', 'interiors'), null],
  ];
  const st = sectionPhoto('statement', 'residential');
  const stP = st && st.p;
  const W1 = windowRefs[0];
  const body = `
<section class="gable" id="gable" aria-label="Homes, factories and interiors">
<div class="gable-stage"><div class="gable-card" id="gable-card">
<div class="gable-head" id="gable-head"><h1><span class="w"><span>We build</span></span> ${pillOf(pills[0], .35)} <span class="w"><span style="animation-delay:.08s">homes,</span></span> ${pillOf(pills[1], .5)} <span class="w"><span style="animation-delay:.16s">factories</span></span> <span class="w"><span class="soft" style="animation-delay:.24s">&amp;</span></span> ${pillOf(pills[2], .65)} <span class="w"><span style="animation-delay:.32s">interiors.</span></span></h1></div>
<div class="gable-lede" id="gable-lede"><p>Civil and interior contractors from Pinjore, building across ${esc(listJoin(STATES))}, with our own engineers on every site.</p><div class="btn-row"><a class="btn btn--ink" href="${link('contact/')}#enquiry">Start a project ${ring()}</a><a class="btn btn--ghost" href="${link('projects/')}">See our work</a></div></div>
<div class="gable-win" id="gable-win"><div class="gable-slides">${windowRefs.map((r, n) => `<img${n === 0 ? ' class="on"' : ''} ${n ? `src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src` : 'src'}="${asset(r.ph.file)}-${pick(r.ph, 1600)}.webp" ${n ? 'data-srcset' : 'srcset'}="${srcset(r.ph)}" sizes="100vw" alt="${esc(r.alt)}" width="${r.ph.w}" height="${r.ph.h}" data-label="${pad2(n + 1)} · ${esc(r.label || '')}"${n === 0 ? ' fetchpriority="high"' : ''}>`).join('')}</div></div>
<div class="gable-cap" id="gable-cap"><span class="tag tag--dark" id="gable-cap-text">01 · ${esc(W1.label || '')}</span></div>
<div class="gable-badge" id="gable-badge">${badge(link('projects/'), 'See our projects')}</div>
<div class="gable-final" id="gable-final"><h2>Built for families, <em>factories and founders.</em></h2><div class="btn-row"><a class="btn btn--gold" href="${link('contact/')}#enquiry">Start a project ${ring()}</a><a class="btn btn--line-light" href="${link('projects/')}">See our work</a></div></div>
</div></div>
</section>

<section class="intro-row" aria-label="At a glance">
<div class="card card--gold stat-card reveal"><span class="label">Handed over</span><div><div class="big" data-count>${done.length}</div><p style="margin-top:12px">projects completed, and ${ongoing.length} more on site now.</p></div></div>
${topValue ? `<div class="card card--ink stat-card reveal"><span class="label">Largest contract</span><div><div class="big">${inrShort(topValue.value).replace(/ (cr|L)$/, '<small>$1</small>')}</div><p style="margin-top:12px">for a single project, including ${esc(topValue.title)}.</p></div></div>` : ''}
<div class="card hero-chips reveal"><div style="display:flex;justify-content:space-between;gap:16px;align-items:center"><span class="label">What we build</span><a class="text-link" href="${link('services/')}">All services ${ic('up')}</a></div>
<div class="chip-cloud">${[['Factories', 'industrial'], ['Warehouses', 'industrial'], ['Office blocks', 'industrial'], ['Apartments', 'residential'], ['Villas', 'residential'], ['Cafés & restaurants', 'interiors'], ['Offices & receptions', 'interiors'], ['Rainwater harvesting', 'infrastructure'], ['Renovation', 'renovation'], ['Plan approvals', 'design']].map(([l, id]) => `<a href="${link('services/')}#${id}">${esc(l)}</a>`).join('')}</div></div>
</section>

<section class="card card--ink marquee" aria-label="Clients"><div class="marquee-track">${[0, 1].map((k) => clients.map((c) => `<span${k ? ' aria-hidden="true"' : ''}>${esc(c)}</span>`).join('')).join('')}</div></section>

${st ? `<section class="card reveal" aria-label="What we do">
<div class="statement-top"><p>A civil construction firm from Pinjore, Panchkula. One team handles the structure, the services and the finishing, so you deal with one contractor from start to finish.</p><a class="btn btn--ghost" href="${link('about/')}">About us ${ring()}</a></div>
<h2 class="giant"><span class="sub">We build</span>Factories. Homes. <span class="gold">Interiors.</span></h2>
<div class="roof"><figure>${img(st.ph, { sizes: '100vw', want: 1600, alt: st.alt })}</figure>
${stP ? `<div class="roof-caption"><span class="index">${stP.status === 'ongoing' ? 'On site' : 'Completed'}</span><a href="${plink(stP)}">${esc(stP.title)}, ${esc(town(stP))}</a></div>` : ''}</div>
</section>` : ''}

<section class="card reveal" aria-label="Selected projects" data-slider>
<div class="slider-head"><div><span class="tag">Selected work</span><h2 style="margin-top:20px">Recent ${pillOf(featuredCovers(), .2)} projects <span class="dim">(${projects.length})</span></h2></div>
<div class="slider-ctrl"><button class="circle-btn" type="button" data-slide="-1" aria-label="Scroll back">${ic('left')}</button><button class="circle-btn" type="button" data-slide="1" aria-label="Scroll forward">${ic('right')}</button><a class="btn btn--ink btn--sm" href="${link('projects/')}">All projects ${ring()}</a></div></div>
<div class="slider" tabindex="0" aria-label="Projects">${featured.map((p, n) => pcard(p, n + 1, { sizes: '(min-width: 700px) 460px, 84vw' })).join('')}
<a class="pcard card--ink" href="${link('projects/')}" style="background:var(--ink);color:#fff;display:flex;flex-direction:column;justify-content:space-between;padding:28px"><span class="label">All work</span><div><h3 style="font-size:2.25rem;max-width:8ch">See all ${projects.length} projects</h3><span class="ring-link ring-link--gold" style="margin-top:24px">${ic('up')}</span></div></a></div>
</section>

<section class="numbers" aria-label="Numbers">
${biggest ? `<a class="card card--gold num-feature reveal" href="${plink(biggest)}" style="text-decoration:none"><span class="label">Largest single building</span>
<div class="big"><span data-count>${biggest.size.toLocaleString('en-IN')}</span>${biggest.sizePlus ? '+' : ''}<small>sq ft</small></div>
<div class="foot"><p>${esc(biggest.title)}${biggest.scope ? `: ${esc(biggest.scope.toLowerCase())}` : ''} in ${esc(place(biggest))}.</p>${BIG_ARROW}</div></a>` : ''}
${numGrid()}
</section>

<section class="webuild" aria-label="What we build">
<div class="card card--ink webuild-intro on-ink reveal"><div><span class="tag">What we build</span><h2 style="margin-top:20px">Six kinds of work.</h2><p class="muted" style="margin-top:16px">From factory sheds to café interiors. Each one links to the details and the jobs behind it.</p></div><a class="btn btn--white btn--sm" href="${link('services/')}">All services ${ring()}</a></div>
<div class="wb-row">${wb.map(([l, id, ph, cat]) => { const n = cat ? projects.filter((p) => p.categories.includes(cat)).length : 0; return `<a class="wb reveal" href="${link('services/')}#${id}"><span class="wb-img">${ph ? img(ph, { sizes: '(min-width: 1000px) 30vw, 170px', want: 480, alt: '' }) : ''}</span><div><h3>${esc(l)}</h3><small>${n ? `${n} project${n > 1 ? 's' : ''}` : 'Service'}</small></div></a>`; }).join('')}</div>
</section>

${ongoing.length ? `<section class="card card--ink on-ink reveal" aria-label="Under construction">${head({ label: 'On site now', title: 'Under construction.', text: 'Projects our engineers are running today.' })}
<div class="ongoing-list">${ongoing.map((p) => `<a class="og" href="${plink(p)}"><div class="thumb">${cover(p) ? img(cover(p), { sizes: '180px', want: 480, alt: p.title }) : noPhoto()}</div><div><h3>${esc(p.title)}</h3><p class="meta">${esc(p.client)} · ${esc(place(p))}</p></div><div>${stageBar(true)}<p class="meta">${esc(period(p))}</p></div><span class="ring-link ring-link--gold">${ic('up')}</span></a>`).join('')}</div></section>` : ''}

${processCard()}

${placesHtml()}

${quoteSection()}`;
  shell({ path: '', title: `${site.name} | Civil contractors in Pinjore, Panchkula`, description: `Civil and interior contractors in Pinjore, Panchkula. Factories, homes and commercial interiors across ${listJoin(STATES)}.`, body, ld: [orgLD()], og: W1 && W1.p ? `images/og/${W1.p.slug}.jpg` : 'images/og/default.jpg' });
}

function projectsIndex() {
  DEPTH = 1;
  const catChips = [['all', 'All']].concat(Object.entries(CATS).map(([k, c]) => [k, c.name])).map(([v, l]) => { const n = v === 'all' ? projects.length : projects.filter((p) => p.categories.includes(v)).length; return `<button class="chip" type="button" data-filter="category" data-value="${v}" aria-pressed="${v === 'all'}">${esc(l)} <span class="n">${n}</span></button>`; }).join('');
  const statusChips = [['all', 'Any status'], ['completed', 'Completed'], ['ongoing', 'On site']].map(([v, l]) => `<button class="chip" type="button" data-filter="status" data-value="${v}" aria-pressed="${v === 'all'}">${l}</button>`).join('');
  const body = `
<section class="card page-head"><div>${crumbs([[link(''), 'Home'], [null, 'Projects']])}<h1>Projects</h1><p class="lead" style="margin-top:20px">Factory buildings, housing, café interiors and water systems in ${esc(listJoin(STATES))}.</p></div>
<div class="side">${gableMini(featuredCovers())}<div class="mini-stats"><div><b>${projects.length}</b><span>Total</span></div><div><b>${done.length}</b><span>Completed</span></div><div><b>${ongoing.length}</b><span>On site</span></div></div></div></section>
<div class="filterbar" data-filter-scope="#project-list" data-noun="projects">
<div class="chips" role="group" aria-label="Type of project">${catChips}</div>
<div class="chips" role="group" aria-label="Status">${statusChips}</div>
<span class="filter-count" data-filter-count aria-live="polite">${projects.length} projects</span>
</div>
<div class="pgrid" id="project-list">${projects.map((p, n) => pcard(p, n + 1, { heading: 'h2' })).join('')}</div>
<p class="card empty" data-filter-empty hidden>No projects match these filters yet. <a href="${link('projects/')}">Show all projects</a>.</p>`;
  shell({ path: 'projects/', title: `Projects | ${site.name}`, description: `${projects.length} construction projects by ${site.name}: factories, housing, interiors and water systems in ${listJoin(STATES)}.`, body, current: 'projects/' });
}

function projectPage(p, i) {
  DEPTH = 2;
  const ph = cover(p);
  const prev = projects[(i - 1 + projects.length) % projects.length];
  const next = projects[(i + 1) % projects.length];
  const gap = (v) => v ? `<dd>${esc(v)}</dd>` : '<dd class="gap">To be added</dd>';
  const shownSpec = (rows) => rows.filter(([, v]) => GAPS || v);
  const spec = [
    ['Client', p.client], ['Location', place(p)], ['Type', p.categories.map((c) => CATS[c].name).join(', ')], ['Scope', p.scope],
    ['Size', [sqft(p), p.units].filter(Boolean).join(', ')], [p.status === 'ongoing' ? 'Started' : 'Period', period(p)],
    ['Status', p.status === 'ongoing' ? 'Under construction' : 'Completed'], ['Contract value', inr(p.value)], ['Architect', p.architect],
  ];
  const similar = projects.filter((x) => x.slug !== p.slug && x.categories.some((c) => p.categories.includes(c)));
  const more = similar.concat(projects.filter((x) => x.slug !== p.slug && !similar.includes(x))).slice(0, 3);
  const N = p.photos.length, remD = (N + 3) % 4, remM = (N + 3) % 2;
  const spanCls = (n) => {
    const c = [];
    if (n === N - 1 && n > 0 && remM) c.push('m-span-2');
    if (N === 1) c.push('d-full');
    else if (N === 2) c.push('d-half');
    else if (N === 3 && n > 0) c.push('d-wide');
    else if (N === 4 && n === 3) c.push('d-wide');
    else if (N >= 5 && n === N - 1 && remD) c.push(`d-span-${5 - remD}`);
    return c.join(' ');
  };
  const photos = p.photos.map((x, n) => `<button class="${spanCls(n).trim()}" type="button" data-full="${largest(x)}" data-project="${esc(p.title)}" data-caption="${esc(x.caption)}${x.stage === 'construction' ? ' (during construction)' : ''}" data-alt="${esc(x.caption)}" aria-label="Open photo: ${esc(x.caption)}">${img(x, { sizes: n === 0 ? '(min-width: 900px) 50vw, 100vw' : '(min-width: 900px) 25vw, 50vw', want: n === 0 ? 960 : 480 })}</button>`).join('');
  const nextPh = cover(next);
  const body = `
<section class="card card--photo p-hero" aria-label="Cover photo">
${ph ? img(ph, { sizes: '100vw', eager: true, want: 1600, alt: `${p.title}, ${place(p)}` }) : noPhoto()}
${ph ? `<span class="figcap">${esc(ph.caption)}</span>` : ''}
<div class="float"><div class="float-top"><span>${esc(place(p))}</span><span>Project ${pad2(i + 1)} / ${pad2(projects.length)}</span></div>
<div class="float-row"><div><h2 style="font-size:1.5rem">${esc(p.title)}</h2><p class="float-meta">${esc([CATS[p.categories[0]].name, inr(p.value)].filter(Boolean).join(' · '))}</p></div>
<div class="float-nav"><a class="circle-btn" href="${plink(prev)}" aria-label="Previous project: ${esc(prev.title)}">${ic('left')}</a><a class="circle-btn" href="${plink(next)}" aria-label="Next project: ${esc(next.title)}">${ic('right')}</a></div></div>
${p.status === 'ongoing' ? stageBar() : `<p class="float-meta">Completed · ${esc(period(p))}</p>`}</div>
</section>
<section class="p-main">
<div class="card p-intro">${crumbs([[link(''), 'Home'], [link('projects/'), 'Projects'], [null, p.title]])}
<div style="margin-top:28px"><span class="tag${p.status === 'ongoing' ? ' tag--live' : ''}">${esc(p.categories.map((c) => CATS[c].name).join(' · '))}${p.status === 'ongoing' ? ' · On site now' : ''}</span></div>
<h1>${esc(p.title)}</h1><p class="lead">${esc(p.summary)}</p>${p.description.length ? `<div class="prose">${p.description.map((d) => `<p>${esc(d)}</p>`).join('')}</div>` : ''}
<div class="facts">${[[inr(p.value) || '—', 'Contract value'], [duration(p), p.status === 'ongoing' ? 'On site' : 'Build time'], [town(p), 'Location']].map(([v, l]) => `<div><b>${esc(v)}</b><span>${l}</span></div>`).join('')}</div>
${p.testimonial ? `<blockquote style="margin:32px 0 0;font-size:1.5rem;font-weight:500;letter-spacing:-0.03em">“${esc(p.testimonial.text)}”<footer class="muted" style="font-size:1rem;margin-top:10px">${esc(p.testimonial.name)}, ${esc(p.testimonial.role)}</footer></blockquote>` : ''}</div>
<aside class="card spec" aria-label="Project details"><span class="label" style="margin-bottom:12px">Project details</span><dl>${shownSpec(spec).map(([k, v]) => `<div><dt>${k}</dt>${gap(v)}</div>`).join('')}</dl>
<a class="btn btn--ink" href="${waLink(`Hello, I saw the ${p.title} project on your website and would like to discuss something similar.`)}">Ask about a similar project ${ring('wa')}</a></aside>
</section>
${p.photos.length ? `<section class="card reveal" aria-label="Photos">${head({ label: `${p.photos.length} photo${p.photos.length > 1 ? 's' : ''}`, title: 'From the site.', more: `<a class="btn btn--ghost btn--sm" href="${link('gallery/')}?project=${p.slug}">Open in gallery ${ring()}</a>` })}<div class="photo-grid" data-lightbox>${photos}</div></section>` : ''}
<a class="card card--photo next-card reveal" href="${plink(next)}">${nextPh ? img(nextPh, { sizes: '100vw', want: 1600, alt: '' }) : noPhoto()}<div class="top"><span class="label">Next project</span></div><div class="row"><h2>${esc(next.title)}</h2><span class="ring-link ring-link--gold">${ic('up')}</span></div></a>
<section class="card reveal" aria-label="Similar projects">${head({ label: 'More work', title: 'Similar projects.', more: `<a class="btn btn--ink btn--sm" href="${link('projects/')}">All projects ${ring()}</a>` })}<div class="pgrid">${more.map((x) => pcard(x, projects.indexOf(x) + 1)).join('')}</div></section>`;
  const og = ph ? `images/og/${p.slug}.jpg` : 'images/og/default.jpg';
  shell({ path: `projects/${p.slug}/`, title: `${p.title}, ${town(p)} | ${site.name}`, description: `${p.summary} ${p.status === 'ongoing' ? 'Under construction' : 'Completed'} by ${site.name}.`.slice(0, 300), body, current: 'projects/', og, type: 'article',
    ld: [{ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [['Home', ''], ['Projects', 'projects/'], [p.title, `projects/${p.slug}/`]].map(([n, u], k) => ({ '@type': 'ListItem', position: k + 1, name: n, item: abs(u) })) }] });
}

function gallery() {
  DEPTH = 1;
  const withPhotos = projects.filter((p) => p.photos.length).sort((a, b) => (a.featured || 99) - (b.featured || 99));
  const all = withPhotos.flatMap((p) => p.photos.map((x) => ({ p, x })));
  const chips = `<button class="chip" type="button" data-filter="project" data-value="all" aria-pressed="true">All <span class="n">${all.length}</span></button>` + withPhotos.map((p) => `<button class="chip" type="button" data-filter="project" data-value="${p.slug}" aria-pressed="false">${esc(p.title)} <span class="n">${p.photos.length}</span></button>`).join('');
  const tiles = all.map(({ p, x }) => `<figure data-item data-project="${p.slug}"><button type="button" data-full="${largest(x)}" data-project="${esc(p.title)} · ${esc(town(p))}" data-caption="${esc(x.caption)}${x.stage === 'construction' ? ' (during construction)' : ''}" data-href="${plink(p)}" data-alt="${esc(x.caption)}" aria-label="Open photo: ${esc(x.caption)}, ${esc(p.title)}">${img(x, { sizes: '(min-width: 1400px) 25vw, (min-width: 1000px) 33vw, 50vw', want: 480 })}</button><figcaption><strong>${esc(p.title)}</strong>${esc(x.caption)}</figcaption></figure>`).join('');
  const body = `
<section class="card page-head"><div>${crumbs([[link(''), 'Home'], [null, 'Gallery']])}<h1>Gallery</h1><p class="lead" style="margin-top:20px">From bare sites to finished rooms. Choose a project to see only its photos.</p></div>
<div class="side">${gableMini(featuredCovers().slice(1).concat(featuredCovers().slice(0, 1)))}<div class="mini-stats"><div><b>${all.length}</b><span>Photos</span></div><div><b>${withPhotos.length}</b><span>Projects</span></div></div></div></section>
<div class="filterbar" data-filter-scope="#gallery-grid" data-noun="photos"><div class="chips" role="group" aria-label="Project">${chips}</div><span class="filter-count" data-filter-count aria-live="polite">${all.length} photos</span></div>
<div class="masonry" id="gallery-grid" data-lightbox>${tiles}</div>
<p class="card empty" data-filter-empty hidden>No photos for this project yet.</p>`;
  shell({ path: 'gallery/', title: `Photo gallery | ${site.name}`, description: `Photos from ${withPhotos.length} projects by ${site.name}: factories, housing and interiors, during construction and after handover.`, body, current: 'gallery/' });
}

function services() {
  DEPTH = 1;
  const body = `
<section class="card page-head"><div>${crumbs([[link(''), 'Home'], [null, 'Services']])}<h1>Services</h1><p class="lead" style="margin-top:20px">Civil construction, interiors and site services for factories, housing and commercial buildings. One team for design, structure, services and finishing.</p></div>
<div class="side">${gableMini(['industrial', 'residential', 'interiors', 'infrastructure'].map((k) => sectionPhoto(k)).filter(Boolean))}<div class="chip-cloud" style="justify-content:flex-end">${SERVICES.map((s) => `<a href="#${s.id}">${esc(s.title)}</a>`).join('')}</div></div></section>
${SERVICES.map((s, n) => { const rel = s.cat ? projects.filter((p) => p.categories.includes(s.cat)) : []; return `<section class="svc reveal" id="${s.id}" aria-label="${esc(s.title)}"><div class="card card--photo svc-photo">${img(photoOf(s.id, s.cat || (s.id === 'design' ? 'interiors' : 'industrial')), { sizes: '(min-width: 1000px) 50vw, 100vw', alt: s.title })}</div>
<div class="card svc-text"><div><span class="index">${pad2(n + 1)} / ${pad2(SERVICES.length)}</span><h2>${esc(s.title)}</h2><p class="lead">${esc(s.text)}</p></div><ul class="svc-items">${s.items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
<div class="svc-projects">${rel.length ? `<span class="label">Projects</span>${rel.map((p) => `<a href="${plink(p)}">${esc(p.title)}</a>`).join('')}` : `<a class="btn btn--ink btn--sm" href="${waLink(`Hello, I would like to ask about ${s.title.toLowerCase()}.`)}">Ask about this ${ring('wa')}</a>`}</div></div></section>`; }).join('')}
${processCard()}
<section class="card reveal" id="questions" aria-label="Questions">${head({ label: 'Questions', title: 'Common questions.' })}${faqHtml(FAQ)}</section>`;
  shell({ path: 'services/', title: `Construction services | ${site.name}`, description: `Industrial buildings, housing, commercial interiors, water and drainage works, renovation and plan approvals by ${site.name}, Pinjore.`, body, current: 'services/' });
}

// Until a written story is added (site.story: paragraphs separated by blank lines), describe the firm from its own project list.
const storyHtml = () => {
  if (site.story && String(site.story).trim()) return String(site.story).trim().split(/\n\s*\n/).map((t) => `<p>${esc(t.trim())}</p>`).join('');
  const kinds = [];
  const ind = projects.filter((p) => p.categories.includes('industrial')).map(town); if (ind.length) kinds.push(`factory and plant buildings in ${listJoin([...new Set(ind)])}`);
  const res = projects.filter((p) => p.categories.includes('residential')); if (res.length) kinds.push(res.map((p) => `${p.units ? p.units.replace(/ \(.*\)/, '') : 'homes'} in ${town(p)}`).join(' and '));
  const int = projects.filter((p) => p.categories.includes('interiors') && !p.categories.includes('industrial')).map(town); if (int.length) kinds.push(`commercial interiors in ${listJoin([...new Set(int)])}`);
  return `<p class="lead">${esc(site.name)} is a civil construction firm based in ${esc(site.address.line2)}, ${esc(site.address.district)}.</p>`
    + `<p>Our work so far includes ${esc(listJoin(kinds))}: ${projects.length} projects across ${esc(listJoin(STATES))}, ${done.length} handed over and ${ongoing.length} on site now.</p>`
    + `<p>The same team handles the structure, the services and the finishing, so clients deal with one contractor from the first site visit to handover.</p>`
    + (GAPS ? '<div class="placeholder" style="margin-top:20px"><strong>Your story goes here.</strong> Who started the firm, when and why. Until then the text above is written from the project list.</div>' : '');
};

function about() {
  DEPTH = 1;
  const TEAM = [['Er. Deepak Dahiya', 'Managing Director'], ['Er. A. Sangwan', 'Managing Director'], ['Er. Ramesh Chand', 'Engineer'], ['Er. Kamal Bhardwaj', 'Engineer']];
  const initials = (n) => n.replace(/^Er\.\s*/, '').split(/\s+/).map((w) => w[0]).join('').replace('.', '').slice(0, 2);
  const body = `
<section class="card page-head"><div>${crumbs([[link(''), 'Home'], [null, 'About']])}<h1>Built by <span class="dim">engineers.</span></h1><p class="lead" style="margin-top:20px">Dream Heights Infratech is a civil construction firm from Pinjore, Panchkula, building for manufacturers, developers and business owners across ${esc(listJoin(STATES))}.</p></div>
<div class="side">${gableMini(featuredCovers().slice(2).concat(featuredCovers().slice(0, 2)))}<a class="btn btn--ink" href="${link('projects/')}">See our projects ${ring()}</a></div></section>
<section class="numbers" aria-label="Story and numbers"><div class="card reveal"><span class="tag">Our story</span><div class="prose" style="margin-top:28px">${storyHtml()}</div></div>${numGrid()}</section>
<section class="card card--soft reveal" aria-label="Team">${head({ label: 'Team', title: 'The people <span class="dim">on site.</span>', text: GAPS ? 'Photos and short bios to be added.' : '' })}
<ul class="team">${TEAM.map(([n, r]) => `<li class="person"><div class="photo" aria-hidden="true"><div>${esc(initials(n))}${GAPS ? '<small>Photo to come</small>' : ''}</div></div><h3>${esc(n)}</h3><p>${esc(r)}</p></li>`).join('')}</ul></section>
${placesHtml()}
<section class="card spec reveal" aria-label="Business details">${head({ label: 'Registration', title: 'Business details.' })}<dl style="max-width:760px">
${site.legalName ? `<div><dt>Registered name</dt><dd>${esc(site.legalName)}</dd></div>` : (GAPS ? '<div><dt>Registered name</dt><dd class="gap">To be added</dd></div>' : '')}
${site.founded ? `<div><dt>Since</dt><dd>${esc(site.founded)}</dd></div>` : (GAPS ? '<div><dt>Since</dt><dd class="gap">To be added</dd></div>' : '')}
${site.gstin ? `<div><dt>GSTIN</dt><dd>${esc(site.gstin)}</dd></div>` : (GAPS ? '<div><dt>GSTIN</dt><dd class="gap">To be added</dd></div>' : '')}
${site.udyam ? `<div><dt>Udyam (MSME)</dt><dd>${esc(site.udyam)}</dd></div>` : (GAPS ? '<div><dt>Udyam (MSME)</dt><dd class="gap">To be added</dd></div>' : '')}
<div><dt>Office</dt><dd>${esc(fullAddress())}</dd></div></dl></section>`;
  shell({ path: 'about/', title: `About us | ${site.name}`, description: `${site.name}: engineers from Pinjore, Panchkula, building factories, housing and interiors across ${listJoin(STATES)}.`, body, current: 'about/' });
}

// Office map: a light placeholder that loads Google Maps only when the visitor asks (saves data on mobile).
const mapBlock = () => {
  const q = encodeURIComponent(`${site.name}, ${site.address.line2}`);
  const src = site.geo ? `https://www.google.com/maps?q=${q}&ll=${site.geo.lat},${site.geo.lng}&z=16&hl=en&output=embed` : `https://www.google.com/maps?q=${encodeURIComponent(`${site.name}, ${fullAddress()}`)}&z=15&hl=en&output=embed`;
  return `<div class="map" data-map="${esc(src)}"><div class="map-face" aria-hidden="true"><span class="map-pin"></span></div>
<div class="map-cta"><a class="btn btn--ink btn--sm" href="${esc(site.mapsUrl)}" data-map-open>Show map ${ring()}</a><span>Loads Google Maps</span></div></div>`;
};

function contact() {
  DEPTH = 1;
  const opt = (arr) => arr.map((o) => `<option>${esc(o)}</option>`).join('');
  const body = `
<section class="card page-head"><div>${crumbs([[link(''), 'Home'], [null, 'Contact']])}<h1>Let’s talk <span class="dim">about your site.</span></h1><p class="lead" style="margin-top:20px">Call or WhatsApp for the quickest answer. For a site visit, send the location and a rough size of the plot or building.</p></div>
<div class="side">${gableMini(refs((site.hero || {}).window).concat(featuredCovers()))}<span class="tag tag--live">${ongoing.length} sites live right now</span></div></section>
<section class="contact-bento" aria-label="Contact details and enquiry form">
<div class="methods">
<a class="card card--gold method" href="${tel}"><div class="top"><span class="ic">${ic('phone')}</span><span class="ring-link">${ic('up')}</span></div><div><span class="label">Call</span><b>${phoneTxt}</b></div></a>
<a class="card card--ink method on-ink" href="${waLink()}"><div class="top"><span class="ic">${ic('wa')}</span><span class="ring-link ring-link--gold">${ic('up')}</span></div><div><span class="label">WhatsApp</span><b>Message us</b><p>Site photos help us reply with the right questions.</p></div></a>
<a class="card method${site.hours || GAPS ? '' : ' method--wide'}" href="mailto:${esc(site.email)}"><div class="top"><span class="ic">${ic('mail')}</span><span class="ring-link">${ic('up')}</span></div><div><span class="label">Email</span><b style="font-size:1.125rem">${esc(site.email)}</b></div></a>
${site.hours || GAPS ? `<div class="card method"><div class="top"><span class="ic">${ic('clock')}</span></div><div><span class="label">Office hours</span>${site.hours ? `<b>${esc(site.hours)}</b>` : '<div class="placeholder" style="padding:10px 12px;margin-top:6px">To be added</div>'}</div></div>` : ''}
<div class="card method method--wide"><div class="top"><div><span class="label">Office</span><b style="margin-top:6px">${esc(fullAddress())}</b></div><a class="ring-link" href="${esc(site.mapsUrl)}" aria-label="Open in Google Maps">${ic('up')}</a></div>${mapBlock()}</div>
</div>
<div class="card"><form class="form" id="enquiry" aria-labelledby="enquiry-title" data-whatsapp="${site.whatsapp}" data-phone="${esc(site.phoneDisplay)}" data-endpoint="${esc(site.formEndpoint || '')}" novalidate>
<span class="tag">Enquiry</span><h2 id="enquiry-title">Tell us about <span class="dim">the project.</span></h2><p class="muted" style="margin-bottom:8px">Only your name and phone number are needed.</p>
<div class="form-row"><div class="field"><label for="f-name">Your name</label><input id="f-name" name="name" type="text" autocomplete="name" required></div>
<div class="field"><label for="f-phone">Phone</label><input id="f-phone" name="phone" type="tel" autocomplete="tel" inputmode="tel" required></div></div>
<div class="form-row"><div class="field"><label for="f-email">Email <span class="opt">(optional)</span></label><input id="f-email" name="email" type="email" autocomplete="email"></div>
<div class="field"><label for="f-type">Type of project</label><select id="f-type" name="type"><option value="">Choose one</option>${opt(['Factory or industrial building', 'House or villa', 'Apartment block', 'Commercial building', 'Interior or fit-out', 'Renovation', 'Rainwater harvesting or drainage', 'Something else'])}</select></div></div>
<div class="form-row"><div class="field"><label for="f-loc">Site location</label><input id="f-loc" name="location" type="text" placeholder="Town or sector"></div>
<div class="field"><label for="f-size">Approx. size <span class="opt">(optional)</span></label><input id="f-size" name="size" type="text" placeholder="e.g. 500 sq yd plot, 20,000 sq ft"></div></div>
<div class="form-row"><div class="field"><label for="f-budget">Budget <span class="opt">(optional)</span></label><select id="f-budget" name="budget"><option value="">Choose a range</option>${opt(['Under ₹25 lakh', '₹25 lakh – ₹1 crore', '₹1 – ₹5 crore', 'Above ₹5 crore', 'Not sure yet'])}</select></div>
<div class="field"><label for="f-time">When do you want to start?</label><select id="f-time" name="timeline"><option value="">Choose one</option>${opt(['Within a month', 'In 1–3 months', 'In 3–6 months', 'Just planning'])}</select></div></div>
<div class="field"><label for="f-msg">Anything else <span class="opt">(optional)</span></label><textarea id="f-msg" name="message"></textarea></div>
<div class="btn-row"><button class="btn btn--gold" type="submit" value="whatsapp">Send on WhatsApp ${ring('wa')}</button>${site.formEndpoint ? '<button class="btn btn--ghost" type="submit" value="email">Send by email</button>' : ''}</div>
<p class="form-status" data-form-status role="status" hidden></p>
<p class="form-note">We use your details only to reply to this enquiry.</p>
</form></div>
</section>`;
  shell({ path: 'contact/', title: `Contact | ${site.name}, Pinjore`, description: `Call ${site.phoneDisplay}, WhatsApp or email ${site.name}. Office at ${fullAddress()}.`, body, current: 'contact/', ld: [orgLD()], cta: false });
}

function notFound() {
  DEPTH = 0;
  const body = `<section class="card page-head"><div><span class="tag">Error 404</span><h1>This page <span class="dim">has moved.</span></h1><p class="lead" style="margin-top:20px">The site was rebuilt in ${YEAR}, so some old links no longer work.</p></div><div class="side"><div class="btn-row"><a class="btn btn--ink" href="${link('projects/')}">See our projects ${ring()}</a><a class="btn btn--ghost" href="${link('')}">Home</a></div></div></section>`;
  shell({ path: '404/', title: `Page not found | ${site.name}`, description: 'This page could not be found.', body });
  if (!PREVIEW) { files['404.html'] = files['404/index.html']; delete files['404/index.html']; }
}


  /* ---------- run ---------- */
  home(); projectsIndex(); projects.forEach(projectPage); gallery(); services(); about(); contact(); notFound();
  if (!PREVIEW) {
    files['css/site.css'] = CSS;
    files['js/site.js'] = JS;
    const urls = ['', 'projects/', ...projects.map((p) => `projects/${p.slug}/`), 'gallery/', 'services/', 'about/', 'contact/'];
    files['sitemap.xml'] = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${abs(u)}</loc></url>`).join('\n')}\n</urlset>\n`;
    files['robots.txt'] = `User-agent: *\nAllow: /\nSitemap: ${abs('sitemap.xml')}\n`;
    for (const [old, to] of [['gallery.html', 'gallery/'], ['projects.html', 'projects/'], ['services.html', 'services/']]) files[old] = `<!doctype html><meta charset="utf-8"><title>Moved</title><link rel="canonical" href="${abs(to)}"><meta http-equiv="refresh" content="0; url=/${to}"><a href="/${to}">This page has moved</a>`;
  }
  return files;
}
