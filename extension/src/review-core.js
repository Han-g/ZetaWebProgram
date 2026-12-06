/* User-authored memory and correction requests. No AI inference or browser access. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaReviewCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const MEMORY_LIMIT = 12000;
  const ISSUE_LIMIT = 4000;
  const STORAGE_PREFIX = "zetaProbe.memory.v1.";

  function normalizeText(value, limit, label) {
    if (typeof value !== "string") throw new Error(`${label}은 문자열로 입력해 주세요.`);
    const text = value.replace(/\r\n?/g, "\n").trim();
    if ([...text].length > limit) throw new Error(`${label}은 ${limit.toLocaleString("en-US")}자 이내로 입력해 주세요.`);
    return text;
  }

  function normalizeMemory(value) {
    // An empty value is a deliberate clear operation; a suggestion still requires a memory.
    return normalizeText(value, MEMORY_LIMIT, "기억");
  }

  function validIdentifier(value, maxLength) {
    return typeof value === "string" && value.length > 0 && value.length <= maxLength
      && value.trim().length > 0 && !/[\x00-\x1f\x7f]/.test(value);
  }

  function normalizeTarget(value) {
    if (!value || !validIdentifier(value.roomKey, 2048) || !validIdentifier(value.key, 512)
      || !Number.isSafeInteger(value.version) || value.version < 1
      || typeof value.hash !== "string" || !/^[a-f0-9]{8}$/i.test(value.hash)) return null;
    const variantKey = value.variantKey == null ? null : value.variantKey;
    if (variantKey !== null && !validIdentifier(variantKey, 512)) return null;
    return { roomKey: value.roomKey, key: value.key, version: value.version, hash: value.hash.toLowerCase(), variantKey };
  }

  function targetIdentity({ roomKey, message } = {}) {
    if (!message || message.role !== "assistant" || message.stableId !== true) return null;
    return normalizeTarget({ roomKey, key: message.key, version: message.version,
      hash: message.hash, variantKey: message.variantKey });
  }

  function sameTarget(saved, current) {
    const a = normalizeTarget(saved), b = normalizeTarget(current);
    return !!a && !!b && ["roomKey", "key", "version", "hash", "variantKey"].every(key => a[key] === b[key]);
  }

  function storageKey(roomKey) {
    if (!validIdentifier(roomKey, 2048)) throw new Error("기억을 저장할 방을 확인하지 못했습니다.");
    try { return STORAGE_PREFIX + encodeURIComponent(roomKey); }
    catch { throw new Error("방 식별자를 저장 키로 변환하지 못했습니다."); }
  }

  function createSuggestion({ memory, issue, target } = {}) {
    const facts = normalizeMemory(memory);
    if (!facts) throw new Error("이 방에서 유지할 기억을 먼저 저장해 주세요.");
    const problem = normalizeText(issue, ISSUE_LIMIT, "어긋난 부분");
    if (!problem) throw new Error("답변에서 어긋난 부분을 직접 적어 주세요.");
    const identity = normalizeTarget(target);
    if (!identity) throw new Error("수정 제안의 대상이 될 안정적인 AI 답변을 먼저 확인해 주세요.");
    return {
      target: { ...identity },
      text: [
        "현재 선택된 답변을 아래 기준에 맞게 수정해 주세요.",
        "",
        "[유지할 기억 — 사용자가 저장한 내용]",
        facts,
        "",
        "[어긋난 부분 — 사용자가 직접 지정한 내용]",
        problem,
        "",
        "[수정 요청]",
        "위 기억과 지적한 부분을 확인하고, 해당 부분을 바로잡아 현재 답변을 다시 작성해 주세요.",
        "문제와 관계없는 사건, 대사, 문체와 흐름은 가능한 한 유지해 주세요.",
        "확인되지 않은 설정을 새 사실로 추가하거나 새로운 대화 차례를 진행하지 마세요.",
        "기억이나 지적 내용만으로 확정할 수 없는 부분은 임의로 단정하지 말아 주세요."
      ].join("\n")
    };
  }

  return Object.freeze({ MEMORY_LIMIT, ISSUE_LIMIT, STORAGE_PREFIX, normalizeMemory, targetIdentity, sameTarget, storageKey, createSuggestion });
});
