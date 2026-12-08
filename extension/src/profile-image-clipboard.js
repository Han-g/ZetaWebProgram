/* Convert already downloaded profile images locally. Clipboard writes require an explicit click. */
(function (root, factory) {
  const common = typeof module === "object" && module.exports;
  const api = factory(common ? require("./image-api-core.js") : root.ZetaImageApiCore,
    common ? require("./profile-image-loader.js") : root.ZetaProfileImageLoader);
  if (common) module.exports = api;
  else root.ZetaProfileImageClipboard = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Images, Loader) {
  "use strict";
  const MAX_PNG_BYTES = 32 * 1024 * 1024;
  const messages = Object.freeze({
    FORMAT: "선택한 사진을 복사용 PNG로 변환하지 못했습니다. 다른 사진을 선택하거나 이미지를 다시 불러와 주세요.",
    SIZE: "이미지가 복사 허용 크기 또는 해상도를 초과했습니다. 다른 사진을 선택해 주세요.",
    UNSUPPORTED: "이 환경은 이미지 클립보드 복사를 지원하지 않습니다. 최신 Chrome의 확장 프로그램 화면에서 다시 시도해 주세요.",
    DENIED: "클립보드 복사가 허용되지 않았습니다. 이 탭을 활성화한 뒤 ‘선택 이미지 복사’를 다시 눌러 주세요.",
    WRITE: "이미지를 클립보드에 복사하지 못했습니다. 이 탭에서 복사 버튼을 다시 눌러 주세요."
  });
  class ProfileImageClipboardError extends Error {
    constructor(code) { super(messages[code] || messages.WRITE); this.name = "ProfileImageClipboardError"; this.code = messages[code] ? code : "WRITE"; }
  }
  const fail = code => { throw new ProfileImageClipboardError(code); };
  function safeError(error) {
    const code = error instanceof ProfileImageClipboardError ? error.code : "WRITE";
    return { code, message: messages[code] };
  }
  function checkedPng(blob) {
    if (!(blob instanceof Blob) || blob.type !== "image/png" || blob.size < 1) fail("FORMAT");
    if (blob.size > MAX_PNG_BYTES) fail("SIZE");
    return blob;
  }
  async function preparePng(image, {
    createImageBitmap = globalThis.createImageBitmap,
    createCanvas = () => globalThis.document?.createElement("canvas")
  } = {}) {
    let normalized, bytes;
    try {
      normalized = Images.normalizeImage(image);
      const binary = atob(normalized.dataBase64);
      bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
      // The CDN loader checked this already; recheck before this second decode as well.
      Loader.headerDimensions(bytes, normalized.mimeType);
    } catch (error) { fail(error?.code === "INPUT_TOO_LARGE" || error?.code === "SIZE" ? "SIZE" : "FORMAT"); }
    if (typeof createImageBitmap !== "function" || typeof createCanvas !== "function") fail("UNSUPPORTED");
    let bitmap, canvas;
    try {
      bitmap = await createImageBitmap(new Blob([bytes], { type: normalized.mimeType }));
      const { width, height } = bitmap;
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) fail("FORMAT");
      if (width > Loader.MAX_SIDE || height > Loader.MAX_SIDE || width * height > Loader.MAX_PIXELS) fail("SIZE");
      canvas = createCanvas();
      if (!canvas || typeof canvas.getContext !== "function" || typeof canvas.toBlob !== "function") fail("UNSUPPORTED");
      canvas.width = width; canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) fail("FORMAT");
      context.drawImage(bitmap, 0, 0);
      return checkedPng(await new Promise((resolve, reject) => {
        try { canvas.toBlob(resolve, "image/png"); } catch (error) { reject(error); }
      }));
    } catch (error) {
      if (error instanceof ProfileImageClipboardError) throw error;
      fail("FORMAT");
    } finally {
      bitmap?.close?.();
      // Release decoded pixels; the returned Blob remains valid independently.
      if (canvas) { canvas.width = 0; canvas.height = 0; }
    }
  }
  function writePng(blob, { clipboard = globalThis.navigator?.clipboard, ClipboardItem = globalThis.ClipboardItem } = {}) {
    try {
      checkedPng(blob);
      if (typeof clipboard?.write !== "function" || typeof ClipboardItem !== "function"
        || (typeof ClipboardItem.supports === "function" && !ClipboardItem.supports("image/png"))) fail("UNSUPPORTED");
      // Intentionally invoke write before yielding, while the caller's click is active.
      return Promise.resolve(clipboard.write([new ClipboardItem({ "image/png": blob })])).catch(error => {
        fail(error?.name === "NotAllowedError" ? "DENIED" : "WRITE");
      });
    } catch (error) {
      return Promise.reject(error instanceof ProfileImageClipboardError ? error
        : new ProfileImageClipboardError(error?.name === "NotAllowedError" ? "DENIED" : "WRITE"));
    }
  }
  return Object.freeze({ MAX_PNG_BYTES, ProfileImageClipboardError, preparePng, writePng, safeError });
});
