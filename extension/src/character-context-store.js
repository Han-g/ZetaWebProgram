/* Local cache for the last imported reference material. Never stores a character draft or credentials. */
(function (root, factory) {
  const common = typeof module === "object" && module.exports;
  const api = factory(common ? require("./character-prompt-core.js") : root.ZetaCharacterPromptCore,
    common ? require("./character-lorebooks.js") : root.ZetaCharacterLorebooks);
  if (common) module.exports = api; else root.ZetaCharacterContextStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core, Lorebooks) {
  "use strict";
  const STORAGE_KEY = "zetaCharacter.referenceSource.v1";
  const SOURCE_FIELDS = ["episode", "concept", "worldbook", "character", "recommendedProfile"];
  function normalize(value) {
    const inputFields = value?.fields && { episode: "", recommendedProfile: "", ...value.fields };
    if (!value || !inputFields || SOURCE_FIELDS.some(key => typeof inputFields[key] !== "string")
      || !SOURCE_FIELDS.some(key => inputFields[key].trim())
      || SOURCE_FIELDS.reduce((n, key) => n + inputFields[key].length, 0) > 40000) {
      throw new Error("AI 참고 설정의 형식을 확인하지 못했습니다.");
    }
    const fields = Object.fromEntries(SOURCE_FIELDS.map(key => [key, inputFields[key]]));
    const sources = Core.normalizeSources(value.sources || []);
    const hasBooks = Object.hasOwn(value, "lorebooks");
    if (hasBooks && !Array.isArray(value.lorebooks)) throw new Error("설정집 본문의 형식을 확인하지 못했습니다.");
    const lorebooks = hasBooks ? Lorebooks.normalize(value.lorebooks, sources) : [];
    const profileImages = [];
    if (value.profileImages !== undefined && (!Array.isArray(value.profileImages) || value.profileImages.length > 40)) {
      throw new Error("프로필 이미지 주소의 형식을 확인하지 못했습니다.");
    }
    for (const meta of value.profileImages || []) {
      let url;
      try { url = new URL(meta.url); } catch { throw new Error("프로필 이미지 주소를 확인하지 못했습니다."); }
      if (url.protocol !== "https:" || url.hostname !== "image.zeta-ai.io" || url.port || url.username || url.password
        || url.href.length > 2048 || !/^\/(?:profile-image|plot-cover-image)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){1,3}\.(?:png|jpe?g|webp)$/i.test(url.pathname)
        || typeof meta.label !== "string" || !meta.label.trim() || meta.label.length > 100
        || !sources.some(source => source.url === meta.sourceUrl && /\/plots\/[^/]+\/profile$/.test(new URL(source.url).pathname))) {
        throw new Error("프로필 이미지 주소를 확인하지 못했습니다.");
      }
      if (!profileImages.some(image => image.url === url.href)) profileImages.push({ url: url.href, sourceUrl: meta.sourceUrl, label: meta.label });
    }
    const warnings = value.warnings || [];
    if (!Array.isArray(warnings) || warnings.length > 10 || warnings.some(text => typeof text !== "string" || text.length > 400)) {
      throw new Error("참고 설정 안내의 형식을 확인하지 못했습니다.");
    }
    const profileImage = profileImages.find(meta => meta.url === value.profileImage?.url) || profileImages[0] || null;
    return { fields, sources, ...(hasBooks ? { lorebooks } : {}), profileImages, profileImage, warnings: [...warnings],
      createdAt: Number.isFinite(value.createdAt) && value.createdAt > 0 ? value.createdAt : null };
  }
  // Browser test fixtures have no extension identity and supply a volatile area.
  function createStore({ storage = globalThis.chrome?.runtime?.id || globalThis.location?.protocol === "chrome-extension:"
    ? globalThis.ZetaPrivacyVault?.area : globalThis.chrome?.storage?.local, now = Date.now } = {}) {
    if (!storage) throw new Error("참고 설정 보관함을 열 수 없습니다.");
    let queue = Promise.resolve();
    const run = action => { const result = queue.then(action); queue = result.catch(() => {}); return result; };
    return Object.freeze({
      save(value) {
        const context = normalize(value);
        return run(async () => {
          const savedAt = now();
          await storage.set({ [STORAGE_KEY]: { schemaVersion: 1, savedAt, context } });
          return { savedAt, context };
        });
      },
      load() {
        return run(async () => {
          const value = (await storage.get(STORAGE_KEY))?.[STORAGE_KEY];
          if (value === undefined) return null;
          if (value?.schemaVersion !== 1 || !Number.isFinite(value.savedAt) || value.savedAt <= 0) throw new Error("보관한 참고 설정의 형식이 맞지 않습니다.");
          return { savedAt: value.savedAt, context: normalize(value.context) };
        });
      },
      clear() { return run(() => storage.remove(STORAGE_KEY)); }
    });
  }
  return Object.freeze({ STORAGE_KEY, normalize, createStore });
});
