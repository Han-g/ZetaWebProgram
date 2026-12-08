"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Thumbnails = require("../extension/src/profile-image-thumbnails.js");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=";
const image = { mimeType: "image/png", dataBase64: png };
const meta = n => ({ url: `https://image.zeta-ai.io/profile-image/fixture/photo-${n}.png`, sourceUrl: "https://zeta-ai.io/ko/plots/fixture/profile", label: `사진 ${n}` });
const tick = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { resolve, reject, promise }; };
const output = () => new Blob([Buffer.from(png, "base64")], { type: "image/png" });
class Element {
  constructor() { this.listeners = {}; this.textContent = ""; this.hidden = false; this.classList = { toggle() {} }; }
  addEventListener(type, callback) { this.listeners[type] = callback; }
  removeEventListener(type) { delete this.listeners[type]; }
  removeAttribute(name) { delete this[name]; }
  setAttribute(name, value) { this[name] = value; }
  click() { this.listeners.click?.({ preventDefault() {}, stopPropagation() {} }); }
}
function harness(options = {}) {
  const state = { reads: [], decoded: [], encoded: [], draws: [], closed: 0, canvases: [], urls: [], revoked: [], observed: new Set(), unobserved: [], disconnects: 0 };
  let visible;
  class Observer {
    constructor(callback, config) { visible = callback; state.config = config; }
    observe(card) { state.observed.add(card); }
    unobserve(card) { state.observed.delete(card); state.unobserved.push(card); }
    disconnect() { state.observed.clear(); state.disconnects++; }
  }
  const deps = {
    createImageBitmap: async blob => {
      state.decoded.push(blob);
      if (options.decode) return options.decode(blob, state);
      return { width: options.width || 384, height: options.height || 1152, close() { state.closed++; } };
    },
    createCanvas() {
      const canvas = { width: 0, height: 0,
        getContext: () => ({ drawImage(...args) { state.draws.push(args); } }),
        toBlob(done, type) { state.encoded.push({ width: this.width, height: this.height, type }); done(options.output ? options.output() : output()); } };
      state.canvases.push(canvas); return canvas;
    }
  };
  const container = new Element();
  const gallery = Thumbnails.createGallery({ container, ...deps, IntersectionObserver: options.fallback ? undefined : Observer,
    load(value, { signal }) { state.reads.push({ meta: value, signal }); return options.load ? options.load(value, signal, state) : Promise.resolve(image); },
    urlApi: { createObjectURL(blob) { const url = `blob:preview-${state.urls.length + 1}`; state.urls.push({ url, blob }); return url; }, revokeObjectURL(url) { state.revoked.push(url); } }
  });
  function attach(n, value = meta(n)) {
    const ui = { card: new Element(), image: new Element(), status: new Element(), retry: new Element() };
    gallery.attach(value, ui); return ui;
  }
  return { state, deps, container, gallery, attach, show: (...items) => visible(items.map(ui => ({ target: ui.card, isIntersecting: true }))) };
}

test("thumbnail conversion contains the entire portrait, landscape and small image without upscaling", async () => {
  for (const [width, height, expected] of [[384, 1152, [64, 192]], [1536, 768, [192, 96]], [60, 40, [60, 40]]]) {
    const h = harness({ width, height });
    const blob = await Thumbnails.prepareThumbnail(image, h.deps);
    assert.equal(blob.type, "image/png");
    assert.deepEqual(h.state.encoded, [{ width: expected[0], height: expected[1], type: "image/png" }]);
    assert.equal(h.state.draws[0].length, 5);
    assert.deepEqual(h.state.draws[0].slice(1), [0, 0, ...expected]);
    assert.equal(h.state.closed, 1);
    assert.deepEqual(h.state.canvases.map(c => [c.width, c.height]), [[0, 0]]);
  }
});

test("gallery observes near-visible cards, queues at most two reads and exposes only thumbnail blob URLs", async () => {
  const pending = [];
  const h = harness({ load: () => { const item = deferred(); pending.push(item); return item.promise; } });
  const items = [h.attach(0), h.attach(1), h.attach(2), h.attach(3)];
  assert.equal(h.state.reads.length, 0);
  assert.equal(h.state.config.root, h.container);
  assert.equal(h.state.config.rootMargin, "80px");
  h.show(...items.slice(0, 3));
  assert.equal(h.state.reads.length, 2);
  assert.equal(h.state.observed.has(items[3].card), true);
  pending[0].resolve(image); await tick();
  assert.equal(h.state.reads.length, 3);
  assert.equal(items[0].image.src, "blob:preview-1");
  assert.equal(items[0].image.hidden, false);
  assert.match(items[0].status.textContent, /준비됨/);
  assert.equal(items[0].status.hidden, true);
  assert.equal(items[0].retry.hidden, true);
  pending[1].resolve(image); pending[2].resolve(image); await tick();
  assert.equal(h.state.reads.length, 3);
  assert.equal(h.state.closed, 3);
  h.gallery.dispose();
  assert.deepEqual(h.state.revoked.sort(), h.state.urls.map(x => x.url).sort());
});

test("failed preview has a specific retry button, does not leak errors, and never retries automatically", async () => {
  let calls = 0;
  const h = harness({ load: async () => { if (++calls === 1) throw new Error("secret-url-or-key"); return image; } });
  const item = h.attach(0); h.show(item); await tick();
  assert.match(item.status.textContent, /실패/);
  assert.doesNotMatch(item.status.textContent, /secret/);
  assert.equal(item.retry.hidden, false);
  assert.equal(item.status.hidden, false);
  assert.match(item.retry["aria-label"], /사진 0.*다시/);
  h.show(item); await tick();
  // Even an already queued observer delivery must not retry a failed preview.
  assert.equal(calls, 1);
  item.retry.click(); await tick();
  assert.equal(calls, 2);
  h.gallery.dispose();
});

test("explicit retry queues only once and loading/ready clicks do not re-download", async () => {
  const pending = deferred(); let calls = 0;
  const h = harness({ load: () => ++calls === 1 ? Promise.reject(new Error("failed")) : pending.promise });
  const item = h.attach(0); h.show(item); await tick();
  item.retry.click(); item.retry.click();
  assert.equal(calls, 2);
  pending.resolve(image); await tick();
  item.retry.click(); await tick();
  assert.equal(calls, 2); assert.equal(item.image.hidden, false);
});

test("dispose aborts active reads, discards queued work and ignores a late download", async () => {
  const pending = [deferred(), deferred()];
  const h = harness({ load: (value, signal, state) => pending[state.reads.length - 1].promise });
  const items = [h.attach(0), h.attach(1), h.attach(2)]; h.show(...items);
  h.gallery.dispose(); h.gallery.dispose();
  assert.equal(h.state.disconnects, 1);
  assert.equal(h.state.reads.every(read => read.signal.aborted), true);
  pending.forEach(item => item.resolve(image)); await tick();
  assert.equal(h.state.reads.length, 2); assert.equal(h.state.urls.length, 0);
  assert.equal(h.state.decoded.length, 0);
  assert.equal(items.every(item => item.image.hidden && !item.image.src), true);
});

test("dispose during decode releases late bitmap and never publishes a stale image", async () => {
  const waiting = deferred();
  const h = harness({ decode: () => waiting.promise });
  const item = h.attach(0); h.show(item); await tick(); h.gallery.dispose();
  waiting.resolve({ width: 100, height: 100, close() { h.state.closed++; } }); await tick();
  assert.equal(h.state.closed, 1); assert.equal(h.state.urls.length, 0); assert.equal(h.state.canvases.length, 0);
});

test("untrusted metadata and malformed pixels never become remote image URLs", async () => {
  const h = harness();
  const item = h.attach(0, { ...meta(0), url: "https://other.example/image.png" }); h.show(item); await tick();
  assert.equal(h.state.reads.length, 0); assert.equal(item.image.src, undefined); assert.equal(item.retry.hidden, false);
  const broken = harness({ load: async () => ({ mimeType: "image/png", dataBase64: "bad" }) });
  const second = broken.attach(1); broken.show(second); await tick();
  assert.equal(broken.state.decoded.length, 0); assert.equal(broken.state.urls.length, 0);
  assert.equal(second.image.hidden, true);
});

test("decode and output errors release resources and keep the preview retryable", async () => {
  for (const value of [null, new Blob(["x"], { type: "text/plain" })]) {
    const h = harness({ output: () => value }); const item = h.attach(0); h.show(item); await tick();
    assert.equal(h.state.closed, 1); assert.equal(h.state.canvases[0].width, 0); assert.equal(h.state.urls.length, 0);
    assert.match(item.status.textContent, /실패/);
  }
  const huge = harness({ width: 8193, height: 1 }); const item = huge.attach(0); huge.show(item); await tick();
  assert.equal(huge.state.closed, 1); assert.equal(huge.state.canvases.length, 0);
});

test("observer-free environments still load with the same concurrency bound", async () => {
  const pending = deferred();
  const h = harness({ fallback: true, load: () => pending.promise });
  h.attach(0); h.attach(1); h.attach(2);
  assert.equal(h.state.reads.length, 2);
  pending.resolve(image); await tick();
  assert.equal(h.state.reads.length, 3); assert.equal(h.state.urls.length, 3);
  h.gallery.dispose();
});
