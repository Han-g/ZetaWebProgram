/* Maps only the user's new-character inputs to an editable chat-profile draft. */
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports
    ? require("./character-prompt-core.js") : root.ZetaCharacterPromptCore);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterProfileCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (PromptCore) {
  "use strict";
  const MAX_NAME_CHARS = 100;
  const MAX_DESCRIPTION_CHARS = 1000;
  const MAX_INPUT_CHARS = 40000;
  // Keep accepting all character fields from existing callers and drafts, but
  // image-only direction is never mapped into the Zeta conversation profile.
  const FIELDS = Object.freeze(["target", "appearance", "scene", "constraints"]);
  const PROFILE_FIELDS = Object.freeze(["target", "appearance"]);
  const LABELS = Object.freeze({ target: "역할·성격·관계", appearance: "외형·특성" });
  const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);

  function stripImageOnlySections(description) {
    if (typeof description !== "string") throw new TypeError("프로필 설명은 글자로 입력해 주세요.");
    const lines = description.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) || [];
    let skipping = false;
    return lines.filter(line => {
      const heading = line.replace(/[\r\n]+$/, "");
      if (heading === "[장면·구도]" || heading === "[유지 조건]") { skipping = true; return false; }
      // Only an exact whole-line section heading ends a generated section.
      // Keep retained bytes unchanged, including custom headings and whitespace.
      if (skipping && /^\[[^\]\r\n]+\]$/.test(heading)) skipping = false;
      return !skipping;
    }).join("");
  }

  function fromFields(value) {
    if (!plain(value) || Object.keys(value).some(key => !FIELDS.includes(key))) {
      throw new TypeError("프로필에는 ‘내가 만들 캐릭터’의 입력 항목만 사용할 수 있습니다.");
    }
    if (typeof PromptCore?.cleanCharacterField !== "function") {
      throw new Error("캐릭터 작성 양식을 읽지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.");
    }
    const fields = {};
    let total = 0;
    for (const key of FIELDS) {
      const text = value[key] === undefined ? "" : value[key];
      if (typeof text !== "string") throw new TypeError("캐릭터 입력 항목은 글자로 입력해 주세요.");
      if (!PROFILE_FIELDS.includes(key)) continue;
      total += text.length;
      if (total > MAX_INPUT_CHARS) throw new RangeError("캐릭터 입력 합계가 40,000자를 초과했습니다. 내용을 자르지 않았습니다.");
      fields[key] = PromptCore.cleanCharacterField(key, text);
    }
    let name = "";
    const targetLines = fields.target.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) || [];
    fields.target = targetLines.filter(line => {
      const match = /^\s*이름\s*[:：]\s*([^\r\n]*?)\s*$/.exec(line);
      if (!match) return true;
      const found = match[1].trim();
      if (name && found && name !== found) throw new Error("서로 다른 이름이 여러 줄에 있습니다. 사용할 이름을 하나로 정리해 주세요.");
      if (found) name = found;
      return false;
    }).join("").trim();
    const description = PROFILE_FIELDS.filter(key => fields[key])
      .map(key => `[${LABELS[key]}]\n${fields[key]}`).join("\n\n");
    if (!name && !description) throw new Error("‘내가 만들 캐릭터’에 이름이나 특성을 먼저 입력해 주세요. 빈 작성 양식은 적용하지 않습니다.");
    // The preview deliberately keeps over-limit input so the user can edit it.
    return { name, description };
  }

  function normalizeDraft(value) {
    if (!plain(value) || Object.keys(value).length !== 2 || !Object.hasOwn(value, "name") || !Object.hasOwn(value, "description")
      || typeof value.name !== "string" || typeof value.description !== "string") {
      throw new TypeError("프로필 이름과 설명의 입력 형식을 확인해 주세요.");
    }
    const name = value.name.trim(), description = value.description.trim();
    if (!name && !description) throw new Error("적용할 이름이나 설명을 입력해 주세요. 빈 칸은 기존 입력을 유지합니다.");
    if (/[\r\n\u0000]/.test(name) || /\u0000/.test(description)) throw new TypeError("프로필 이름은 한 줄로 입력하고 사용할 수 없는 문자를 제거해 주세요.");
    if (name.length > MAX_NAME_CHARS) throw new RangeError(`프로필 이름은 ${MAX_NAME_CHARS}자 이내로 입력해 주세요. 내용을 자르지 않았습니다.`);
    if (description.length > MAX_DESCRIPTION_CHARS) throw new RangeError(`프로필 설명은 ${MAX_DESCRIPTION_CHARS.toLocaleString("ko-KR")}자 이내로 입력해 주세요. 미리보기에서 정리해 주세요. 내용을 자르지 않았습니다.`);
    // An empty field means preserve the existing field, never silently clear it.
    return { name, description };
  }

  return Object.freeze({ MAX_NAME_CHARS, MAX_DESCRIPTION_CHARS, MAX_INPUT_CHARS, FIELDS, PROFILE_FIELDS, fromFields, stripImageOnlySections, normalizeDraft });
});
