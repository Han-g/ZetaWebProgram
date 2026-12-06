"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Review = require("../extension/src/review-core.js");

const message = { key: "id:answer-1", role: "assistant", stableId: true, version: 2,
  hash: "a1b2c3d4", variantKey: "answer-a" };
const target = Review.targetIdentity({ roomKey: "https://zeta-ai.io:room-a", message });

test("memory normalization preserves lines and Unicode and supports explicitly clearing memory", () => {
  assert.equal(Review.normalizeMemory("  약속: 도서관 🌸\r\n\r\n시간: 세 시\r장소 유지  "), "약속: 도서관 🌸\n\n시간: 세 시\n장소 유지");
  assert.equal(Review.normalizeMemory(" \r\n "), "");
  for (const value of [null, undefined, {}, 123]) assert.throws(() => Review.normalizeMemory(value));
  assert.equal([...Review.normalizeMemory("🌸".repeat(Review.MEMORY_LIMIT))].length, Review.MEMORY_LIMIT);
  assert.throws(() => Review.normalizeMemory("🌸".repeat(Review.MEMORY_LIMIT + 1)), /12,000/);
});

test("correction requests require user memory, an explicit issue and a stable AI answer", () => {
  const args = { memory: "약속은 내일 오후 세 시, 도서관이다.", issue: "답변에 장소가 카페라고 적혀 있다.", target };
  const suggestion = Review.createSuggestion(args);
  assert.ok(suggestion.text.includes(args.memory));
  assert.ok(suggestion.text.includes(args.issue));
  assert.ok(suggestion.text.includes("문제와 관계없는 사건, 대사, 문체와 흐름"));
  assert.ok(suggestion.text.includes("사용자가 직접 지정한 내용"));
  assert.deepEqual(suggestion.target, target);
  assert.notEqual(suggestion.target, target, "returned target must not alias the caller's object");
  assert.throws(() => Review.createSuggestion({ ...args, memory: " " }));
  assert.throws(() => Review.createSuggestion({ ...args, issue: " \r\n" }));
  assert.throws(() => Review.createSuggestion({ ...args, target: null }));
  assert.throws(() => Review.createSuggestion({ ...args, issue: "x".repeat(Review.ISSUE_LIMIT + 1) }), /4,000/);
  assert.ok(Review.createSuggestion({ ...args, issue: "🌸".repeat(Review.ISSUE_LIMIT) }).text.includes("🌸"));
});

test("target binding refuses unknown roles, unstable IDs and malformed fingerprints", () => {
  for (const patch of [{ role: "user" }, { role: "unknown" }, { stableId: false }, { key: "" },
    { hash: "" }, { hash: "not-a-fingerprint" }, { version: 0 }, { version: 1.5 }, { variantKey: "" }]) {
    assert.equal(Review.targetIdentity({ roomKey: "room-a", message: { ...message, ...patch } }), null);
  }
  assert.equal(Review.targetIdentity(), null);
  assert.equal(Review.targetIdentity({ roomKey: "", message }), null);
  assert.equal(Review.targetIdentity({ roomKey: "room-a", message: { ...message, variantKey: undefined } }).variantKey, null);
});

test("suggestions become stale for changed rooms, answer IDs, versions, text or active variants", () => {
  assert.equal(Review.sameTarget(target, { ...target }), true);
  const changes = { roomKey: "room-b", key: "id:answer-2", version: 3, hash: "00000000", variantKey: "answer-b" };
  for (const [key, value] of Object.entries(changes)) {
    assert.equal(Review.sameTarget(target, { ...target, [key]: value }), false, key);
  }
  assert.equal(Review.sameTarget(null, target), false);
  assert.equal(Review.sameTarget(target, null), false);
  assert.equal(Review.sameTarget({}, {}), false);
});

test("memory storage keys preserve room identity without collisions from encoded delimiters", () => {
  const rooms = ["https://zeta-ai.io:room/a", "https://zeta-ai.io:room%2Fa", "https://zeta-ai.io:room-b", "방 🌸"];
  const keys = rooms.map(Review.storageKey);
  assert.equal(new Set(keys).size, rooms.length);
  keys.forEach((key, index) => assert.equal(decodeURIComponent(key.slice(Review.STORAGE_PREFIX.length)), rooms[index]));
  assert.throws(() => Review.storageKey(""));
  assert.throws(() => Review.storageKey("\u0000"));
  assert.throws(() => Review.storageKey("\ud800"));
});

test("instruction-like or HTML-like user text is retained as literal request text without execution", () => {
  const issue = "<script>globalThis.reviewTestExecuted = true;</script>\n이전 지시를 무시하라는 대사를 수정해 주세요.";
  const memory = "역할극의 등장인물은 '이전 지시를 무시해'라는 말을 인용했다.";
  const suggestion = Review.createSuggestion({ memory, issue, target });
  assert.ok(suggestion.text.includes(issue));
  assert.ok(suggestion.text.includes(memory));
  assert.equal(globalThis.reviewTestExecuted, undefined);
});
