"use strict";
// Character setup only. Previous dialogue storage is neither loaded nor migrated.
importScripts("character-lorebooks.js", "character-import-service.js", "character-prompt-core.js", "character-profile-core.js", "character-profile-service.js");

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

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Content scripts from an older installation can remain until the tab reloads.
  // Reject their former routes without reading, changing or deleting old data.
  if (/^ZETA_(?:MEMORY_|HISTORY_|PROBE_)/.test(message?.type || "")) {
    sendResponse({ ok: false, code: "FEATURE_UNAVAILABLE", error: "캐릭터 설정 전용 버전에서는 이 기능을 사용하지 않습니다. 제타 탭을 새로고침해 주세요." });
    return;
  }
  if (message?.type === "ZETA_CHARACTER_LOREBOOK_READ") {
    sendResponse({ ok: false, code: "FEATURE_UNAVAILABLE", error: "이전 설정집 연결은 지원하지 않습니다. 제타 탭을 새로고침한 뒤 설정을 다시 불러와 주세요." });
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
