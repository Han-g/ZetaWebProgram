"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../extension/src/memory-core.js");
const Store = require("../extension/src/memory-store.js");
const roomKey = "https://zeta-ai.io:extraction-room";
const fingerprint = "a".repeat(64);
const source = { roomKey, messageId: "message-1", version: 3, hash: "aabbccdd",
  variantKey: "slide:1", observationId: "observation-1" };
const patch = (text = "내일 세 시에 도서관에서 만난다.") => ({ text, category: "promise", source: { ...source } });
function fixture(initial = {}) {
  const values = structuredClone(initial);
  let writes = 0, serial = 0, failWrite = false;
  const storage = {
    async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys])
      .map(key => [key, structuredClone(values[key])])); },
    async set(next) {
      if (failWrite) throw new Error("write failed");
      writes++;
      Object.assign(values, structuredClone(next));
    }
  };
  const create = () => Store.createStore({ storage, now: () => 1000, idFactory: () => `new-${++serial}` });
  return { values, create, store: create(), writes: () => writes, fail: value => { failWrite = value; } };
}

test("extracted facts persist per room as pending, unpinned memories with captured source", async () => {
  const f = fixture();
  const result = await f.store.applyExtraction(roomKey, { fingerprint, patches: [patch()] });
  assert.equal(result.added, 1);
  assert.equal(result.reason, "saved");
  assert.equal(f.writes(), 1);
  const fresh = await f.create().get(roomKey);
  assert.deepEqual(fresh, result.room);
  assert.equal(fresh.items[0].origin, "automatic");
  assert.equal(fresh.items[0].pinned, false);
  assert.equal(fresh.items[0].reviewStatus, "pending");
  assert.deepEqual(fresh.items[0].source, source);
  assert.equal(Core.memoryText(fresh), "");
  assert.equal(await f.create().hasExtraction(roomKey, fingerprint), true);
  assert.equal((await f.store.get("https://zeta-ai.io:other-room")).items.length, 0);
});

test("concurrent commits and a restarted store cannot append the same extraction twice", async () => {
  const f = fixture(), batch = { fingerprint, patches: [patch()] };
  const results = await Promise.all([f.store.applyExtraction(roomKey, batch), f.store.applyExtraction(roomKey, batch)]);
  assert.deepEqual(results.map(r => r.added), [1, 0]);
  assert.equal(results[1].reason, "duplicate");
  const again = await f.create().applyExtraction(roomKey, batch);
  assert.equal(again.reason, "duplicate");
  assert.equal(f.writes(), 1);
});

test("empty extraction and exact duplicates are recorded without changing pinned memories", async () => {
  const f = fixture();
  const manual = await f.store.mutate(roomKey, { type: "add", ...patch(), pinned: true });
  const original = structuredClone(manual.room.items[0]);
  const result = await f.store.applyExtraction(roomKey, { fingerprint, patches: [patch(), patch("새 약속")] });
  assert.equal(result.added, 1);
  assert.deepEqual(result.room.items[0], original);
  const empty = await f.store.applyExtraction(roomKey, { fingerprint: "b".repeat(64), patches: [] });
  assert.equal(empty.reason, "empty");
  assert.equal(await f.store.hasExtraction(roomKey, "b".repeat(64)), true);
  assert.deepEqual(empty.room, result.room);
});

test("model-supplied mutation, pin and review flags are rejected before storage", async () => {
  const f = fixture();
  const before = await f.store.mutate(roomKey, { type: "add", ...patch() });
  for (const injected of [{ id: before.room.items[0].id }, { pinned: false }, { reviewStatus: "accepted" }, { actor: "manual" }]) {
    await assert.rejects(f.store.applyExtraction(roomKey, { fingerprint, patches: [{ ...patch(), ...injected }] }));
  }
  assert.deepEqual(await f.store.get(roomKey), before.room);
  assert.equal(await f.store.hasExtraction(roomKey, fingerprint), false);
});

test("invalid or oversized batch cannot partially save valid preceding candidates", async () => {
  const f = fixture();
  const cases = [
    [patch(), { ...patch("다른 방"), source: { ...source, roomKey: "other" } }],
    [patch(), patch("가".repeat(12000))],
    Array.from({ length: 9 }, (_, n) => patch(`기억 ${n}`))
  ];
  for (const patches of cases) await assert.rejects(f.store.applyExtraction(roomKey, { fingerprint, patches }));
  assert.equal(f.writes(), 0);
  assert.equal((await f.store.get(roomKey)).items.length, 0);
  assert.equal(await f.store.hasExtraction(roomKey, fingerprint), false);
});

test("room at item capacity remains intact and does not mark the failed job completed", async () => {
  const f = fixture();
  for (let n = 0; n < 99; n++) await f.store.mutate(roomKey, { type: "add", ...patch(`기존 ${n}`) });
  const before = await f.store.get(roomKey), writes = f.writes();
  await assert.rejects(f.store.applyExtraction(roomKey, { fingerprint, patches: [patch("새 기억 1"), patch("새 기억 2")] }), /100개/);
  assert.deepEqual(await f.store.get(roomKey), before);
  assert.equal(f.writes(), writes);
  assert.equal(await f.store.hasExtraction(roomKey, fingerprint), false);
});

test("final source/settings guard rejects stale results and exceptions without writing", async () => {
  const f = fixture();
  let checks = 0;
  await assert.rejects(f.store.applyExtraction(roomKey, { fingerprint, patches: [patch()] }, async () => { checks++; return false; }), /바뀌었습니다/);
  await assert.rejects(f.store.applyExtraction(roomKey, { fingerprint, patches: [patch()] }, async () => { throw new Error("departed"); }), /departed/);
  assert.equal(checks, 1);
  assert.equal(f.writes(), 0);
  assert.equal(await f.store.hasExtraction(roomKey, fingerprint), false);
});

test("write failures propagate, leave no completion marker, and can be explicitly retried", async () => {
  const f = fixture(), batch = { fingerprint, patches: [patch()] };
  f.fail(true);
  await assert.rejects(f.store.applyExtraction(roomKey, batch), /write failed/);
  assert.equal(await f.store.hasExtraction(roomKey, fingerprint), false);
  assert.equal((await f.store.get(roomKey)).items.length, 0);
  f.fail(false);
  assert.equal((await f.store.applyExtraction(roomKey, batch)).added, 1);
});

test("malformed completion history is preserved and blocks repeated paid extraction", async () => {
  const key = Store.extractionKey(roomKey);
  const initial = { [key]: { schemaVersion: 1, roomKey, entries: [{ fingerprint: "bad", at: 0 }] } };
  const f = fixture(initial);
  await assert.rejects(f.store.hasExtraction(roomKey, fingerprint));
  await assert.rejects(f.store.applyExtraction(roomKey, { fingerprint, patches: [patch()] }));
  assert.deepEqual(f.values, initial);
  assert.equal(f.writes(), 0);
});
