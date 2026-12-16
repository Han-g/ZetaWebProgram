/* Local working-draft continuity only. Never stores credentials, image bytes or live target tokens. */
(function (root, factory) {
  const common = typeof module === "object" && module.exports;
  const api = factory(common ? require("./character-prompt-core.js") : root.ZetaCharacterPromptCore,
    common ? require("./character-traits-core.js") : root.ZetaCharacterTraitsCore,
    common ? require("./character-lorebooks.js") : root.ZetaCharacterLorebooks);
  if (common) module.exports = api; else root.ZetaCharacterDraftStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core, Traits, Lorebooks) {
  "use strict";
  const STORAGE_KEY = "zetaCharacter.workingDraft.v1", LOCK_NAME = "zeta-character-working-draft-v1";
  const PREVIOUS_KEY = "zetaCharacter.previousDraft.v1";
  const MAX_SNAPSHOT_CHARS = 1024 * 1024;
  const FIELD_KEYS = ["episode", "concept", "worldbook", "character", "recommendedProfile", "target", "appearance", "scene", "constraints"];
  const EDIT_KEYS = ["title", "target", "appearance", "personality", "ability", "scene", "constraints"];
  const RECOMMENDATION_KEYS = ["appearance", "personality", "ability"];
  const FIELD_MODE_KEYS = ["target", "appearance", "scene", "constraints"];
  const messages = {
    INVALID: "작성 중인 캐릭터 자료의 보관 형식을 확인하지 못했습니다. 내용을 파일로 보존해 주세요.",
    SIZE: "작성 중인 자료가 초안 보관 한도를 초과했습니다. 내용을 자르지 않았으므로 파일로 보존해 주세요.",
    CONFLICT: "다른 생성 화면에서 더 최근 초안을 저장했습니다. 이 창의 입력은 유지했으며 이전 내용으로 덮어쓰지 않았습니다.",
    STORAGE: "초안을 브라우저에 보관하지 못했습니다. 현재 입력을 유지하고 있으니 필요한 내용을 파일로 보존해 주세요."
  };
  class DraftStoreError extends Error {
    constructor(code) { super(messages[code] || messages.STORAGE); this.name = "DraftStoreError"; this.code = messages[code] ? code : "STORAGE"; }
  }
  const fail = code => { throw new DraftStoreError(code); };
  const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
  function shape(value, keys) {
    if (!plain(value) || Object.keys(value).some(key => !keys.includes(key)) || keys.some(key => !Object.hasOwn(value, key))) fail("INVALID");
    return value;
  }
  function string(value, limit) { if (typeof value !== "string") fail("INVALID"); if (value.length > limit) fail("SIZE"); return value; }
  function bool(value) { if (typeof value !== "boolean") fail("INVALID"); return value; }
  function nullableText(value, limit) { return value === null ? null : string(value, limit); }
  function strings(value, keys, limit = 40000) {
    shape(value, keys); return Object.fromEntries(keys.map(key => [key, string(value[key], limit)]));
  }
  function fields(value) {
    // Earlier version 1 drafts predate these optional reference fields.
    if (!plain(value)) fail("INVALID");
    shape(value, FIELD_KEYS.filter(key => !["episode", "recommendedProfile"].includes(key) || Object.hasOwn(value, key)));
    return strings({ episode: "", recommendedProfile: "", ...value }, FIELD_KEYS);
  }
  function creativity(value) {
    if (!["faithful", "balanced", "expansive"].includes(value)) fail("INVALID");
    return value;
  }
  function fieldModes(value) {
    if (!plain(value) || Object.keys(value).some(key => !FIELD_MODE_KEYS.includes(key))) fail("INVALID");
    return Object.fromEntries(FIELD_MODE_KEYS.map(key => {
      const mode = Object.hasOwn(value, key) ? value[key] : "recommend";
      if (!["recommend", "manual"].includes(mode)) fail("INVALID");
      return [key, mode];
    }));
  }
  function list(value, max, normalize) {
    if (!Array.isArray(value)) fail("INVALID"); if (value.length > max) fail("SIZE"); return value.map(normalize);
  }
  function count(value) { if (![3, 5].includes(value)) fail("INVALID"); return value; }
  function sources(value) {
    list(value, 10, item => {
      if (!plain(item) || Object.keys(item).some(key => !["url", "label"].includes(key))) fail("INVALID");
      string(item.url, 2048); if (item.label !== undefined) string(item.label, 100);
    });
    try { return Core.normalizeSources(value); } catch { fail("INVALID"); }
  }
  function books(value, links) {
    if (!Object.hasOwn(value, "lorebooks")) return {};
    if (!Array.isArray(value.lorebooks)) fail("INVALID");
    try { return { lorebooks: Lorebooks.normalize(value.lorebooks, links) }; }
    catch { fail("INVALID"); }
  }
  function context(value) {
    shape(value, ["sources", "profileImages", "warnings", "createdAt",
      ...(plain(value) && Object.hasOwn(value, "lorebooks") ? ["lorebooks"] : [])]);
    const links = sources(value.sources), seen = new Set();
    const profileImages = list(value.profileImages, 40, meta => {
      shape(meta, ["url", "sourceUrl", "label"]);
      string(meta.url, 2048); string(meta.sourceUrl, 2048); string(meta.label, 100);
      let url;
      try { url = new URL(meta.url); } catch { fail("INVALID"); }
      if (url.protocol !== "https:" || url.hostname !== "image.zeta-ai.io" || url.username || url.password || url.port || url.hash
        || !/^\/(?:profile-image|plot-cover-image)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){1,3}\.(?:png|jpe?g|webp)$/i.test(url.pathname)
        || !meta.label.trim() || seen.has(url.href)
        || !links.some(link => link.url === meta.sourceUrl && /\/plots\/[^/]+\/profile$/.test(new URL(link.url).pathname))) fail("INVALID");
      seen.add(url.href);
      return { url: url.href, sourceUrl: meta.sourceUrl, label: meta.label };
    });
    if (value.createdAt !== null && (!Number.isFinite(value.createdAt) || value.createdAt <= 0)) fail("INVALID");
    return { sources: links, ...books(value, links), profileImages,
      warnings: list(value.warnings, 10, text => string(text, 400)), createdAt: value.createdAt };
  }
  function traits(value) {
    let normalized;
    try { normalized = Traits.normalize(value); } catch { fail("INVALID"); }
    for (const selected of Object.values(normalized)) string(selected.custom, 10000);
    return normalized;
  }
  function recommendation(value) {
    shape(value, ["present", "values", "variant", "inputs", "edited", "rationale", "warnings"]);
    if (!Number.isSafeInteger(value.variant) || value.variant < 0) fail("INVALID");
    return { present: bool(value.present), values: strings(value.values, RECOMMENDATION_KEYS), variant: value.variant,
      inputs: nullableText(value.inputs, 200000), edited: bool(value.edited), rationale: string(value.rationale, 40000), warnings: string(value.warnings, 40000) };
  }
  function profileMode(value) {
    if (!Object.hasOwn(value, "profileMode")) return {};
    if (!["template", "creative", "tone", "off"].includes(value.profileMode)) fail("INVALID");
    return { profileMode: value.profileMode };
  }
  function requestSeed(value) {
    if (value === null) return null;
    shape(value, ["fields", "sources", "count", ...(plain(value) && Object.hasOwn(value, "creativity") ? ["creativity"] : []),
      ...(plain(value) && Object.hasOwn(value, "lorebooks") ? ["lorebooks"] : []),
      ...(plain(value) && Object.hasOwn(value, "profileMode") ? ["profileMode"] : []),
      ...(plain(value) && Object.hasOwn(value, "priorSuggestions") ? ["priorSuggestions"] : []),
      ...(plain(value) && Object.hasOwn(value, "fieldModes") ? ["fieldModes"] : [])]);
    const links = sources(value.sources);
    return { fields: fields(value.fields), sources: links, ...books(value, links), count: count(value.count),
      ...profileMode(value),
      // Discard the legacy hint even when rebuilding an old request.
      creativity: Object.hasOwn(value, "creativity") ? creativity(value.creativity) : "balanced",
      fieldModes: fieldModes(Object.hasOwn(value, "fieldModes") ? value.fieldModes : {}) };
  }
  function applied(value) {
    if (value === null) return null;
    shape(value, ["id", "title", "rationale", "uncertainties", "referenceSummary", "sourceFingerprint", "requestId", "designInputs"]);
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value.id) || !/^design-[a-f0-9]{16}$/.test(value.requestId)) fail("INVALID");
    return { id: value.id, title: string(value.title, 80), rationale: string(value.rationale, 800),
      uncertainties: list(value.uncertainties, 20, item => string(item, 300)), referenceSummary: strings(value.referenceSummary, ["concept", "character"], 800),
      sourceFingerprint: string(value.sourceFingerprint, 200000), requestId: value.requestId, designInputs: string(value.designInputs, 200000) };
  }
  function aiOrigins(value) {
    if (!plain(value) || Object.keys(value).some(key => !FIELD_MODE_KEYS.includes(key))) fail("INVALID");
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, strings(item, ["original", "applied"])]));
  }
  function design(value) {
    shape(value, ["count", "requestSeed", "responseText", "validatedText", "selectedId", "drafts", "applied",
      ...(plain(value) && Object.hasOwn(value, "workScoped") ? ["workScoped"] : []),
      ...(plain(value) && Object.hasOwn(value, "profileMode") ? ["profileMode"] : []),
      ...(plain(value) && Object.hasOwn(value, "aiOrigins") ? ["aiOrigins"] : []),
      ...(plain(value) && Object.hasOwn(value, "creativity") ? ["creativity"] : []),
      ...(plain(value) && Object.hasOwn(value, "fieldModes") ? ["fieldModes"] : []),
      ...(plain(value) && Object.hasOwn(value, "responseMode") ? ["responseMode"] : []),
      ...(plain(value) && Object.hasOwn(value, "responseOriginalText") ? ["responseOriginalText"] : []),
      ...(plain(value) && Object.hasOwn(value, "importInputs") ? ["importInputs"] : []),
      ...(plain(value) && Object.hasOwn(value, "requestOutputCleared") ? ["requestOutputCleared"] : []),
      ...(plain(value) && Object.hasOwn(value, "revisions") ? ["revisions"] : [])]);
    const responseMode = Object.hasOwn(value, "responseMode") ? value.responseMode : "request";
    if (!["request", "import"].includes(responseMode)) fail("INVALID");
    const seen = new Set();
    const drafts = list(value.drafts, 5, item => {
      shape(item, ["id", "edits"]);
      if (typeof item.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(item.id) || seen.has(item.id)) fail("INVALID");
      seen.add(item.id); return { id: item.id, edits: strings(item.edits, EDIT_KEYS) };
    });
    const revisionIds = new Set();
    return { count: count(value.count), creativity: Object.hasOwn(value, "creativity") ? creativity(value.creativity) : "balanced",
      ...(Object.hasOwn(value, "workScoped") ? { workScoped: bool(value.workScoped) } : {}),
      ...profileMode(value),
      fieldModes: fieldModes(Object.hasOwn(value, "fieldModes") ? value.fieldModes : {}),
      ...(Object.hasOwn(value, "aiOrigins") ? { aiOrigins: aiOrigins(value.aiOrigins) } : {}),
      requestSeed: requestSeed(value.requestSeed), responseText: string(value.responseText, 200000),
      responseOriginalText: Object.hasOwn(value, "responseOriginalText") ? string(value.responseOriginalText, 40000) : "",
      responseMode,
      importInputs: Object.hasOwn(value, "importInputs") ? nullableText(value.importInputs, 200000) : null,
      requestOutputCleared: Object.hasOwn(value, "requestOutputCleared") ? bool(value.requestOutputCleared) : false,
      validatedText: string(value.validatedText, 40000), selectedId: string(value.selectedId, 64), drafts, applied: applied(value.applied),
      ...(Object.hasOwn(value, "revisions") ? { revisions: list(value.revisions, 5, item => {
        shape(item, ["id", "text"]);
        if (typeof item.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(item.id) || revisionIds.has(item.id)) fail("INVALID");
        revisionIds.add(item.id);
        return { id: item.id, text: string(item.text, 12000) };
      }) } : {}) };
  }
  function normalize(snapshot) {
    shape(snapshot, ["fields", "traits", "context", "recommendation", "design", "generated", "imagePrompt", "workflow", "profileDraft"]);
    shape(snapshot.generated, ["text", "inputs"]); shape(snapshot.profileDraft, ["name", "description", "visible"]);
    if (!["prompt", "image"].includes(snapshot.workflow)) fail("INVALID");
    const normalized = { fields: fields(snapshot.fields), traits: traits(snapshot.traits), context: context(snapshot.context),
      recommendation: recommendation(snapshot.recommendation), design: design(snapshot.design),
      generated: { text: string(snapshot.generated.text, 60000), inputs: nullableText(snapshot.generated.inputs, 300000) },
      imagePrompt: string(snapshot.imagePrompt, 60000), workflow: snapshot.workflow,
      profileDraft: { name: string(snapshot.profileDraft.name, 1000), description: string(snapshot.profileDraft.description, 40000), visible: bool(snapshot.profileDraft.visible) } };
    const seed = normalized.design.requestSeed;
    if (seed?.lorebooks?.length) {
      const profile = links => links.find(link => /\/plots\/[^/]+\/profile$/.test(link.url))?.url;
      if (profile(seed.sources) !== profile(normalized.context.sources)) fail("INVALID");
    }
    // Each of the two validated book lists has its own five-book limit.
    // They must not reduce the existing budget for user edits and AI results.
    if (JSON.stringify(normalized, (key, item) => key === "lorebooks" ? undefined : item).length > MAX_SNAPSHOT_CHARS) fail("SIZE");
    return normalized;
  }
  // Store the common case just once. A changed body at the same URL must keep
  // its earlier request text, so stale AI results are never rebound on reload.
  function pack(snapshot) {
    const seed = snapshot.design.requestSeed;
    if (!seed?.lorebooks?.length || JSON.stringify(seed.lorebooks) !== JSON.stringify(snapshot.context.lorebooks)) return snapshot;
    const { lorebooks, ...rest } = seed;
    return { ...snapshot, design: { ...snapshot.design, requestSeed: { ...rest, useContextLorebooks: true } } };
  }
  function unpack(snapshot) {
    const seed = snapshot?.design?.requestSeed;
    if (seed?.useContextLorebooks !== true) return snapshot;
    if (Object.hasOwn(seed, "lorebooks") || !snapshot.context?.lorebooks?.length) fail("INVALID");
    const { useContextLorebooks, ...rest } = seed;
    return { ...snapshot, design: { ...snapshot.design, requestSeed: { ...rest, lorebooks: snapshot.context.lorebooks } } };
  }
  function safeError(error) {
    const code = error instanceof DraftStoreError ? error.code : "STORAGE";
    return { code, message: messages[code] };
  }
  function record(value) {
    if (value === undefined) return null;
    shape(value, ["schemaVersion", "revision", "savedAt", "snapshot"]);
    if (value.schemaVersion !== 1 || !Number.isSafeInteger(value.revision) || value.revision < 1
      || !Number.isFinite(value.savedAt) || value.savedAt <= 0) fail("INVALID");
    return { revision: value.revision, savedAt: value.savedAt, snapshot: normalize(unpack(value.snapshot)) };
  }
  // Also serialize stores sharing the same storage wrapper when Web Locks are absent (tests/older hosts).
  const fallbackQueues = new WeakMap();
  // Never fall back to unencrypted storage in an extension page, even if a script failed to load.
  function createStore({ storage = globalThis.chrome?.runtime?.id || globalThis.location?.protocol === "chrome-extension:"
    ? globalThis.ZetaPrivacyVault?.area : globalThis.chrome?.storage?.local, now = Date.now, locks = globalThis.navigator?.locks } = {}) {
    if (!storage || typeof storage.get !== "function" || typeof storage.set !== "function" || typeof now !== "function") fail("STORAGE");
    function run(action) {
      const guarded = async () => { try { return await action(); } catch (error) { if (error instanceof DraftStoreError) throw error; throw new DraftStoreError("STORAGE"); } };
      if (typeof locks?.request === "function") return Promise.resolve(locks.request(LOCK_NAME, { mode: "exclusive" }, guarded));
      const previous = fallbackQueues.get(storage) || Promise.resolve();
      const result = previous.then(guarded); fallbackQueues.set(storage, result.catch(() => {})); return result;
    }
    const read = async () => record((await storage.get(STORAGE_KEY))?.[STORAGE_KEY]);
    return Object.freeze({
      load: () => run(read),
      loadPrevious: () => run(async () => record((await storage.get(PREVIOUS_KEY))?.[PREVIOUS_KEY])),
      save(value, { expectedRevision, previous } = {}) {
        const snapshot = normalize(value);
        const backup = previous ? normalize(previous) : null;
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) fail("INVALID");
        return run(async () => {
          const current = await read();
          if ((current?.revision || 0) !== expectedRevision) fail("CONFLICT");
          const savedAt = now(); if (!Number.isFinite(savedAt) || savedAt <= 0) fail("INVALID");
          const saved = { revision: expectedRevision + 1, savedAt, snapshot };
          // One storage write under the same revision guard. Failed saves must
          // not overwrite the rollback copy or detach it from the active draft.
          const records = { [STORAGE_KEY]: { schemaVersion: 1, ...saved, snapshot: pack(snapshot) } };
          if (backup) records[PREVIOUS_KEY] = { schemaVersion: 1, ...saved, snapshot: pack(backup) };
          await storage.set(records);
          return { ...saved, snapshot: normalize(snapshot) };
        });
      }
    });
  }
  return Object.freeze({ STORAGE_KEY, PREVIOUS_KEY, MAX_SNAPSHOT_CHARS, DraftStoreError, normalize, safeError, createStore });
});
