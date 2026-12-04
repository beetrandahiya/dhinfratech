// Test only (loaded with Playwright's page.addInitScript): makes Chromium behave like Safari on an iPhone or iPad
// for the admin's photo code, so the iPhone path can be tested without WebKit.
//   - The canvas can't make WebP: asked for image/webp, toBlob, toDataURL and convertToBlob return PNG, as Safari does.
//   - Canvases and decoded pictures are limited to 16,777,216 pixels (4096×4096), as on iOS: a bigger OffscreenCanvas
//     or ImageBitmap fails. Every size is recorded in self.__sim, so a test can check nothing came near the limit.
//   - With self.__safariSim = { noResize: true } set first, createImageBitmap ignores resizeWidth/resizeHeight/
//     resizeQuality, like browsers that don't know them.
(() => {
  const opt = self.__safariSim || {};
  const LIMIT = 16777216;
  const sim = { maxCanvas: 0, maxBitmap: 0, overLimit: [], webpAsked: 0, resizeIgnored: 0 };
  self.__sim = sim;
  const tooBig = (w, h, what) => {
    const a = w * h;
    if (what === 'ImageBitmap') sim.maxBitmap = Math.max(sim.maxBitmap, a);
    else sim.maxCanvas = Math.max(sim.maxCanvas, a);
    if (a <= LIMIT) return false;
    sim.overLimit.push(`${what} ${w}×${h}`);
    return true;
  };
  const isWebp = (t) => /^image\/webp$/i.test(String(t || ''));

  // 1. No WebP from the canvas.
  const toBlob = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (cb, type, q) {
    if (isWebp(type)) { sim.webpAsked++; return toBlob.call(this, cb, 'image/png'); }
    return toBlob.call(this, cb, type, q);
  };
  const toDataURL = HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toDataURL = function (type, q) {
    if (isWebp(type)) { sim.webpAsked++; return toDataURL.call(this, 'image/png'); }
    return toDataURL.call(this, type, q);
  };
  if (self.OffscreenCanvas) {
    const convert = OffscreenCanvas.prototype.convertToBlob;
    OffscreenCanvas.prototype.convertToBlob = function (o = {}) {
      if (isWebp(o.type)) { sim.webpAsked++; return convert.call(this, { ...o, type: 'image/png' }); }
      return convert.call(this, o);
    };
    // 2. The iOS canvas limit.
    const Original = OffscreenCanvas;
    self.OffscreenCanvas = class OffscreenCanvas extends Original {
      constructor(w, h) {
        if (tooBig(w, h, 'OffscreenCanvas')) throw new DOMException('Canvas area exceeds the maximum limit', 'InvalidStateError');
        super(w, h);
      }
    };
  }
  for (const k of ['width', 'height']) {
    const d = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, k);
    Object.defineProperty(HTMLCanvasElement.prototype, k, { ...d, set(v) { d.set.call(this, v); tooBig(this.width, this.height, 'canvas'); } });
  }

  // 3. Decoded pictures over the limit fail (WebKit can't make the ImageBitmap); optionally no resize options.
  const create = self.createImageBitmap;
  self.createImageBitmap = async function (image, ...rest) {
    const at = rest.length >= 4 ? 4 : 0;
    if (opt.noResize && rest[at] && typeof rest[at] === 'object') {
      const { resizeWidth, resizeHeight, resizeQuality, ...keep } = rest[at];
      if (resizeWidth || resizeHeight) sim.resizeIgnored++;
      rest[at] = keep;
    }
    const b = await create.call(this, image, ...rest);
    if (tooBig(b.width, b.height, 'ImageBitmap')) { b.close(); throw new DOMException('The image is too large to decode', 'InvalidStateError'); }
    return b;
  };
})();
