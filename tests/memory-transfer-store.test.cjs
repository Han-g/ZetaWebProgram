"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Memory = require("../extension/src/memory-core.js");
const Overview = require("../extension/src/memory-overview-core.js");
const Transfer = require("../extension/src/memory-transfer-core.js");
const Store = require("../extension/src/memory-store.js");
const key = "https://zeta-ai.io:transfer-room";
function fixture(initial = {}) {
  const values = structuredClone(initial), writes = [], controls = { failWrite: false }; let serial = 0;
  const storage = {
    async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(name => [name, structuredClone(values[name])])); },
    async set(next) {
      if (controls.failWrite) throw new Error("secret-storage-error");
      writes.push(structuredClone(next)); Object.assign(values, structuredClone(next));
    }
  };
  const store = Store.createStore({ storage, now: () => 100, idFactory: () => `memory-${++serial}` });
  return { values, writes, controls, store };
}
function incoming(text = "가져온 기억", id = "imported") {
  const room = Memory.applyManual(Memory.emptyRoom(key), { type: "add", text, pinned: true, category: "event" },
    { now: 10, idFactory: () => id }).room;
  const overview = Overview.emptyRoom(key);
  overview.memoryKeywords = [{ memoryId: id, memoryRevision: 1, keywords: [text] }];
  return Transfer.createBackup({ room, overview }, { now: 100, extensionVersion: "0.20.0" });
}
const topic = { text: "만날 약속", keywords: ["약속"], analyzedAt: 100,
  sourceTarget: { messageId: "a", hash: "12345678", variantKey: null },
  sourceMessages: [{ messageId: "a", hash: "12345678", variantKey: null }], messageCount: 1 };

test("preview is read-only and import performs one memory/overview write without extraction ledger", async () => {
  const ledger = { schemaVersion: 1, roomKey: key, entries: [{ fingerprint: "f".repeat(64), at: 1 }] };
  const f = fixture({ [Store.extractionKey(key)]: ledger }), value = incoming();
  const preview = await f.store.previewImport(key, value);
  assert.equal(preview.summary.added, 1); assert.equal(f.writes.length, 0);
  const result = await f.store.importBackup(key, value, preview.expectedSnapshot);
  assert.equal(result.changed, true); assert.equal(f.writes.length, 1);
  assert.deepEqual(Object.keys(f.writes[0]).sort(), [Memory.storageKey(key), Overview.storageKey(key)].sort());
  assert.deepEqual(result.room.items[0], value.room.items[0]);
  assert.deepEqual(f.values[Store.extractionKey(key)], ledger);
  const again = await f.store.previewImport(key, value);
  assert.equal((await f.store.importBackup(key, value, again.expectedSnapshot)).changed, false);
  assert.equal(f.writes.length, 1);
});
test("incoming edits and unpinning cannot replace an existing pinned memory or current metadata", async () => {
  const f = fixture();
  const added = await f.store.mutate(key, { type: "add", text: "기존 고정 기억", pinned: true, category: "character" });
  const before = structuredClone(added.room.items[0]);
  const value = incoming("백업에서 바뀐 내용", before.id);
  value.room.items[0].pinned = false; value.room.items[0].reviewStatus = "rejected";
  value.overview.memoryKeywords = [];
  const preview = await f.store.previewImport(key, value);
  assert.equal(preview.summary.pinnedConflicts, 1);
  const result = await f.store.importBackup(key, value, preview.expectedSnapshot);
  assert.equal(result.changed, false); assert.deepEqual(result.room.items[0], before);
  assert.equal(f.writes.length, 1);
});
test("pinning or editing after preview invalidates import and preserves latest item", async () => {
  const f = fixture();
  const added = await f.store.mutate(key, { type: "add", text: "내가 작성한 기억", pinned: false, category: "event" });
  const value = incoming(), preview = await f.store.previewImport(key, value), old = added.room.items[0];
  const pin = f.store.mutate(key, { type: "pin", id: old.id, expectedRevision: old.revision, pinned: true });
  const restore = f.store.importBackup(key, value, preview.expectedSnapshot);
  const pinned = await pin;
  await assert.rejects(restore, /미리보기 이후/);
  assert.deepEqual(await f.store.get(key), pinned.room); assert.equal(f.writes.length, 2);
});
test("topic-only and keyword-only changes after preview are detected even with unchanged room revision", async () => {
  const f = fixture(), value = incoming();
  const preview = await f.store.previewImport(key, value);
  f.values[Overview.storageKey(key)] = { ...Overview.emptyRoom(key), lastAnalyzedTopic: topic };
  await assert.rejects(f.store.importBackup(key, value, preview.expectedSnapshot), /분석 주제가 변경/);
  assert.equal(f.writes.length, 0);
  const fresh = await f.store.previewImport(key, value);
  const result = await f.store.importBackup(key, value, fresh.expectedSnapshot);
  assert.deepEqual(result.overview.lastAnalyzedTopic, topic);
  const metadataPreview = await f.store.previewImport(key, value);
  f.values[Overview.storageKey(key)].memoryKeywords = [];
  await assert.rejects(f.store.importBackup(key, value, metadataPreview.expectedSnapshot), /미리보기 이후/);
});
test("capacity overflow and changed-room guard fail without partial write", async () => {
  const all = Array.from({ length: 100 }, (_, i) => ({ id: `full-${i}`, text: `기억 ${i}`, pinned: true, source: null,
    revision: 1, createdAt: 1, updatedAt: 1, origin: "manual", category: "event", reviewStatus: "accepted" }));
  const full = { schemaVersion: 3, roomKey: key, revision: 100, items: all };
  const f = fixture({ [Memory.storageKey(key)]: full }), value = incoming();
  await assert.rejects(f.store.previewImport(key, value), /100개/); assert.equal(f.writes.length, 0);
  assert.deepEqual(f.values[Memory.storageKey(key)], full);
  const empty = fixture(), preview = await empty.store.previewImport(key, value);
  await assert.rejects(empty.store.importBackup(key, value, preview.expectedSnapshot, async () => false), /채팅방이나 파일/);
  assert.equal(empty.writes.length, 0); assert.deepEqual(empty.values, {});
});
test("storage failure has no partial success, invalid previews and different rooms are rejected", async () => {
  const f = fixture(), value = incoming(), preview = await f.store.previewImport(key, value);
  f.controls.failWrite = true;
  await assert.rejects(f.store.importBackup(key, value, preview.expectedSnapshot), /secret-storage-error/);
  assert.equal(f.writes.length, 0); assert.deepEqual(f.values, {});
  await assert.rejects(f.store.importBackup(key, value, "x".repeat(Transfer.MAX_FILE_BYTES + 1)), /미리보기를 다시/);
  await assert.rejects(f.store.previewImport("https://zeta-ai.io:another-room", value), /다른 방/);
});
test("input backup is snapshotted before queued asynchronous operations", async () => {
  const f = fixture(), value = incoming(), preview = await f.store.previewImport(key, value);
  const operation = f.store.importBackup(key, value, preview.expectedSnapshot);
  value.room.items[0].text = "호출 뒤 수정한 외부 객체";
  const result = await operation;
  assert.equal(result.room.items[0].text, "가져온 기억");
});
