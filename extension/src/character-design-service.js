/* Runs in the extension options page. Shared Google key stays in session storage. */
(function (root, factory) {
  const commonJS = typeof module === "object" && module.exports;
  const api = factory(commonJS ? require("./character-design-core.js") : root.ZetaCharacterDesignCore,
    commonJS ? require("./character-design-api.js") : root.ZetaCharacterDesignApi,
    commonJS ? require("./image-settings-core.js") : root.ZetaImageSettingsCore);
  if (commonJS) module.exports = api;
  else root.ZetaCharacterDesignService = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Design, Api, Settings) {
  "use strict";
  const MESSAGES = Object.freeze({
    KEY_REQUIRED: "Google API 키를 먼저 등록해 주세요. 브라우저 재시작·확장 업데이트 후에는 다시 등록해야 합니다. 요청문 복사는 키 없이 사용할 수 있습니다.",
    KEY_READ: "Google 키의 세션 저장소를 읽지 못했습니다. 설정 화면을 다시 열거나 요청문 복사 방식을 사용해 주세요.",
    PERMISSION_REQUIRED: "Google API 접속 권한을 먼저 허용해 주세요. 요청문 복사는 접속 권한 없이 사용할 수 있습니다.",
    BUSY: "이 화면에서 캐릭터 추천을 요청하고 있습니다. 완료되거나 취소한 뒤 다시 시도해 주세요."
  });
  class CharacterDesignServiceError extends Error {
    constructor(code) { super(MESSAGES[code]); this.name = "CharacterDesignServiceError"; this.code = code; }
  }
  const fail = code => { throw new CharacterDesignServiceError(code); };
  function safeError(error) {
    return error instanceof CharacterDesignServiceError && Object.hasOwn(MESSAGES, error.code)
      ? { code: error.code, message: MESSAGES[error.code] } : Api.safeError(error);
  }
  function checkAbort(signal) { if (signal?.aborted) throw new Api.CharacterDesignApiError("CANCELLED"); }
  function createService({ chromeApi = globalThis.chrome, client = Api.createClient() } = {}) {
    let active = false;
    async function recommend(value) {
      if (active) fail("BUSY");
      active = true;
      try {
        let request;
        try { request = Design.buildRequest(value?.fields, { sources: value?.sources ?? [], count: value?.count ?? 3 }); }
        catch { throw new Api.CharacterDesignApiError("INVALID_REQUEST"); }
        // Build the detached request synchronously before permission/storage waits.
        const signal = value?.signal;
        checkAbort(signal);
        let allowed;
        try { allowed = await chromeApi.permissions.contains({ origins: [Settings.getProvider("google").origin] }); }
        catch { fail("PERMISSION_REQUIRED"); }
        checkAbort(signal);
        if (allowed !== true) fail("PERMISSION_REQUIRED");
        const keyName = Settings.keyStorageKey("google");
        let stored;
        try { stored = await chromeApi.storage.session.get(keyName); }
        catch { fail("KEY_READ"); }
        checkAbort(signal);
        let apiKey;
        try { apiKey = Settings.normalizeApiKey(stored?.[keyName]); }
        catch { fail("KEY_REQUIRED"); }
        const result = await client.recommend({ request, apiKey, signal });
        checkAbort(signal);
        // Validate again at the trusted page boundary and return no provider payload/credential.
        if (result?.requestId !== request.requestId || typeof result?.text !== "string" || result.text.includes(apiKey)) {
          throw new Api.CharacterDesignApiError("INVALID_RESULT");
        }
        const response = Api.validateOutput(result?.text, request);
        return { requestId: request.requestId, text: result.text, response };
      } finally { active = false; }
    }
    return Object.freeze({ recommend });
  }
  return Object.freeze({ MODEL_ID: Api.MODEL_ID, createService, safeError, CharacterDesignServiceError });
});
