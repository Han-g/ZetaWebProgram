"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const History = require("../extension/src/history-core.js"), Probe = require("../extension/src/core.js");
const Memory = require("../extension/src/memory-core.js"), Store = require("../extension/src/memory-store.js");
const Settings = require("../extension/src/memory-extraction-core.js"), Keys = require("../extension/src/image-settings-core.js");
const Export = require("../extension/src/export-core.js");
const clone = value => structuredClone(value);
const extensionId = "history-worker-test", roomKey = "https://zeta-ai.io:history-worker-room";
const identity = { roomKey, observationId: "history-observation", collectionId: "history-collection" };
const sourceUrl = "https://zeta-ai.io/ko/rooms/history-worker-room";
const sender = { id: extensionId, frameId: 4, documentId: "chat-document", tab: { id: 11 }, url: "https://frame.pingpong.ai/v1/index.html" };
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
function sourceArchive({ partial = false, large = false } = {}) {
  const items = Array.from({ length: large ? 1 : 25 }, (_, index) => {
    const text = large ? "원".repeat(400000) : `메시지 ${index} · 다음 만남은 도서관이다.`;
    return { messageId: `message-${index}`, role: index % 2 ? "assistant" : "user", text,
      version: 1, hash: Probe.hashText(text), variantKey: null };
  });
  const capture = History.createCapture({ ...identity, startedAt: 100 }); capture.addBatch(items);
  return capture.finish({ status: partial ? "partial" : "complete", reason: partial ? "첫 대화 확인 필요" : "시작 경계 확인",
    topReached: true, startEvidence: partial ? null : { kind: "explicit-start-marker", messageId: items[0].messageId },
    endEvidence: { kind: "observed-latest-position", messageId: items.at(-1).messageId } });
}
function fixture(options = {}) {
  let listener;
  const pinned = { id: "fixed", text: "지우는 의사다.", pinned: true, source: null, revision: 4,
    createdAt: 10, updatedAt: 30, origin: "manual", category: "character", reviewStatus: "accepted" };
  const values = { [Memory.storageKey(roomKey)]: { schemaVersion: 3, roomKey, revision: 4, items: [clone(pinned)] },
    [Settings.SETTINGS_KEY]: { schemaVersion: 1, revision: 1, enabled: false, providerId: "google", modelId: "offline-history-model" },
    "unrelated.secret": "PRIVATE-UNRELATED-CREDENTIAL" };
  if (options.settings) values[Export.SETTINGS_KEY] = clone(options.settings);
  const controls = { archive: sourceArchive(options), route: sourceUrl, observationId: identity.observationId,
    documentId: sender.documentId, archiveValid: true, chunkValid: true, hasPermission: true,
    apiKey: "fake-api-key-for-offline-history-tests", status: 200, failWrite: false, failDownload: false,
    downloadId: 37, onTab: null, onFetch: null };
  const calls = { reads: [], writes: [], sessionReads: [], downloads: [], tabs: [], network: [] };
  const chrome = { runtime: { id: extensionId, getManifest: () => ({ version: "0.21.0" }), onMessage: { addListener(fn) { listener = fn; } } },
    storage: { local: { async get(input) { const keys = Array.isArray(input) ? input : [input]; calls.reads.push([...keys]);
      assert.ok(keys.every(key => typeof key === "string"));
      return Object.fromEntries(keys.map(key => [key, clone(values[key])])); },
    async set(input) { if (controls.failWrite) throw new Error("PRIVATE storage failure"); calls.writes.push(clone(input)); Object.assign(values, clone(input)); },
    async remove() { throw new Error("History must never delete memory"); } }, session: {
      async get(key) { calls.sessionReads.push(key); assert.equal(key, Keys.keyStorageKey("google")); return { [key]: controls.apiKey }; },
      async set() { throw new Error("History must never store API credentials"); }, async remove() { throw new Error("History must never remove credentials"); }
    } },
    permissions: { async contains() { return controls.hasPermission; } },
    tabs: { async sendMessage(tabId, request, target) {
      calls.tabs.push(clone({ tabId, request, target }));
      if (controls.onTab) await controls.onTab(request);
      assert.equal(tabId, sender.tab.id);
      if (request.type === "ZETA_CHARACTER_SCREEN_CONTEXT") { assert.deepEqual(clone(target), { frameId: 0 }); return { sourceUrl: controls.route }; }
      assert.equal(target.frameId, sender.frameId);
      if (target.documentId !== controls.documentId) throw new Error("PRIVATE old document");
      if (request.type === "ZETA_MEMORY_TRANSFER_CURRENT") return { roomKey, observationId: controls.observationId };
      if (request.type === "ZETA_HISTORY_ARCHIVE_GET") return { ok: true, archive: clone(controls.archive) };
      if (request.type === "ZETA_HISTORY_ARCHIVE_VALIDATE") return { valid: controls.archiveValid
        && request.collectionId === controls.archive.collectionId && request.observationId === controls.observationId };
      if (request.type === "ZETA_HISTORY_CHUNK_GET") return { ok: true, ...identity,
        observationId: controls.observationId, collectionId: controls.archive.collectionId, chunkIndex: request.chunkIndex,
        chunk: clone(History.buildChunks(controls.archive)[request.chunkIndex]) };
      assert.equal(request.type, "ZETA_HISTORY_CHUNK_VALIDATE");
      return { valid: controls.chunkValid && request.collectionId === controls.archive.collectionId
        && request.observationId === controls.observationId
        && JSON.stringify(request.chunk) === JSON.stringify(History.buildChunks(controls.archive)[request.chunkIndex]) };
    } },
    downloads: { async download(input) { if (controls.failDownload) throw new Error("PRIVATE download error"); calls.downloads.push(clone(input)); return controls.downloadId; } }
  };
  const context = vm.createContext({ chrome, URL, URLSearchParams, TextEncoder, crypto: webcrypto, AbortController,
    setTimeout, clearTimeout, async fetch(url, request) {
      const wire = JSON.parse(request.body), input = JSON.parse(wire.contents[0].parts[0].text);
      calls.network.push({ url, request, input });
      if (controls.onFetch) await controls.onFetch();
      if (controls.status !== 200) return { ok: false, status: controls.status };
      const last = input.messages.at(-1);
      const result = { candidates: [{ text: `핵심 기억: ${last.text}`, category: "event", messageId: last.messageId,
        quote: last.text, keywords: [] }], topic: null };
      return { ok: true, async json() { return { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(result) }] } }] }; } };
    } });
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src", file), "utf8"), context, { filename: file }));
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src/background.js"), "utf8"), context, { filename: "background.js" });
  return { pinned, values, calls, controls, send(type, extra = {}, who = sender) {
    return new Promise((resolve, reject) => {
      try {
        const waiting = listener({ type, ...identity, ...clone(extra) }, clone(who), response => resolve(clone(response)));
        assert.equal(waiting, true, `${type} did not reach an async worker route`);
      } catch (error) { reject(error); }
    });
  } };
}
function downloaded(f) { const url = f.calls.downloads.at(-1).url; return JSON.parse(decodeURIComponent(url.slice(url.indexOf(",") + 1))); }
async function until(predicate) {
  const deadline = Date.now() + 10000;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("fixture did not settle within 10 seconds");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

test("actual worker exports trusted complete raw archive at configured location without API, keys, or memory writes", async () => {
  const f = fixture({ settings: { folder: "ZetaWebProgram/history", saveAs: false } });
  const response = await f.send("ZETA_HISTORY_EXPORT", { archive: { malicious: "caller data must be ignored" } });
  assert.equal(response.ok, true); assert.equal(response.download.state, "in_progress");
  assert.match(f.calls.downloads[0].filename, /^ZetaWebProgram\/history\/zeta-chat-archive-/);
  assert.equal(f.calls.downloads[0].saveAs, false); assert.equal(f.calls.downloads[0].conflictAction, "uniquify");
  assert.deepEqual(downloaded(f), f.controls.archive);
  assert.equal(f.calls.network.length, 0); assert.equal(f.calls.sessionReads.length, 0); assert.equal(f.calls.writes.length, 0);
  assert.ok(f.calls.reads.flat().every(key => key === Export.SETTINGS_KEY));
});

test("partial archives retain their incomplete status and raw exports can exceed the memory JSON limit", async () => {
  const partial = fixture({ partial: true }); await partial.send("ZETA_HISTORY_EXPORT");
  assert.match(partial.calls.downloads[0].filename, /zeta-chat-partial-/);
  assert.equal(downloaded(partial).completeness.status, "partial");
  const large = fixture({ large: true }), response = await large.send("ZETA_HISTORY_EXPORT");
  assert.equal(response.ok, true); assert.ok(new TextEncoder().encode(JSON.stringify(large.controls.archive)).length > 1024 * 1024);
  assert.equal(downloaded(large).messages[0].text.length, 400000);
  assert.equal(large.calls.network.length, 0); assert.equal(large.calls.writes.length, 0);
});

test("worker export rejects stale collections, sessions, documents, wrong routes and final validation failure", async () => {
  for (const change of [f => { f.controls.archive.collectionId = "another-collection"; },
    f => { f.controls.observationId = "another-observation"; }, f => { f.controls.documentId = "another-document"; },
    f => { f.controls.route = "https://zeta-ai.io/ko/rooms/another-room"; }, f => { f.controls.archiveValid = false; }]) {
    const f = fixture(); change(f);
    const response = await f.send("ZETA_HISTORY_EXPORT");
    assert.equal(response.ok, false); assert.equal(response.code, "CHANGED");
    assert.equal(f.calls.downloads.length, 0); assert.equal(f.calls.writes.length, 0); assert.equal(f.calls.network.length, 0);
  }
});

test("all history worker routes reject foreign senders and never expose raw browser errors", async () => {
  const f = fixture();
  for (const type of ["ZETA_HISTORY_EXPORT", "ZETA_HISTORY_EXTRACT_STATUS", "ZETA_HISTORY_EXTRACT", "ZETA_HISTORY_EXTRACT_CANCEL"]) {
    const response = await f.send(type, { chunkIndex: 0 }, { ...sender, id: "foreign-extension" });
    assert.equal(response.ok, false); assert.equal(response.code, "SENDER");
    assert.doesNotMatch(response.error, /PRIVATE|fake-api-key/);
  }
  assert.equal(f.calls.reads.length, 0); assert.equal(f.calls.network.length, 0); assert.equal(f.calls.writes.length, 0);
});

test("download errors and invalid IDs cannot report raw JSON saved", async () => {
  for (const change of [f => { f.controls.failDownload = true; }, f => { f.controls.downloadId = undefined; }]) {
    const f = fixture(); change(f);
    const response = await f.send("ZETA_HISTORY_EXPORT");
    assert.equal(response.ok, false); assert.equal(response.code, "DOWNLOAD");
    assert.doesNotMatch(response.error, /PRIVATE/); assert.equal(f.calls.writes.length, 0);
  }
});

test("actual worker routes manual chunk extraction through configured Gemini model and preserves pinned memory", async () => {
  const f = fixture();
  const status = await f.send("ZETA_HISTORY_EXTRACT_STATUS");
  assert.equal(status.ready, true); assert.equal(status.settings.enabled, false);
  for (let chunkIndex = 0; chunkIndex < 3; chunkIndex++) {
    const result = await f.send("ZETA_HISTORY_EXTRACT", { chunkIndex });
    assert.equal(result.ok, true); assert.equal(result.added, 1); assert.equal(result.chunkIndex, chunkIndex);
  }
  assert.equal(f.calls.network.length, 3);
  assert.match(f.calls.network[0].url, /models\/offline-history-model:generateContent$/);
  assert.equal(f.calls.network[0].request.headers["x-goog-api-key"], f.controls.apiKey);
  assert.equal(f.calls.network[0].input.messages.length, 12);
  assert.equal(f.calls.network[2].input.messages.length, 1); assert.equal(f.calls.network[2].input.messages[0].role, "user");
  const room = f.values[Memory.storageKey(roomKey)];
  assert.deepEqual(room.items[0], f.pinned); assert.equal(room.items.length, 4);
  assert.ok(room.items.slice(1).every(item => item.reviewStatus === "pending" && !item.pinned && item.origin === "automatic"));
  assert.equal(f.values[Store.extractionKey(roomKey)].entries.length, 3);
  assert.equal(f.values[Settings.SETTINGS_KEY].enabled, false);
  assert.equal(JSON.stringify(f.values).includes(f.controls.apiKey), false);
  assert.equal(f.calls.downloads.length, 0);
});

test("stored chunk ledger skips repeat API requests while changed source chunks are checked again", async () => {
  const f = fixture();
  assert.equal((await f.send("ZETA_HISTORY_EXTRACT", { chunkIndex: 0 })).ok, true);
  const duplicate = await f.send("ZETA_HISTORY_EXTRACT", { chunkIndex: 0 });
  assert.equal(duplicate.ok, true); assert.equal(duplicate.reason, "duplicate"); assert.equal(duplicate.added, 0);
  assert.equal(f.calls.network.length, 1); assert.equal(f.calls.writes.length, 1);
  f.controls.chunkValid = false;
  const changed = await f.send("ZETA_HISTORY_EXTRACT", { chunkIndex: 1 });
  assert.equal(changed.ok, false); assert.equal(changed.code, "CHANGED");
  assert.equal(f.calls.network.length, 1);
});

test("429 stops without retry or ledger write and previously stored chunks remain available", async () => {
  const f = fixture(); await f.send("ZETA_HISTORY_EXTRACT", { chunkIndex: 0 });
  const before = clone(f.values); f.controls.status = 429;
  const response = await f.send("ZETA_HISTORY_EXTRACT", { chunkIndex: 1 });
  assert.equal(response.ok, false); assert.equal(response.code, "RATE_LIMIT");
  assert.equal(f.calls.network.length, 2); assert.deepEqual(f.values, before);
  f.controls.status = 200;
  assert.equal((await f.send("ZETA_HISTORY_EXTRACT", { chunkIndex: 1 })).ok, true);
  assert.equal(f.values[Store.extractionKey(roomKey)].entries.length, 2);
});

test("worker cancellation aborts in-flight extraction and late provider response cannot mutate memory", async () => {
  const f = fixture(), reply = deferred(); f.controls.onFetch = () => reply.promise;
  const pending = f.send("ZETA_HISTORY_EXTRACT", { chunkIndex: 0 });
  await until(() => f.calls.network.length === 1);
  const cancel = await f.send("ZETA_HISTORY_EXTRACT_CANCEL");
  assert.equal(cancel.ok, true); assert.equal(cancel.active, true);
  const result = await pending;
  assert.equal(result.ok, false); assert.equal(result.code, "CANCELLED");
  assert.equal(f.calls.network[0].request.signal.aborted, true);
  reply.resolve(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.writes.length, 0); assert.deepEqual(f.values[Memory.storageKey(roomKey)].items, [f.pinned]);
});

test("source change at final store validation and write failures do not partially save history candidates", async () => {
  const f = fixture(); let validations = 0;
  f.controls.onTab = request => { if (request.type === "ZETA_HISTORY_CHUNK_VALIDATE" && ++validations === 3) f.controls.chunkValid = false; };
  const changed = await f.send("ZETA_HISTORY_EXTRACT", { chunkIndex: 0 });
  assert.equal(changed.ok, false); assert.equal(changed.code, "CHANGED"); assert.equal(f.calls.writes.length, 0);
  const failing = fixture(); failing.controls.failWrite = true;
  const response = await failing.send("ZETA_HISTORY_EXTRACT", { chunkIndex: 0 });
  assert.equal(response.ok, false); assert.equal(response.code, "STORAGE");
  assert.doesNotMatch(response.error, /PRIVATE/); assert.equal(failing.calls.writes.length, 0);
});
