"use strict";
importScripts("core.js", "export-core.js", "memory-core.js", "memory-store.js", "image-settings-core.js", "image-settings-store.js", "lorebook-reader-service.js", "character-import-service.js");

const ExportCore = globalThis.ZetaExportCore;
const exportTypes = new Set(["ZETA_PROBE_EXPORT_SETTINGS_GET", "ZETA_PROBE_EXPORT_SETTINGS_SAVE", "ZETA_PROBE_EXPORT", "ZETA_PROBE_EXPORT_STATUS"]);
const memoryTypes = new Set(["ZETA_MEMORY_GET", "ZETA_MEMORY_MUTATE", "ZETA_MEMORY_AUTO_UPDATE"]);
const memoryStore = globalThis.ZetaMemoryStore.createStore({ storage: chrome.storage.local });
const ImageSettingsCore = globalThis.ZetaImageSettingsCore;
const imageSettingsTypes = new Set(["ZETA_IMAGE_SETTINGS_GET", "ZETA_IMAGE_SETTINGS_SAVE", "ZETA_IMAGE_KEY_SET", "ZETA_IMAGE_KEY_DELETE"]);
const imageSettingsStore = globalThis.ZetaImageSettingsStore.createStore({
  localStorage: chrome.storage.local, sessionStorage: chrome.storage.session
});
let lorebookReader = null;
let characterImporter = null;

async function handleImageSettings(message) {
  if (message.type === "ZETA_IMAGE_SETTINGS_GET") return imageSettingsStore.get();
  if (message.type === "ZETA_IMAGE_SETTINGS_SAVE") return imageSettingsStore.save(message.settings, message.expectedRevision);
  if (message.type === "ZETA_IMAGE_KEY_SET") return imageSettingsStore.setKey(message.providerId, message.apiKey);
  return imageSettingsStore.deleteKey(message.providerId);
}

async function handleMemory(message) {
  if (message.type === "ZETA_MEMORY_GET") return { room: await memoryStore.get(message.roomKey) };
  if (message.type === "ZETA_MEMORY_MUTATE") return memoryStore.mutate(message.roomKey, message.operation);
  // Automatic callers never enter the manual edit/pin path, even if their payload
  // contains pinned:false, actor:"manual" or an operation type.
  return memoryStore.applyAutomatic(message.roomKey, message.patch);
}

async function loadExportSettings() {
  const saved = await chrome.storage.local.get(ExportCore.SETTINGS_KEY);
  return ExportCore.normalizeSettings(saved[ExportCore.SETTINGS_KEY] ?? ExportCore.DEFAULT_SETTINGS);
}

async function handleExport(message) {
  if (message.type === "ZETA_PROBE_EXPORT_SETTINGS_GET") {
    return { settings: await loadExportSettings() };
  }
  if (message.type === "ZETA_PROBE_EXPORT_SETTINGS_SAVE") {
    const settings = ExportCore.normalizeSettings(message.settings);
    await chrome.storage.local.set({ [ExportCore.SETTINGS_KEY]: settings });
    return { settings };
  }
  if (!chrome.downloads?.download || !chrome.downloads?.search) {
    throw new Error("다운로드 권한이 필요합니다. 확장 관리 화면에서 새 권한을 확인하고 확장과 제타 페이지를 다시 로드하세요.");
  }
  if (message.type === "ZETA_PROBE_EXPORT") {
    const options = ExportCore.makeDownload(message.report, await loadExportSettings());
    const id = await chrome.downloads.download(options);
    if (!Number.isInteger(id)) throw new Error("크롬이 다운로드를 시작하지 못했습니다.");
    // download() confirms initiation, not completion. The caller polls this ID.
    return { download: { id, state: "in_progress", filename: options.filename, error: null } };
  }
  if (!Number.isInteger(message.downloadId) || message.downloadId < 0) throw new Error("다운로드 ID가 올바르지 않습니다.");
  const [item] = await chrome.downloads.search({ id: message.downloadId });
  return { download: ExportCore.downloadStatus(item, chrome.runtime.id) };
}

// Only return route metadata. No cookies, headers, authentication tokens or requests are inspected.
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (globalThis.ZetaCharacterImportService.TYPES.includes(message?.type)) {
    try {
      characterImporter ??= globalThis.ZetaCharacterImportService.createService({ chromeApi: chrome });
      characterImporter.handle(message, sender).then(result => sendResponse({ ok: true, ...result }))
        .catch(error => { const safe = globalThis.ZetaCharacterImportService.safeError(error); sendResponse({ ok: false, code: safe.code, error: safe.message }); });
    } catch { sendResponse({ ok: false, error: "설정 정보 전달을 시작하지 못했습니다. 확장을 새로고침해 주세요." }); }
    return true;
  }
  if (message?.type === "ZETA_CHARACTER_LOREBOOK_READ") {
    try {
      lorebookReader ??= globalThis.ZetaLorebookReaderService.createService({ chromeApi: chrome });
      lorebookReader.read({ url: message.url, sender }).then(result => sendResponse({ ok: true, ...result }))
        .catch(error => sendResponse({ ok: false, error: error.message }));
    } catch { sendResponse({ ok: false, error: "설정집 읽기를 시작하지 못했습니다. 확장을 새로고침해 주세요." }); }
    return true;
  }
  // Credentials are only accepted from our top-level options page, never a site panel.
  // The store returns presence flags, not keys, and sanitizes storage errors.
  if (imageSettingsTypes.has(message?.type)) {
    if (!ImageSettingsCore.allowedSettingsSender(sender, chrome.runtime.id)) {
      sendResponse({ ok: false, error: "이미지 API 설정 화면에서만 요청할 수 있습니다." });
      return;
    }
    handleImageSettings(message).then(result => sendResponse({ ok: true, ...result }))
      .catch(error => sendResponse({ ok: false, error: error?.message || "이미지 API 설정을 처리하지 못했습니다." }));
    return true;
  }
  if (message?.type === "ZETA_IMAGE_SETTINGS_OPEN") {
    if (!ExportCore.allowedSender(sender, chrome.runtime.id)) {
      sendResponse({ ok: false, error: "지원되는 제타 페이지에서 설정 화면을 열어 주세요." });
      return;
    }
    chrome.runtime.openOptionsPage().then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false, error: "확장 설정 화면을 열지 못했습니다." }));
    return true;
  }
  if (message?.type !== "ZETA_PROBE_CONTEXT" && !exportTypes.has(message?.type) && !memoryTypes.has(message?.type)) return;
  if (!ExportCore.allowedSender(sender, chrome.runtime.id)) {
    sendResponse({ ok: false, error: "지원되는 제타 페이지의 확장 요청만 처리할 수 있습니다." });
    return;
  }
  if (memoryTypes.has(message.type)) {
    handleMemory(message).then(result => sendResponse({ ok: true, ...result }))
      .catch(error => sendResponse({ ok: false, error: error?.message || "기억 저장 요청을 처리하지 못했습니다." }));
    return true;
  }
  if (exportTypes.has(message.type)) {
    handleExport(message).then(result => sendResponse({ ok: true, ...result }))
      .catch(error => sendResponse({ ok: false, error: error?.message || "파일 저장 요청을 처리하지 못했습니다." }));
    return true;
  }
  try {
    const top = new URL(sender.tab.url || sender.url);
    sendResponse({
      topRoom: ZetaProbeCore.parseRoom(top.href),
      topOrigin: top.origin,
      topPath: top.pathname,
      frameId: sender.frameId
    });
  } catch { sendResponse({ error: "페이지 주소를 확인할 수 없습니다." }); }
});
