/* On-demand public screen collection. No persistence, credentials or image API calls. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./character-prompt-core.js"));
  else root.ZetaCharacterScreenPrompt = factory(root.ZetaCharacterPromptCore);
})(typeof globalThis !== "undefined" ? globalThis : this, function (PromptCore) {
  "use strict";
  function signature(value) {
    return JSON.stringify([value.kind, value.sourceUrl, value.fields, value.lorebookUrls, value.profileImage, value.profileImages]);
  }
  function createService({ readCurrent, readLorebook, getIdentity }) {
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
          throw new Error("제타의 캐릭터 프로필에서 소개·캐릭터 설정을 펼친 뒤 다시 눌러 주세요.");
        }
        const fields = { concept: initial.fields.concept || "", worldbook: initial.fields.worldbook || "", character: initial.fields.character || "" };
        const sources = [{ label: initial.kind === "profile" ? "캐릭터 프로필" : "설정집", url: initial.sourceUrl }];
        const warnings = [...initial.warnings];
        const links = [...new Set(initial.lorebookUrls || [])];
        if (initial.kind === "profile" && links.length > 3) {
          throw new Error("연결된 설정집이 3개를 초과했습니다. 일부를 임의로 제외하지 않았습니다. 필요한 설정집을 따로 확인해 주세요.");
        }
        if (initial.kind === "profile" && links.length) {
          const books = [];
          for (const [index, url] of links.entries()) {
            if (identity !== getIdentity() || signature(readCurrent()) !== stamp) {
              throw new Error("읽는 동안 페이지나 설정 내용이 바뀌었습니다. 현재 화면에서 다시 눌러 주세요.");
            }
            const lore = await readLorebook(url);
            if (lore.sourceUrl !== url || !lore.fields?.worldbook?.trim()) {
              throw new Error("연결된 설정집의 공개 본문을 확인하지 못했습니다. 설정집을 열어 접근 가능한지 확인해 주세요.");
            }
            books.push(links.length === 1 ? lore.fields.worldbook : `[연결 설정집 ${index + 1}]\n출처: ${url}\n${lore.fields.worldbook}`);
            fields.worldbook = books.join("\n\n");
            if (Object.values(fields).reduce((sum, text) => sum + text.length, 0) > 40000) {
              throw new RangeError("읽은 설정이 합계 40,000자를 초과했습니다. 내용을 잘라내거나 일부 설정집을 제외하지 않았습니다.");
            }
            sources.push({ label: links.length === 1 ? "연결된 설정집" : `연결된 설정집 ${index + 1}`, url: lore.sourceUrl });
            warnings.push(...(lore.warnings || []));
          }
        }
        if (identity !== getIdentity() || signature(readCurrent()) !== stamp) {
          throw new Error("읽는 동안 페이지나 설정 내용이 바뀌었습니다. 현재 화면에서 다시 눌러 주세요.");
        }
        for (const [key, label] of [["concept", "소개·기본 컨셉"], ["worldbook", "설정집"], ["character", "캐릭터 설정"]]) {
          if (!fields[key]) warnings.push(`${label} 미확인: 이 항목은 프롬프트에 포함하지 않았습니다.`);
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
      const result = { ...source, prompt: PromptCore.buildScreenPrompt(source.fields) };
      origins.set(result, origins.get(source));
      return result;
    }
    return Object.freeze({ collect, read, isCurrent });
  }
  return Object.freeze({ createService });
});
