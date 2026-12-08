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

function sheetHarness(dimensions, overrides = {}) {
  const state = { decoded: [], draw: [], labels: [], fills: [], encoded: [], active: 0, peak: 0, closed: 0 };
  const context = {
    fillRect(...args) { state.fills.push({ args, fillStyle: this.fillStyle }); },
    fillText(...args) { state.labels.push(args); },
    drawImage(...args) { state.draw.push(args); if (overrides.drawError) throw overrides.drawError; }
  };
  const canvas = { width: 0, height: 0,
    getContext() { return context; },
    toBlob(done, mimeType) { state.encoded.push({ width: this.width, height: this.height, mimeType }); done(output()); },
    ...overrides.canvas
  };
  const deps = {
    async createImageBitmap(blob) {
      const index = state.decoded.length;
      state.decoded.push(blob);
      if (index === overrides.decodeErrorAt) throw new Error("private decoder detail");
      const [width, height] = dimensions[index];
      state.active++; state.peak = Math.max(state.peak, state.active);
      return { width, height, index, close() { state.active--; state.closed++; } };
    },
    createCanvas() { return canvas; }
  };
  return { state, context, canvas, deps };
}

test("contact sheet contains full portrait and landscape images with equal-axis scaling and numbered white tiles", async () => {
  const { state, canvas, deps } = sheetHarness([[1200, 2400], [2400, 1200], [120, 60]]);
  const result = await Clipboard.prepareContactSheet([image, image, image], deps);
  assert.deepEqual({ width: result.width, height: result.height, count: result.count }, { width: 1584, height: 1640, count: 3 });
  assert.equal(result.blob.type, "image/png");
  assert.deepEqual(state.fills, [{ args: [0, 0, 1584, 1640], fillStyle: "#ffffff" }]);
  assert.deepEqual(state.labels, [["1", 16, 30], ["2", 800, 30], ["3", 16, 842]]);
  assert.deepEqual(state.draw.map(args => args.slice(1)), [[208, 44, 384, 768], [800, 236, 768, 384], [340, 1210, 120, 60]]);
  for (const [bitmap, ...destination] of state.draw) {
    // Exactly the full-source five-argument overload, never a source crop rectangle.
    assert.equal(destination.length, 4);
    assert.equal(destination[2] / destination[3], bitmap.width / bitmap.height);
    assert.ok(destination[2] <= bitmap.width && destination[3] <= bitmap.height, "small images are not upscaled");
  }
  assert.deepEqual(state.draw.map(args => args[0].index), [0, 1, 2]);
  assert.equal(state.peak, 1); assert.equal(state.closed, 3); assert.equal(state.active, 0);
  assert.equal(canvas.width, 0); assert.equal(canvas.height, 0);
});

test("contact sheet caps selection at nine and uses a bounded three-by-three layout", async () => {
  assert.equal(Clipboard.MAX_CONTACT_IMAGES, 9);
  for (const inputs of [null, {}, [], Array(10).fill(image)]) {
    const { state, deps } = sheetHarness([]);
    await assert.rejects(Clipboard.prepareContactSheet(inputs, deps), { code: "COUNT" });
    assert.equal(state.decoded.length, 0);
  }
  const { state, deps } = sheetHarness(Array(9).fill([768, 768]));
  const result = await Clipboard.prepareContactSheet(Array(9).fill(image), deps);
  assert.equal(result.width, 2368); assert.equal(result.height, 2452); assert.equal(result.count, 9);
  assert.equal(state.draw.length, 9); assert.equal(state.peak, 1); assert.equal(state.closed, 9);
});

test("contact sheet fails as a whole on invalid or undecodable images and releases earlier pixels", async () => {
  for (const variant of ["malformed", "decoder", "dimensions", "draw"]) {
    const inputs = [image, variant === "malformed" ? { mimeType: "image/png", dataBase64: "invalid" } : image];
    const { state, canvas, deps } = sheetHarness([[1, 1], variant === "dimensions" ? [8193, 1] : [1, 1]],
      variant === "decoder" ? { decodeErrorAt: 1 } : variant === "draw" ? { drawError: new Error("private source") } : {});
    await assert.rejects(Clipboard.prepareContactSheet(inputs, deps), failure => {
      assert.equal(failure.code, variant === "dimensions" ? "SIZE" : "FORMAT");
      assert.doesNotMatch(failure.message, /private/); return true;
    });
    assert.equal(state.encoded.length, 0); assert.equal(state.active, 0);
    assert.equal(canvas.width, 0); assert.equal(canvas.height, 0);
  }
});

test("contact sheet output failures retain PNG size safeguards and release canvas", async () => {
  for (const [blob, code] of [[null, "FORMAT"], [new Blob(["x"], { type: "image/jpeg" }), "FORMAT"],
    [new Blob([new Uint8Array(Clipboard.MAX_PNG_BYTES + 1)], { type: "image/png" }), "SIZE"]]) {
    const { state, canvas, deps } = sheetHarness([[1, 1]], { canvas: { toBlob(done) { done(blob); } } });
    await assert.rejects(Clipboard.prepareContactSheet([image], deps), { code });
    assert.equal(state.active, 0); assert.equal(state.closed, 1);
    assert.equal(canvas.width, 0); assert.equal(canvas.height, 0);
  }
});

test("contact sheet selection list is captured before asynchronous decoding", async () => {
  const inputs = [image, image], { state, deps } = sheetHarness([[1, 1], [2, 1]]);
  const promise = Clipboard.prepareContactSheet(inputs, deps);
  inputs.length = 0;
  const result = await promise;
  assert.equal(result.count, 2); assert.equal(state.draw.length, 2);
});
