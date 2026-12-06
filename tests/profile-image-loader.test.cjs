"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Loader = require("../extension/src/profile-image-loader.js");
const Images = require("../extension/src/image-api-core.js");
const Settings = require("../extension/src/image-settings-core.js");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=";
const metadata = { url: "https://image.zeta-ai.io/profile-image/plot-a/character-a/image-a.png?w=828&q=75&f=webp",
  sourceUrl: "https://zeta-ai.io/ko/plots/plot-a/profile", label: "테스트 캐릭터 · 프로필 이미지 1" };
const response = (bytes = Buffer.from(png, "base64"), headers = {}) => new Response(bytes, { headers: { "Content-Type": "image/png", ...headers } });
const dimensions = async () => ({ width: 1, height: 1 });

test("public image loading sends no cookies or keys and returns validated bytes and provenance", async () => {
  let calls = 0;
  const loader = Loader.createLoader({ decodeImage: dimensions, fetchImpl: async (url, init) => {
    calls++; assert.equal(url, metadata.url);
    assert.equal(init.credentials, "omit"); assert.equal(init.referrerPolicy, "no-referrer");
    assert.equal(init.redirect, "error"); assert.equal(init.mode, "cors"); assert.equal(init.headers, undefined);
    return response();
  } });
  const result = await loader.load(metadata);
  assert.equal(calls, 1); assert.equal(result.dataBase64, png); assert.equal(result.sourceUrl, metadata.sourceUrl);
  assert.equal(result.name, metadata.label); assert.equal(result.byteLength, Buffer.from(png, "base64").length);
});

test("untrusted hosts, URL credentials, nonimages and nonprofile origins never cause a request", async () => {
  let calls = 0;
  const loader = Loader.createLoader({ decodeImage: dimensions, fetchImpl: () => { calls++; return response(); } });
  for (const patch of [
    { url: "https://image.zeta-ai.io.evil.test/profile-image/a/b.png" },
    { url: "https://user:password@image.zeta-ai.io/profile-image/a/b.png" },
    { url: "https://image.zeta-ai.io/private.json" }, { url: "http://image.zeta-ai.io/profile-image/a/b.png" },
    { url: "https://image.zeta-ai.io/profile-image/a/../b/c.png" }, { url: "https://image.zeta-ai.io/profile-image/a/%2e%2e/b/c.png" },
    { url: " https://image.zeta-ai.io/profile-image/a/b.png" }, { url: "https://image.zeta-ai.io/other-cover-image/a/b.png" },
    { url: "data:image/png;base64," + png }, { sourceUrl: "https://other.test/ko/plots/plot-a/profile" },
    { sourceUrl: "https://zeta-ai.io/ko/lorebooks/book-a" }
  ]) await assert.rejects(loader.load({ ...metadata, ...patch }), { code: "SOURCE" });
  assert.equal(calls, 0);
});

test("size limits apply before and during streaming while malformed images never reach the UI", async () => {
  for (const [fetchImpl, code] of [
    [async () => response(undefined, { "Content-Length": String(Loader.MAX_BYTES + 1) }), "SIZE"],
    [async () => response(new Uint8Array(Loader.MAX_BYTES + 1)), "SIZE"],
    [async () => response("<html>not an image</html>", { "Content-Type": "text/html" }), "FORMAT"],
    [async () => response("not a PNG"), "FORMAT"],
    [async () => response(new Uint8Array()), "FORMAT"]
  ]) {
    let decoded = false;
    const loader = Loader.createLoader({ fetchImpl, decodeImage: async () => { decoded = true; return dimensions(); } });
    await assert.rejects(loader.load(metadata), { code }); assert.equal(decoded, false);
  }
});

test("decode failure and excessive decoded dimensions are rejected", async () => {
  for (const [decodeImage, code] of [
    [async () => { throw new Error("invalid decoder data"); }, "FORMAT"],
    [async () => ({ width: 0, height: 1 }), "FORMAT"],
    [async () => ({ width: 8193, height: 1 }), "SIZE"],
    [async () => ({ width: 6000, height: 6000 }), "SIZE"]
  ]) await assert.rejects(Loader.createLoader({ fetchImpl: async () => response(), decodeImage }).load(metadata), { code });
});

test("cancellation and timeout do not deliver late downloaded or decoded images", async () => {
  const aborted = new AbortController(); aborted.abort(); let calls = 0;
  await assert.rejects(Loader.createLoader({ fetchImpl: async () => { calls++; return response(); }, decodeImage: dimensions })
    .load(metadata, { signal: aborted.signal }), { code: "CANCELLED" });
  assert.equal(calls, 0);
  const controller = new AbortController(); let finishDecode;
  const loading = Loader.createLoader({ fetchImpl: async () => response(), decodeImage: () => new Promise(resolve => { finishDecode = resolve; }) })
    .load(metadata, { signal: controller.signal });
  await new Promise(resolve => setImmediate(resolve)); controller.abort();
  await assert.rejects(loading, { code: "CANCELLED" }); finishDecode?.({ width: 1, height: 1 });
  await assert.rejects(Loader.createLoader({ fetchImpl: () => new Promise(() => {}), timeoutMs: 10 })
    .load(metadata), { code: "TIMEOUT" });
});

test("redirected or substituted resources are refused and errors do not reveal remote text", async () => {
  for (const patch of [{ redirected: true }, { url: "https://image.zeta-ai.io/profile-image/unrelated/file.png" }, { type: "opaque" }]) {
    const loader = Loader.createLoader({ fetchImpl: async () => {
      const value = response(); for (const [key, item] of Object.entries(patch)) Object.defineProperty(value, key, { value: item }); return value;
    }, decodeImage: dimensions });
    await assert.rejects(loader.load(metadata));
  }
  assert.equal(Loader.safeError(new Error("secret remote URL")).message.includes("secret"), false);
});

test("automatically downloaded bytes are attached to actual provider request bodies without a selected file", async () => {
  const loaded = await Loader.createLoader({ fetchImpl: async () => response(), decodeImage: dimensions }).load(metadata);
  for (const provider of Settings.PROVIDERS) {
    const built = Images.buildGenerationRequest({ providerId: provider.id, modelId: provider.models[0].id,
      operation: "reference", prompt: "새 캐릭터는 별도로 지정하고 이 이미지는 화풍 참고로 사용한다.",
      referenceImage: { mimeType: loaded.mimeType, dataBase64: loaded.dataBase64 } }, "test-key-not-real-12345");
    const body = JSON.parse(built.body);
    if (provider.id === "openai") assert.equal(body.images[0].image_url, `data:image/png;base64,${png}`);
    else assert.deepEqual(body.input[1], { type: "image", mime_type: "image/png", data: png });
  }
});

test("the observed plot-cover-image URL is loadable with the same public-only boundary", async () => {
  const cover = { ...metadata, label: "작품 표지", url: "https://image.zeta-ai.io/plot-cover-image/plot-a/cover-a.webp?w=1080&q=90&f=webp" };
  const loader = Loader.createLoader({ decodeImage: dimensions, fetchImpl: async url => { assert.equal(url, cover.url); return response(); } });
  assert.equal((await loader.load(cover)).name, cover.label);
});

// Small format headers exercise the allocation gate; a supplied decoder represents full integrity checking.
function headerFixture(format, width, height) {
  if (format === "png") {
    const bytes = Buffer.from(png, "base64"); bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
    return { bytes, mimeType: "image/png" };
  }
  if (format === "jpeg") {
    const bytes = Buffer.from([255, 216, 255, 224, 0, 4, 0, 0, 255, 192, 0, 8, 8, 0, 0, 0, 0, 0, 255, 217]);
    bytes.writeUInt16BE(height, 13); bytes.writeUInt16BE(width, 15);
    return { bytes, mimeType: "image/jpeg" };
  }
  const size = format === "VP8L" ? 5 : 10, bytes = Buffer.alloc(20 + size + (size & 1));
  bytes.write("RIFF", 0); bytes.writeUInt32LE(bytes.length - 8, 4); bytes.write("WEBP", 8);
  bytes.write(format, 12); bytes.writeUInt32LE(size, 16);
  if (format === "VP8X") {
    bytes.writeUIntLE(width - 1, 24, 3); bytes.writeUIntLE(height - 1, 27, 3);
  } else if (format === "VP8 ") {
    bytes[23] = 157; bytes[24] = 1; bytes[25] = 42;
    bytes.writeUInt16LE(width, 26); bytes.writeUInt16LE(height, 28);
  } else {
    const w = width - 1, h = height - 1;
    bytes[20] = 47; bytes[21] = w & 255; bytes[22] = ((w >> 8) & 63) | ((h & 3) << 6);
    bytes[23] = (h >> 2) & 255; bytes[24] = (h >> 10) & 15;
  }
  return { bytes, mimeType: "image/webp" };
}

test("PNG, JPEG and WebP size headers reject excessive dimensions before invoking a decoder", async () => {
  for (const format of ["png", "jpeg", "VP8X", "VP8 ", "VP8L"]) {
    for (const [width, height] of [[8193, 1], [6000, 6000]]) {
      const { bytes, mimeType } = headerFixture(format, width, height);
      let decoded = false;
      const loader = Loader.createLoader({ fetchImpl: async () => response(bytes, { "Content-Type": mimeType }),
        decodeImage: async () => { decoded = true; return { width, height }; } });
      await assert.rejects(loader.load(metadata), { code: "SIZE" });
      assert.equal(decoded, false, format + " must be rejected before allocating pixels");
    }
  }
});

test("valid size headers reach decoding while truncated format headers do not", async () => {
  for (const format of ["png", "jpeg", "VP8X", "VP8 ", "VP8L"]) {
    const { bytes, mimeType } = headerFixture(format, 640, 480);
    let decoded = 0;
    const loader = Loader.createLoader({ fetchImpl: async () => response(bytes, { "Content-Type": mimeType }),
      decodeImage: async () => { decoded++; return { width: 640, height: 480 }; } });
    const loaded = await loader.load(metadata);
    assert.equal(decoded, 1); assert.equal(loaded.width, 640); assert.equal(loaded.height, 480);
    const truncated = Loader.createLoader({ fetchImpl: async () => response(bytes.subarray(0, 12), { "Content-Type": mimeType }),
      decodeImage: async () => { throw new Error("truncated header must not be decoded"); } });
    await assert.rejects(truncated.load(metadata), { code: "FORMAT" });
  }
});
