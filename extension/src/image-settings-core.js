/* Image connection choices only. No credentials, browser storage or API calls. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaImageSettingsCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SCHEMA_VERSION = 1;
  const SETTINGS_KEY = "zetaProbe.imageSettings.v1";
  const KEY_PREFIX = "zetaProbe.imageKey.v1.";
  const OPERATIONS = [
    { id: "generate", label: "새 이미지 생성", description: "설정과 요청문으로 새로운 캐릭터 이미지를 만듭니다." },
    { id: "reference", label: "참조 이미지 기반 생성", description: "선택한 이미지의 외형을 참고해 새로운 이미지를 만듭니다." },
    { id: "edit", label: "기존 이미지 수정", description: "선택한 이미지의 의상·표정·배경 등을 변경합니다." }
  ];
  const PROVIDERS = [
    { id: "google", label: "Google Gemini", origin: "https://generativelanguage.googleapis.com/*", models: [
      { id: "gemini-nano-banana-2.1", label: "Nano Banana 2.1", description: "캐릭터 참조와 반복 편집에 맞춘 이미지 모델입니다.",
        operations: ["generate", "reference", "edit"] }
    ] },
    { id: "openai", label: "OpenAI", origin: "https://api.openai.com/*", models: [
      { id: "gpt-image-2.6-flare", label: "GPT-Image-2.6 Flare", description: "빠르게 후보를 생성하고 수정하는 이미지 모델입니다.",
        operations: ["generate", "reference", "edit"] },
      { id: "gpt-image-2.6-sunburst", label: "GPT-Image-2.6 Sunburst", description: "세밀한 구도와 이미지 편집에 맞춘 이미지 모델입니다.",
        operations: ["generate", "reference", "edit"] }
    ] }
  ];
  const DEFAULT_SETTINGS = {
    schemaVersion: SCHEMA_VERSION, revision: 0, providerId: "google", profiles: {
      google: { modelId: "gemini-nano-banana-2.1", operation: "generate" },
      openai: { modelId: "gpt-image-2.6-flare", operation: "generate" }
    }
  };
  function deepFreeze(value) {
    for (const child of Object.values(value)) if (child && typeof child === "object") deepFreeze(child);
    return Object.freeze(value);
  }
  deepFreeze(OPERATIONS); deepFreeze(PROVIDERS); deepFreeze(DEFAULT_SETTINGS);

  function getProvider(id) {
    const provider = PROVIDERS.find(item => item.id === id);
    if (!provider) throw new Error("지원하는 이미지 API 제공자를 선택해 주세요.");
    return provider;
  }
  function getModel(providerId, modelId) {
    const model = getProvider(providerId).models.find(item => item.id === modelId);
    if (!model) throw new Error("선택한 제공자에서 지원하는 이미지 모델을 선택해 주세요.");
    return model;
  }
  function exactFields(value, fields) {
    return value !== null && typeof value === "object" && !Array.isArray(value)
      && Object.keys(value).length === fields.length
      && fields.every(field => Object.prototype.hasOwnProperty.call(value, field));
  }
  function normalizeSettings(value = DEFAULT_SETTINGS) {
    if (!exactFields(value, ["schemaVersion", "revision", "providerId", "profiles"])
      || value.schemaVersion !== SCHEMA_VERSION || !Number.isSafeInteger(value.revision) || value.revision < 0
      || !exactFields(value.profiles, PROVIDERS.map(provider => provider.id))) {
      throw new Error("이미지 설정 형식이 올바르지 않습니다. 설정에는 API 키를 포함할 수 없습니다.");
    }
    getProvider(value.providerId);
    const profiles = {};
    for (const provider of PROVIDERS) {
      const profile = value.profiles[provider.id];
      if (!exactFields(profile, ["modelId", "operation"])) {
        throw new Error("모델과 작업 종류 설정을 확인해 주세요. API 키는 별도로 등록해 주세요.");
      }
      const model = getModel(provider.id, profile.modelId);
      if (!model.operations.includes(profile.operation)) throw new Error("선택한 모델에서 지원하는 작업 종류를 선택해 주세요.");
      profiles[provider.id] = { modelId: model.id, operation: profile.operation };
    }
    return { schemaVersion: SCHEMA_VERSION, revision: value.revision, providerId: value.providerId, profiles };
  }
  function normalizeApiKey(value) {
    if (typeof value !== "string") throw new Error("API 키를 입력해 주세요.");
    const key = value.trim();
    // Do not assume a provider-specific prefix; key formats can change.
    if (key.length < 16 || key.length > 4096 || /[^\x21-\x7e]/.test(key)) {
      throw new Error("API 키는 공백 없이 16~4,096자의 영문·숫자·기호로 입력해 주세요.");
    }
    return key;
  }
  function keyStorageKey(providerId) { return KEY_PREFIX + getProvider(providerId).id; }
  function allowedSettingsSender(sender, extensionId) {
    if (sender?.id !== extensionId || typeof extensionId !== "string" || !extensionId
      || (sender.frameId !== undefined && sender.frameId !== 0)) return false;
    try {
      const url = new URL(sender.url);
      return url.protocol === "chrome-extension:" && url.hostname === extensionId
        && url.pathname === "/options.html" && !url.search && !url.username && !url.password && !url.port;
    } catch { return false; }
  }

  return Object.freeze({ SCHEMA_VERSION, SETTINGS_KEY, KEY_PREFIX, PROVIDERS, OPERATIONS,
    DEFAULT_SETTINGS, getProvider, getModel, normalizeSettings, normalizeApiKey, keyStorageKey, allowedSettingsSender });
});
