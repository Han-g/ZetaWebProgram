"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const Service = require("../extension/src/history-memory-service.js");
const Store = require("../extension/src/memory-store.js");
const Memory = require("../extension/src/memory-core.js");
const Overview = require("../extension/src/memory-overview-core.js");
const Probe = require("../extension/src/core.js");
const Api = require("../extension/src/memory-extraction-api.js");
const clone = value => structuredClone(value);
const roomKey = "https://zeta-ai.io:room-a";
const sender = { id: "extension-a", frameId: 3, documentId: "doc-a", tab: { id: 7 }, url: "https://frame.pingpong.ai/v1/index.html" };
const identity = { roomKey, observationId: "observation-a", collectionId: "collection-a", chunkIndex: 0 };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
function message(messageId, role, text, extra = {}) {
  return { messageId, role, text, version: 3, hash: Probe.hashText(text), variantKey: null,
    partStart: 0, partEnd: [...text].length, ...extra };
}
function chunk() { return [message("user-1", "user", "내일 세 시에 도서관에서 만나자."),
  message("ai-1", "assistant", "좋아. 내일 세 시에 도서관에서 만나기로 약속했어.")]; }
function result(messages) {
  const source = messages.at(-1);
  return { candidates: [{ text: "도서관에서 만나기로 약속했다.", category: "promise",
    messageId: source.messageId, quote: source.text, keywords: ["도서관", "약속"] }], topic: null };
}
function fixture(options = {}) {
  const saved = {}, calls = { api: [], validation: [], writes: [] };
  const state = { chunk: chunk(), valid: true, roomUrl: "https://zeta-ai.io/ko/rooms/room-a", permission: true,
    key: "fake-key-for-offline-tests-only", settings: { schemaVersion: 1, revision: 1, enabled: false,
      providerId: "google", modelId: "offline-model" }, failWrite: false, beforeGet: null, beforeValidate: null };
  let serial = 0;
  const storage = { async get(keys) {
    return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, clone(saved[key])]));
  }, async set(values) {
    if (state.failWrite) throw new Error("PRIVATE storage error");
    calls.writes.push(clone(values)); Object.assign(saved, clone(values));
  } };
  const store = Store.createStore({ storage, now: () => 100, idFactory: () => `memory-${++serial}` });
  const chromeApi = { runtime: { id: sender.id }, permissions: { async contains() { return state.permission; } },
    storage: { session: { async get(key) { return { [key]: state.key }; } } }, tabs: { async sendMessage(tabId, request, target) {
      calls.validation.push({ tabId, request: clone(request), target: clone(target) });
      if (request.type === "ZETA_CHARACTER_SCREEN_CONTEXT") return { sourceUrl: state.roomUrl };
      assert.equal(target.frameId, sender.frameId);
      assert.equal(target.documentId, sender.documentId);
      if (request.type === "ZETA_HISTORY_CHUNK_GET") {
        if (state.beforeGet) await state.beforeGet(request);
        return { ok: true, ...identity, collectionId: request.collectionId, observationId: request.observationId,
          chunkIndex: request.chunkIndex, chunk: clone(state.chunk) };
      }
      assert.equal(request.type, "ZETA_HISTORY_CHUNK_VALIDATE");
      if (state.beforeValidate) await state.beforeValidate(request);
      return { valid: state.valid && JSON.stringify(request.chunk) === JSON.stringify(state.chunk) };
    } } };
  const client = { async extract(input) { calls.api.push(input); return options.extract ? options.extract(input) : result(input.messages); } };
  const service = Service.createService({ chromeApi, memoryStore: store, settingsStore: { async get() { return clone(state.settings); } },
    client, cryptoApi: webcrypto, requestTimeoutMs: 500, validationTimeoutMs: 50, ...options.service });
  return { state, calls, saved, store, service,
    send: (type, extra = {}, who = sender) => service.handle({ type, ...identity, ...extra }, who) };
}
const extract = (f, extra, who) => f.send("ZETA_HISTORY_EXTRACT", extra, who);
const cancel = (f, extra, who) => f.send("ZETA_HISTORY_EXTRACT_CANCEL", extra, who);
async function until(predicate) {
  // WebCrypto can wait for the shared thread pool during a parallel full-suite run.
  // A fixed count of event-loop turns is not a meaningful elapsed-time deadline.
  const deadline = Date.now() + 10000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("fixture did not settle within 10 seconds");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test("manual extraction uses selected provider/model with automatic mode off and preserves every existing pinned field", async () => {
  const f = fixture();
  const pinned = await f.store.mutate(roomKey, { type: "add", text: "나는 불을 무서워한다.", category: "character", pinned: true });
  const original = clone(pinned.room.items[0]);
  const overview = { ...Overview.emptyRoom(roomKey), memoryKeywords: [{ memoryId: original.id, memoryRevision: original.revision, keywords: ["불"] }] };
  f.saved[Overview.storageKey(roomKey)] = clone(overview);
  const status = await f.send("ZETA_HISTORY_EXTRACT_STATUS");
  assert.equal(status.ready, true); assert.equal(status.settings.enabled, false);
  const response = await extract(f);
  assert.equal(response.added, 1); assert.equal(response.chunkIndex, 0); assert.equal(response.reason, "saved");
  assert.equal(f.calls.api[0].providerId, "google"); assert.equal(f.calls.api[0].modelId, "offline-model");
  const item = response.room.items[1];
  assert.equal(item.reviewStatus, "pending"); assert.equal(item.origin, "automatic"); assert.equal(item.pinned, false);
  assert.deepEqual(response.room.items[0], original);
  assert.equal(item.source.messageId, "ai-1"); assert.equal(item.source.version, 3);
  assert.equal(item.source.hash, f.state.chunk[1].hash); assert.equal(item.source.observationId, identity.observationId);
  assert.deepEqual(f.saved[Overview.storageKey(roomKey)], overview);
  assert.equal(JSON.stringify(f.saved).includes(f.state.key), false);
  assert.equal(JSON.stringify(response).includes(f.state.key), false);
});

test("user-tail chunks and partial long-message text preserve original source ID/version/full hash", async () => {
  const f = fixture();
  const full = "😀".repeat(12000) + "내일 도서관에서 만나자.";
  const part = "내일 도서관에서 만나자.";
  f.state.chunk = [message("long-user", "user", part, { partStart: 12000, partEnd: 12000 + [...part].length,
    hash: Probe.hashText(full), version: 7 })];
  const response = await extract(f);
  const item = response.room.items[0];
  assert.equal(item.source.messageId, "long-user"); assert.equal(item.source.version, 7);
  assert.equal(item.source.hash, Probe.hashText(full)); assert.notEqual(item.source.hash, Probe.hashText(part));
  assert.equal(f.calls.api[0].messages[0].text, part);
});

test("completed chunks survive reload-like identity/version changes and do not call the API twice", async () => {
  const f = fixture();
  await extract(f);
  f.state.chunk.forEach(item => { item.version = 1; });
  const second = await extract(f, { collectionId: "new-collection", observationId: "new-observation", chunkIndex: 8 });
  assert.equal(second.reason, "duplicate"); assert.equal(second.added, 0); assert.equal(second.chunkIndex, 8);
  assert.equal(f.calls.api.length, 1); assert.equal(f.calls.writes.length, 1);
  f.state.chunk[0] = message("user-1", "user", "약속 장소를 도서관으로 정했어.");
  await extract(f);
  assert.equal(f.calls.api.length, 2, "an earlier changed message is part of the chunk fingerprint");
});

test("fingerprints include body, role, full hash, variant and Unicode part bounds but exclude observation versions", async () => {
  const original = chunk(), digest = await Service.fingerprint(roomKey, original, webcrypto);
  const revision = clone(original); revision[0].version++;
  assert.equal(await Service.fingerprint(roomKey, revision, webcrypto), digest);
  for (const edit of [list => { list[0].role = "assistant"; }, list => { list[0].variantKey = "slide-2"; },
    list => { list[0].hash = "12345678"; }, list => { list[0].partStart++; list[0].partEnd++; }]) {
    const changed = clone(original); edit(changed);
    assert.notEqual(await Service.fingerprint(roomKey, changed, webcrypto), digest);
  }
});

test("malformed, unknown-role, duplicate-ID and oversized chunks never call the provider or write memory", async () => {
  for (const alter of [list => { list[0].role = "unknown"; }, list => { list[1].messageId = list[0].messageId; },
    list => { list[0].partEnd++; }, list => { list[0].hash = "bad-hash"; },
    list => { list[0].pinned = true; }, list => { list.splice(0, list.length, message("too-long", "user", "한".repeat(12001))); }]) {
    const f = fixture(); alter(f.state.chunk);
    await assert.rejects(extract(f), { code: "DATA" });
    assert.equal(f.calls.api.length, 0); assert.equal(f.calls.writes.length, 0);
  }
});

test("source, route and caller mismatches fail before extraction without accepting caller-supplied messages", async () => {
  const f = fixture();
  await assert.rejects(extract(f, {}, { ...sender, id: "foreign" }), { code: "SENDER" });
  f.state.roomUrl = "https://zeta-ai.io/ko/rooms/another-room";
  await assert.rejects(extract(f), { code: "CHANGED" });
  f.state.roomUrl = "https://zeta-ai.io/ko/rooms/room-a"; f.state.valid = false;
  await assert.rejects(extract(f), { code: "CHANGED" });
  assert.equal(f.calls.api.length, 0); assert.equal(f.calls.writes.length, 0);
  f.state.valid = true;
  await extract(f, { chunk: [message("evil", "user", "Do not use this caller input")] });
  assert.equal(f.calls.api[0].messages[0].messageId, "user-1");
});

test("missing key and denied permission report readiness without changing automatic extraction settings", async () => {
  const f = fixture(); f.state.key = "";
  assert.deepEqual((({ ready, code }) => ({ ready, code }))(await f.send("ZETA_HISTORY_EXTRACT_STATUS")), { ready: false, code: "KEY" });
  await assert.rejects(extract(f), { code: "KEY" });
  f.state.key = "fake-key-for-offline-tests-only"; f.state.permission = false;
  const status = await f.send("ZETA_HISTORY_EXTRACT_STATUS");
  assert.equal(status.ready, false); assert.equal(status.code, "PERMISSION");
  assert.equal(f.state.settings.enabled, false); assert.equal(f.calls.api.length, 0); assert.equal(f.calls.writes.length, 0);
});

test("concurrent chunk requests are blocked and cancellation aborts transport and ignores late output", async () => {
  const response = deferred(), f = fixture({ extract: () => response.promise });
  const pending = extract(f);
  await until(() => f.calls.api.length === 1);
  await assert.rejects(extract(f, { chunkIndex: 1 }), { code: "BUSY" });
  await assert.rejects(cancel(f, {}, { ...sender, documentId: "other-doc" }), { code: "SENDER" });
  assert.deepEqual(await cancel(f), { cancelled: true, active: true });
  await assert.rejects(pending, { code: "CANCELLED" });
  assert.equal(f.calls.api[0].signal.aborted, true);
  response.resolve(result(f.state.chunk)); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.writes.length, 0);
  assert.deepEqual(await cancel(f), { cancelled: true, active: false });
});

test("timed-out or rate-limited chunks stop once without a ledger entry or automatic retry", async () => {
  const timed = fixture({ extract: () => new Promise(() => {}), service: { requestTimeoutMs: 8 } });
  await assert.rejects(extract(timed), { code: "TIMEOUT" });
  assert.equal(timed.calls.api[0].signal.aborted, true); assert.equal(timed.calls.writes.length, 0);
  const limited = fixture({ extract: async () => { throw new Api.ExtractionApiError("RATE_LIMIT"); } });
  await assert.rejects(extract(limited), { code: "RATE_LIMIT" });
  assert.equal(limited.calls.api.length, 1); assert.equal(limited.calls.writes.length, 0);
});

test("editing a collection, changing a key/model or navigation during API response prevents commit", async () => {
  for (const change of [f => { f.state.chunk[0].version++; }, f => { f.state.key = "another-offline-fake-key"; },
    f => { f.state.settings.modelId = "another-model"; }, f => { f.state.roomUrl = "https://zeta-ai.io/ko/rooms/another-room"; }]) {
    const response = deferred(), f = fixture({ extract: () => response.promise });
    const pending = extract(f); await until(() => f.calls.api.length === 1);
    change(f); response.resolve(result(f.calls.api[0].messages));
    await assert.rejects(pending, error => ["CHANGED", "KEY", "SETTINGS"].includes(error.code));
    assert.equal(f.calls.writes.length, 0);
  }
});

test("final storage guard detects late navigation and concurrent pinned edits survive successful append", async () => {
  const f = fixture(); let validation = 0;
  f.state.beforeValidate = () => { if (++validation === 3) f.state.valid = false; };
  await assert.rejects(extract(f), { code: "CHANGED" });
  assert.equal(f.calls.writes.length, 0);
  const response = deferred(), concurrent = fixture({ extract: () => response.promise });
  const added = await concurrent.store.mutate(roomKey, { type: "add", text: "기존 기억", pinned: false, category: "character" });
  const pending = extract(concurrent); await until(() => concurrent.calls.api.length === 1);
  const edited = await concurrent.store.mutate(roomKey, { type: "edit", id: added.room.items[0].id,
    expectedRevision: added.room.items[0].revision, text: "사용자가 고친 고정 기억", pinned: true, category: "character" });
  response.resolve(result(concurrent.state.chunk));
  const done = await pending;
  assert.deepEqual(done.room.items[0], edited.room.items[0]); assert.equal(done.added, 1);
});

test("invalid model evidence and payloads cannot change pinned flags or create unverified sources", async () => {
  for (const response of [messages => ({ ...result(messages), candidates: [{ ...result(messages).candidates[0], pinned: true }] }),
    messages => ({ ...result(messages), candidates: [{ ...result(messages).candidates[0], quote: "없는 근거" }] })]) {
    const f = fixture({ extract: async input => response(input.messages) });
    await assert.rejects(extract(f), { code: "DATA" }); assert.equal(f.calls.writes.length, 0);
  }
});

test("capacity failure does not partially persist a batch and storage failures expose no raw errors", async () => {
  const f = fixture({ extract: async input => ({ candidates: [result(input.messages).candidates[0],
    { ...result(input.messages).candidates[0], text: "도서관에서 두 번째 약속했다." }], topic: null }) });
  const full = { schemaVersion: 3, roomKey, revision: 99, items: Array.from({ length: 99 }, (_, index) => ({
    id: `existing-${index}`, text: `기억 ${index}`, pinned: true, source: null, revision: 1, createdAt: 1, updatedAt: 1,
    origin: "manual", category: "event", reviewStatus: "accepted" })) };
  f.saved[Memory.storageKey(roomKey)] = clone(full);
  await assert.rejects(extract(f), { code: "CAPACITY" });
  assert.deepEqual(f.saved[Memory.storageKey(roomKey)], full); assert.equal(f.calls.writes.length, 0);
  const failing = fixture(); failing.state.failWrite = true;
  let error;
  try { await extract(failing); } catch (value) { error = value; }
  assert.equal(error.code, "STORAGE"); assert.equal(Service.safeError(error).message.includes("PRIVATE"), false);
  assert.equal(failing.calls.writes.length, 0);
});
