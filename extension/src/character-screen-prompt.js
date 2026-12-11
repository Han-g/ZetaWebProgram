/* On-demand public screen collection. No persistence, credentials or image API calls. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./character-prompt-core.js"));
  else root.ZetaCharacterScreenPrompt = factory(root.ZetaCharacterPromptCore);
})(typeof globalThis !== "undefined" ? globalThis : this, function (PromptCore) {
  "use strict";
  const MAX_LINKED_LOREBOOKS = 5;
  const LINK_ONLY_NOTICE = "설정집 링크만 수집했습니다. 본문은 읽지 않았습니다.";
  function signature(value) {
    return JSON.stringify([value.kind, value.sourceUrl, value.fields, value.lorebookUrls, value.profileImage, value.profileImages]);
  }
  function canonicalUrl(value, kind, origin) {
    const url = PromptCore.normalizeSources([{ url: value }])[0].url;
    const parsed = new URL(url);
    if (!(kind === "lorebook" ? /\/lorebooks\// : /\/plots\//).test(parsed.pathname)
      || (origin && parsed.origin !== origin)) {
      throw new TypeError("현재 프로필과 같은 제타 사이트의 설정집 링크만 사용할 수 있습니다.");
    }
    return url;
  }
  function createService({ readCurrent, getIdentity }) {
    const origins = new WeakMap();
    let busy = false;
    function isCurrent(result) {
      const saved = origins.get(result);
      if (!saved || saved.identity !== getIdentity()) return false;
      try { return signature(readCurrent()) === saved.signature; } catch { return false; }
    }
    async function collect() {
      if (busy) throw new Error("화면 설정을 읽는 중입니다. 잠시 기다려 주세요.");
      busy = true;
      try {
        const identity = getIdentity(), initial = readCurrent(), stamp = signature(initial);
        if (!["profile", "lorebook"].includes(initial.kind)) {
          throw new Error("현재 화면은 설정을 읽을 수 있는 캐릭터 공개 프로필·설정집 화면이 아닙니다. 채팅방에서는 대화 상대의 공개 프로필을 연 뒤 ‘설정 불러오기’를 누르세요.");
        }
        const sourceUrl = canonicalUrl(initial.sourceUrl, initial.kind);
        const fields = { episode: initial.kind === "profile" ? initial.fields.episode || "" : "",
          concept: initial.kind === "profile" ? initial.fields.concept || "" : "",
          worldbook: "", character: initial.kind === "profile" ? initial.fields.character || "" : "",
          recommendedProfile: initial.kind === "profile" ? initial.fields.recommendedProfile || "" : "" };
        const sources = [{ label: initial.kind === "profile" ? "캐릭터 프로필" : "설정집", url: sourceUrl }];
        const warnings = [...initial.warnings];
        const candidates = initial.kind === "lorebook" ? [sourceUrl] : initial.lorebookUrls || [];
        if (!Array.isArray(candidates)) throw new TypeError("설정집 링크 목록 형식을 확인하지 못했습니다.");
        const links = [...new Set(candidates.map(url => canonicalUrl(url, "lorebook", new URL(sourceUrl).origin)))];
        if (links.length > MAX_LINKED_LOREBOOKS) {
          throw new Error(`연결된 설정집이 ${MAX_LINKED_LOREBOOKS}개를 초과했습니다. 일부를 임의로 제외하지 않았습니다. 필요한 설정집을 따로 확인해 주세요.`);
        }
        if (links.length) {
          fields.worldbook = [LINK_ONLY_NOTICE, ...links.map((url, index) => `설정집 ${index + 1}: ${url}`)].join("\n");
          if (initial.kind === "profile") {
            links.forEach((url, index) => sources.push({ label: `연결된 설정집 ${index + 1}`, url }));
          }
          warnings.push(LINK_ONLY_NOTICE);
          warnings.push("링크 본문과 접근 가능 여부는 확인하지 않았습니다. 현재 API 연결은 링크 내용을 자동으로 열람하지 않습니다. 반드시 반영할 규칙은 직접 입력해 주세요.");
        }
        // Keep the asynchronous handoff guarded against re-entrant requests and SPA changes.
        await Promise.resolve();
        if (identity !== getIdentity() || signature(readCurrent()) !== stamp) {
          throw new Error("읽는 동안 페이지나 설정 내용이 바뀌었습니다. 현재 화면에서 다시 눌러 주세요.");
        }
        if (Object.values(fields).reduce((sum, text) => sum + text.length, 0) > 40000) {
          throw new RangeError("프로필 소개·캐릭터 설정·에피소드·추천 대화 프로필과 참고 링크의 합계가 40,000자를 초과했습니다. 설정집 본문은 수집하지 않았으며, 읽은 내용을 잘라내지 않았습니다.");
        }
        if (initial.kind === "profile" && !fields.episode && !warnings.some(text => text.includes("에피소드"))) {
          warnings.push("에피소드 본문을 읽지 못했습니다. 사용할 에피소드를 펼친 뒤 다시 불러오거나 에피소드 칸에 직접 붙여 넣어 주세요.");
        }
        if (initial.kind === "profile" && !Object.values(fields).some(text => text.trim())) {
          throw new Error(warnings.find(text => text.includes("에피소드")) || "에피소드를 읽지 못했습니다. 사용할 에피소드를 펼친 뒤 다시 불러와 주세요.");
        }
        const result = { fields, sources, warnings: [...new Set(warnings)] };
        if (initial.kind === "profile" && initial.profileImage) result.profileImage = { ...initial.profileImage };
        if (initial.kind === "profile" && initial.profileImages?.length) result.profileImages = initial.profileImages.map(image => ({ ...image }));
        origins.set(result, { identity, signature: stamp });
        return result;
      } finally { busy = false; }
    }
    async function read() {
      const source = await collect();
      const result = { ...source, prompt: PromptCore.buildScreenPrompt(source.fields, { sources: source.sources }) };
      origins.set(result, origins.get(source));
      return result;
    }
    return Object.freeze({ collect, read, isCurrent });
  }
  return Object.freeze({ createService });
});
