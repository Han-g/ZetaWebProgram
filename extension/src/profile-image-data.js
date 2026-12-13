/* Decode profile photos in memory before showing a preview or drawing on canvas. */
(function (root, factory) {
  const data = factory();
  if (typeof module === "object" && module.exports) module.exports = data;
  else root.ZetaProfileImageData = data;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const MAX_BYTES = 5 * 1024 * 1024;
  function fail(code) { throw Object.assign(new Error("Invalid profile image"), { code }); }

  function decode({ mimeType, dataBase64 } = {}) {
    if (!["image/png", "image/jpeg", "image/webp"].includes(mimeType)
      || typeof dataBase64 !== "string" || !dataBase64 || dataBase64.length % 4) fail("FORMAT");
    if (dataBase64.length > 4 * Math.ceil(MAX_BYTES / 3)) fail("SIZE");
    let binary;
    try { binary = atob(dataBase64); } catch { fail("FORMAT"); }
    if (binary.length > MAX_BYTES) fail("SIZE");
    if (btoa(binary) !== dataBase64) fail("FORMAT");
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  return Object.freeze({ MAX_BYTES, decode });
});
