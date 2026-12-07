"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Memory = require("../extension/src/memory-core.js");
const Overview = require("../extension/src/memory-overview-core.js");
const roomKey = "https://zeta-ai.io:overview-core-room";
function room() {
  return Memory.applyManual(Memory.emptyRoom(roomKey), { type: "add", text: "도서관에서 만나기로 했다.", category: "promise" },
    { now: 1, idFactory: () => "memory-a" }).room;
}
function metadata() {
  return { ...Overview.emptyRoom(roomKey), memoryKeywords: [{ memoryId: "memory-a", memoryRevision: 1, keywords: ["도서관"] }] };
}
test("missing metadata is empty without inventing a last conversation topic", () => {
  assert.deepEqual(Overview.normalize(undefined, room()), Overview.emptyRoom(roomKey));
});
test("stale, removed and rejected memory links are filtered without modifying originals", () => {
  const original = room(), value = metadata();
  assert.equal(Overview.normalize(value, original).memoryKeywords.length, 1);
  const updated = structuredClone(original); updated.revision = 2; updated.items[0].revision = 2;
  assert.equal(Overview.normalize(value, updated).memoryKeywords.length, 0);
  updated.items = []; assert.equal(Overview.normalize(value, updated).memoryKeywords.length, 0);
  const rejected = structuredClone(original); rejected.items[0].reviewStatus = "rejected";
  assert.equal(Overview.normalize(value, rejected).memoryKeywords.length, 0);
  assert.deepEqual(original, room()); assert.deepEqual(value, metadata());
});
test("unsupported sidecar schema, injected fields, duplicate memory references and excessive keywords are rejected", () => {
  for (const mutate of [
    value => { value.schemaVersion = 2; }, value => { value.apiKey = "secret"; },
    value => { value.memoryKeywords.push(structuredClone(value.memoryKeywords[0])); },
    value => { value.memoryKeywords[0].keywords = ["a", "b", "c", "d", "e", "f"]; },
    value => { value.memoryKeywords[0].keywords = ["도서관", "도서관"]; }
  ]) { const value = metadata(); mutate(value); assert.throws(() => Overview.normalize(value, room())); }
});
test("unrelated derived words are hidden instead of presented as saved fact keywords", () => {
  const value = metadata(); value.memoryKeywords[0].keywords = ["없는 사실"];
  assert.deepEqual(Overview.normalize(value, room()).memoryKeywords, []);
});
