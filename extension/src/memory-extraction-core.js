/* Text extraction choices. Credentials are intentionally absent from this schema. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaMemoryExtractionCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const SETTINGS_KEY = "zetaProbe.memoryExtractionSettings.v1";
  const PROVIDERS = Object.freeze([
    Object.freeze({ id: "openai", label: "OpenAI", origin: "https://api.openai.com/*", defaultModel: "gpt-6.1-terra" }),
    Object.freeze({ id: "google", label: "Google Gemini", origin: "https://generativelanguage.googleapis.com/*", defaultModel: "gemini-3.5-flash-lite" })
  ]);
  const DEFAULT_SETTINGS = Object.freeze({ schemaVersion: 1, revision: 0, enabled: false,
    providerId: "openai", modelId: "gpt-6.1-terra" });
  function getProvider(id) {
    const provider = PROVIDERS.find(item => item.id === id);
    if (!provider) throw new Error("기억 추출용 API 제공자를 선택해 주세요.");
    return provider;
  }
  function normalizeModelId(value) {
    if (typeof value !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value.trim())) {
      throw new Error("텍스트 모델 ID는 영문·숫자·점·밑줄·하이픈으로 입력해 주세요.");
    }
    return value.trim();
  }
  function normalizeSettings(value = DEFAULT_SETTINGS) {
    const fields = ["schemaVersion", "revision", "enabled", "providerId", "modelId"];
    if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).length !== fields.length || !fields.every(key => Object.hasOwn(value, key))
      || value.schemaVersion !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 0
      || typeof value.enabled !== "boolean") throw new Error("기억 추출 설정 형식이 올바르지 않습니다. 키는 별도로 등록해 주세요.");
    return { schemaVersion: 1, revision: value.revision, enabled: value.enabled,
      providerId: getProvider(value.providerId).id, modelId: normalizeModelId(value.modelId) };
  }
  return Object.freeze({ SETTINGS_KEY, PROVIDERS, DEFAULT_SETTINGS, getProvider, normalizeModelId, normalizeSettings });
});
