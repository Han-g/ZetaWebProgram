"use strict";
importScripts("core.js", "history-core.js", "export-core.js", "memory-core.js", "memory-overview-core.js", "memory-transfer-core.js", "memory-store.js", "memory-transfer-service.js", "memory-overview-service.js", "image-settings-core.js", "image-settings-store.js", "lorebook-reader-service.js", "character-import-service.js", "character-prompt-core.js", "character-profile-core.js", "character-profile-service.js", "panel-launcher.js", "memory-extraction-core.js", "memory-extraction-settings.js", "memory-extraction-api.js", "memory-extraction-service.js", "history-memory-service.js");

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
let characterProfileService = null;
let memoryExtractionSettings = null;
let memoryExtractionService = null;
let memoryOverviewService = null;
let memoryTransferService = null;
let historyMemoryService = null;

function extractionSettings() {
  memoryExtractionSettings ??= globalThis.ZetaMemoryExtractionSettings.createStore({ storage: chrome.storage.local });
  return memoryExtractionSettings;
}

function extractionService() {
  memoryExtractionService ??= globalThis.ZetaMemoryExtractionService.createService({
    chromeApi: chrome, memoryStore, settingsStore: extractionSettings(),
    client: globalThis.ZetaMemoryExtractionApi.createClient()
  });
  return memoryExtractionService;
}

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
  if (globalThis.ZetaHistoryMemoryService.TYPES.includes(message?.type)) {
    historyMemoryService ??= globalThis.ZetaHistoryMemoryService.createService({
      chromeApi: chrome, memoryStore, settingsStore: extractionSettings(), client: globalThis.ZetaMemoryExtractionApi.createClient()
    });
    historyMemoryService.handle(message, sender).then(result => sendResponse({ ok: true, ...result }))
      .catch(error => { const safe = globalThis.ZetaHistoryMemoryService.safeError(error);
        sendResponse({ ok: false, code: safe.code, error: safe.message }); });
    return true;
  }
  if (globalThis.ZetaMemoryTransferService.TYPES.includes(message?.type)) {
    memoryTransferService ??= globalThis.ZetaMemoryTransferService.createService({ chromeApi: chrome, memoryStore });
    memoryTransferService.handle(message, sender).then(result => sendResponse({ ok: true, ...result }))
      .catch(error => { const safe = globalThis.ZetaMemoryTransferService.safeError(error);
        sendResponse({ ok: false, code: safe.code, error: safe.message }); });
    return true;
  }
  if (message?.type === "ZETA_MEMORY_PROMPT_CONTEXT") {
    if (!ExportCore.allowedSender(sender, chrome.runtime.id) || sender.tab.id < 0 || sender.frameId < 0) {
      sendResponse({ ok: false, error: "현재 제타 채팅방에서 대화 프롬프트를 준비해 주세요." });
      return;
    }
    Promise.resolve().then(async () => {
      let timer;
      try {
        const top = await Promise.race([
          chrome.tabs.sendMessage(sender.tab.id, { type: "ZETA_CHARACTER_SCREEN_CONTEXT" }, { frameId: 0 }),
          new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("연결 시간 초과")), 3000); })
        ]);
        const url = new URL(top?.sourceUrl), room = globalThis.ZetaProbeCore.parseRoom(url.href);
        if (url.protocol !== "https:" || url.username || url.password || url.port || !room.id
          || !(url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io"))) throw new Error("현재 채팅방 미확인");
        return { roomKey: `${url.origin}:${room.id}` };
      } finally { clearTimeout(timer); }
    }).then(result => sendResponse({ ok: true, ...result }))
      .catch(() => sendResponse({ ok: false, error: "현재 채팅방과 연결되지 않았습니다. 연결 상태에서 다시 확인을 눌러 주세요." }));
    return true;
  }
  if (message?.type === "ZETA_MEMORY_OVERVIEW_ACTIVE") {
    memoryOverviewService ??= globalThis.ZetaMemoryOverviewService.createService({ chromeApi: chrome, memoryStore });
    memoryOverviewService.read(sender).then(result => sendResponse({ ok: true, ...result }))
      .catch(error => sendResponse({ ok: false, error: error?.message || "저장된 기억 요약을 읽지 못했습니다." }));
    return true;
  }
  if (["ZETA_MEMORY_EXTRACTION_SETTINGS_GET", "ZETA_MEMORY_EXTRACTION_SETTINGS_SAVE"].includes(message?.type)) {
    if (!ImageSettingsCore.allowedSettingsSender(sender, chrome.runtime.id)) {
      sendResponse({ ok: false, error: "확장 설정 화면에서만 자동 기억 설정을 변경할 수 있습니다." });
      return;
    }
    Promise.resolve().then(async () => {
      const settings = message.type === "ZETA_MEMORY_EXTRACTION_SETTINGS_GET"
        ? await extractionSettings().get()
        : await extractionSettings().save(message.settings, message.expectedRevision);
      return { settings };
    }).then(result => sendResponse({ ok: true, ...result }))
      .catch(() => sendResponse({ ok: false, error: "자동 기억 설정을 처리하지 못했습니다. 저장된 설정을 다시 불러온 뒤 확인해 주세요." }));
    return true;
  }
  if (globalThis.ZetaMemoryExtractionService.TYPES.includes(message?.type)) {
    Promise.resolve().then(() => extractionService().handle(message, sender))
      .then(result => sendResponse({ ok: true, ...result }))
      .catch(error => { const safe = globalThis.ZetaMemoryExtractionService.safeError(error);
        sendResponse({ ok: false, code: safe.code, error: safe.message }); });
    return true;
  }
  if (["ZETA_PROBE_OPEN_CHAT", "ZETA_PROBE_TOGGLE_CHAT"].includes(message?.type)) {
    const frameUrl = globalThis.ZetaPanelLauncher.chatFrameUrl(message.frameUrl);
    let source;
    try { source = new URL(sender?.url); } catch { /* Invalid sender fails below. */ }
    if (!ExportCore.allowedSender(sender, chrome.runtime.id) || sender.frameId !== 0 || !frameUrl
      || !Number.isSafeInteger(sender.tab?.id) || sender.tab.id < 0
      || source?.protocol !== "https:" || source.username || source.password || source.port
      || !(source.hostname === "zeta-ai.io" || source.hostname.endsWith(".zeta-ai.io"))
      || new URLSearchParams(new URL(frameUrl).hash.slice(1)).get("host") !== source.origin) {
      sendResponse({ ok: false, error: "현재 제타 화면의 채팅 진단 연결만 제어할 수 있습니다." });
      return;
    }
    // Relay visibility only. Message reading, memory and selector actions remain in the chat frame.
    const type = message.type === "ZETA_PROBE_TOGGLE_CHAT" ? "ZETA_PROBE_TOGGLE_CHAT_FRAME" : "ZETA_PROBE_OPEN_CHAT_FRAME";
    chrome.tabs.sendMessage(sender.tab.id, { type, frameUrl })
      .then(result => sendResponse(result?.ok === true ? { ok: true }
        : { ok: false, error: "채팅 진단 패널의 응답을 확인하지 못했습니다." }))
      .catch(() => sendResponse({ ok: false, error: "채팅 진단 연결을 찾지 못했습니다. 채팅 화면 로딩이 끝난 뒤 다시 눌러 주세요." }));
    return true;
  }
  if (globalThis.ZetaCharacterProfileService?.TYPES.includes(message?.type)) {
    try {
      characterProfileService ??= globalThis.ZetaCharacterProfileService.createService({ chromeApi: chrome });
      characterProfileService.handle(message, sender).then(result => sendResponse({ ok: true, ...result }))
        .catch(error => { const safe = globalThis.ZetaCharacterProfileService.safeError(error); sendResponse({ ok: false, code: safe.code, error: safe.message }); });
    } catch { sendResponse({ ok: false, error: "프로필 입력 연결을 준비하지 못했습니다. 확장을 새로고침해 주세요." }); }
    return true;
  }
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
