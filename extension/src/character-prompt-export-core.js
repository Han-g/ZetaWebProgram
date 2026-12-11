/* Portable character-design files only. No browser storage, credentials, network or image bytes. */
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports
    ? require("./character-prompt-core.js") : root.ZetaCharacterPromptCore);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterPromptExportCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Prompt) {
  "use strict";
  const SCHEMA_VERSION = 1;
  const FIELD_KEYS = ["episode", "concept", "worldbook", "character", "target", "appearance", "scene", "constraints", "recommendedProfile"];
  const RECOMMENDATION_KEYS = ["appearance", "personality", "ability"];
  const DESIGN_KEYS = ["id", "title", "requestId", "referenceSummary", "rationale", "uncertainties"];
  const INPUT_KEYS = ["fields", "recommendation", "selectedDesign", "sources", "profileImages", "imagePrompt", "creativity"];
  const plain = value => !!value && typeof value === "object" && !Array.isArray(value);
  function allowed(value, keys) {
    if (!plain(value) || Object.keys(value).some(key => !keys.includes(key))) {
      throw new TypeError("캐릭터 내보내기 항목 형식이 올바르지 않습니다. 현재 입력으로 프롬프트를 다시 생성해 주세요.");
    }
  }
  function text(value, limit, label, required = false) {
    if (typeof value !== "string" || value.length > limit || (required && !value.trim())) {
      throw new TypeError(`${label}의 내보내기 형식을 확인해 주세요. 내용을 자동으로 자르지 않습니다.`);
    }
    return value;
  }
  function normalizeDesign(value) {
    if (value === null || value === undefined) return null;
    allowed(value, DESIGN_KEYS);
    allowed(value.referenceSummary, ["concept", "character"]);
    if (typeof value.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value.id)
      || typeof value.requestId !== "string" || !/^design-[a-f0-9]{16}$/.test(value.requestId)) {
      throw new TypeError("선택한 추천의 식별자를 확인할 수 없습니다. 추천을 다시 적용해 주세요.");
    }
    if (!Array.isArray(value.uncertainties) || value.uncertainties.length > 20) throw new TypeError("추천의 확인 필요 사항 형식이 올바르지 않습니다.");
    return {
      id: value.id, title: text(value.title, 80, "추천 제목", true), requestId: value.requestId,
      referenceSummary: {
        concept: text(value.referenceSummary.concept, 800, "세계관 요약"),
        character: text(value.referenceSummary.character, 800, "등장인물 요약")
      },
      rationale: text(value.rationale, 800, "추천 이유", true),
      uncertainties: value.uncertainties.map(item => text(item, 300, "확인 필요 사항", true))
    };
  }
  function normalizeImages(value, sources) {
    if (!Array.isArray(value) || value.length > 40) throw new TypeError("참고 프로필 이미지 목록 형식이 올바르지 않습니다.");
    const seen = new Set();
    return value.map(meta => {
      allowed(meta, ["url", "sourceUrl", "label"]);
      text(meta.url, 2048, "프로필 이미지 주소", true);
      text(meta.sourceUrl, 2048, "프로필 출처", true);
      text(meta.label, 100, "프로필 이미지 이름", true);
      let url, source;
      try { url = new URL(meta.url); source = Prompt.normalizeSources([{ url: meta.sourceUrl }])[0]; }
      catch { throw new TypeError("참고 프로필 이미지 주소를 확인할 수 없습니다."); }
      if (url.protocol !== "https:" || url.hostname !== "image.zeta-ai.io" || url.username || url.password || url.port
        || !/^\/(?:profile-image|plot-cover-image)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){1,3}\.(?:png|jpe?g|webp)$/i.test(url.pathname)
        || !source || !/\/plots\/[^/]+\/profile$/.test(source.url) || !sources.some(item => item.url === source.url)) {
        throw new TypeError("읽어온 공개 프로필의 이미지 URL만 내보낼 수 있습니다.");
      }
      // URL parameters are unnecessary for this public CDN reference; never export signed tokens.
      url.search = ""; url.hash = "";
      if (seen.has(url.href)) throw new TypeError("참고 프로필 이미지 URL이 중복되었습니다.");
      seen.add(url.href);
      return { url: url.href, sourceUrl: source.url, label: meta.label };
    });
  }
  function createFiles(value, metadata = {}) {
    if (!Prompt?.buildCharacterPrompt) throw new Error("캐릭터 프롬프트 모듈을 불러오지 못했습니다.");
    allowed(value, INPUT_KEYS); allowed(value.fields, FIELD_KEYS); allowed(value.recommendation, RECOMMENDATION_KEYS);
    allowed(metadata, ["exportedAt", "extensionVersion"]);
    const exportedAt = metadata.exportedAt === undefined ? new Date().toISOString() : metadata.exportedAt;
    if (typeof exportedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(exportedAt)
      || !Number.isFinite(Date.parse(exportedAt)) || new Date(exportedAt).toISOString() !== exportedAt) {
      throw new TypeError("파일 생성 시각을 확인할 수 없습니다.");
    }
    const extensionVersion = metadata.extensionVersion;
    if (typeof extensionVersion !== "string" || !/^\d{1,5}(?:\.\d{1,5}){1,3}$/.test(extensionVersion)) {
      throw new TypeError("확장 프로그램 버전을 확인할 수 없습니다. 확장 프로그램 설정 화면에서 다시 시도해 주세요.");
    }
    const fields = Object.fromEntries(FIELD_KEYS.map(key => [key,
      text(value.fields[key] ?? "", ["episode", "concept", "worldbook", "character", "recommendedProfile"].includes(key) ? Prompt.MAX_SOURCE_CHARS : 40000, key)]));
    if (["episode", "concept", "worldbook", "character", "recommendedProfile"].reduce((sum, key) => sum + fields[key].length, 0) > Prompt.MAX_SOURCE_CHARS) {
      throw new RangeError("참고 자료 합계가 40,000자를 넘습니다. 내용을 자동으로 자르지 않았습니다.");
    }
    if (!fields.recommendedProfile) delete fields.recommendedProfile;
    const recommendation = Object.fromEntries(RECOMMENDATION_KEYS.map(key => [key,
      text(value.recommendation[key] ?? "", 40000, `추천 ${key}`)]));
    const sources = Prompt.normalizeSources(value.sources);
    const creativity = Object.hasOwn(value, "creativity") ? value.creativity : "balanced";
    if (!["faithful", "balanced", "expansive"].includes(creativity)) throw new TypeError("창작 범위의 내보내기 형식을 확인해 주세요.");
    const selectedDesign = normalizeDesign(value.selectedDesign);
    const promptFields = selectedDesign ? { ...fields,
      concept: selectedDesign.referenceSummary.concept ? `선택한 추천 결과의 세계관 요약 · 원문 검증 결과가 아님:\n${selectedDesign.referenceSummary.concept}` : fields.concept,
      character: selectedDesign.referenceSummary.character ? `선택한 추천 결과의 기존 등장인물 요약 · 새 이미지의 주인공이 아님:\n${selectedDesign.referenceSummary.character}` : fields.character,
      worldbook: selectedDesign.referenceSummary.concept ? "" : fields.worldbook } : fields;
    const expected = Prompt.buildCharacterPrompt(promptFields, { recommendation, sources });
    if (typeof value.imagePrompt !== "string" || value.imagePrompt !== expected) {
      throw new Error("현재 설정·추천과 생성된 프롬프트가 다릅니다. 프롬프트를 다시 생성한 뒤 저장해 주세요.");
    }
    const document = {
      kind: "zeta-character-design", schemaVersion: SCHEMA_VERSION, exportedAt, extensionVersion,
      fields, recommendation, selectedDesign, sources, creativity,
      profileImages: normalizeImages(value.profileImages ?? [], sources),
      referenceNotice: "프로필 이미지는 수집한 공개 URL 목록입니다. 이미지 파일이나 API 첨부 상태를 포함하지 않으며 링크 자동 열람을 보장하지 않습니다.",
      lorebookNotice: "설정집은 링크만 수집하며 본문을 자동으로 읽지 않습니다. fields.worldbook에는 수집한 링크·안내와 사용자가 직접 제공한 텍스트가 들어갈 수 있습니다. 링크의 본문이나 그 열람 여부를 이 파일이 증명하지 않으며, 현재 API는 링크 본문을 자동으로 읽지 않습니다.",
      imagePrompt: value.imagePrompt
    };
    const prefix = `ZetaWebProgram/characters/zeta-character-${exportedAt.replace(/[:.]/g, "-")}`;
    return {
      document,
      txt: { filename: `${prefix}.txt`, mimeType: "text/plain;charset=utf-8", text: value.imagePrompt },
      json: { filename: `${prefix}.json`, mimeType: "application/json;charset=utf-8", text: JSON.stringify(document, null, 2) + "\n" }
    };
  }
  return Object.freeze({ SCHEMA_VERSION, createFiles });
});
