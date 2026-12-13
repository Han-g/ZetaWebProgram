"use strict";
// Character setup only. Previous dialogue storage is neither loaded nor migrated.
importScripts("image-settings-core.js", "image-settings-store.js", "character-lorebooks.js", "character-import-service.js", "character-prompt-core.js", "character-profile-core.js", "character-profile-service.js");

const ImageSettingsCore = globalThis.ZetaImageSettingsCore;
const imageSettingsTypes = new Set(["ZETA_IMAGE_SETTINGS_GET", "ZETA_IMAGE_SETTINGS_SAVE", "ZETA_IMAGE_KEY_SET", "ZETA_IMAGE_KEY_DELETE"]);
const imageSettingsStore = globalThis.ZetaImageSettingsStore.createStore({
  localStorage: chrome.storage.local, sessionStorage: chrome.storage.session
});
let characterImporter = null;
let characterProfileService = null;

function allowedSiteSender(sender) {
  if (sender?.id !== chrome.runtime.id || !Number.isSafeInteger(sender?.tab?.id) || sender.tab.id < 0
    || !Number.isSafeInteger(sender.frameId) || sender.frameId < 0) return false;
  try {
    const source = new URL(sender.url);
    return source.protocol === "https:" && !source.username && !source.password && !source.port
      && (source.hostname === "zeta-ai.io" || source.hostname.endsWith(".zeta-ai.io") || source.hostname === "frame.pingpong.ai");
  } catch { return false; }
}

function allowedOptionsLauncher(sender) {
  if (allowedSiteSender(sender)) return true;
  // The toolbar popup may open a blank/cached page even when no Zeta tab exists.
  return sender?.id === chrome.runtime.id && (sender.frameId === undefined || sender.frameId === 0)
    && sender.url === chrome.runtime.getURL("popup.html");
}

async function handleImageSettings(message) {
  if (message.type === "ZETA_IMAGE_SETTINGS_GET") return imageSettingsStore.get();
  if (message.type === "ZETA_IMAGE_SETTINGS_SAVE") return imageSettingsStore.save(message.settings, message.expectedRevision);
  if (message.type === "ZETA_IMAGE_KEY_SET") return imageSettingsStore.setKey(message.providerId, message.apiKey);
  return imageSettingsStore.deleteKey(message.providerId);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Content scripts from an older installation can remain until the tab reloads.
  // Reject their former routes without reading, changing or deleting old data.
  if (/^ZETA_(?:MEMORY_|HISTORY_|PROBE_)/.test(message?.type || "")) {
    sendResponse({ ok: false, code: "FEATURE_UNAVAILABLE", error: "캐릭터 설정 전용 버전에서는 이 기능을 사용하지 않습니다. 제타 탭을 새로고침해 주세요." });
    return;
  }
  if (message?.type === "ZETA_CHARACTER_LOREBOOK_READ") {
    sendResponse({ ok: false, code: "FEATURE_UNAVAILABLE", error: "설정집은 링크만 수집합니다. 본문을 읽는 이전 연결은 사용하지 않습니다. 제타 탭을 새로고침한 뒤 다시 불러와 주세요." });
    return;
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
    if (!allowedOptionsLauncher(sender)) {
      sendResponse({ ok: false, error: "지원되는 제타 페이지에서 설정 화면을 열어 주세요." });
      return;
    }
    // A fresh page has no consumed, one-time character-context token. Existing
    // pages and their unsaved drafts remain untouched; this page restores sources.
    chrome.tabs.create({ url: chrome.runtime.getURL("options.html"), active: true })
      .then(() => sendResponse({ ok: true, opened: true }))
      .catch(() => sendResponse({ ok: false, error: "확장 설정 화면을 열지 못했습니다." }));
    return true;
  }
});
