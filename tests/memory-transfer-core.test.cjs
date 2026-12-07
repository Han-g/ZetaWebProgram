"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Memory = require("../extension/src/memory-core.js");
const Overview = require("../extension/src/memory-overview-core.js");
const Transfer = require("../extension/src/memory-transfer-core.js");
const key = "https://zeta-ai.io:memory-transfer-room";
const source = { roomKey: key, messageId: "message-a", version: 3, hash: "a1b2c3d4", variantKey: "choice-1", observationId: "session-a" };
const item = (id, extra = {}) => ({ id, text: `기억 ${id}`, pinned: true, source: structuredClone(source), revision: 1,
  createdAt: 10, updatedAt: 20, origin: "manual", category: "character", reviewStatus: "accepted", ...extra });
const room = items => ({ schemaVersion: 3, roomKey: key, revision: 9, items });
const topic = { text: "도서관 약속", keywords: ["도서관"], analyzedAt: 100, sourceTarget: { messageId: "message-a", hash: "a1b2c3d4", variantKey: "choice-1" },
  sourceMessages: [{ messageId: "message-a", hash: "a1b2c3d4", variantKey: "choice-1" }], messageCount: 1 };
function state(items, withTopic = false) {
  const memories = room(items), overview = Overview.emptyRoom(key);
  overview.memoryKeywords = items.filter(value => value.reviewStatus !== "rejected").map(value => ({ memoryId: value.id,
    memoryRevision: value.revision, keywords: [value.text] }));
  overview.lastAnalyzedTopic = withTopic ? structuredClone(topic) : null;
  return { room: memories, overview };
}
const backup = value => Transfer.createBackup(value, { now: 1700000000000, extensionVersion: "0.20.0" });

test("memory backup round trip preserves categories, states, pins, provenance and derived metadata", () => {
  const original = state([item("fixed"), item("pending", { pinned: false, reviewStatus: "pending", origin: "automatic", category: "promise" }),
    item("refused", { reviewStatus: "rejected", source: null })], true);
  const saved = backup(original), restored = Transfer.parseBackup("\uFEFF" + JSON.stringify(saved), key);
  assert.equal(saved.kind, "zeta-memory-backup"); assert.equal(saved.schemaVersion, 1);
  assert.equal(saved.exportedAt, "2023-11-14T22:13:20.000Z");
  assert.deepEqual(restored.room, original.room); assert.deepEqual(restored.overview, original.overview);
  assert.deepEqual(original, state([item("fixed"), item("pending", { pinned: false, reviewStatus: "pending", origin: "automatic", category: "promise" }),
    item("refused", { reviewStatus: "rejected", source: null })], true));
});
test("foreign, unknown-version, diagnostic, context and credential-bearing files are rejected", () => {
  const valid = backup(state([item("a")]));
  for (const change of [
    value => { value.kind = "zeta-memory-context"; }, value => { value.schemaVersion = 2; },
    value => { value.apiKey = "never-import-credential"; }, value => { value.room.schemaVersion = 4; },
    value => { value.room.items[0].apiKey = "not-a-memory-field"; }, value => { value.room.items[0].source.token = "secret"; },
    value => { value.room.roomKey = "https://zeta-ai.io:other"; }, value => { value.overview.memoryKeywords[0].memoryRevision = 2; }
  ]) {
    const bad = structuredClone(valid); change(bad);
    assert.throws(() => Transfer.parseBackup(JSON.stringify(bad), key), Transfer.TransferError);
  }
  assert.throws(() => Transfer.parseBackup(JSON.stringify({ schemaVersion: 1, messages: [], frame: {} }), key));
  assert.throws(() => Transfer.parseBackup("{ partial", key));
  assert.throws(() => Transfer.parseBackup(" ".repeat(Transfer.MAX_FILE_BYTES + 1), key), /1 MiB/);
});
test("import never overwrites current pinned or unpinned items even if incoming states and provenance differ", () => {
  const original = state([item("fixed"), item("loose", { pinned: false, reviewStatus: "pending" })], true);
  const incoming = state([item("fixed", { pinned: false, text: "고정 기억을 바꾸려는 내용", source: null, reviewStatus: "rejected" }),
    item("loose", { text: "다른 자동 내용", origin: "automatic" }), item("fresh", { revision: 7, category: "event" })], true);
  incoming.overview.lastAnalyzedTopic.text = "백업 속 이전 도서관 약속";
  const before = JSON.stringify(original), result = Transfer.planImport(original, backup(incoming));
  assert.equal(JSON.stringify(original), before);
  assert.deepEqual(result.room.items.slice(0, 2), original.room.items);
  assert.deepEqual(result.room.items[2], incoming.room.items[2]);
  assert.deepEqual(result.overview.lastAnalyzedTopic, original.overview.lastAnalyzedTopic);
  assert.deepEqual(result.overview.memoryKeywords.slice(0, 2), original.overview.memoryKeywords);
  assert.equal(result.summary.added, 1); assert.equal(result.summary.conflicts, 2); assert.equal(result.summary.pinnedConflicts, 1);
  assert.equal(result.room.revision, 10); assert.equal(result.changed, true);
});
test("same item or same text under another ID is skipped and repeated imports are idempotent", () => {
  const original = state([item("fixed")]);
  const incoming = backup(state([item("fixed"), item("other", { text: "기억 fixed", pinned: false }), item("new")]));
  const first = Transfer.planImport(original, incoming), second = Transfer.planImport(first, incoming);
  assert.equal(first.summary.added, 1); assert.equal(first.summary.duplicates, 2);
  assert.equal(second.changed, false); assert.equal(second.summary.duplicates, 3);
  assert.deepEqual(second.room, first.room); assert.deepEqual(second.overview, first.overview);
});
test("restoring an empty room preserves imported item versions and restores a missing topic", () => {
  const empty = { room: Memory.emptyRoom(key), overview: Overview.emptyRoom(key) }, original = state([item("old", { revision: 8 })], true);
  const result = Transfer.planImport(empty, backup(original));
  assert.deepEqual(result.room, original.room); assert.deepEqual(result.overview, original.overview);
  assert.equal(result.summary.restoredTopic, true);
  const topicOnly = Transfer.planImport({ room: original.room, overview: Overview.emptyRoom(key) }, backup(original));
  assert.equal(topicOnly.changed, true); assert.equal(topicOnly.summary.added, 0);
  assert.equal(topicOnly.room.revision, original.room.revision);
});
test("merge capacity is checked against the whole result without trimming or partial imports", () => {
  const original = state(Array.from({ length: 100 }, (_, i) => item(`full-${i}`)));
  assert.throws(() => Transfer.planImport(original, backup(state([item("overflow")]))), /100개/);
  const large = { room: room([item("large", { text: "가".repeat(11999) })]), overview: Overview.emptyRoom(key) };
  assert.throws(() => Transfer.planImport(large, backup(state([item("overflow")]))), /12,000자/);
  assert.equal(original.room.items.length, 100); assert.equal(large.room.items[0].text.length, 11999);
});
test("AI context defaults to accepted memories only; pinned pending is not an accepted fact", () => {
  const original = state([item("a"), item("p", { reviewStatus: "pending" }), item("n", { reviewStatus: "needs_review" }),
    item("r", { reviewStatus: "rejected" })], true);
  const result = Transfer.buildContext({ ...original, taskText: "새로 쓴 문장과 기억을 비교해 줘." }, { now: 1700000000000 });
  assert.equal(result.document.kind, "zeta-memory-context");
  assert.deepEqual(result.document.memories.accepted.map(value => value.id), ["a"]);
  assert.deepEqual(result.document.memories.unconfirmed, []); assert.equal(result.document.scope.omittedCount, 3);
  assert.equal(result.document.lastAnalyzedTopic.status, "derived_summary");
  assert.equal(JSON.parse(result.json).taskText, "새로 쓴 문장과 기억을 비교해 줘.");
  assert.match(result.prompt, /원본 대화 전문이 없습니다/); assert.match(result.prompt, /자동 저장되거나/);
  assert.throws(() => Transfer.parseBackup(result.json, key), /기억 백업 JSON 형식/);
  assert.equal(JSON.stringify(result.document).includes("observationId"), false);
});
test("optional unconfirmed memories stay separate; rejected memories and disabled topic stay out", () => {
  const original = state([item("a"), item("p", { pinned: true, reviewStatus: "pending" }),
    item("n", { reviewStatus: "needs_review" }), item("r", { reviewStatus: "rejected" })], true);
  const result = Transfer.buildContext({ ...original, includePending: true, includeTopic: false });
  assert.deepEqual(result.document.memories.unconfirmed.map(value => value.id), ["p", "n"]);
  assert.equal(result.document.memories.unconfirmed[0].pinned, true);
  assert.equal(result.document.scope.acceptedCount, 1); assert.equal(result.document.scope.unconfirmedCount, 2);
  assert.equal(result.document.scope.omittedCount, 1); assert.equal(result.document.lastAnalyzedTopic, null);
  assert.throws(() => Transfer.buildContext({ ...original, taskText: "가".repeat(6001) }), /6,000자/);
  assert.throws(() => Transfer.buildContext({ ...original, includePending: "true" }));
});
test("unknown errors are sanitized and snapshot changes with topic-only edits", () => {
  const original = state([item("a")]);
  const next = structuredClone(original); next.overview.lastAnalyzedTopic = topic;
  assert.notEqual(Transfer.snapshot(original), Transfer.snapshot(next));
  assert.doesNotMatch(Transfer.safeError(new Error("secret storage token")).message, /secret|token/);
});
