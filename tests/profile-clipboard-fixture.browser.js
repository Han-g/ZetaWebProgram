"use strict";
(() => {
  const byId = id => document.getElementById(id);
  const Core = globalThis.ZetaImageSettingsCore;
  let settings = structuredClone(Core.DEFAULT_SETTINGS), pastedUrl = null;
  const credentials = { google: { hasKey: false }, openai: { hasKey: false } };
  // Real clipboard and canvas APIs are deliberately not replaced.
  // All network, user storage and API access are excluded from this fixture.
  globalThis.fetch = async () => { throw new Error("External network forbidden in clipboard fixture"); };
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: {
    runtime: { async sendMessage(message) {
      if (message.type === "ZETA_IMAGE_SETTINGS_GET") return { ok: true, settings: structuredClone(settings), credentials };
      if (message.type === "ZETA_IMAGE_SETTINGS_SAVE") {
        if (message.expectedRevision !== settings.revision) return { ok: false, error: "테스트 설정 충돌" };
        settings = { ...Core.normalizeSettings(message.settings), revision: settings.revision + 1 };
        return { ok: true, settings: structuredClone(settings), credentials };
      }
      throw new Error("Unexpected fixture message");
    } },
    permissions: { contains: async () => false, request: async () => false,
      onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
    storage: { onChanged: { addListener() {} } }
  } });
  const dimensions = [[384, 1152], [1536, 768], [600, 600]];
  const colors = { background: [36, 87, 165], edge: [0, 160, 80],
    corners: [[255, 64, 64], [255, 196, 0], [80, 64, 255], [220, 40, 190]] };
  const css = color => `rgb(${color.join(",")})`;
  const variants = ["image/png", "image/jpeg", "image/webp"].map((mimeType, n) => {
    const [width, height] = dimensions[n];
    const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
    const paint = canvas.getContext("2d");
    paint.fillStyle = css(colors.edge); paint.fillRect(0, 0, width, height);
    paint.fillStyle = css(colors.background); paint.fillRect(12, 12, width - 24, height - 24);
    const corners = [[0, 0], [width - 32, 0], [0, height - 32], [width - 32, height - 32]];
    corners.forEach(([x, y], index) => { paint.fillStyle = css(colors.corners[index]); paint.fillRect(x, y, 32, 32); });
    const dataUrl = canvas.toDataURL(mimeType, 0.95);
    if (!dataUrl.startsWith(`data:${mimeType};base64,`)) throw new Error(`${mimeType} encode unavailable`);
    canvas.width = canvas.height = 0;
    return { mimeType, width, height, dataBase64: dataUrl.split(",")[1],
      meta: { label: `${["PNG 세로", "JPEG 가로", "WebP 정사각형"][n]} 테스트 그림`,
        url: `https://image.zeta-ai.io/profile-image/fixture/picture-${n}.${["png", "jpg", "webp"][n]}`,
        sourceUrl: "https://zeta-ai.io/ko/plots/clipboard-fixture/profile" } };
  });
  const realLoader = globalThis.ZetaProfileImageLoader;
  globalThis.ZetaProfileImageLoader = { ...realLoader, async load(meta, { signal } = {}) {
    if (signal?.aborted) throw new Error("Fixture image aborted");
    const value = variants.find(item => item.meta.url === meta.url);
    if (!value) throw new Error("Unknown fixture image");
    return { mimeType: value.mimeType, dataBase64: value.dataBase64, name: value.meta.label };
  } };
  const completed = new Set();
  let copied = null;
  byId("copy-profile-image").addEventListener("click", () => {
    copied = { mode: "single", indices: [Number(byId("profile-image-choice").value)] };
  });
  byId("copy-profile-contact").addEventListener("click", () => {
    copied = { mode: "contact", indices: [...byId("profile-contact-choices").querySelectorAll("input:checked")].map(input => Number(input.value)) };
  });
  function assertPixel(ctx, x, y, expected, label, tolerance = 30) {
    const pixel = ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
    if (expected.some((channel, i) => Math.abs(channel - pixel[i]) > tolerance) || pixel[3] !== 255) throw new Error(`${label} 픽셀 불일치`);
  }
  function verifyImageBox(ctx, value, x, y, width, height) {
    if (Math.abs(width / height - value.width / value.height) > 0.00001) throw new Error("비율 불일치");
    const sx = width / value.width, sy = height / value.height;
    const corners = [[16, 16], [value.width - 16, 16], [16, value.height - 16], [value.width - 16, value.height - 16]];
    corners.forEach(([px, py], index) => assertPixel(ctx, x + px * sx, y + py * sy, colors.corners[index], `${value.meta.label} 모서리 ${index + 1}`));
    const edges = [[value.width / 2, 5], [value.width / 2, value.height - 5], [5, value.height / 2], [value.width - 5, value.height / 2]];
    edges.forEach(([px, py], index) => assertPixel(ctx, x + px * sx, y + py * sy, colors.edge, `${value.meta.label} 가장자리 ${index + 1}`));
    assertPixel(ctx, x + width / 2, y + height / 2, colors.background, `${value.meta.label} 중앙`);
  }
  function verifyContact(ctx, bitmap, indices) {
    const count = indices.length, columns = Math.ceil(Math.sqrt(count)), rows = Math.ceil(count / columns);
    const width = 32 + columns * 768 + (columns - 1) * 16;
    const height = 32 + rows * 796 + (rows - 1) * 16;
    if (bitmap.width !== width || bitmap.height !== height) throw new Error(`합성 크기 불일치: ${bitmap.width} × ${bitmap.height}, 예상 ${width} × ${height}`);
    assertPixel(ctx, 0, 0, [255, 255, 255], "바깥 여백", 0);
    for (let n = 0; n < count; n++) {
      const value = variants[indices[n]];
      const left = 16 + (n % columns) * 784, top = 16 + Math.floor(n / columns) * 812 + 28;
      const scale = Math.min(1, 768 / value.width, 768 / value.height);
      const drawWidth = value.width * scale, drawHeight = value.height * scale;
      const x = left + (768 - drawWidth) / 2, y = top + (768 - drawHeight) / 2;
      verifyImageBox(ctx, value, x, y, drawWidth, drawHeight);
      if (drawWidth < 768) assertPixel(ctx, left + 1, top + 384, [255, 255, 255], `${value.meta.label} 좌우 여백`, 0);
      if (drawHeight < 768) assertPixel(ctx, left + 384, top + 1, [255, 255, 255], `${value.meta.label} 상하 여백`, 0);
    }
    return `${width} × ${height}`;
  }
  byId("clipboard-fixture-paste").addEventListener("paste", async event => {
    event.preventDefault();
    const file = Array.from(event.clipboardData?.items || []).find(item => item.kind === "file" && item.type === "image/png")?.getAsFile();
    const result = byId("clipboard-fixture-result");
    if (!file) { result.textContent = "FAIL: image/png 파일이 붙여넣어지지 않았습니다."; return; }
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
      const verify = document.createElement("canvas"); verify.width = bitmap.width; verify.height = bitmap.height;
      const ctx = verify.getContext("2d"); ctx.drawImage(bitmap, 0, 0);
      if (!copied?.indices.length) throw new Error("먼저 이 페이지의 이미지 복사 버튼을 눌러 주세요");
      let summary;
      if (copied.mode === "contact") {
        const resolution = verifyContact(ctx, bitmap, copied.indices);
        summary = `합성 ${copied.indices.length}장 · ${resolution} · 전체 모서리·가장자리·비율·흰 여백 확인`;
      } else {
        const value = variants[copied.indices[0]];
        if (bitmap.width !== value.width || bitmap.height !== value.height) throw new Error("원본 해상도 불일치");
        verifyImageBox(ctx, value, 0, 0, value.width, value.height);
        completed.add(value.mimeType);
        summary = `${value.meta.label} · ${value.width} × ${value.height} · 누적 ${completed.size}/3 형식`;
      }
      verify.width = verify.height = 0;
      if (pastedUrl) URL.revokeObjectURL(pastedUrl);
      pastedUrl = URL.createObjectURL(file);
      byId("clipboard-fixture-pasted-image").src = pastedUrl;
      byId("clipboard-fixture-pasted-image").hidden = false;
      byId("clipboard-fixture-paste").textContent = "붙여넣기 완료 · 다른 선택도 여기에서 Ctrl+V";
      result.textContent = `PASS: ${summary} · image/png · ${file.size} bytes · 실제 클립보드 픽셀 확인`;
      document.title = copied.mode === "contact" ? `PASS 합성 ${copied.indices.length}장 · 실제 이미지 클립보드` : `PASS ${completed.size}/3 · 실제 이미지 클립보드`;
    } catch (error) { result.textContent = `FAIL: ${error.message}`; }
    finally { bitmap?.close(); }
  });
  addEventListener("DOMContentLoaded", async () => {
    try {
      const reports = [];
      for (const value of variants) {
        const png = await ZetaProfileImageClipboard.preparePng({ mimeType: value.mimeType, dataBase64: value.dataBase64 });
        const bitmap = await createImageBitmap(png);
        try {
          if (png.type !== "image/png" || bitmap.width !== value.width || bitmap.height !== value.height) throw new Error("PNG 변환 검사 실패");
          reports.push(value.mimeType.replace("image/", "").toUpperCase());
        } finally { bitmap.close(); }
      }
      byId("clipboard-fixture-conversions").textContent = `PASS: ${reports.join(" · ")} → PNG 실제 변환 3/3 · 추가 권한 없음`;
      ZetaImageReferenceUI.importProfileImages(variants.map(value => value.meta));
    } catch (error) { byId("clipboard-fixture-conversions").textContent = `FAIL: ${error.message}`; }
  });
  addEventListener("pagehide", () => { if (pastedUrl) URL.revokeObjectURL(pastedUrl); });
})();
