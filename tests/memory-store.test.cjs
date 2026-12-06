"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const Core = require("../extension/src/memory-core.js");
const { createStore } = require("../extension/src/memory-store.js");
const roomKey = "https://zeta-ai.io:room-a";
const source = { roomKey, messageId: "message-ai-1", version: 2, hash: "a1b2c3d4", variantKey: "slide:0", observationId: "observation-a" };
const clone = value => structuredClone(value);

function storageFixture(initial = {}) {
  const values = clone(initial), calls = { get: 0, set: 0 };
  const control = { failGet: false, failSet: false };
  const storage = {
    async get(keys) {
      calls.get += 1;
      if (control.failGet) throw new Error("STORAGE_READ_FAILED");
      return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, clone(values[key])]));
    },
    async set(next) {
      calls.set += 1;
      if (control.failSet) throw new Error("STORAGE_WRITE_FAILED");
      Object.assign(values, clone(next));
    }
  };
  return { values, calls, control, storage };
}
function storeFor(fixture) {
  let serial = 0, clock = 1000;
  return createStore({ storage: fixture.storage, now: () => ++clock, idFactory: () => `memory-${++serial}` });
}
function previousRoom() {
  return { schemaVersion: 2, roomKey, revision: 8, items: [
    { id: "old-pinned", text: "도서관 약속 🌸\n\n오후 세 시", pinned: true, source: clone(source),
      revision: 5, createdAt: 100, updatedAt: 800, origin: "manual" },
    { id: "old-automatic", text: "친구 사이", pinned: false, source: { ...source, version: 4 },
      revision: 2, createdAt: 200, updatedAt: 600, origin: "automatic" }
  ] };
}

test("legacy migration is serialized, idempotent and preserves the original text key", async () => {
  const text = "약속은 도서관 🌸\n\n오후 세 시";
  const fixture = storageFixture({ [Core.legacyStorageKey(roomKey)]: text });
  const store = storeFor(fixture);
  const [a, b] = await Promise.all([store.get(roomKey), store.get(roomKey)]);
  assert.deepEqual(a, b);
  assert.equal(a.items.length, 1);
  assert.equal(a.items[0].text, text);
  assert.equal(a.items[0].pinned, true);
  assert.equal(a.items[0].source, null);
  assert.equal(a.schemaVersion, 3);
  assert.equal(a.items[0].category, "uncategorized");
  assert.equal(a.items[0].reviewStatus, "accepted");
  assert.equal(fixture.values[Core.legacyStorageKey(roomKey)], text);
  assert.equal(fixture.calls.set, 1);
  assert.deepEqual(await storeFor(fixture).get(roomKey), a);
  assert.equal(fixture.calls.set, 1);
});

test("v2 migration takes precedence over v1 and preserves all old fields without advancing revisions", async () => {
  const previous = previousRoom();
  const fixture = storageFixture({ [Core.previousStorageKey(roomKey)]: previous, [Core.legacyStorageKey(roomKey)]: "old text" });
  const store = storeFor(fixture);
  const [a, b] = await Promise.all([store.get(roomKey), store.get(roomKey)]);
  assert.deepEqual(a, b);
  assert.equal(a.schemaVersion, 3);
  assert.equal(a.revision, previous.revision);
  for (let index = 0; index < previous.items.length; index += 1) {
    const { category, reviewStatus, ...oldFields } = a.items[index];
    assert.equal(category, "uncategorized");
    assert.equal(reviewStatus, "accepted");
    assert.deepEqual(oldFields, previous.items[index]);
  }
  assert.deepEqual(fixture.values[Core.previousStorageKey(roomKey)], previous);
  assert.equal(fixture.values[Core.legacyStorageKey(roomKey)], "old text");
  assert.equal(fixture.calls.set, 1);
  assert.deepEqual(await storeFor(fixture).get(roomKey), a);
  assert.equal(fixture.calls.set, 1);
});

test("v3 data takes precedence even when an older stored document is malformed", async () => {
  const current = { ...Core.emptyRoom(roomKey), revision: 9 };
  const fixture = storageFixture({ [Core.storageKey(roomKey)]: current,
    [Core.previousStorageKey(roomKey)]: "damaged", [Core.legacyStorageKey(roomKey)]: "old text" });
  assert.deepEqual(await storeFor(fixture).get(roomKey), current);
  assert.equal(fixture.calls.set, 0);
});

test("an empty v2 room migrates without resurrecting older v1 memories", async () => {
  const previous = { schemaVersion: 2, roomKey, revision: 4, items: [] };
  const fixture = storageFixture({ [Core.previousStorageKey(roomKey)]: previous, [Core.legacyStorageKey(roomKey)]: "deleted memory" });
  assert.deepEqual(await storeFor(fixture).get(roomKey), { ...previous, schemaVersion: 3 });
  assert.deepEqual(fixture.values[Core.previousStorageKey(roomKey)], previous);
});

test("malformed v3 or v2 never falls back to older data or overwrites stored values", async () => {
  for (const version of [3, 2]) {
    const key = version === 3 ? Core.storageKey(roomKey) : Core.previousStorageKey(roomKey);
    const bad = { schemaVersion: version, roomKey, revision: 1, items: "damaged" };
    const initial = { [Core.previousStorageKey(roomKey)]: previousRoom(), [Core.legacyStorageKey(roomKey)]: "old text", [key]: bad };
    const fixture = storageFixture(initial), store = storeFor(fixture);
    await assert.rejects(store.get(roomKey));
    await assert.rejects(store.mutate(roomKey, { type: "add", text: "new text", category: "event" }));
    await assert.rejects(store.applyAutomatic(roomKey, { text: "automatic text", category: "event", source }));
    assert.equal(fixture.calls.set, 0);
    assert.deepEqual(fixture.values, initial);
  }
});

test("simultaneous manual additions reload the room instead of losing a prior write", async () => {
  const fixture = storageFixture(), store = storeFor(fixture);
  await Promise.all([
    store.mutate(roomKey, { type: "add", text: "첫 번째 기억", category: "event", pinned: false, source }),
    store.mutate(roomKey, { type: "add", text: "두 번째 기억", category: "promise", pinned: true, source: null })
  ]);
  const room = await store.get(roomKey);
  assert.equal(room.revision, 2);
  assert.deepEqual(room.items.map(item => item.text), ["첫 번째 기억", "두 번째 기억"]);
  assert.deepEqual(room.items[0].source, source);
  assert.deepEqual(room.items.map(item => item.category), ["event", "promise"]);
  assert.ok(room.items.every(item => item.reviewStatus === "accepted"));
});

test("a queued pin protects every field from an automatic update with a stale copy", async () => {
  const fixture = storageFixture(), store = storeFor(fixture);
  const added = await store.applyAutomatic(roomKey, { text: "도서관 약속", category: "promise", source });
  const item = added.room.items[0];
  const [pinned, automatic] = await Promise.all([
    store.mutate(roomKey, { type: "pin", id: item.id, pinned: true, expectedRevision: item.revision }),
    store.applyAutomatic(roomKey, { id: item.id, text: "카페 약속", category: "event", source: { ...source, version: 3 },
      expectedRevision: item.revision, pinned: false, reviewStatus: "accepted", actor: "manual", type: "delete" })
  ]);
  assert.equal(automatic.changed, false);
  assert.equal(automatic.reason, "pinned");
  assert.deepEqual(automatic.room, pinned.room);
  assert.deepEqual(await store.get(roomKey), pinned.room);
});

test("a stale manual editor cannot undo an automatic update or change its pin", async () => {
  const fixture = storageFixture(), store = storeFor(fixture);
  const added = await store.applyAutomatic(roomKey, { text: "이전 기억", category: "promise", source });
  const item = added.room.items[0];
  const results = await Promise.allSettled([
    store.applyAutomatic(roomKey, { id: item.id, text: "새 기억", category: "event", source: { ...source, version: 3 }, expectedRevision: item.revision }),
    store.mutate(roomKey, { type: "pin", id: item.id, pinned: true, expectedRevision: item.revision })
  ]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].status, "rejected");
  const fresh = (await store.get(roomKey)).items[0];
  assert.equal(fresh.text, "새 기억");
  assert.equal(fresh.source.version, 3);
  assert.equal(fresh.pinned, false);
  assert.equal(fresh.category, "event");
  assert.equal(fresh.reviewStatus, "pending");
  const pinned = await store.mutate(roomKey, { type: "pin", id: fresh.id, pinned: true, expectedRevision: fresh.revision });
  assert.equal(pinned.room.items[0].pinned, true);
});

test("queued acceptance or rejection wins over a late automatic result without changing any fields", async () => {
  for (const [reviewStatus, reason] of [["accepted", "review_required"], ["rejected", "rejected"]]) {
    const fixture = storageFixture(), store = storeFor(fixture);
    const added = await store.applyAutomatic(roomKey, { text: "검토할 약속", category: "promise", source,
      reviewStatus: "accepted", pinned: true });
    const item = added.room.items[0];
    assert.equal(item.reviewStatus, "pending");
    assert.equal(item.pinned, false);
    const [reviewed, automatic] = await Promise.all([
      store.mutate(roomKey, { type: "review", id: item.id, reviewStatus, expectedRevision: item.revision }),
      store.applyAutomatic(roomKey, { id: item.id, text: "늦게 도착한 결과", category: "situation", source: { ...source, version: 3 },
        expectedRevision: item.revision, reviewStatus: "pending", pinned: false, type: "review" })
    ]);
    assert.equal(reviewed.room.items[0].reviewStatus, reviewStatus);
    assert.equal(automatic.changed, false);
    assert.equal(automatic.reason, reason);
    assert.deepEqual(automatic.room, reviewed.room);
    assert.deepEqual(await storeFor(fixture).get(roomKey), reviewed.room);
    assert.equal(fixture.calls.set, 2);
  }
});

test("queued needs-review changes reject stale automation but allow a fresh candidate to return to pending", async () => {
  const fixture = storageFixture(), store = storeFor(fixture);
  const added = await store.applyAutomatic(roomKey, { text: "검토할 사건", category: "event", source });
  const item = added.room.items[0];
  const [reviewed, stale] = await Promise.all([
    store.mutate(roomKey, { type: "review", id: item.id, reviewStatus: "needs_review", expectedRevision: item.revision }),
    store.applyAutomatic(roomKey, { id: item.id, text: "오래된 추출 결과", category: "event", source, expectedRevision: item.revision })
  ]);
  assert.equal(stale.changed, false);
  assert.equal(stale.reason, "stale");
  assert.deepEqual(stale.room, reviewed.room);
  const refreshed = await store.applyAutomatic(roomKey, { id: item.id, text: "새 출처로 추출한 사건", category: "situation",
    source: { ...source, version: 3 }, expectedRevision: reviewed.room.items[0].revision, reviewStatus: "accepted" });
  assert.equal(refreshed.changed, true);
  assert.equal(refreshed.room.items[0].reviewStatus, "pending");
  assert.equal(refreshed.room.items[0].category, "situation");
});

test("a stale review cannot approve a candidate updated earlier in the queue", async () => {
  const fixture = storageFixture(), store = storeFor(fixture);
  const added = await store.applyAutomatic(roomKey, { text: "처음 추출한 사건", category: "event", source });
  const item = added.room.items[0];
  const [automatic, review] = await Promise.allSettled([
    store.applyAutomatic(roomKey, { id: item.id, text: "바뀐 사건", category: "event", source: { ...source, version: 3 }, expectedRevision: item.revision }),
    store.mutate(roomKey, { type: "review", id: item.id, reviewStatus: "accepted", expectedRevision: item.revision })
  ]);
  assert.equal(automatic.status, "fulfilled");
  assert.equal(review.status, "rejected");
  const current = await store.get(roomKey);
  assert.deepEqual(current, automatic.value.room);
  assert.equal(current.items[0].reviewStatus, "pending");
  assert.equal(current.items[0].text, "바뀐 사건");
});

test("manual edits to pinned memories persist their source and survive store recreation", async () => {
  const fixture = storageFixture(), store = storeFor(fixture);
  const first = await store.mutate(roomKey, { type: "add", text: "고정 기억", category: "promise", pinned: true, source });
  const item = first.room.items[0];
  const edited = await store.mutate(roomKey, { type: "edit", id: item.id, text: "사용자가 수정한 고정 기억", category: "event", pinned: true,
    source: { ...source, version: 4, observationId: "new-observation" }, expectedRevision: item.revision });
  const restored = await storeFor(fixture).get(roomKey);
  assert.deepEqual(restored, edited.room);
  restored.items[0].text = "caller changed its copy";
  assert.equal((await store.get(roomKey)).items[0].text, "사용자가 수정한 고정 기억");
});

test("failed writes do not report success and do not poison the next queued operation", async () => {
  const fixture = storageFixture(), store = storeFor(fixture);
  fixture.control.failSet = true;
  await assert.rejects(store.mutate(roomKey, { type: "add", text: "실패할 기억", category: "event", source: null }), /STORAGE_WRITE_FAILED/);
  assert.equal(fixture.values[Core.storageKey(roomKey)], undefined);
  fixture.control.failSet = false;
  const result = await store.mutate(roomKey, { type: "add", text: "저장된 기억", category: "event", source: null });
  assert.equal(result.room.items.length, 1);
  assert.equal(result.room.items[0].text, "저장된 기억");
});

test("migration read/write failures preserve legacy data for a later retry", async () => {
  const fixture = storageFixture({ [Core.legacyStorageKey(roomKey)]: "기존 기억" }), store = storeFor(fixture);
  fixture.control.failGet = true;
  await assert.rejects(store.get(roomKey), /STORAGE_READ_FAILED/);
  fixture.control.failGet = false; fixture.control.failSet = true;
  await assert.rejects(store.get(roomKey), /STORAGE_WRITE_FAILED/);
  assert.equal(fixture.values[Core.storageKey(roomKey)], undefined);
  assert.equal(fixture.values[Core.legacyStorageKey(roomKey)], "기존 기억");
  fixture.control.failSet = false;
  assert.equal((await store.get(roomKey)).items[0].text, "기존 기억");
});

test("failed v2 migration preserves v2 and v1 exactly and retries without changing their revisions or times", async () => {
  const previous = previousRoom();
  const initial = { [Core.previousStorageKey(roomKey)]: previous, [Core.legacyStorageKey(roomKey)]: "old text" };
  const fixture = storageFixture(initial), store = storeFor(fixture);
  fixture.control.failGet = true;
  await assert.rejects(store.get(roomKey), /STORAGE_READ_FAILED/);
  fixture.control.failGet = false; fixture.control.failSet = true;
  await assert.rejects(store.get(roomKey), /STORAGE_WRITE_FAILED/);
  assert.deepEqual(fixture.values, initial);
  fixture.control.failSet = false;
  const result = await store.get(roomKey);
  assert.deepEqual(fixture.values[Core.previousStorageKey(roomKey)], previous);
  assert.equal(fixture.values[Core.legacyStorageKey(roomKey)], "old text");
  assert.equal(result.revision, previous.revision);
  assert.deepEqual(result.items, previous.items.map(item => ({ ...item, category: "uncategorized", reviewStatus: "accepted" })));
  const unpinned = result.items[1];
  const blocked = await store.applyAutomatic(roomKey, { id: unpinned.id, text: "옛 기억 덮어쓰기", category: "relationship",
    source, expectedRevision: unpinned.revision });
  assert.equal(blocked.changed, false);
  assert.equal(blocked.reason, "review_required");
  assert.deepEqual(blocked.room, result);
});

test("pending operations in one room do not block another room", { timeout: 2000 }, async () => {
  const fixture = storageFixture();
  const get = fixture.storage.get;
  let release, started;
  const blocked = new Promise(resolve => { release = resolve; });
  const observed = new Promise(resolve => { started = resolve; });
  fixture.storage.get = async keys => {
    if (keys.includes(Core.storageKey(roomKey))) { started(); await blocked; }
    return get(keys);
  };
  const store = storeFor(fixture), first = store.get(roomKey);
  await observed;
  try {
    const second = await store.mutate("https://zeta-ai.io:room-b", { type: "add", text: "다른 방", category: "situation", source: null });
    assert.equal(second.room.items[0].text, "다른 방");
  } finally { release(); }
  await first;
});

const sender = { id: "test-extension", tab: { id: 7, url: "https://zeta-ai.io/ko/rooms/room-a" },
  frameId: 13, url: "https://frame.pingpong.ai/v1/index.html" };
function worker(fixture) {
  let listener;
  const context = vm.createContext({ URL, TextEncoder, crypto: webcrypto,
    chrome: { runtime: { id: sender.id, onMessage: { addListener: value => { listener = value; } } },
      storage: { local: fixture.storage } } });
  context.importScripts = (...names) => names.forEach(name => vm.runInContext(
    fs.readFileSync(path.join(__dirname, "../extension/src", name), "utf8"), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src/background.js"), "utf8"), context);
  return { send: (message, from = sender) => new Promise(resolve => listener(message, from, resolve)) };
}

test("worker memory routes persist items and reject automatic attempts to bypass pin protection", async () => {
  const fixture = storageFixture(), first = worker(fixture);
  const added = await first.send({ type: "ZETA_MEMORY_MUTATE", roomKey,
    operation: { type: "add", text: "고정 약속", category: "promise", pinned: true, source } });
  assert.equal(added.ok, true);
  const item = added.room.items[0];
  const blocked = await first.send({ type: "ZETA_MEMORY_AUTO_UPDATE", roomKey,
    patch: { id: item.id, text: "덮어쓸 내용", category: "event", source, expectedRevision: item.revision, pinned: false, type: "edit", actor: "manual" } });
  assert.equal(blocked.ok, true);
  assert.equal(blocked.changed, false);
  assert.equal(blocked.reason, "pinned");
  assert.deepEqual(clone(blocked.room), clone(added.room));
  const restored = await worker(fixture).send({ type: "ZETA_MEMORY_GET", roomKey }, { ...sender, frameId: 0, url: sender.tab.url });
  assert.equal(restored.ok, true);
  assert.deepEqual(clone(restored.room), clone(added.room));
});

test("existing worker routes create pending candidates and persist explicit review decisions", async () => {
  const fixture = storageFixture(), first = worker(fixture);
  const added = await first.send({ type: "ZETA_MEMORY_AUTO_UPDATE", roomKey,
    patch: { text: "자동 추출 후보", category: "character", source, reviewStatus: "accepted", pinned: true } });
  assert.equal(added.ok, true);
  assert.equal(added.room.items[0].reviewStatus, "pending");
  assert.equal(added.room.items[0].pinned, false);
  const item = added.room.items[0];
  const reviewed = await first.send({ type: "ZETA_MEMORY_MUTATE", roomKey,
    operation: { type: "review", id: item.id, reviewStatus: "accepted", expectedRevision: item.revision } });
  assert.equal(reviewed.ok, true);
  const restored = await worker(fixture).send({ type: "ZETA_MEMORY_GET", roomKey });
  assert.deepEqual(clone(restored.room), clone(reviewed.room));
  const blocked = await first.send({ type: "ZETA_MEMORY_AUTO_UPDATE", roomKey,
    patch: { id: item.id, text: "승인 후 덮어쓰기", category: "situation", source, expectedRevision: reviewed.room.items[0].revision,
      reviewStatus: "pending", actor: "manual", type: "review" } });
  assert.equal(blocked.ok, true);
  assert.equal(blocked.changed, false);
  assert.equal(blocked.reason, "review_required");
  assert.deepEqual(clone(blocked.room), clone(reviewed.room));
});

test("foreign senders cannot read, edit or automatically update memories", async () => {
  const fixture = storageFixture(), instance = worker(fixture);
  for (const type of ["ZETA_MEMORY_GET", "ZETA_MEMORY_MUTATE", "ZETA_MEMORY_AUTO_UPDATE"]) {
    for (const from of [{ ...sender, id: "other-extension" }, { ...sender, tab: undefined },
      { ...sender, url: "https://zeta-ai.io.attacker.example/" }, { ...sender, url: "http://zeta-ai.io/" }]) {
      const response = await instance.send({ type, roomKey }, from);
      assert.equal(response.ok, false);
      assert.equal("room" in response, false);
    }
  }
  assert.equal(fixture.calls.get, 0);
  assert.equal(fixture.calls.set, 0);
});

test("worker propagates malformed requests and storage errors without false success", async () => {
  const fixture = storageFixture(), instance = worker(fixture);
  assert.equal((await instance.send({ type: "ZETA_MEMORY_MUTATE", roomKey, operation: { type: "unknown" } })).ok, false);
  assert.equal((await instance.send({ type: "ZETA_MEMORY_GET", roomKey: "" })).ok, false);
  fixture.control.failSet = true;
  const response = await instance.send({ type: "ZETA_MEMORY_MUTATE", roomKey, operation: { type: "add", text: "기억", category: "event", source: null } });
  assert.equal(response.ok, false);
  assert.equal(response.error, "STORAGE_WRITE_FAILED");
  assert.equal("room" in response, false);
});
