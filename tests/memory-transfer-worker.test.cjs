"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const Memory = require("../extension/src/memory-core.js");
const Overview = require("../extension/src/memory-overview-core.js");
const Transfer = require("../extension/src/memory-transfer-core.js");
const Store = require("../extension/src/memory-store.js");
const Export = require("../extension/src/export-core.js");
const extensionId = "memory-transfer-test-extension";
const roomKey = "https://zeta-ai.io:transfer-room";
const sourceUrl = "https://zeta-ai.io/ko/rooms/transfer-room";
const sender = { id: extensionId, frameId: 4, documentId: "chat-document", tab: { id: 7 },
  url: "https://frame.pingpong.ai/v1/index.html" };
const observationId = "chat-observation";
const options = { includePending: false, includeTopic: true, taskText: "다음 만남의 약속을 확인해 주세요." };
const source = { roomKey, messageId: "message-1", version: 2, hash: "12345678", variantKey: "reply-2", observationId };
const topic = { text: "다음 만남의 약속", keywords: ["약속"], analyzedAt: 100,
  sourceTarget: { messageId: "message-1", hash: "12345678", variantKey: "reply-2" },
  sourceMessages: [{ messageId: "message-1", hash: "12345678", variantKey: "reply-2" }], messageCount: 1 };
function item(id, text, extra = {}) {
  return { id, text, pinned: false, source: structuredClone(source), revision: 1, createdAt: 50, updatedAt: 50,
    origin: "automatic", category: "event", reviewStatus: "pending", ...extra };
}
function savedState() {
  const room = Memory.normalizeRoom({ schemaVersion: 3, roomKey, revision: 4, items: [
    item("accepted", "지우는 의사다.", { pinned: true, origin: "manual", category: "character", reviewStatus: "accepted" }),
    item("pending", "내일 만날 약속이 있다.", { pinned: true, category: "promise" }),
    item("review", "현재 항구에 있다.", { reviewStatus: "needs_review", category: "situation" }),
    item("rejected", "거절된 기억의 내용", { reviewStatus: "rejected" })
  ] });
  const overview = Overview.normalize({ ...Overview.emptyRoom(roomKey),
    memoryKeywords: [{ memoryId: "accepted", memoryRevision: 1, keywords: ["지우", "의사"] },
      { memoryId: "pending", memoryRevision: 1, keywords: ["약속"] }], lastAnalyzedTopic: topic }, room);
  return { room, overview };
}
function backupOf(items, key = roomKey) {
  const room = Memory.normalizeRoom({ schemaVersion: 3, roomKey: key, revision: 5,
    items: items.map(value => ({ ...structuredClone(value), source: value.source ? { ...value.source, roomKey: key } : null })) });
  return Transfer.createBackup({ room, overview: Overview.emptyRoom(key) }, { now: 200, extensionVersion: "0.20.0" });
}
function fixture({ initial = savedState(), settings, downloadReply } = {}) {
  let listener;
  const ledgerKey = Store.extractionKey(roomKey);
  const values = { [Memory.storageKey(roomKey)]: structuredClone(initial.room),
    [Overview.storageKey(roomKey)]: structuredClone(initial.overview),
    [ledgerKey]: { schemaVersion: 1, roomKey, entries: [{ fingerprint: "f".repeat(64), at: 100 }] },
    "unrelated.credentials": "PRIVATE-KEY-MUST-NOT-BE-READ", "unrelated.messages": "RAW-CHAT-MUST-NOT-BE-READ" };
  if (settings) values[Export.SETTINGS_KEY] = structuredClone(settings);
  const reads = [], writes = [], tabCalls = [], downloads = [];
  const controls = { sourceUrl, roomKey, observationId, documentId: sender.documentId, failWrite: false,
    sessionCalls: 0, networkCalls: 0, onGet: null, onTabMessage: null };
  const local = {
    async get(input) {
      const keys = Array.isArray(input) ? [...input] : [input];
      assert.ok(keys.every(key => typeof key === "string"), "Only explicit storage keys may be read");
      reads.push(keys);
      if (controls.onGet) await controls.onGet(keys);
      return Object.fromEntries(keys.map(key => [key, structuredClone(values[key])]));
    },
    async set(next) {
      if (controls.failWrite) throw new Error("PRIVATE storage error");
      writes.push(structuredClone(next)); Object.assign(values, structuredClone(next));
    },
    async remove() { throw new Error("Memory transfer must not delete storage"); }
  };
  const session = { get() { controls.sessionCalls++; throw new Error("Session keys must not be read"); },
    set() { controls.sessionCalls++; throw new Error("Session keys must not be written"); },
    remove() { controls.sessionCalls++; throw new Error("Session keys must not be removed"); } };
  const chrome = { runtime: { id: extensionId, getManifest: () => ({ version: "0.20.0" }),
    onMessage: { addListener(fn) { listener = fn; } } }, storage: { local, session },
    tabs: { async sendMessage(tabId, message, target) {
      const call = structuredClone({ tabId, message, target }); tabCalls.push(call);
      if (controls.onTabMessage) await controls.onTabMessage(call);
      assert.equal(tabId, sender.tab.id);
      if (message.type === "ZETA_CHARACTER_SCREEN_CONTEXT") {
        assert.deepEqual(call.target, { frameId: 0 }); return { sourceUrl: controls.sourceUrl };
      }
      assert.equal(message.type, "ZETA_MEMORY_TRANSFER_CURRENT");
      assert.equal(target.frameId, sender.frameId);
      if (target.documentId !== controls.documentId) throw new Error("PRIVATE stale document");
      return { roomKey: controls.roomKey, observationId: controls.observationId };
    } },
    downloads: { async download(value) {
      downloads.push(structuredClone(value));
      return downloadReply ? downloadReply() : 42;
    } }
  };
  const context = vm.createContext({ chrome, URL, URLSearchParams, TextEncoder, crypto: webcrypto,
    setTimeout, clearTimeout, fetch() { controls.networkCalls++; throw new Error("Transfer must not call an AI API"); } });
  context.importScripts = (...names) => names.forEach(name =>
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src", name), "utf8"), context, { filename: name }));
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src/background.js"), "utf8"), context, { filename: "background.js" });
  return { values, reads, writes, tabCalls, downloads, controls, ledgerKey,
    send(type, data = {}, who = sender) {
      return new Promise((resolve, reject) => {
        try { listener({ type, roomKey, observationId, ...structuredClone(data) }, structuredClone(who),
          result => resolve(structuredClone(result))); } catch (error) { reject(error); }
      });
    } };
}
function downloadedDocument(f, index = 0) {
  const url = f.downloads[index].url;
  assert.ok(url.startsWith("data:application/json;charset=utf-8,"));
  return JSON.parse(decodeURIComponent(url.slice(url.indexOf(",") + 1)));
}
function assertNoSecretsOrAI(f, result) {
  assert.equal(f.controls.sessionCalls, 0); assert.equal(f.controls.networkCalls, 0);
  const allowed = new Set([Memory.storageKey(roomKey), Memory.previousStorageKey(roomKey), Memory.legacyStorageKey(roomKey),
    Overview.storageKey(roomKey), Export.SETTINGS_KEY]);
  assert.ok(f.reads.flat().every(key => allowed.has(key)), "Transfer read unrelated credentials, messages, or extraction ledger");
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE|RAW-CHAT/);
}

test("worker builds current-room context through real modules without AI, credentials, raw chats, or ledger reads", async () => {
  const f = fixture(), result = await f.send("ZETA_MEMORY_CONTEXT_BUILD", { options });
  assert.equal(result.ok, true); assert.equal(result.document.roomKey, roomKey);
  assert.equal(result.document.kind, "zeta-memory-context");
  assert.equal(result.document.taskText, options.taskText);
  assert.deepEqual(result.document.memories.accepted.map(value => value.id), ["accepted"]);
  assert.deepEqual(result.document.memories.unconfirmed, []);
  assert.equal(result.document.scope.omittedCount, 3);
  assert.equal(result.document.lastAnalyzedTopic.status, "derived_summary");
  assert.equal(result.document.memories.accepted[0].source.version, 2);
  assert.equal(result.document.memories.accepted[0].source.observationId, undefined);
  assert.equal(result.sourceSignature, Transfer.snapshot(savedState()));
  assert.deepEqual(JSON.parse(result.json), result.document);
  assert.ok(result.prompt.includes(result.json));
  assert.equal(f.writes.length, 0); assert.equal(f.downloads.length, 0);
  assert.equal(f.tabCalls.length, 4);
  assertNoSecretsOrAI(f, result);
});

test("worker keeps pinned pending memory unconfirmed and includes only requested topic and review states", async () => {
  const f = fixture();
  const result = await f.send("ZETA_MEMORY_CONTEXT_BUILD", { options: { ...options, includePending: true, includeTopic: false } });
  assert.equal(result.ok, true);
  assert.deepEqual(result.document.memories.accepted.map(value => value.id), ["accepted"]);
  assert.deepEqual(result.document.memories.unconfirmed.map(value => value.id), ["pending", "review"]);
  assert.equal(result.document.memories.unconfirmed[0].pinned, true);
  assert.equal(result.document.lastAnalyzedTopic, null);
  assert.equal(result.document.scope.omittedCount, 1);
  assertNoSecretsOrAI(f, result);
});

test("backup download reuses configured subfolder and exports trusted storage instead of caller-supplied documents", async () => {
  const f = fixture({ settings: { folder: "ZetaWebProgram/remembered", saveAs: true } });
  const result = await f.send("ZETA_MEMORY_BACKUP_EXPORT", { document: { text: "caller-injected" },
    filename: "../caller.json", url: "https://example.invalid/upload", saveAs: false, room: { items: [] } });
  assert.equal(result.ok, true); assert.equal(result.download.state, "in_progress");
  assert.equal(result.download.id, 42); assert.equal(result.download.url, undefined);
  assert.match(result.download.filename, /^ZetaWebProgram\/remembered\/zeta-memory-backup-.*\.json$/);
  assert.equal(f.downloads[0].saveAs, true); assert.equal(f.downloads[0].conflictAction, "uniquify");
  const document = downloadedDocument(f);
  assert.equal(document.kind, "zeta-memory-backup"); assert.equal(document.extensionVersion, "0.20.0");
  assert.deepEqual(document.room, savedState().room); assert.deepEqual(document.overview, savedState().overview);
  assert.deepEqual(Object.keys(document).sort(), ["kind", "schemaVersion", "exportedAt", "extensionVersion", "room", "overview"].sort());
  assert.doesNotMatch(JSON.stringify(document), /caller-injected/);
  assert.equal(f.writes.length, 0); assertNoSecretsOrAI(f, document);
});

test("backup download defaults to the existing reports folder with immediate save", async () => {
  const f = fixture(), result = await f.send("ZETA_MEMORY_BACKUP_EXPORT");
  assert.equal(result.ok, true);
  assert.match(result.download.filename, /^ZetaWebProgram\/reports\/zeta-memory-backup-/);
  assert.equal(f.downloads[0].saveAs, false);
});

test("import preview is read-only; apply adds only new memories and never overwrites pinned conflicts", async () => {
  const f = fixture(), original = structuredClone(f.values[Memory.storageKey(roomKey)]), ledger = structuredClone(f.values[f.ledgerKey]);
  const incoming = item("new-memory", "항구에서 지도를 찾았다.", { category: "event" });
  const backup = backupOf([{ ...original.items[0], text: "기존 고정 기억을 바꾸려는 내용", pinned: false, reviewStatus: "rejected" }, incoming]);
  const text = JSON.stringify(backup), preview = await f.send("ZETA_MEMORY_IMPORT_PREVIEW", { text });
  assert.equal(preview.ok, true); assert.equal(preview.summary.added, 1);
  assert.equal(preview.summary.conflicts, 1); assert.equal(preview.summary.pinnedConflicts, 1);
  assert.equal(f.writes.length, 0);
  const applied = await f.send("ZETA_MEMORY_IMPORT_APPLY", { text, expectedSnapshot: preview.expectedSnapshot });
  assert.equal(applied.ok, true); assert.equal(applied.changed, true);
  assert.deepEqual(applied.room.items.slice(0, original.items.length), original.items);
  assert.deepEqual(applied.room.items.at(-1), incoming);
  assert.deepEqual(applied.overview.lastAnalyzedTopic, topic);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(Object.keys(f.writes[0]).sort(), [Memory.storageKey(roomKey), Overview.storageKey(roomKey)].sort());
  assert.deepEqual(f.values[f.ledgerKey], ledger);
  const repeated = await f.send("ZETA_MEMORY_IMPORT_PREVIEW", { text });
  assert.equal(repeated.summary.added, 0); assert.equal(repeated.summary.duplicates, 1);
  const again = await f.send("ZETA_MEMORY_IMPORT_APPLY", { text, expectedSnapshot: repeated.expectedSnapshot });
  assert.equal(again.ok, true); assert.equal(again.changed, false); assert.equal(f.writes.length, 1);
  assertNoSecretsOrAI(f, applied);
});

test("import refuses a stale preview after pin metadata changes, without losing the latest memory", async () => {
  const f = fixture(), text = JSON.stringify(backupOf([item("new-memory", "새로운 사건")]));
  const preview = await f.send("ZETA_MEMORY_IMPORT_PREVIEW", { text });
  assert.equal(preview.ok, true);
  const changed = await f.send("ZETA_MEMORY_MUTATE", { operation: { type: "pin", id: "review", expectedRevision: 1, pinned: true } });
  assert.equal(changed.ok, true);
  const before = structuredClone(f.values), result = await f.send("ZETA_MEMORY_IMPORT_APPLY", { text, expectedSnapshot: preview.expectedSnapshot });
  assert.equal(result.ok, false); assert.match(result.error, /미리보기 이후/);
  assert.deepEqual(f.values, before); assert.equal(f.writes.length, 1);
});

test("foreign senders cannot access any transfer route before storage or frame inspection", async () => {
  const f = fixture();
  const invalid = [{ ...sender, id: "foreign-extension" }, { ...sender, url: "https://evil.example/" },
    { ...sender, url: "https://zeta-ai.io.evil.example/" }, { ...sender, url: "http://zeta-ai.io/" },
    { ...sender, url: "https://private@zeta-ai.io/" }, { ...sender, url: "https://zeta-ai.io:444/" },
    { ...sender, frameId: -1 }, { ...sender, tab: { id: -1 } }];
  for (const type of ["ZETA_MEMORY_BACKUP_EXPORT", "ZETA_MEMORY_IMPORT_PREVIEW", "ZETA_MEMORY_IMPORT_APPLY",
    "ZETA_MEMORY_CONTEXT_BUILD", "ZETA_MEMORY_CONTEXT_VALIDATE", "ZETA_MEMORY_CONTEXT_EXPORT"]) {
    for (const who of invalid) {
      const result = await f.send(type, { options }, who);
      assert.equal(result.ok, false); assert.equal(result.code, "SENDER");
    }
  }
  assert.equal(f.reads.length, 0); assert.equal(f.tabCalls.length, 0);
  assert.equal(f.writes.length, 0); assert.equal(f.downloads.length, 0);
});

test("different room, replaced document, and reconnected observation cannot read or export a prior room", async () => {
  const changes = [f => { f.controls.sourceUrl = "https://zeta-ai.io/ko/rooms/another-room"; },
    f => { f.controls.roomKey = "https://zeta-ai.io:another-room"; },
    f => { f.controls.documentId = "new-document"; }, f => { f.controls.observationId = "new-observation"; }];
  for (const change of changes) {
    const f = fixture(); change(f);
    const result = await f.send("ZETA_MEMORY_BACKUP_EXPORT");
    assert.equal(result.ok, false); assert.equal(result.code, "CHANGED");
    assert.equal(f.reads.length, 0); assert.equal(f.writes.length, 0); assert.equal(f.downloads.length, 0);
    assert.doesNotMatch(result.error, /PRIVATE/);
  }
  const f = fixture(), result = await f.send("ZETA_MEMORY_CONTEXT_BUILD", { options, roomKey: "https://zeta-ai.io:another-room" });
  assert.equal(result.ok, false); assert.equal(result.code, "CHANGED"); assert.equal(f.reads.length, 0);
});

test("different-room backup and AI handoff documents are rejected before any memory change", async () => {
  const f = fixture(), initial = structuredClone(f.values);
  const foreign = backupOf([item("foreign-memory", "다른 방의 사건")], "https://zeta-ai.io:another-room");
  const result = await f.send("ZETA_MEMORY_IMPORT_PREVIEW", { text: JSON.stringify(foreign) });
  assert.equal(result.ok, false); assert.match(result.error, /다른 방/);
  const context = await f.send("ZETA_MEMORY_CONTEXT_BUILD", { options });
  assert.equal(context.ok, true);
  const wrongType = await f.send("ZETA_MEMORY_IMPORT_PREVIEW", { text: context.json });
  assert.equal(wrongType.ok, false); assert.match(wrongType.error, /기억 백업 JSON 형식/);
  assert.equal(f.writes.length, 0); assert.deepEqual(f.values, initial);
});

test("topic-only changes invalidate both context copy validation and download while memory revision stays unchanged", async () => {
  const f = fixture(), built = await f.send("ZETA_MEMORY_CONTEXT_BUILD", { options });
  assert.equal(built.ok, true);
  const valid = await f.send("ZETA_MEMORY_CONTEXT_VALIDATE", { sourceSignature: built.sourceSignature });
  assert.deepEqual(valid, { ok: true, valid: true });
  const beforeRevision = f.values[Memory.storageKey(roomKey)].revision;
  f.values[Overview.storageKey(roomKey)].lastAnalyzedTopic = { ...structuredClone(topic), text: "새로운 만남의 약속", analyzedAt: 101 };
  assert.equal(f.values[Memory.storageKey(roomKey)].revision, beforeRevision);
  for (const type of ["ZETA_MEMORY_CONTEXT_VALIDATE", "ZETA_MEMORY_CONTEXT_EXPORT"]) {
    const result = await f.send(type, { options, sourceSignature: built.sourceSignature, exportedAt: built.document.exportedAt });
    assert.equal(result.ok, false); assert.equal(result.code, "CHANGED");
  }
  assert.equal(f.downloads.length, 0); assert.equal(f.writes.length, 0);
});

for (const type of ["ZETA_MEMORY_CONTEXT_BUILD", "ZETA_MEMORY_CONTEXT_VALIDATE", "ZETA_MEMORY_CONTEXT_EXPORT"]) {
  test(`${type} rejects a topic update during its final live-frame probe`, async () => {
    const f = fixture(), built = await f.send("ZETA_MEMORY_CONTEXT_BUILD", { options });
    assert.equal(built.ok, true);
    const beforeRoom = structuredClone(f.values[Memory.storageKey(roomKey)]);
    let liveChecks = 0;
    f.controls.onTabMessage = call => {
      if (call.message.type === "ZETA_MEMORY_TRANSFER_CURRENT" && ++liveChecks === 2) {
        f.values[Overview.storageKey(roomKey)].lastAnalyzedTopic = {
          ...structuredClone(topic), text: "새로운 만남의 약속", analyzedAt: 101
        };
      }
    };
    const result = await f.send(type, { options, sourceSignature: built.sourceSignature, exportedAt: built.document.exportedAt });
    assert.equal(liveChecks, 2, "Update must occur during the final validation, after the first snapshot read");
    assert.equal(result.ok, false); assert.equal(result.code, "CHANGED");
    assert.equal(result.valid, undefined); assert.equal(result.json, undefined); assert.equal(result.download, undefined);
    assert.equal(f.downloads.length, 0); assert.equal(f.writes.length, 0);
    assert.deepEqual(f.values[Memory.storageKey(roomKey)], beforeRoom);
    assert.equal(f.values[Overview.storageKey(roomKey)].lastAnalyzedTopic.analyzedAt, 101);
    assertNoSecretsOrAI(f, result);
  });
}

test("context download reconstructs reviewed data and rechecks metadata after loading download settings", async () => {
  const f = fixture(), built = await f.send("ZETA_MEMORY_CONTEXT_BUILD", { options });
  const result = await f.send("ZETA_MEMORY_CONTEXT_EXPORT", { options, sourceSignature: built.sourceSignature,
    exportedAt: built.document.exportedAt, document: { injected: "caller content" }, json: "caller content" });
  assert.equal(result.ok, true); assert.equal(result.download.state, "in_progress");
  assert.match(result.download.filename, /\/zeta-memory-context-/);
  assert.deepEqual(downloadedDocument(f), built.document);
  const race = fixture(), prepared = await race.send("ZETA_MEMORY_CONTEXT_BUILD", { options });
  race.controls.onGet = keys => {
    if (keys.includes(Export.SETTINGS_KEY)) race.values[Overview.storageKey(roomKey)].memoryKeywords[0].keywords = ["의사"];
  };
  const stale = await race.send("ZETA_MEMORY_CONTEXT_EXPORT", { options, sourceSignature: prepared.sourceSignature, exportedAt: prepared.document.exportedAt });
  assert.equal(stale.ok, false); assert.equal(race.downloads.length, 0);
  assertNoSecretsOrAI(f, downloadedDocument(f));
});

test("navigation during import final guard and storage failure never report a successful partial import", async () => {
  for (const mode of ["navigation", "storage"]) {
    const f = fixture(), text = JSON.stringify(backupOf([item("new-memory", "새로운 사건")]));
    const preview = await f.send("ZETA_MEMORY_IMPORT_PREVIEW", { text });
    assert.equal(preview.ok, true);
    const before = structuredClone(f.values); let liveChecks = 0;
    if (mode === "navigation") f.controls.onTabMessage = call => {
      if (call.message.type === "ZETA_MEMORY_TRANSFER_CURRENT" && ++liveChecks === 2) f.controls.observationId = "after-navigation";
    };
    else f.controls.failWrite = true;
    const result = await f.send("ZETA_MEMORY_IMPORT_APPLY", { text, expectedSnapshot: preview.expectedSnapshot });
    assert.equal(result.ok, false); assert.doesNotMatch(result.error, /PRIVATE/);
    assert.equal(f.writes.length, 0); assert.deepEqual(f.values, before);
  }
});

test("download rejection or invalid download IDs never claim success or reveal underlying errors", async () => {
  for (const reply of [() => { throw new Error("PRIVATE browser failure"); }, () => undefined, () => -1, () => "42"]) {
    const f = fixture({ downloadReply: reply }), result = await f.send("ZETA_MEMORY_BACKUP_EXPORT");
    assert.equal(result.ok, false); assert.equal(result.code, "DOWNLOAD");
    assert.equal(result.download, undefined); assert.doesNotMatch(result.error, /PRIVATE/);
    assert.equal(f.writes.length, 0);
  }
});
