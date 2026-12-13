/* Runs in the extension options page. Shared Google key stays in session storage. */
(function (root, factory) {
  const commonJS = typeof module === "object" && module.exports;
  const api = factory(commonJS ? require("./character-design-core.js") : root.ZetaCharacterDesignCore,
    commonJS ? require("./character-design-api.js") : root.ZetaCharacterDesignApi,
    commonJS ? require("./image-settings-core.js") : root.ZetaImageSettingsCore,
    commonJS ? require("./character-context-files.js") : root.ZetaCharacterContextFiles);
  if (commonJS) module.exports = api;
  else root.ZetaCharacterDesignService = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Design, Api, Settings, Files) {
  "use strict";
  const MESSAGES = Object.freeze({
    KEY_REQUIRED: "Google API 키를 먼저 등록해 주세요. 브라우저 재시작·확장 업데이트 후에는 다시 등록해야 합니다. 요청문 복사는 키 없이 사용할 수 있습니다.",
    KEY_READ: "Google 키의 세션 저장소를 읽지 못했습니다. 설정 화면을 다시 열거나 요청문 복사 방식을 사용해 주세요.",
    PERMISSION_REQUIRED: "Google API 접속 권한을 먼저 허용해 주세요. 요청문 복사는 접속 권한 없이 사용할 수 있습니다.",
    BUSY: "이 화면에서 캐릭터 추천을 요청하고 있습니다. 완료되거나 취소한 뒤 다시 시도해 주세요.",
    CONTEXT_UNAVAILABLE: "설정 참조 파일 모듈을 불러오지 못했습니다. 확장을 다시 로드하거나 참조 파일 재사용을 끄고 요청해 주세요."
  });
  class CharacterDesignServiceError extends Error {
    constructor(code) { super(MESSAGES[code]); this.name = "CharacterDesignServiceError"; this.code = code; }
  }
  const fail = code => { throw new CharacterDesignServiceError(code); };
  function safeError(error) {
    if (Files?.CharacterContextFilesError && error instanceof Files.CharacterContextFilesError) return Files.safeError(error);
    return error instanceof CharacterDesignServiceError && Object.hasOwn(MESSAGES, error.code)
      ? { code: error.code, message: MESSAGES[error.code] } : Api.safeError(error);
  }
  function checkAbort(signal) { if (signal?.aborted) throw new Api.CharacterDesignApiError("CANCELLED"); }
  function createService({ chromeApi = globalThis.chrome, client = Api.createClient(), contextStore = null } = {}) {
    let active = false, files = contextStore;
    async function run(value, revision = false) {
      if (active) fail("BUSY");
      active = true;
      try {
        let request;
        try {
          const options = { sources: value?.sources ?? [], count: value?.count ?? 3, creativity: value?.creativity ?? "balanced", fieldModes: value?.fieldModes,
            profileMode: value?.profileMode, lorebooks: value?.lorebooks };
          request = revision ? Design.buildRevisionRequest(value?.fields, options, value?.response, value?.id, value?.edits)
            : Design.buildRequest(value?.fields, options);
        }
        catch { throw new Api.CharacterDesignApiError("INVALID_REQUEST"); }
        // Build the detached request synchronously before permission/storage waits.
        const signal = value?.signal, reuseContext = value?.reuseContext === true;
        checkAbort(signal);
        if (request.requiresContextFile && !reuseContext) throw new Api.CharacterDesignApiError("CONTEXT_REQUIRED");
        if (reuseContext && request.fileRequestText.length > Design.MAX_INLINE_CHARS) throw new Api.CharacterDesignApiError("INVALID_REQUEST");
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
        let reference = null;
        if (reuseContext) {
          if (!files && !Files?.createStore) fail("CONTEXT_UNAVAILABLE");
          files ??= Files.createStore({ storage: chromeApi.storage.local });
          reference = await files.ensure({ text: request.contextText, apiKey, signal });
          checkAbort(signal);
          if (!reference) fail("CONTEXT_UNAVAILABLE");
        }
        const result = await client.recommend({ request, apiKey, signal, ...(reference ? { reference } : {}) });
        checkAbort(signal);
        // Validate again at the trusted page boundary and return no provider payload/credential.
        if (result?.requestId !== request.requestId || typeof result?.text !== "string" || result.text.includes(apiKey)) {
          throw new Api.CharacterDesignApiError("INVALID_RESULT");
        }
        const response = Api.validateOutput(result?.text, request);
        return { requestId: request.requestId, text: result.text, response,
          ...(reference ? { context: { mode: "file", reused: reference.reused === true, expiresAt: reference.expiresAt } } : {}) };
      } finally { active = false; }
    }
    return Object.freeze({ recommend: value => run(value), revise: value => run(value, true) });
  }
  return Object.freeze({ MODEL_ID: Api.MODEL_ID, createService, safeError, CharacterDesignServiceError });
});
