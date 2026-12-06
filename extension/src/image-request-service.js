/* Runs only in the trusted extension options page, whose lifetime covers a long image request.
   Keys are read internally from session storage and are never returned to the UI/controller. */
(function (root, factory) {
  const commonJS = typeof module === "object" && module.exports;
  const api = factory(commonJS ? require("./image-settings-core.js") : root.ZetaImageSettingsCore,
    commonJS ? require("./image-api-core.js") : root.ZetaImageApiCore);
  if (commonJS) module.exports = api;
  else root.ZetaImageRequestService = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Settings, Api) {
  "use strict";
  const messages = Object.freeze({
    SETTINGS_CHANGED: "저장된 제공자·모델·작업 선택이 바뀌었습니다. 설정을 저장하거나 다시 불러온 뒤 요청해 주세요.",
    SETTINGS_READ: "저장된 이미지 설정을 확인하지 못했습니다. 확장을 새로고침했다면 설정 화면도 다시 열어 주세요.",
    KEY_REQUIRED: "선택한 제공자의 API 키를 먼저 등록해 주세요. 브라우저 재시작·확장 재로드 후에는 다시 등록해야 합니다.",
    KEY_READ: "API 키의 세션 저장소를 읽지 못했습니다. 설정 화면을 다시 열어 주세요.",
    PERMISSION_REQUIRED: "선택한 제공자의 접속 권한을 먼저 허용해 주세요.",
    BUSY: "이 화면에서 진행 중인 요청이 있습니다. 완료되거나 취소된 뒤 다시 요청해 주세요."
  });
  class ImageRequestError extends Error {
    constructor(code) { super(messages[code]); this.name = "ImageRequestError"; this.code = code; }
  }
  function fail(code) { throw new ImageRequestError(code); }
  function safeError(error) {
    return error instanceof ImageRequestError && Object.hasOwn(messages, error.code)
      ? { code: error.code, message: messages[error.code] } : Api.safeError(error);
  }
  function checkAbort(signal) { if (signal?.aborted) throw new Api.ImageApiError("CANCELLED"); }
  function createService({ chromeApi = globalThis.chrome, client = Api.createClient() } = {}) {
    let active = false;
    async function prepare(request, expectedRevision, signal, checkOperation) {
      checkAbort(signal);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) fail("SETTINGS_CHANGED");
      const provider = Settings.getProvider(request.providerId);
      let permission;
      try { permission = await chromeApi.permissions.contains({ origins: [provider.origin] }); }
      catch { fail("PERMISSION_REQUIRED"); }
      checkAbort(signal);
      if (permission !== true) fail("PERMISSION_REQUIRED");
      // These are trusted extension-page APIs, not page DOM, localStorage, or messages to a site.
      const keyName = Settings.keyStorageKey(provider.id);
      let stored;
      try { stored = await chromeApi.storage.session.get(keyName); }
      catch { fail("KEY_READ"); }
      let apiKey;
      try { apiKey = Settings.normalizeApiKey(stored?.[keyName]); }
      catch { fail("KEY_REQUIRED"); }
      checkAbort(signal);
      let current;
      try {
        const result = await chromeApi.runtime.sendMessage({ type: "ZETA_IMAGE_SETTINGS_GET" });
        if (!result?.ok) fail("SETTINGS_READ");
        current = Settings.normalizeSettings(result.settings);
      } catch { fail("SETTINGS_READ"); }
      const profile = current.profiles[provider.id];
      if (current.revision !== expectedRevision || current.providerId !== provider.id || profile.modelId !== request.modelId
        || (checkOperation && profile.operation !== request.operation)) fail("SETTINGS_CHANGED");
      checkAbort(signal);
      return apiKey;
    }
    async function run(value, kind) {
      if (active) fail("BUSY");
      active = true;
      try {
        // Make a detached whitelist snapshot before asynchronous settings/key reads.
        let request;
        if (kind === "generate") request = Api.normalizeGenerationRequest(value);
        else {
          try { Settings.getModel(value?.providerId, value?.modelId); }
          catch { throw new Api.ImageApiError("INVALID_SELECTION"); }
          request = { providerId: value.providerId, modelId: value.modelId };
        }
        const signal = value.signal, expectedRevision = value.expectedRevision;
        const apiKey = await prepare(request, expectedRevision, signal, kind === "generate");
        return await client[kind]({ ...request, apiKey, signal });
      } finally { active = false; }
    }
    return Object.freeze({ verify: value => run(value, "verify"), generate: value => run(value, "generate") });
  }
  return Object.freeze({ createService, safeError, ImageRequestError });
});
