"use strict";
// Character setup only. Previous dialogue storage is neither loaded nor migrated.
importScripts("character-lorebooks.js", "character-import-service.js", "character-prompt-core.js", "character-profile-core.js", "character-profile-service.js");

importScripts("privacy-vault.js");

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

// A content script asks only for a boolean before touching the page. Do not inspect
// sender.url or query the active tab until the user has unlocked this session.
async function accessAllowed() {
  try { return (await globalThis.ZetaPrivacyVault.state()).unlocked === true; }
  catch { return false; }
}

let epoch = 0;
chrome.storage.onChanged?.addListener((changes, area) => {
  if (!((area === "local" && ("zcaConsentV1" in changes || "zcaVaultV1" in changes))
    || (area === "session" && "zcaVaultSessionV1" in changes))) return;
  ++epoch;
  characterImporter = characterProfileService = null;
  const meta = changes.zcaVaultV1;
  if (area !== "session" && !changes.zcaConsentV1 && meta?.oldValue?.mode === meta?.newValue?.mode) return;
  // No reads of browsing history or tab URLs. Notify even if the popup has closed.
  chrome.tabs.query({}).then(tabs => Promise.allSettled(tabs
    .filter(tab => Number.isSafeInteger(tab.id))
    .map(tab => chrome.tabs.sendMessage(tab.id, { type: "ZCA_ACCESS_CHANGED" })))).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "ZCA_ACCESS") {
    if (sender?.id !== chrome.runtime.id) { sendResponse({ ok: false, allowed: false }); return; }
    const ticket = epoch;
    accessAllowed().then(allowed => sendResponse({ ok: true, allowed: allowed && ticket === epoch }));
    return true;
  }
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
  if (!globalThis.ZetaCharacterProfileService.TYPES.includes(message?.type)
    && !globalThis.ZetaCharacterImportService.TYPES.includes(message?.type)
    && message?.type !== "ZETA_IMAGE_SETTINGS_OPEN") return;
  const started = epoch;
  const deny = () => sendResponse({ ok: false, code: "LOCKED", error: "확장 아이콘에서 개인정보 안내를 확인하고 잠금을 해제해 주세요." });
  accessAllowed().then(allowed => {
    if (!allowed || epoch !== started) return deny();
    processRequest(message, sender, result => {
      if (epoch !== started) deny();
      else sendResponse(result);
    });
  }).catch(deny);
  return true;
});

function processRequest(message, sender, sendResponse) {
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
      characterImporter ??= globalThis.ZetaCharacterImportService.createService({
        chromeApi: { runtime: chrome.runtime, tabs: chrome.tabs, storage: { session: globalThis.ZetaPrivacyVault.sessionArea } }
      });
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
}
