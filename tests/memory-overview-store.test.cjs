"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Memory = require("../extension/src/memory-core.js");
const Probe = require("../extension/src/core.js");
const Overview = require("../extension/src/memory-overview-core.js");
const Store = require("../extension/src/memory-store.js");
const roomKey = "https://zeta-ai.io:overview-room";
const body = "내일 도서관에서 만나기로 약속했다.";
const message = { messageId: "a1", role: "assistant", text: body, version: 1, hash: Probe.hashText(body), variantKey: null };
const source = { roomKey, messageId: message.messageId, version: 1, hash: message.hash, variantKey: null, observationId: "observe-a" };
const snapshot = { roomKey, observationId: "observe-a", messages: [message],
  target: { messageId: message.messageId, version: 1, hash: message.hash, variantKey: null } };
function batch(fingerprint = "a".repeat(64)) {
  return { fingerprint, patches: [{ text: body, category: "promise", source }], overview: {
    keywords: [["도서관", "약속"]], topic: { text: "도서관에서 만날 약속", keywords: ["도서관", "약속"],
      evidence: [{ messageId: "a1", quote: body }] }, snapshot, analyzedAt: 1000 } };
}
function fixture(initial = {}) {
  const values = structuredClone(initial), writes = []; let serial = 0, failWrite = false;
  const storage = {
    async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, structuredClone(values[key])])); },
    async set(next) { if (failWrite) throw new Error("write failed"); writes.push(structuredClone(next)); Object.assign(values, structuredClone(next)); }
  };
  const create = () => Store.createStore({ storage, now: () => 2000, idFactory: () => `memory-${++serial}` });
  return { values, writes, create, store: create(), fail: value => { failWrite = value; } };
}
test("one commit saves keywords and topic with memories; pinned fields survive and no transcript is stored", async () => {
  const f = fixture();
  const pinned = (await f.store.mutate(roomKey, { type: "add", text: "다현은 불을 무서워한다.", category: "character", pinned: true })).room.items[0];
  const before = structuredClone(pinned);
  const result = await f.store.applyExtraction(roomKey, batch());
  assert.deepEqual(result.room.items[0], before);
  assert.equal(f.writes.length, 2);
  assert.equal(Object.keys(f.writes[1]).length, 3);
  const stored = await f.create().getOverview(roomKey);
  assert.deepEqual(stored.room.items[0], before);
  assert.equal(stored.overview.memoryKeywords[0].memoryId, stored.room.items[1].id);
  assert.deepEqual(stored.overview.memoryKeywords[0].keywords, ["도서관", "약속"]);
  assert.equal(stored.overview.lastAnalyzedTopic.messageCount, 1);
  assert.equal(stored.overview.lastAnalyzedTopic.analyzedAt, 1000);
  assert.equal(JSON.stringify(stored.overview).includes(body), false);
  assert.equal(JSON.stringify(stored.overview).includes("quote"), false);
  assert.equal(stored.room.items[1].reviewStatus, "pending");
});
test("exact existing pinned fact can receive separate keywords without any memory mutation", async () => {
  const f = fixture();
  const before = (await f.store.mutate(roomKey, { type: "add", text: body, category: "promise", pinned: true })).room;
  const result = await f.store.applyExtraction(roomKey, batch());
  assert.equal(result.added, 0); assert.deepEqual(result.room, before);
  const view = await f.store.getOverview(roomKey);
  assert.equal(view.overview.memoryKeywords[0].memoryId, before.items[0].id);
});
test("accepting or pinning retains valid keywords, while edited/rejected/deleted facts remove them", async () => {
  for (const kind of ["edit", "review", "delete"]) {
    const f = fixture(); await f.store.applyExtraction(roomKey, batch());
    let item = (await f.store.get(roomKey)).items[0];
    let result = await f.store.mutate(roomKey, { type: "review", id: item.id, expectedRevision: item.revision, reviewStatus: "accepted" });
    item = result.room.items[0];
    assert.equal((await f.store.getOverview(roomKey)).overview.memoryKeywords[0].memoryRevision, item.revision);
    result = await f.store.mutate(roomKey, { type: "pin", id: item.id, expectedRevision: item.revision, pinned: true });
    item = result.room.items[0];
    assert.equal((await f.store.getOverview(roomKey)).overview.memoryKeywords[0].memoryRevision, item.revision);
    await f.store.mutate(roomKey, { type: kind, id: item.id, expectedRevision: item.revision,
      ...(kind === "edit" ? { text: "공원에서 만나기로 했다." } : kind === "review" ? { reviewStatus: "rejected" } : {}) });
    assert.deepEqual((await f.store.getOverview(roomKey)).overview.memoryKeywords, []);
  }
});
test("empty successful extraction saves a topic; duplicate and older topics cannot overwrite it", async () => {
  const f = fixture(), value = batch(); value.patches = []; value.overview.keywords = [];
  assert.equal((await f.store.applyExtraction(roomKey, value)).added, 0);
  const first = (await f.store.getOverview(roomKey)).overview;
  const duplicate = batch(); duplicate.overview.topic.text = "도서관에서 새 약속";
  assert.equal((await f.store.applyExtraction(roomKey, duplicate)).reason, "duplicate");
  assert.deepEqual((await f.store.getOverview(roomKey)).overview, first);
  const older = batch("b".repeat(64)); older.overview.analyzedAt = 900;
  older.overview.topic.text = "도서관 약속 이야기";
  await f.store.applyExtraction(roomKey, older);
  assert.deepEqual((await f.store.getOverview(roomKey)).overview.lastAnalyzedTopic, first.lastAnalyzedTopic);
  const none = batch("c".repeat(64)); none.overview.topic = null;
  await f.store.applyExtraction(roomKey, none);
  assert.deepEqual((await f.store.getOverview(roomKey)).overview.lastAnalyzedTopic, first.lastAnalyzedTopic);
});
test("invalid metadata, stale guard, capacity failure and failed storage never leave a completion marker", async () => {
  const variants = [
    value => { value.overview.keywords = [["존재하지 않는 단어"]]; },
    value => { value.overview.topic.evidence[0].quote = "없는 근거"; },
    value => { value.overview.snapshot.messages[0].hash = "00000000"; },
    value => { value.overview.topic = { ...value.overview.topic, pinned: false }; }
  ];
  for (const mutate of variants) {
    const f = fixture(), value = structuredClone(batch()); mutate(value);
    await assert.rejects(f.store.applyExtraction(roomKey, value));
    assert.equal(f.writes.length, 0); assert.deepEqual(f.values, {});
  }
  const f = fixture();
  await assert.rejects(f.store.applyExtraction(roomKey, batch(), async () => false));
  assert.deepEqual(f.values, {});
  f.fail(true); await assert.rejects(f.store.applyExtraction(roomKey, batch()));
  assert.deepEqual(f.values, {});
  f.fail(false);
  for (let i = 0; i < 100; i++) await f.store.mutate(roomKey, { type: "add", text: `기존 기억 ${i}`, category: "event" });
  const before = structuredClone(f.values);
  await assert.rejects(f.store.applyExtraction(roomKey, batch()), /100개/);
  assert.deepEqual(f.values, before);
  assert.equal(await f.store.hasExtraction(roomKey, batch().fingerprint), false);
});
test("overview lookup is room scoped; corrupt metadata is preserved instead of silently reset", async () => {
  const key = Overview.storageKey(roomKey), corrupt = { schemaVersion: 9, roomKey };
  const f = fixture({ [key]: corrupt });
  await assert.rejects(f.store.getOverview(roomKey));
  await assert.rejects(f.store.applyExtraction(roomKey, batch()));
  assert.deepEqual(f.values, { [key]: corrupt });
  const other = await f.store.getOverview("https://zeta-ai.io:other-room");
  assert.equal(other.room.items.length, 0); assert.equal(other.overview.lastAnalyzedTopic, null);
});
