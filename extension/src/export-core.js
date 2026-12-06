/* Shared settings and JSON download validation; no browser or filesystem access. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaExportCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const SETTINGS_KEY = "zetaProbe.exportSettings.v1";
  const DEFAULT_SETTINGS = Object.freeze({ folder: "ZetaWebProgram/reports", saveAs: false });
  // Stay below Chrome's runtime-message limit, including JSON/URL encoding overhead.
  const MAX_REPORT_BYTES = 8 * 1024 * 1024;

  function normalizeSettings(value = DEFAULT_SETTINGS) {
    if (!value || typeof value.folder !== "string" || typeof value.saveAs !== "boolean") {
      throw new Error("저장 폴더와 위치 선택 설정을 확인해 주세요.");
    }
    const folder = value.folder.trim().replace(/\\/g, "/");
    if (!folder || folder.length > 180 || folder.startsWith("/") || /[\x00-\x1f\x7f<>:"|?*]/.test(folder)) {
      throw new Error("다운로드 폴더 안의 하위 경로를 입력하세요. 예: ZetaWebProgram/reports (절대 경로는 사용할 수 없습니다.)");
    }
    const reserved = /^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i;
    if (folder.split("/").some(part => !part || part === "." || part === ".."
      || part !== part.trim() || part.endsWith(".") || reserved.test(part))) {
      throw new Error("폴더 이름에 빈 구간, . 또는 .., 끝 공백·마침표, CON 같은 예약 이름은 사용할 수 없습니다.");
    }
    return { folder, saveAs: value.saveAs };
  }

  function makeDownload(report, settings, now = new Date()) {
    if (!report || typeof report !== "object" || Array.isArray(report)
      || report.schemaVersion !== 1 || !Array.isArray(report.messages) || !report.frame) {
      throw new Error("진단 보고서 형식이 올바르지 않습니다.");
    }
    const normalized = normalizeSettings(settings);
    const json = JSON.stringify(report, null, 2);
    if (new TextEncoder().encode(json).length > MAX_REPORT_BYTES) {
      throw new Error("보고서가 8 MiB를 초과했습니다. 본문 포함을 끄거나 관찰 메시지 범위를 줄여 주세요.");
    }
    const filename = `${normalized.folder}/zeta-probe-${now.toISOString().replace(/[:.]/g, "-")}.json`;
    return {
      url: `data:application/json;charset=utf-8,${encodeURIComponent(json)}`,
      filename, saveAs: normalized.saveAs, conflictAction: "uniquify"
    };
  }

  function allowedSender(sender, extensionId) {
    if (sender?.id !== extensionId || !Number.isInteger(sender?.tab?.id) || !Number.isInteger(sender.frameId)) return false;
    try {
      const source = new URL(sender.url);
      return source.protocol === "https:" && (source.hostname === "zeta-ai.io"
        || source.hostname.endsWith(".zeta-ai.io") || source.hostname === "frame.pingpong.ai");
    } catch { return false; }
  }

  function downloadStatus(item, extensionId) {
    if (!item || item.byExtensionId !== extensionId) throw new Error("이 확장에서 요청한 다운로드를 찾을 수 없습니다.");
    // Never send DownloadItem.url/finalUrl back: they contain the entire JSON report.
    return { id: item.id, state: item.state, filename: item.filename || "", error: item.error || null };
  }

  return Object.freeze({ SETTINGS_KEY, DEFAULT_SETTINGS, MAX_REPORT_BYTES, normalizeSettings, makeDownload, allowedSender, downloadStatus });
});
