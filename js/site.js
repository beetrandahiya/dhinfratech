/* Dream Heights Infratech — site script (v2). Plain JS, no libraries.
   Pages work without it; this adds menu, hero slideshow, counters, slider, filters, tabs, lightbox and the WhatsApp form. */
(function () {
  'use strict';
  var root = document.documentElement;
  root.classList.add('js');
  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  function $(s, r) { return (r || document).querySelector(s); }
  function $$(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }

  $$('[data-year]').forEach(function (el) { el.textContent = new Date().getFullYear(); });

  /* Scroll progress line in the header */
  var bar = $('.site-header .header-bar');
  if (bar) {
    var tick = false;
    var onScroll = function () {
      if (tick) return; tick = true;
      requestAnimationFrame(function () {
        var h = document.documentElement.scrollHeight - innerHeight;
        bar.style.setProperty('--progress', h > 0 ? Math.min(1, scrollY / h).toFixed(4) : 0);
        tick = false;
      });
    };
    addEventListener('scroll', onScroll, { passive: true }); onScroll();
  }

  /* Mobile menu */
  var menu = $('#menu'), openBtn = $('[data-menu-open]'), lastFocus = null;
  function closeMenu() { if (!menu || menu.hidden) return; menu.hidden = true; document.body.style.overflow = ''; openBtn.setAttribute('aria-expanded', 'false'); if (lastFocus) lastFocus.focus(); }
  if (menu && openBtn) {
    openBtn.addEventListener('click', function () { lastFocus = document.activeElement; menu.hidden = false; document.body.style.overflow = 'hidden'; openBtn.setAttribute('aria-expanded', 'true'); var f = $('[data-menu-close]', menu); if (f) f.focus(); });
    $$('[data-menu-close]', menu).forEach(function (b) { b.addEventListener('click', closeMenu); });
    menu.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeMenu(); });
  }

  /* Photos that wait until they are about to be shown (data-src / data-srcset) */
  var hydrate = function (im) { if (!im || !im.dataset.src) return; if (im.dataset.srcset) { im.srcset = im.dataset.srcset; delete im.dataset.srcset; } im.src = im.dataset.src; delete im.dataset.src; };
  var afterLoad = function (fn, ms) { var go = function () { setTimeout(fn, ms || 0); }; if (document.readyState === 'complete') go(); else addEventListener('load', go); };

  /* Home hero: the gable window. A house-shaped window grows to fill the card as the visitor scrolls. */
  var gable = $('#gable');
  if (gable) {
    var card = $('#gable-card'), win = $('#gable-win'), headEl = $('#gable-head'), lede = $('#gable-lede');
    var cap = $('#gable-cap'), capText = $('#gable-cap-text'), badgeEl = $('#gable-badge'), fin = $('#gable-final');
    var G = null;
    var geom = function () {
      var W = card.clientWidth, H = card.clientHeight, narrow = W < 900;
      var gw = narrow ? W - 40 : Math.min(W * .44, 720), gh = narrow ? Math.min(H * .44, gw * .82) : Math.min(H * .62, gw * .86);
      var dock = innerWidth < 1080 ? 84 : 0; // keep the window above the floating Call / WhatsApp bar on phones and tablets
      var R = narrow ? W - 20 : W - Math.max(20, W * .035), L = R - gw, B = H - Math.max(narrow ? 20 : Math.max(20, H * .05), dock), wall = gh * .6;
      G = { from: [[L, B], [R, B], [R, B - wall], [(L + R) / 2, B - gh], [L, B - wall]], to: [[0, H], [W, H], [W, 0], [W / 2, 0], [0, 0]], L: L, R: R, B: B, wall: wall };
    };
    var easeIO = function (t) { return t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; };
    var paint = function () {
      var r = gable.getBoundingClientRect(), total = gable.offsetHeight - card.offsetHeight;
      var p = total > 0 ? Math.min(1, Math.max(0, -r.top / total)) : 0, e = reduce ? 0 : easeIO(Math.min(1, p / .8));
      win.style.clipPath = 'polygon(' + G.from.map(function (a, i) { var b = G.to[i]; return (a[0] + (b[0] - a[0]) * e).toFixed(1) + 'px ' + (a[1] + (b[1] - a[1]) * e).toFixed(1) + 'px'; }).join(',') + ')';
      win.style.setProperty('--zoom', (1.25 - .25 * e).toFixed(3));
      win.style.setProperty('--shade', Math.min(1, e * 1.4).toFixed(3));
      headEl.style.opacity = Math.max(0, 1 - e * 2.2).toFixed(3);
      headEl.style.transform = 'translateY(' + (-e * 120).toFixed(1) + 'px)';
      lede.style.opacity = Math.max(0, 1 - e * 3).toFixed(3);
      var fade = Math.max(0, 1 - e * 4).toFixed(3);
      cap.style.opacity = fade;
      cap.style.transform = 'translate(' + (G.L + 16) + 'px,' + (G.B - 50 + e * 40) + 'px)';
      badgeEl.style.opacity = fade;
      var bw = badgeEl.offsetWidth;
      badgeEl.style.transform = 'translate(' + Math.min(G.R - bw * .6, card.clientWidth - bw - 8) + 'px,' + (G.B - G.wall - badgeEl.offsetHeight * .55) + 'px)';
      fin.classList.toggle('on', e > .9 || (reduce && p > .5));
    };
    var queued = false;
    var onGableScroll = function () { if (queued) return; queued = true; requestAnimationFrame(function () { queued = false; paint(); }); };
    geom(); paint();
    addEventListener('scroll', onGableScroll, { passive: true });
    addEventListener('resize', function () { geom(); paint(); });
    var slidesG = $$('.gable-slides img', win), gi = 0;
    afterLoad(function () { hydrate(slidesG[1]); }, 1200);
    if (slidesG.length > 1 && !reduce) setInterval(function () {
      if (document.hidden) return;
      slidesG[gi].classList.toggle('on', false);
      gi = (gi + 1) % slidesG.length;
      hydrate(slidesG[gi]);
      slidesG[gi].classList.toggle('on', true);
      hydrate(slidesG[(gi + 1) % slidesG.length]);
      capText.textContent = slidesG[gi].dataset.label || '';
    }, 3800);
  }

  /* Photo pills inside headlines, and the small gable windows in page headers: cycle their photos */
  $$('.ip').forEach(function (pill, n) {
    var imgs = $$('img', pill), i = 0;
    if (imgs.length < 2 || reduce) return;
    afterLoad(function () { hydrate(imgs[1]); }, 900 + n * 700);
    setTimeout(function () {
      setInterval(function () {
        if (document.hidden) return;
        var a = imgs[i];
        a.classList.toggle('on', false); a.classList.toggle('out', true);
        i = (i + 1) % imgs.length;
        var b = imgs[i];
        hydrate(b); hydrate(imgs[(i + 1) % imgs.length]);
        b.classList.toggle('out', false); void b.offsetWidth; b.classList.toggle('on', true);
        setTimeout(function () { a.classList.toggle('out', false); }, 950);
      }, 2600);
    }, 1200 + n * 700);
  });
  $$('.gable-mini').forEach(function (box) {
    var imgs = $$('img', box), i = 0;
    if (imgs.length < 2 || reduce) return;
    afterLoad(function () { hydrate(imgs[1]); }, 1500);
    setInterval(function () {
      if (document.hidden) return;
      imgs[i].classList.toggle('on', false);
      i = (i + 1) % imgs.length;
      hydrate(imgs[i]); hydrate(imgs[(i + 1) % imgs.length]);
      imgs[i].classList.toggle('on', true);
    }, 3400);
  });

  /* Reveal on scroll, count-up numbers, process line */
  var countUp = function (node) {
    var text = node.textContent, m = text.match(/[\d,.]+/);
    if (!m || reduce) return;
    var target = parseFloat(m[0].replace(/,/g, '')), decimals = (m[0].split('.')[1] || '').length, t0 = null, dur = 1400;
    var fmt = function (v) { return decimals ? v.toFixed(decimals) : Math.round(v).toLocaleString('en-IN'); };
    var html = node.innerHTML;
    var stepFn = function (ts) {
      if (!t0) t0 = ts;
      var p = Math.min(1, (ts - t0) / dur), e = 1 - Math.pow(1 - p, 3);
      node.innerHTML = html.replace(m[0], fmt(target * e));
      if (p < 1) requestAnimationFrame(stepFn); else node.innerHTML = html;
    };
    requestAnimationFrame(stepFn);
  };
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        var t = e.target;
        t.classList.remove('is-pending');
        if (t.matches('[data-count]')) countUp(t);
        if (t.matches('[data-process]')) t.style.setProperty('--fill', 1);
        io.unobserve(t);
      });
    }, { rootMargin: '0px 0px -10% 0px' });
    $$('.reveal').forEach(function (r) { if (!reduce && r.getBoundingClientRect().top > innerHeight) { r.classList.add('is-pending'); io.observe(r); } });
    $$('[data-count], [data-process]').forEach(function (n) { io.observe(n); });
  } else {
    $$('[data-process]').forEach(function (n) { n.style.setProperty('--fill', 1); });
  }

  /* Project slider arrows */
  $$('[data-slider]').forEach(function (box) {
    var track = $('.slider', box);
    $$('[data-slide]', box).forEach(function (b) {
      b.addEventListener('click', function () {
        var card = track.firstElementChild, w = card ? card.getBoundingClientRect().width + 12 : 400;
        track.scrollBy({ left: +b.dataset.slide * w, behavior: reduce ? 'auto' : 'smooth' });
      });
    });
    track.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); track.scrollBy({ left: (e.key === 'ArrowRight' ? 1 : -1) * 420, behavior: reduce ? 'auto' : 'smooth' }); }
    });
  });

  /* State tabs (where we work) */
  $$('[data-tabs]').forEach(function (box) {
    var tabs = $$('[role="tab"]', box);
    tabs.forEach(function (t, k) {
      t.addEventListener('click', function () {
        tabs.forEach(function (o) { var on = o === t; o.setAttribute('aria-selected', String(on)); var panel = document.getElementById(o.getAttribute('aria-controls')); if (panel) panel.hidden = !on; });
      });
      t.addEventListener('keydown', function (e) {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault(); var n = tabs[(k + (e.key === 'ArrowDown' ? 1 : -1) + tabs.length) % tabs.length]; n.focus(); n.click();
      });
    });
  });

  /* Filters: projects (type + status) and gallery (project); state kept in the URL */
  $$('[data-filter-scope]').forEach(function (scope) {
    var target = $(scope.dataset.filterScope);
    if (!target) return;
    var items = $$('[data-item]', target), count = $('[data-filter-count]', scope), empty = $('[data-filter-empty]'), noun = scope.dataset.noun || 'items', state = {}, params = new URLSearchParams(location.search);
    $$('[data-filter]', scope).forEach(function (c) { var k = c.dataset.filter; if (!(k in state)) state[k] = params.get(k) || 'all'; });
    function apply(push) {
      var shown = 0;
      items.forEach(function (it) {
        var ok = Object.keys(state).every(function (k) { return state[k] === 'all' || (' ' + (it.dataset[k] || '') + ' ').indexOf(' ' + state[k] + ' ') > -1; });
        it.hidden = !ok; if (ok) shown++;
      });
      $$('[data-filter]', scope).forEach(function (c) { c.setAttribute('aria-pressed', String(state[c.dataset.filter] === c.dataset.value)); });
      if (count) count.textContent = shown + ' ' + (shown === 1 ? noun.replace(/s$/, '') : noun);
      if (empty) empty.hidden = shown > 0;
      if (push) { var p = new URLSearchParams(); Object.keys(state).forEach(function (k) { if (state[k] !== 'all') p.set(k, state[k]); }); var qs = p.toString(); history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '')); }
    }
    scope.addEventListener('click', function (e) { var c = e.target.closest('[data-filter]'); if (!c) return; state[c.dataset.filter] = c.dataset.value; apply(true); });
    apply(false);
  });

  /* Lightbox */
  var lb = $('#lightbox');
  if (lb) {
    var lbImg = $('img', lb), lbCount = $('.lb-count', lb), lbTitle = $('[data-lb-title]', lb), lbCap = $('[data-lb-caption]', lb), lbLink = $('[data-lb-link]', lb), list = [], cur = 0, opener = null;
    var render = function () {
      var b = list[cur]; lbImg.style.opacity = '0';
      var im = new Image(); im.onload = function () { lbImg.src = im.src; lbImg.alt = b.dataset.alt || ''; lbImg.style.opacity = '1'; }; im.src = b.dataset.full;
      lbCount.textContent = (cur + 1) + ' / ' + list.length; lbTitle.textContent = b.dataset.project || ''; lbCap.textContent = b.dataset.caption || '';
      if (b.dataset.href) { lbLink.href = b.dataset.href; lbLink.hidden = false; } else lbLink.hidden = true;
      [cur + 1, cur - 1].forEach(function (k) { var n = list[(k + list.length) % list.length]; if (n) { var p = new Image(); p.src = n.dataset.full; } });
    };
    var openAt = function (btn) {
      list = $$('[data-full]', btn.closest('[data-lightbox]')).filter(function (b) { var f = b.closest('[data-item]'); return !f || !f.hidden; });
      cur = Math.max(0, list.indexOf(btn)); opener = btn; lb.hidden = false; document.body.style.overflow = 'hidden'; render(); $('.lb-close', lb).focus();
    };
    var close = function () { lb.hidden = true; document.body.style.overflow = ''; if (opener) opener.focus(); };
    var step = function (d) { cur = (cur + d + list.length) % list.length; render(); };
    document.addEventListener('click', function (e) { var b = e.target.closest('[data-full]'); if (b && b.closest('[data-lightbox]')) { e.preventDefault(); openAt(b); } });
    $('.lb-close', lb).addEventListener('click', close);
    $('.lb-prev', lb).addEventListener('click', function () { step(-1); });
    $('.lb-next', lb).addEventListener('click', function () { step(1); });
    document.addEventListener('keydown', function (e) { if (lb.hidden) return; if (e.key === 'Escape') close(); else if (e.key === 'ArrowRight') step(1); else if (e.key === 'ArrowLeft') step(-1); });
    var x0 = null, stage = $('.lb-stage', lb);
    stage.addEventListener('pointerdown', function (e) { x0 = e.clientX; });
    stage.addEventListener('pointerup', function (e) { if (x0 === null) return; var dx = e.clientX - x0; x0 = null; if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1); });
  }

  /* Gold "View" cursor over project cards (mouse only) */
  var cursor = $('.cursor');
  if (cursor && finePointer && !reduce) {
    var over = false;
    document.addEventListener('pointermove', function (e) {
      cursor.style.setProperty('--x', e.clientX + 'px'); cursor.style.setProperty('--y', e.clientY + 'px');
      var on = !!e.target.closest('[data-cursor]');
      if (on !== over) { over = on; cursor.style.setProperty('--s', on ? 1 : 0); }
    }, { passive: true });
  }

  /* Office map: load Google Maps only when asked (the link opens Google Maps if this script never runs) */
  $$('[data-map]').forEach(function (box) {
    var open = $('[data-map-open]', box);
    if (!open) return;
    open.addEventListener('click', function (e) {
      e.preventDefault();
      var f = document.createElement('iframe');
      f.src = box.dataset.map;
      f.title = 'Map of the Dream Heights Infratech office in Pinjore';
      f.setAttribute('allowfullscreen', '');
      f.setAttribute('referrerpolicy', 'no-referrer-when-downgrade');
      box.appendChild(f);
      box.classList.add('is-live');
    });
  });

  /* Enquiry form: WhatsApp works now; email needs a form endpoint (set later in site settings) */
  var form = $('#enquiry');
  if (form) {
    var status = $('[data-form-status]', form), say = function (m) { status.textContent = m; status.hidden = false; };
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!form.reportValidity()) return;
      var via = (e.submitter && e.submitter.value) || 'whatsapp', f = new FormData(form);
      var lines = ['Enquiry from dhinfratech.in', 'Name: ' + f.get('name'), 'Phone: ' + f.get('phone')];
      [['email', 'Email'], ['type', 'Project'], ['location', 'Site location'], ['size', 'Approx. size'], ['budget', 'Budget'], ['timeline', 'Start'], ['message', 'Details']].forEach(function (p) { var v = (f.get(p[0]) || '').toString().trim(); if (v) lines.push(p[1] + ': ' + v); });
      if (via === 'whatsapp') { window.open('https://wa.me/' + form.dataset.whatsapp + '?text=' + encodeURIComponent(lines.join('\n')), '_blank', 'noopener'); say('WhatsApp should open with your message filled in. Press send there to reach us.'); return; }
      if (!form.dataset.endpoint) { say('Sending by email is not switched on yet. Please use WhatsApp or call ' + form.dataset.phone + '.'); return; }
      fetch(form.dataset.endpoint, { method: 'POST', headers: { Accept: 'application/json' }, body: f })
        .then(function (r) { if (!r.ok) throw new Error(); form.reset(); say('Thank you. Your enquiry has been sent and we will call you back.'); })
        .catch(function () { say('That did not go through. Please try WhatsApp or call ' + form.dataset.phone + '.'); });
    });
  }
})();
