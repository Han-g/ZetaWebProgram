"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Controller = require("../extension/src/history-controller.js");
const History = require("../extension/src/history-core.js");
const Probe = require("../extension/src/core.js");
const roomKey = "https://zeta-ai.io:history-controller-room", observationId = "observation-1";
const clone = value => structuredClone(value);
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const messages = (count = 25) => Array.from({ length: count }, (_, index) => {
  const text = `대화 ${index} · 도서관에서 만날 약속`;
  return { messageId: `message-${index}`, role: index % 2 ? "assistant" : "user", text, version: 1,
    hash: Probe.hashText(text), variantKey: null };
});
function archive(identity, items = messages(), options = {}) {
  const capture = History.createCapture({ ...identity, startedAt: 100 });
  capture.addBatch(items, { unreadableRows: options.unreadableRows || 0 });
  return capture.finish({ status: options.status || "complete", reason: options.status === "partial" ? "첫 대화 확인 필요" : "처음과 끝 확인",
    startEvidence: options.status === "partial" ? null : { kind: "explicit-start-marker", messageId: items[0].messageId },
    endEvidence: { kind: "observed-latest-position", messageId: items.at(-1).messageId }, topReached: true });
}
function fixture(options = {}) {
  let controller, serial = 0;
  const state = { context: { roomKey, observationId, ready: true }, collected: null,
    mounted: null, apiReady: true, collect: null, extract: null, export: null, status: null,
    items: options.items || messages(), archiveOptions: options.archiveOptions || {} };
  const calls = { requests: [], exports: [], saved: [], views: [], starts: 0, collections: [] };
  const getIdentity = () => state.collected && ({ roomKey: state.collected.roomKey,
    observationId: state.collected.observationId, collectionId: state.collected.collectionId });
  controller = Controller.createController({ getContext: () => clone(state.context),
    newId: () => `collection-${++serial}`,
    createCollector(input) { return { async collect({ signal }) {
      const identity = input.getContext(); calls.collections.push({ identity, signal });
      input.onProgress({ messages: 5, duplicates: 2, reason: "과거 대화 읽는 중" });
      state.collected = archive(identity, state.items, state.archiveOptions);
      return state.collect ? state.collect({ signal, identity, value: clone(state.collected) }) : clone(state.collected);
    } }; },
    readMounted: () => state.mounted || { busy: false, unreadableRows: 0, messages: clone(state.collected?.messages.slice(-3) || []) },
    async request(type, payload) {
      calls.requests.push({ type, payload: clone(payload) });
      if (type === "ZETA_HISTORY_EXTRACT_STATUS") return state.status ? state.status() : { ready: state.apiReady,
        settings: { providerId: "google", modelId: "offline-model" }, reason: state.apiReady ? "" : "API 키 필요" };
      if (type === "ZETA_HISTORY_EXTRACT_CANCEL") return { cancelled: true };
      assert.equal(type, "ZETA_HISTORY_EXTRACT");
      const source = controller.receive({ type: "ZETA_HISTORY_CHUNK_GET", ...payload });
      assert.equal(source.ok, true, "only the current extraction index exposes a source chunk");
      assert.equal(controller.receive({ type: "ZETA_HISTORY_CHUNK_VALIDATE", ...payload, chunk: source.chunk }).valid, true);
      return state.extract ? state.extract(payload, source) : { room: { roomKey }, added: 1, reason: "saved", chunkIndex: payload.chunkIndex };
    },
    async exportArchive(identity, value) { calls.exports.push({ identity: clone(identity), archive: clone(value) });
      return state.export ? state.export(identity, value) : { state: "complete", filename: "archive.json" }; },
    onView: view => calls.views.push(clone(view)), onSaved: room => calls.saved.push(clone(room)), onStart: () => { calls.starts++; }
  });
  return { state, calls, controller, identity: getIdentity, view: () => calls.views.at(-1),
    extracts: () => calls.requests.filter(call => call.type === "ZETA_HISTORY_EXTRACT") };
}
async function until(predicate) {
  const deadline = Date.now() + 10000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("fixture did not settle within 10 seconds");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test("collecting creates a frozen raw archive without API extraction, supports export, and suspends automatic work", async () => {
  const f = fixture();
  assert.equal(f.controller.suspendsAutomatic(), false);
  await f.controller.collect();
  assert.equal(f.extracts().length, 0); assert.equal(f.view().messageCount, 25);
  assert.equal(f.view().chunkCount, 3); assert.equal(f.view().complete, true);
  assert.equal(f.view().canExport, true); assert.equal(f.view().canExtract, true);
  assert.equal(f.controller.suspendsAutomatic(), true);
  assert.equal(f.controller.receive({ type: "ZETA_HISTORY_CHUNK_GET", ...f.identity(), chunkIndex: 0 }).ok, false);
  const saved = await f.controller.save();
  assert.equal(saved.state, "complete"); assert.equal(f.calls.exports.length, 1);
  assert.deepEqual(f.calls.exports[0].archive.messages, f.state.items);
  assert.equal(f.extracts().length, 0); assert.equal(f.calls.saved.length, 0);
  const oldId = f.identity().collectionId;
  await f.controller.collect();
  assert.notEqual(f.identity().collectionId, oldId, "every fresh collection has a fresh identity");
});

test("partial collection exports with honest status and requires explicit beginning confirmation before extraction", async () => {
  const f = fixture({ archiveOptions: { status: "partial" } });
  await f.controller.collect();
  assert.equal(f.view().complete, false); assert.equal(f.view().canExtract, false);
  assert.equal(f.view().canConfirmBeginning, true);
  await assert.rejects(f.controller.extract(), /시작 지점/);
  await f.controller.save(); assert.equal(f.calls.exports[0].archive.completeness.status, "partial");
  f.state.mounted = { busy: false, unreadableRows: 0, topReached: true, messages: clone(f.state.collected.messages.slice(0, 3)) };
  await f.controller.confirmBeginning();
  assert.equal(f.view().complete, true); assert.equal(f.view().canExtract, true);
  const source = f.controller.receive({ type: "ZETA_HISTORY_ARCHIVE_GET", ...f.identity() });
  assert.equal(source.archive.completeness.startEvidence.kind, "user-confirmed");
  assert.equal(f.extracts().length, 0, "confirming the first message does not trigger paid requests");
});

test("unreadable or changed rows cannot be promoted from partial to complete", async () => {
  for (const kind of ["unreadableRows", "changedMessages"]) {
    const f = fixture({ archiveOptions: { status: "partial", unreadableRows: kind === "unreadableRows" ? 1 : 0 } });
    if (kind === "changedMessages") f.state.collect = async ({ value }) => { value.counts.changedMessages = 1; return value; };
    await f.controller.collect();
    assert.equal(f.view().canConfirmBeginning, false);
    f.state.mounted = { busy: false, unreadableRows: 0, topReached: true, messages: clone(f.state.collected.messages.slice(0, 3)) };
    await assert.rejects(f.controller.confirmBeginning(), /처음 대화로 확인/);
    assert.equal(f.view().complete, false);
  }
});

test("beginning confirmation requires the frozen first message to still be visible at the current top", async () => {
  const f = fixture({ archiveOptions: { status: "partial" } }); await f.controller.collect();
  await assert.rejects(f.controller.confirmBeginning(), /맨 위/);
  f.state.mounted = { busy: false, unreadableRows: 0, topReached: true, messages: clone(f.state.collected.messages.slice(-3)) };
  await assert.rejects(f.controller.confirmBeginning(), /맨 위/);
  f.state.mounted.messages = clone(f.state.collected.messages.slice(0, 3)); f.state.mounted.topReached = false;
  await assert.rejects(f.controller.confirmBeginning(), /맨 위/);
  assert.equal(f.view().complete, false);
  f.state.mounted.topReached = true; await f.controller.confirmBeginning();
  assert.equal(f.view().complete, true);
});

test("unknown speakers keep the useful chunk error after API readiness refresh and can still export raw text", async () => {
  const items = messages(3); items[1].role = "unknown";
  const f = fixture({ items }); await f.controller.collect();
  assert.equal(f.view().chunkCount, 0); assert.equal(f.view().canExtract, false); assert.equal(f.view().canExport, true);
  assert.match(f.view().extractionReason, /발화자를 구분/);
  f.state.apiReady = false; await f.controller.refreshStatus();
  assert.match(f.view().extractionReason, /발화자를 구분/);
  await f.controller.save(); assert.equal(f.calls.exports[0].archive.messages[1].role, "unknown");
});

test("sequential extraction reports duplicate skips, pending additions and only exposes the active immutable chunk", async () => {
  const f = fixture(); await f.controller.collect();
  f.state.extract = async (payload, source) => {
    assert.equal(f.controller.receive({ type: "ZETA_HISTORY_CHUNK_GET", ...payload, chunkIndex: payload.chunkIndex + 1 }).ok, false);
    const changed = clone(source.chunk); changed[0].text += "수정";
    assert.equal(f.controller.receive({ type: "ZETA_HISTORY_CHUNK_VALIDATE", ...payload, chunk: changed }).valid, false);
    return { room: { roomKey }, added: payload.chunkIndex ? 2 : 0, reason: payload.chunkIndex ? "saved" : "duplicate" };
  };
  await f.controller.extract();
  assert.deepEqual(f.extracts().map(call => call.payload.chunkIndex), [0, 1, 2]);
  assert.equal(f.view().completedChunks, 3); assert.equal(f.view().skippedChunks, 1); assert.equal(f.view().addedMemories, 4);
  assert.equal(f.calls.saved.length, 3); assert.equal(f.view().phase, "ready");
  await f.controller.extract(); assert.equal(f.extracts().length, 3, "a completed collection does not restart itself");
});

test("quota failure stops once, preserves completed progress and an explicit retry resumes the failed index", async () => {
  const f = fixture(); await f.controller.collect();
  let first = true;
  f.state.extract = async payload => {
    if (payload.chunkIndex === 1 && first) { first = false; throw new Error("요청 한도"); }
    return { room: { roomKey }, added: 1, reason: "saved" };
  };
  await f.controller.extract();
  assert.deepEqual(f.extracts().map(call => call.payload.chunkIndex), [0, 1]);
  assert.equal(f.view().phase, "error"); assert.equal(f.view().completedChunks, 1); assert.equal(f.view().addedMemories, 1);
  assert.equal(f.view().canExport, true); assert.match(f.view().status, /자동 재시도하지 않습니다/);
  await f.controller.extract();
  assert.deepEqual(f.extracts().map(call => call.payload.chunkIndex), [0, 1, 1, 2]);
  assert.equal(f.view().completedChunks, 3); assert.equal(f.view().addedMemories, 3);
});

test("cancel aborts the active request, keeps completed indices and permits explicit resume", async () => {
  const f = fixture(), reply = deferred(); await f.controller.collect();
  f.state.extract = async payload => payload.chunkIndex === 1 ? reply.promise : { room: { roomKey }, added: 1, reason: "saved" };
  const running = f.controller.extract(); await until(() => f.extracts().length === 2);
  await f.controller.cancel(); reply.reject(new Error("구간 추출 취소")); await running;
  assert.equal(f.view().phase, "cancelled"); assert.equal(f.view().completedChunks, 1);
  assert.equal(f.calls.requests.filter(call => call.type === "ZETA_HISTORY_EXTRACT_CANCEL").length, 1);
  assert.equal(f.view().canExport, true);
  f.state.extract = async () => ({ room: { roomKey }, added: 1, reason: "saved" });
  await f.controller.extract();
  assert.deepEqual(f.extracts().map(call => call.payload.chunkIndex), [0, 1, 1, 2]);
});

test("late successful commit after cancellation is counted but no next chunk starts", async () => {
  const f = fixture(), reply = deferred(); await f.controller.collect();
  f.state.extract = async () => reply.promise;
  const running = f.controller.extract(); await until(() => f.extracts().length === 1);
  await f.controller.cancel(); reply.resolve({ room: { roomKey }, added: 1, reason: "saved" }); await running;
  assert.equal(f.view().phase, "cancelled"); assert.equal(f.view().completedChunks, 1);
  assert.equal(f.extracts().length, 1); assert.equal(f.calls.saved.length, 1);
});

test("same-room source edits, new messages, busy state and observation changes reject archive and chunk validation", async () => {
  const f = fixture(); await f.controller.collect();
  const original = clone(f.state.collected.messages.slice(-3));
  for (const mounted of [{ messages: [...original, ...messages(1).map(item => ({ ...item, messageId: "new-latest" }))] },
    { messages: original.map((item, index) => index ? item : { ...item, text: "edited", hash: Probe.hashText("edited") }) },
    { messages: original, busy: true }, { messages: original, unreadableRows: 1 }]) {
    f.state.mounted = { busy: false, unreadableRows: 0, ...mounted };
    assert.equal(f.controller.receive({ type: "ZETA_HISTORY_ARCHIVE_VALIDATE", ...f.identity() }).valid, false);
    await assert.rejects(f.controller.save(), /바뀌었습니다/);
  }
  f.state.mounted = null; f.state.context.observationId = "new-session";
  assert.equal(f.controller.receive({ type: "ZETA_HISTORY_ARCHIVE_VALIDATE", ...f.identity() }).valid, false);
  assert.equal(f.calls.exports.length, 0);
});

test("A to B to A invalidation discards late collection, extraction and status completions", async () => {
  const f = fixture(), collected = deferred();
  f.state.collect = () => collected.promise;
  const collecting = f.controller.collect(); await until(() => !!f.state.collected);
  const original = clone(f.state.collected);
  f.state.context.roomKey = "https://zeta-ai.io:room-b"; f.controller.invalidate();
  f.state.context.roomKey = roomKey; f.controller.invalidate();
  collected.resolve(original); await collecting;
  assert.equal(f.view().phase, "idle"); assert.equal(f.view().messageCount, 0); assert.equal(f.controller.suspendsAutomatic(), false);
  f.state.collect = null; await f.controller.collect();
  const reply = deferred(); f.state.extract = () => reply.promise;
  const extracting = f.controller.extract(); await until(() => f.extracts().length === 1);
  f.state.context.roomKey = "https://zeta-ai.io:room-b"; f.controller.invalidate();
  f.state.context.roomKey = roomKey; f.controller.invalidate();
  reply.resolve({ room: { roomKey }, added: 3, reason: "saved" }); await extracting;
  assert.equal(f.calls.saved.length, 0); assert.equal(f.view().completedChunks, 0);
  const status = deferred(); f.state.status = () => status.promise;
  const refreshing = f.controller.refreshStatus(); f.controller.invalidate("new session");
  status.resolve({ ready: true, settings: { providerId: "google", modelId: "stale-model" } }); await refreshing;
  assert.equal(f.view().status, "new session"); assert.equal(f.view().extractionReason, "");
});

test("cancelled collection preserves its partial raw archive and duplicate actions cannot overlap", async () => {
  const f = fixture({ archiveOptions: { status: "partial" } }), result = deferred();
  f.state.collect = ({ signal, value }) => { signal.addEventListener("abort", () => result.resolve({ ...value,
    completeness: { ...value.completeness, status: "cancelled", reason: "사용자 중단" } })); return result.promise; };
  const first = f.controller.collect(); await until(() => f.calls.collections.length === 1);
  await assert.rejects(f.controller.collect(), /현재 방의 연결/);
  await f.controller.cancel(); await first;
  assert.equal(f.view().phase, "cancelled"); assert.equal(f.view().messageCount, 25);
  assert.equal(f.view().canExport, true); assert.equal(f.view().canConfirmBeginning, false);
  assert.equal(f.view().canExtract, false); assert.equal(f.controller.suspendsAutomatic(), true);
});

test("partial snapshots with unreadable or changed rows remain exportable while live confirmation and extraction stay blocked", async () => {
  for (const kind of ["unreadableRows", "changedMessages"]) {
    const f = fixture({ archiveOptions: { status: "partial", unreadableRows: kind === "unreadableRows" ? 1 : 0 } });
    if (kind === "changedMessages") f.state.collect = async ({ value }) => { value.counts.changedMessages = 1; return value; };
    await f.controller.collect();
    const first = clone(f.state.collected.messages[0]); first.text = "새로 바뀐 본문"; first.hash = Probe.hashText(first.text);
    f.state.mounted = { busy: true, unreadableRows: 1, messages: [first] };
    f.state.context.ready = false;
    assert.equal(f.controller.receive({ type: "ZETA_HISTORY_ARCHIVE_GET", ...f.identity() }).ok, true);
    assert.equal(f.controller.receive({ type: "ZETA_HISTORY_ARCHIVE_VALIDATE", ...f.identity() }).valid, true);
    await f.controller.save();
    const saved = f.calls.exports[0].archive;
    assert.equal(saved.completeness.status, "partial"); assert.equal(saved.counts[kind], 1);
    assert.notEqual(saved.messages[0].text, first.text); assert.equal(saved.collectedAt, new Date(100).toISOString());
    await assert.rejects(f.controller.confirmBeginning(), /바뀌었습니다/);
    await assert.rejects(f.controller.extract(), /시작 지점/);
    assert.equal(f.controller.receive({ type: "ZETA_HISTORY_CHUNK_GET", ...f.identity(), chunkIndex: 0 }).ok, false);
    f.state.context.roomKey = "https://zeta-ai.io:another-room";
    assert.equal(f.controller.receive({ type: "ZETA_HISTORY_ARCHIVE_GET", ...f.identity() }).ok, false);
    await assert.rejects(f.controller.save(), /바뀌었습니다/);
    f.state.context.roomKey = roomKey; f.state.context.observationId = "another-session";
    await assert.rejects(f.controller.save(), /바뀌었습니다/);
    assert.equal(f.calls.exports.length, 1);
  }
});
