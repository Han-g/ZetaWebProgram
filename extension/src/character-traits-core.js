/* Character trait choices only. Pure composition; no page, storage or network access. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterTraitsCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const CUSTOM_LIMIT = 80;
  const BLOCK_LABEL = "[선택한 기본 조건]";
  const FIELD_KEYS = ["episode", "concept", "worldbook", "character", "target", "appearance", "scene", "constraints", "recommendedProfile"];
  const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const unsafeText = /[\u0000-\u001f\u007f]/;
  function group(key, label, field, choices) {
    return Object.freeze({ key, label, field, options: Object.freeze([
      { id: "unset", label: "미정" }, ...choices.map(([id, text]) => ({ id, label: text })), { id: "other", label: "기타" }
    ].map(Object.freeze)) });
  }
  const GROUPS = Object.freeze([
    group("gender", "성별", "target", [["female", "여성"], ["male", "남성"], ["nonbinary", "논바이너리"], ["genderless", "무성"]]),
    group("age", "나이대", "target", [["child", "어린이"], ["teen", "10대"], ["twenties", "20대"], ["thirties", "30대"],
      ["forties", "40대"], ["fifties", "50대"], ["senior", "60대 이상"]]),
    group("hairColor", "머리색", "appearance", [["black", "흑발"], ["brown", "갈색"], ["blonde", "금발"], ["silver", "은발"],
      ["white", "백발"], ["red", "적발"], ["blue", "파란색"], ["pink", "분홍색"]]),
    group("eyeColor", "눈동자색", "appearance", [["black", "검은색"], ["brown", "갈색"], ["blue", "파란색"], ["green", "초록색"],
      ["gray", "회색"], ["gold", "금색"], ["purple", "보라색"], ["red", "빨간색"]]),
    group("height", "키", "appearance", [["below150", "150cm 미만"], ["150s", "150cm 이상 160cm 미만"],
      ["160s", "160cm 이상 170cm 미만"], ["170s", "170cm 이상 180cm 미만"], ["180s", "180cm 이상 190cm 미만"],
      ["190s", "190cm 이상 200cm 미만"], ["200plus", "200cm 이상"]]),
    group("build", "체격", "appearance", [["slim", "마른 체형"], ["slender", "늘씬한 체형"], ["average", "보통"],
      ["athletic", "탄탄한 체형"], ["muscular", "근육질"], ["broad", "큰 체격"]])
  ]);
  const GROUP_KEYS = GROUPS.map(item => item.key);

  function normalize(state = {}) {
    if (!plain(state) || Object.keys(state).some(key => !GROUP_KEYS.includes(key))) {
      throw new TypeError("캐릭터 기본 조건의 항목을 확인해 주세요.");
    }
    return Object.fromEntries(GROUPS.map(item => {
      const supplied = state[item.key];
      if (supplied === undefined) return [item.key, { option: "unset", custom: "" }];
      if (!plain(supplied) || Object.keys(supplied).some(key => !["option", "custom"].includes(key))
        || typeof supplied.option !== "string" || !item.options.some(option => option.id === supplied.option)
        || (supplied.custom !== undefined && typeof supplied.custom !== "string")) {
        throw new TypeError(`${item.label} 선택 형식을 확인해 주세요.`);
      }
      return [item.key, { option: supplied.option, custom: supplied.custom ?? "" }];
    }));
  }

  function inspect(state = {}) {
    let normalized;
    try { normalized = normalize(state); }
    catch (error) {
      return { valid: false, errors: [error.message], selectedCount: 0, summary: "", targetText: "", appearanceText: "", fingerprint: "invalid" };
    }
    const errors = [], lines = { target: [], appearance: [] }, summary = [];
    let selectedCount = 0;
    for (const item of GROUPS) {
      const value = normalized[item.key];
      if (value.option === "unset") continue;
      selectedCount++;
      let text;
      if (value.option === "other") {
        text = value.custom.trim();
        if (!text) { errors.push(`${item.label}의 기타 내용을 입력하거나 미정을 선택해 주세요.`); continue; }
        if (text.length > CUSTOM_LIMIT) { errors.push(`${item.label}의 기타 내용은 ${CUSTOM_LIMIT}자 이내로 입력해 주세요. 내용을 자동으로 자르지 않았습니다.`); continue; }
        if (unsafeText.test(value.custom)) { errors.push(`${item.label}의 기타 내용은 줄바꿈·제어 문자 없이 한 줄로 입력해 주세요.`); continue; }
      } else text = item.options.find(option => option.id === value.option).label;
      const line = `${item.label}: ${text}`;
      lines[item.field].push(line); summary.push(line);
    }
    return { valid: errors.length === 0, errors, selectedCount, summary: summary.join(" · "),
      targetText: lines.target.join("\n"), appearanceText: lines.appearance.join("\n"), fingerprint: JSON.stringify(normalized) };
  }

  function mergeFields(fields, state = {}, { strict = true } = {}) {
    if (!plain(fields) || Object.keys(fields).some(key => !FIELD_KEYS.includes(key))
      || FIELD_KEYS.some(key => fields[key] !== undefined && typeof fields[key] !== "string") || typeof strict !== "boolean") {
      throw new TypeError("캐릭터 입력과 기본 조건의 형식을 확인해 주세요.");
    }
    const info = inspect(state);
    if (strict && !info.valid) throw new Error(info.errors.join("\n"));
    const result = Object.fromEntries(FIELD_KEYS.map(key => [key, fields[key] ?? ""]));
    if (!result.recommendedProfile.trim()) delete result.recommendedProfile;
    for (const key of ["target", "appearance"]) {
      const text = info[`${key}Text`];
      if (text) result[key] += `${result[key] ? "\n\n" : ""}${BLOCK_LABEL}\n${text}`;
    }
    return result;
  }

  return Object.freeze({ GROUPS, CUSTOM_LIMIT, BLOCK_LABEL, normalize, inspect, mergeFields });
});
