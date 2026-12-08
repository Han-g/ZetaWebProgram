/* Small, lazy previews. Public image reads only; no settings, API calls or full-image cache. */
(function (root, factory) {
  const common = typeof module === "object" && module.exports;
  const api = factory(common ? require("./image-api-core.js") : root.ZetaImageApiCore,
    common ? require("./profile-image-loader.js") : root.ZetaProfileImageLoader);
  if (common) module.exports = api;
  else root.ZetaProfileImageThumbnails = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Images, Loader) {
  "use strict";
  const MAX_SIDE = 192, MAX_CONCURRENT = 2, MAX_PNG_BYTES = 1024 * 1024;
  function cancelled(signal) { if (signal?.aborted) throw new Error("cancelled"); }
  async function prepareThumbnail(image, {
    createImageBitmap = globalThis.createImageBitmap,
    createCanvas = () => globalThis.document?.createElement("canvas"), signal
  } = {}) {
    cancelled(signal);
    const normalized = Images.normalizeImage(image);
    const bytes = Uint8Array.from(atob(normalized.dataBase64), char => char.charCodeAt(0));
    Loader.headerDimensions(bytes, normalized.mimeType);
    let bitmap, canvas;
    try {
      bitmap = await createImageBitmap(new Blob([bytes], { type: normalized.mimeType }));
      cancelled(signal);
      const { width, height } = bitmap;
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
        || width > Loader.MAX_SIDE || height > Loader.MAX_SIDE || width * height > Loader.MAX_PIXELS) throw new Error("size");
      const scale = Math.min(1, MAX_SIDE / width, MAX_SIDE / height);
      // A tight proportional canvas; CSS contains it within each fixed-size card.
      const drawnWidth = width * scale, drawnHeight = height * scale;
      const outputWidth = Math.max(1, Math.ceil(drawnWidth));
      const outputHeight = Math.max(1, Math.ceil(drawnHeight));
      canvas = createCanvas();
      canvas.width = outputWidth; canvas.height = outputHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas");
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      // Five arguments draw the entire source image; no source crop rectangle.
      context.drawImage(bitmap, (outputWidth - drawnWidth) / 2, (outputHeight - drawnHeight) / 2, drawnWidth, drawnHeight);
      const blob = await new Promise((resolve, reject) => {
        try { canvas.toBlob(resolve, "image/png"); } catch (error) { reject(error); }
      });
      cancelled(signal);
      if (!(blob instanceof Blob) || blob.type !== "image/png" || blob.size < 1 || blob.size > MAX_PNG_BYTES) throw new Error("output");
      return blob;
    } finally {
      bitmap?.close?.();
      if (canvas) { canvas.width = 0; canvas.height = 0; }
    }
  }
  function createGallery({ container,
    load = (meta, options) => (globalThis.ZetaProfileImageLoader || Loader).load(meta, options),
    IntersectionObserver = globalThis.IntersectionObserver,
    createImageBitmap = globalThis.createImageBitmap,
    createCanvas = () => globalThis.document?.createElement("canvas"),
    urlApi = globalThis.URL
  } = {}) {
    let disposed = false, active = 0;
    const records = new Map(), queue = [];
    let observer = null;
    function show(record, text, error = false) {
      record.status.textContent = text;
      record.status.hidden = false;
      record.status.classList?.toggle("error", error);
      record.retry.hidden = !error;
      record.retry.disabled = !error;
    }
    function fail(record) {
      record.state = "error";
      record.image.hidden = true;
      show(record, "미리보기 불러오기 실패", true);
    }
    function enqueue(record) {
      if (disposed || !["idle", "error"].includes(record.state)) return;
      observer?.unobserve(record.card);
      record.state = "queued";
      show(record, "미리보기 대기 중…");
      queue.push(record);
      pump();
    }
    async function run(record) {
      record.state = "loading";
      record.controller = new AbortController();
      show(record, "미리보기 불러오는 중…");
      try {
        // Never place the remote URL directly on an img: retain the loader's public-only checks.
        const meta = Loader.normalizeMetadata(record.meta);
        const blob = await prepareThumbnail(await load(meta, { signal: record.controller.signal }),
          { createImageBitmap, createCanvas, signal: record.controller.signal });
        if (disposed || record.controller.signal.aborted) return;
        const url = urlApi.createObjectURL(blob);
        if (disposed) { urlApi.revokeObjectURL(url); return; }
        record.url = url;
        record.image.src = url;
        record.image.hidden = false;
        record.state = "ready";
        show(record, "미리보기 준비됨");
        record.status.hidden = true;
      } catch {
        if (!disposed && !record.controller.signal.aborted) fail(record);
      } finally {
        record.controller = null;
        active--;
        pump();
      }
    }
    function pump() {
      while (!disposed && active < MAX_CONCURRENT && queue.length) {
        const record = queue.shift();
        active++;
        void run(record);
      }
    }
    if (typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) {
          const record = records.get(entry.target);
          if (record?.state === "idle") enqueue(record);
        }
      }, { root: container, rootMargin: "80px", threshold: 0 });
    }
    function attach(meta, { card, image, status, retry }) {
      if (disposed || records.has(card)) return;
      const record = { meta: { url: meta?.url, sourceUrl: meta?.sourceUrl, label: meta?.label },
        card, image, status, retry, state: "idle", controller: null, url: null };
      records.set(card, record);
      image.hidden = true;
      image.removeAttribute("src");
      image.alt = `${meta?.label || "선택 이미지"} 미리보기`;
      retry.type = "button";
      retry.textContent = "미리보기 다시 불러오기";
      retry.setAttribute("aria-label", `${meta?.label || "선택 이미지"} 미리보기 다시 불러오기`);
      record.onRetry = event => {
        event.preventDefault();
        event.stopPropagation?.();
        if (record.state === "error") enqueue(record);
      };
      retry.addEventListener("click", record.onRetry);
      show(record, "화면에 보이면 불러옵니다.");
      if (observer) observer.observe(card); else enqueue(record);
    }
    function dispose() {
      if (disposed) return;
      disposed = true;
      observer?.disconnect();
      queue.length = 0;
      for (const record of records.values()) {
        record.controller?.abort();
        record.retry.removeEventListener?.("click", record.onRetry);
        if (record.url) urlApi.revokeObjectURL(record.url);
        record.image.removeAttribute("src");
        record.image.hidden = true;
        record.url = null;
      }
      records.clear();
    }
    return Object.freeze({ attach, dispose });
  }
  return Object.freeze({ MAX_SIDE, MAX_CONCURRENT, prepareThumbnail, createGallery });
});
