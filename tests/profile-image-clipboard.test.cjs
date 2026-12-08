"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Clipboard = require("../extension/src/profile-image-clipboard.js");
const Loader = require("../extension/src/profile-image-loader.js");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=";
const image = { mimeType: "image/png", dataBase64: png };
const output = () => new Blob([Buffer.from(png, "base64")], { type: "image/png" });

function harness(overrides = {}) {
  const state = { closed: 0, draw: [], encoded: [], decoded: [], allocated: 0 };
  const bitmap = { width: 1, height: 1, close() { state.closed++; }, ...overrides.bitmap };
  const canvas = { width: 0, height: 0,
    getContext() { return { drawImage(...args) { state.draw.push(args); } }; },
    toBlob(done, mimeType) { state.encoded.push({ width: this.width, height: this.height, mimeType }); done(output()); },
    ...overrides.canvas
  };
  const deps = {
    async createImageBitmap(blob) { state.decoded.push(blob); if (overrides.decodeError) throw overrides.decodeError; return bitmap; },
    createCanvas() { state.allocated++; return canvas; }
  };
  return { state, bitmap, canvas, deps };
}

test("PNG conversion uses downloaded bytes, preserves dimensions and releases decoded pixels", async () => {
  const { state, bitmap, canvas, deps } = harness();
  const converted = await Clipboard.preparePng(image, deps);
  assert.equal(converted.type, "image/png");
  assert.equal(Buffer.from(await converted.arrayBuffer()).toString("base64"), png);
  assert.equal(state.decoded[0].type, image.mimeType);
  assert.equal(Buffer.from(await state.decoded[0].arrayBuffer()).toString("base64"), png);
  assert.deepEqual(state.draw, [[bitmap, 0, 0]]);
  assert.deepEqual(state.encoded, [{ width: 1, height: 1, mimeType: "image/png" }]);
  assert.equal(state.closed, 1); assert.equal(canvas.width, 0); assert.equal(canvas.height, 0);
});

test("JPEG and WebP are decoded in their source format and encoded as PNG", async () => {
  // Minimal headers exercise format routing; browser decoding is supplied by the harness.
  const jpeg = Buffer.from([255, 216, 255, 192, 0, 8, 8, 0, 1, 0, 1, 0, 255, 217]);
  const webp = Buffer.alloc(30);
  webp.write("RIFF", 0); webp.writeUInt32LE(22, 4); webp.write("WEBPVP8X", 8); webp.writeUInt32LE(10, 16);
  for (const [mimeType, bytes] of [["image/jpeg", jpeg], ["image/webp", webp]]) {
    const { deps, state } = harness();
    const result = await Clipboard.preparePng({ mimeType, dataBase64: bytes.toString("base64") }, deps);
    assert.equal(result.type, "image/png"); assert.equal(state.decoded[0].type, mimeType);
    assert.equal(state.encoded[0].mimeType, "image/png"); assert.equal(state.closed, 1);
  }
});

test("malformed, oversized and excessive dimension inputs fail before decoding", async () => {
  const wide = Buffer.from(png, "base64"); wide.writeUInt32BE(8193, 16);
  const large = Buffer.alloc(Loader.MAX_BYTES + 1); Buffer.from(png, "base64").copy(large);
  for (const [input, code] of [[{ mimeType: "image/png", dataBase64: "secret invalid base64" }, "FORMAT"],
    [{ mimeType: "image/png", dataBase64: wide.toString("base64") }, "SIZE"],
    [{ mimeType: "image/png", dataBase64: large.toString("base64") }, "SIZE"]]) {
    const { deps, state } = harness();
    await assert.rejects(Clipboard.preparePng(input, deps), { code });
    assert.equal(state.decoded.length, 0); assert.equal(state.allocated, 0);
  }
});

test("decoded dimension checks reject substituted oversized bitmaps and close them", async () => {
  for (const [width, height, code] of [[0, 1, "FORMAT"], [8193, 1, "SIZE"], [6000, 6000, "SIZE"]]) {
    const { deps, state } = harness({ bitmap: { width, height } });
    await assert.rejects(Clipboard.preparePng(image, deps), { code });
    assert.equal(state.closed, 1); assert.equal(state.allocated, 0);
  }
});

test("conversion errors and invalid canvas output release resources without exposing exceptions", async () => {
  for (const canvas of [
    { getContext() { return null; } },
    { toBlob(done) { done(null); } },
    { toBlob(done) { done(new Blob(["wrong type"], { type: "image/jpeg" })); } },
    { toBlob() { throw new Error("secret source URL"); } }
  ]) {
    const { deps, state, canvas: allocated } = harness({ canvas });
    await assert.rejects(Clipboard.preparePng(image, deps), error => {
      assert.equal(error.code, "FORMAT"); assert.doesNotMatch(error.message, /secret/); return true;
    });
    assert.equal(state.closed, 1); assert.equal(allocated.width, 0); assert.equal(allocated.height, 0);
  }
  const decoding = harness({ decodeError: new Error("secret source URL") });
  await assert.rejects(Clipboard.preparePng(image, decoding.deps), { code: "FORMAT" });
  assert.equal(decoding.state.allocated, 0);
});

test("large PNG expansion is refused even when the compressed input fits", async () => {
  const { deps, state, canvas } = harness({ canvas: { toBlob(done) {
    done(new Blob([new Uint8Array(Clipboard.MAX_PNG_BYTES + 1)], { type: "image/png" }));
  } } });
  await assert.rejects(Clipboard.preparePng(image, deps), { code: "SIZE" });
  assert.equal(state.closed, 1); assert.equal(canvas.width, 0);
});

test("writePng invokes the native clipboard synchronously with a single image item", async () => {
  const pngBlob = output(), writes = [];
  class Item { constructor(data) { this.data = data; } static supports(type) { return type === "image/png"; } }
  let resolve;
  const completion = Clipboard.writePng(pngBlob, { ClipboardItem: Item,
    clipboard: { write(items) { writes.push(items); return new Promise(done => { resolve = done; }); } } });
  // The browser write must happen before a microtask can consume click activation.
  assert.equal(writes.length, 1); assert.equal(writes[0].length, 1);
  assert.deepEqual(Object.keys(writes[0][0].data), ["image/png"]);
  assert.equal(writes[0][0].data["image/png"], pngBlob);
  resolve(); await completion;
});

test("missing image clipboard support and invalid blobs never call clipboard.write", async () => {
  let writes = 0; const clipboard = { write() { writes++; } };
  await assert.rejects(Clipboard.writePng(output(), { clipboard, ClipboardItem: null }), { code: "UNSUPPORTED" });
  class Unsupported { static supports() { return false; } }
  await assert.rejects(Clipboard.writePng(output(), { clipboard, ClipboardItem: Unsupported }), { code: "UNSUPPORTED" });
  await assert.rejects(Clipboard.writePng(new Blob(["text"], { type: "text/plain" }), { clipboard, ClipboardItem: class {} }), { code: "FORMAT" });
  assert.equal(writes, 0);
});

test("permission failures are actionable and arbitrary native errors remain private", async () => {
  class Item { constructor(data) { this.data = data; } }
  for (const synchronous of [true, false]) {
    const error = Object.assign(new Error("private native details"), { name: "NotAllowedError" });
    await assert.rejects(Clipboard.writePng(output(), { ClipboardItem: Item, clipboard: { write() {
      if (synchronous) throw error; return Promise.reject(error);
    } } }), failure => { assert.equal(failure.code, "DENIED"); assert.doesNotMatch(failure.message, /private/); return true; });
  }
  await assert.rejects(Clipboard.writePng(output(), { ClipboardItem: Item, clipboard: { write() {
    throw new Error("private native details");
  } } }), { code: "WRITE" });
  assert.doesNotMatch(Clipboard.safeError(new Error("private native details")).message, /private/);
});
