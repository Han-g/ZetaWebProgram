/* Public CDN image download only. No cookies, keys, persistence or generation calls. */
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("./profile-image-data.js") : root.ZetaProfileImageData);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaProfileImageLoader = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Images) {
  "use strict";
  const MAX_BYTES = Images.MAX_BYTES;
  const MAX_PIXELS = 25000000;
  const MAX_SIDE = 8192;
  const messages = Object.freeze({
    SOURCE: "프로필 이미지의 출처를 확인하지 못했습니다. 제타 프로필에서 다시 불러와 주세요.",
    NETWORK: "프로필 이미지를 가져오지 못했습니다. 설정 텍스트는 유지됩니다. ‘프로필 이미지 불러오기’를 눌러 다시 시도해 주세요.",
    FORMAT: "읽어온 파일을 PNG·JPEG·WebP 이미지로 확인하지 못했습니다.",
    SIZE: "프로필 이미지가 5 MiB 또는 허용 해상도를 초과했습니다. 다른 사진을 선택해 주세요.",
    TIMEOUT: "프로필 이미지 읽기 시간이 초과되었습니다. ‘프로필 이미지 불러오기’를 눌러 다시 시도해 주세요.",
    CANCELLED: "이전 프로필 이미지 읽기를 취소했습니다."
  });
  class ProfileImageError extends Error {
    constructor(code) { super(messages[code]); this.name = "ProfileImageError"; this.code = code; }
  }
  const fail = code => { throw new ProfileImageError(code); };
  function safeError(error) {
    const code = error instanceof ProfileImageError && Object.hasOwn(messages, error.code) ? error.code : "NETWORK";
    return { code, message: messages[code] };
  }
  function normalizeMetadata(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).some(key => !["url", "sourceUrl", "label"].includes(key))
      || typeof value.url !== "string" || value.url.length > 2048 || /[\u0000-\u0020\\]/.test(value.url)
      || typeof value.sourceUrl !== "string" || value.sourceUrl.length > 2048
      || typeof value.label !== "string" || !value.label.trim() || value.label.length > 100) fail("SOURCE");
    let url, source;
    try { url = new URL(value.url); source = new URL(value.sourceUrl); } catch { fail("SOURCE"); }
    const rawPath = /^https:\/\/[^/?#]+([^?#]*)/i.exec(value.url)?.[1];
    if (url.protocol !== "https:" || url.hostname !== "image.zeta-ai.io" || url.port || url.username || url.password || url.hash
      || !rawPath || rawPath !== url.pathname
      || !/^\/(?:profile-image|plot-cover-image)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){1,3}\.(?:png|jpe?g|webp)$/i.test(rawPath)) fail("SOURCE");
    if (source.protocol !== "https:" || source.port || source.username || source.password
      || !(source.hostname === "zeta-ai.io" || source.hostname.endsWith(".zeta-ai.io"))
      || !/^\/(?:[a-z]{2}(?:-[A-Za-z]{2})?\/)?plots\/[A-Za-z0-9_-]{1,128}\/profile\/?$/.test(source.pathname)) fail("SOURCE");
    source.hash = ""; source.search = ""; source.pathname = source.pathname.replace(/\/$/, "");
    return { url: url.href, sourceUrl: source.href, label: value.label.trim() };
  }
  function bytesToBase64(bytes) {
    let text = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) text += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return btoa(text);
  }
  function checkedDimensions(width, height) {
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) fail("FORMAT");
    if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) fail("SIZE");
    return { width, height };
  }
  // Inspect the standard size headers before asking the browser to allocate decoded pixels.
  // Full image integrity is still checked by the browser decoder afterwards.
  function headerDimensions(bytes, mimeType) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = (offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));
    const u24 = offset => bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
    if (mimeType === "image/png") {
      if (bytes.length < 33 || ![137, 80, 78, 71, 13, 10, 26, 10].every((value, i) => bytes[i] === value)
        || view.getUint32(8) !== 13 || text(12, 4) !== "IHDR") fail("FORMAT");
      return checkedDimensions(view.getUint32(16), view.getUint32(20));
    }
    if (mimeType === "image/jpeg") {
      if (bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216) fail("FORMAT");
      let offset = 2;
      while (offset < bytes.length) {
        if (bytes[offset++] !== 255) fail("FORMAT");
        while (offset < bytes.length && bytes[offset] === 255) offset++;
        if (offset >= bytes.length) fail("FORMAT");
        const marker = bytes[offset++];
        if (marker === 0 || marker === 217 || marker === 218) fail("FORMAT");
        if (marker === 1 || (marker >= 208 && marker <= 215)) continue;
        if (offset + 2 > bytes.length) fail("FORMAT");
        const length = view.getUint16(offset);
        if (length < 2 || offset + length > bytes.length) fail("FORMAT");
        if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
          if (length < 8) fail("FORMAT");
          return checkedDimensions(view.getUint16(offset + 5), view.getUint16(offset + 3));
        }
        offset += length;
      }
      fail("FORMAT");
    }
    if (mimeType === "image/webp") {
      if (bytes.length < 20 || text(0, 4) !== "RIFF" || text(8, 4) !== "WEBP") fail("FORMAT");
      const end = view.getUint32(4, true) + 8;
      if (end > bytes.length || end < 20) fail("FORMAT");
      for (let offset = 12; offset + 8 <= end;) {
        const kind = text(offset, 4), length = view.getUint32(offset + 4, true), data = offset + 8;
        if (data + length > end) fail("FORMAT");
        if (kind === "VP8X") {
          if (length !== 10) fail("FORMAT");
          return checkedDimensions(u24(data + 4) + 1, u24(data + 7) + 1);
        }
        if (kind === "VP8 ") {
          if (length < 10 || (bytes[data] & 1) || bytes[data + 3] !== 157 || bytes[data + 4] !== 1 || bytes[data + 5] !== 42) fail("FORMAT");
          return checkedDimensions(view.getUint16(data + 6, true) & 16383, view.getUint16(data + 8, true) & 16383);
        }
        if (kind === "VP8L") {
          if (length < 5 || bytes[data] !== 47) fail("FORMAT");
          const width = (bytes[data + 1] | ((bytes[data + 2] & 63) << 8)) + 1;
          const height = ((bytes[data + 2] >> 6) | (bytes[data + 3] << 2) | ((bytes[data + 4] & 15) << 10)) + 1;
          return checkedDimensions(width, height);
        }
        offset = data + length + (length & 1);
      }
    }
    fail("FORMAT");
  }
  function decodeProfileBytes(image) {
    const bytes = Images.decode(image);
    headerDimensions(bytes, image.mimeType);
    return bytes;
  }
  async function browserDecode(bytes, mimeType) {
    if (typeof globalThis.createImageBitmap !== "function") fail("FORMAT");
    let bitmap;
    try {
      bitmap = await globalThis.createImageBitmap(new Blob([bytes], { type: mimeType }));
      return { width: bitmap.width, height: bitmap.height };
    } finally { bitmap?.close?.(); }
  }
  function createLoader({ fetchImpl = globalThis.fetch, decodeImage = browserDecode, timeoutMs = 20000 } = {}) {
    if (typeof fetchImpl !== "function" || typeof decodeImage !== "function" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) fail("NETWORK");
    async function load(value, { signal } = {}) {
      const meta = normalizeMetadata(value);
      const controller = new AbortController();
      let timer, onAbort, reader;
      const abort = new Promise((_, reject) => {
        onAbort = () => { controller.abort(); reject(new ProfileImageError("CANCELLED")); };
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
        timer = setTimeout(() => { controller.abort(); reject(new ProfileImageError("TIMEOUT")); }, timeoutMs);
      });
      async function download() {
        if (controller.signal.aborted) fail("CANCELLED");
        const response = await fetchImpl(meta.url, { method: "GET", credentials: "omit", redirect: "error",
          cache: "no-store", mode: "cors", referrerPolicy: "no-referrer", signal: controller.signal });
        if (!response.ok || response.redirected || response.type === "opaque") fail("NETWORK");
        if (response.url && response.url !== meta.url) fail("SOURCE");
        const mimeType = String(response.headers?.get?.("content-type") || "").split(";")[0].trim().toLowerCase();
        if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)) { await response.body?.cancel?.().catch(() => {}); fail("FORMAT"); }
        const declared = Number(response.headers?.get?.("content-length"));
        if (Number.isFinite(declared) && declared > MAX_BYTES) { await response.body?.cancel?.().catch(() => {}); fail("SIZE"); }
        if (!response.body?.getReader) fail("NETWORK");
        reader = response.body.getReader();
        const chunks = []; let total = 0;
        try {
          while (true) {
            if (controller.signal.aborted) fail("CANCELLED");
            const { value: chunk, done } = await reader.read();
            if (done) break;
            total += chunk.byteLength;
            if (total > MAX_BYTES) { await reader.cancel().catch(() => {}); fail("SIZE"); }
            chunks.push(chunk);
          }
        } finally { reader.releaseLock(); reader = null; }
        if (!total) fail("FORMAT");
        const bytes = new Uint8Array(total); let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        let dimensions;
        try {
          headerDimensions(bytes, mimeType);
          dimensions = await decodeImage(bytes, mimeType);
        } catch (error) { if (error instanceof ProfileImageError) throw error; fail("FORMAT"); }
        if (controller.signal.aborted) fail("CANCELLED");
        const { width, height } = dimensions || {};
        checkedDimensions(width, height);
        return { mimeType, dataBase64: bytesToBase64(bytes), name: meta.label, sourceUrl: meta.sourceUrl, width, height, byteLength: total };
      }
      try { return await Promise.race([abort, download()]); }
      catch (error) { if (error instanceof ProfileImageError) throw error; fail(signal?.aborted ? "CANCELLED" : "NETWORK"); }
      finally {
        clearTimeout(timer); signal?.removeEventListener("abort", onAbort);
        controller.abort();
        if (reader) void reader.cancel().catch(() => {});
      }
    }
    return Object.freeze({ load });
  }
  function load(value, options) { return createLoader().load(value, options); }
  return Object.freeze({ MAX_BYTES, MAX_PIXELS, MAX_SIDE, ProfileImageError, normalizeMetadata, headerDimensions, decodeProfileBytes, createLoader, load, safeError });
});
