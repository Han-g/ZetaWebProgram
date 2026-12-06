/* Instantiate only in the service worker. Secrets never enter local storage or replies. */
(function (root, factory) {
  const core = typeof module === "object" && module.exports
    ? require("./image-settings-core.js") : root.ZetaImageSettingsCore;
  const api = factory(core);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaImageSettingsStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core) {
  "use strict";

  function createStore({ localStorage, sessionStorage } = {}) {
    if (!localStorage || typeof localStorage.get !== "function" || typeof localStorage.set !== "function") {
      throw new Error("이미지 설정 저장소를 사용할 수 없습니다.");
    }
    let tail = Promise.resolve();
    function enqueue(operation) {
      const pending = tail.then(operation);
      tail = pending.catch(() => {});
      return pending;
    }
    function requireSession() {
      if (!sessionStorage || typeof sessionStorage.get !== "function"
        || typeof sessionStorage.set !== "function" || typeof sessionStorage.remove !== "function") {
        throw new Error("API 키의 세션 저장소를 사용할 수 없습니다. Chrome을 업데이트한 뒤 확장을 다시 로드해 주세요.");
      }
    }
    async function readSettings() {
      let saved;
      try { saved = await localStorage.get(Core.SETTINGS_KEY); }
      catch { throw new Error("이미지 설정을 불러오지 못했습니다. 다시 시도해 주세요."); }
      // Existing malformed settings must not be silently reset or overwritten.
      return Core.normalizeSettings(saved[Core.SETTINGS_KEY] === undefined ? Core.DEFAULT_SETTINGS : saved[Core.SETTINGS_KEY]);
    }
    async function readCredentials() {
      requireSession();
      let saved;
      try { saved = await sessionStorage.get(Core.PROVIDERS.map(provider => Core.keyStorageKey(provider.id))); }
      catch { throw new Error("API 키 등록 상태를 불러오지 못했습니다. 다시 시도해 주세요."); }
      const credentials = {};
      for (const provider of Core.PROVIDERS) {
        let hasKey = false;
        try { hasKey = Boolean(Core.normalizeApiKey(saved[Core.keyStorageKey(provider.id)])); } catch { /* Invalid entries can be replaced or deleted. */ }
        credentials[provider.id] = { hasKey };
      }
      return credentials;
    }
    async function get() {
      return enqueue(async () => ({ settings: await readSettings(), credentials: await readCredentials() }));
    }
    async function save(value, expectedRevision) {
      // Normalize immediately to snapshot the caller's draft before it enters the queue.
      const draft = Core.normalizeSettings(value);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || draft.revision !== expectedRevision) {
        throw new Error("설정의 변경 차수를 확인할 수 없습니다. 저장된 설정을 다시 불러와 주세요.");
      }
      return enqueue(async () => {
        const current = await readSettings();
        if (current.revision !== expectedRevision) {
          throw new Error("다른 설정 화면에서 변경되었습니다. 저장된 설정을 다시 불러온 뒤 수정해 주세요.");
        }
        if (current.revision >= Number.MAX_SAFE_INTEGER) throw new Error("설정의 변경 차수 한도에 도달했습니다.");
        const credentials = await readCredentials();
        const settings = { ...draft, revision: current.revision + 1 };
        try { await localStorage.set({ [Core.SETTINGS_KEY]: settings }); }
        catch { throw new Error("이미지 설정을 저장하지 못했습니다. 다시 시도해 주세요."); }
        return { settings, credentials };
      });
    }
    async function setKey(providerId, value) {
      const keyName = Core.keyStorageKey(providerId), apiKey = Core.normalizeApiKey(value);
      return enqueue(async () => {
        const credentials = await readCredentials();
        try { await sessionStorage.set({ [keyName]: apiKey }); }
        catch { throw new Error("API 키를 세션에 저장하지 못했습니다. 다시 시도해 주세요."); }
        credentials[providerId] = { hasKey: true };
        return { credentials };
      });
    }
    async function deleteKey(providerId) {
      const keyName = Core.keyStorageKey(providerId);
      return enqueue(async () => {
        const credentials = await readCredentials();
        try { await sessionStorage.remove(keyName); }
        catch { throw new Error("API 키를 삭제하지 못했습니다. 다시 시도해 주세요."); }
        credentials[providerId] = { hasKey: false };
        return { credentials };
      });
    }
    return Object.freeze({ get, save, setKey, deleteKey });
  }

  return Object.freeze({ createStore });
});
