"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Service = require("../extension/src/memory-extraction-service.js");
const Memory = require("../extension/src/memory-core.js");
const Probe = require("../extension/src/core.js");
const { createStore } = require("../extension/src/memory-store.js");
const roomKey = "https://zeta-ai.io:room-a";
const clone = value => structuredClone(value);
const sender = { id: "extension-a", frameId: 4, documentId: "document-a",
  url: "https://frame.pingpong.ai/v1/index.html", tab: { id: 1, url: "https://zeta-ai.io/ko/rooms/stale-route" } };
function snapshot() {
  const messages = [
    { messageId: "message-user", role: "user", text: "내일 세 시에 도서관에서 만나자.", version: 1, variantKey: null },
    { messageId: "message-ai", role: "assistant", text: "좋아. 내일 세 시에 도서관에서 만나기로 약속했어.", version: 2, variantKey: "slide-0" }
  ].map(message => ({ ...message, hash: Probe.hashText(message.text) }));
  const { messageId, version, hash, variantKey } = messages.at(-1);
  return { roomKey, observationId: "session-a", messages, target: { messageId, version, hash, variantKey } };
}
const candidate = { text: "내일 세 시에 도서관에서 만나기로 약속했다.", category: "promise",
  messageId: "message-ai", quote: "내일 세 시에 도서관에서 만나기로 약속했어." };
function fixture(extract = async () => ({ candidates: [clone(candidate)] }), options = {}) {
  const saved = {}, calls = { extract: [], validation: [], set: [] };
  const state = { valid: true, route: "https://zeta-ai.io/ko/rooms/room-a", hasPermission: true,
    apiKey: "fake-key-for-offline-tests-only", failSet: false,
    settings: { schemaVersion: 1, revision: 1, enabled: true, providerId: "openai", modelId: "offline-test-model" } };
  const storage = {
    async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, clone(saved[key])])); },
    async set(values) { if (state.failSet) throw new Error("private-write-error"); calls.set.push(clone(values)); Object.assign(saved, clone(values)); }
  };
  let serial = 0;
  const store = createStore({ storage, idFactory: () => `memory-${++serial}` });
  const settingsStore = { async get() { return clone(state.settings); } };
  const chrome = { runtime: { id: sender.id }, permissions: { async contains() { return state.hasPermission; } },
    storage: { session: { async get(key) { return { [key]: state.apiKey }; } } },
    tabs: { async sendMessage(tabId, message, target) {
      calls.validation.push({ tabId, message: clone(message), target: clone(target) });
      if (message.type === "ZETA_CHARACTER_SCREEN_CONTEXT") return { sourceUrl: state.route };
      return { valid: state.valid };
    } } };
  const client = { async extract(value) { calls.extract.push(value); return extract(value); } };
  const service = Service.createService({ chromeApi: chrome, memoryStore: store, settingsStore, client,
    cryptoApi: webcrypto, ...options });
  return { state, saved, calls, store, service, send: (type, data = {}, who = sender) => service.handle({ type, ...data }, who) };
}
const prepare = (f, data = snapshot(), who) => f.send("ZETA_MEMORY_EXTRACT", { snapshot: data }, who);
const commit = (f, token, who) => f.send("ZETA_MEMORY_EXTRACT_COMMIT", { token }, who);

test("enriched API result commits linked keywords and topic while pinned memory stays byte-for-byte equal", async () => {
  const response = { candidates: [{ ...clone(candidate), keywords: ["도서관", "약속"] }],
    topic: { text: "도서관에서 만날 약속", keywords: ["도서관", "약속"],
      evidence: [{ messageId: candidate.messageId, quote: candidate.quote }] } };
  const f = fixture(async () => clone(response));
  const pinned = await f.store.mutate(roomKey, { type: "add", text: "불을 무서워한다.", category: "character", pinned: true });
  const original = clone(pinned.room.items[0]);
  const prepared = await prepare(f);
  assert.equal((await f.store.getOverview(roomKey)).overview.lastAnalyzedTopic, null);
  const result = await commit(f, prepared.token);
  const { room, overview } = await f.store.getOverview(roomKey);
  assert.deepEqual(room.items[0], original);
  assert.deepEqual(overview.memoryKeywords[0].keywords, ["도서관", "약속"]);
  assert.equal(overview.memoryKeywords[0].memoryId, result.room.items[1].id);
  assert.equal(overview.lastAnalyzedTopic.text, response.topic.text);
  assert.equal(overview.lastAnalyzedTopic.messageCount, 2);
  assert.equal(overview.lastAnalyzedTopic.sourceTarget.messageId, "message-ai");
  assert.equal(JSON.stringify(overview).includes(candidate.quote), false);
});

test("topic can update with zero new memories and no fake keyword associations", async () => {
  const f = fixture(async () => ({ candidates: [], topic: { text: "도서관 약속", keywords: ["도서관"],
    evidence: [{ messageId: candidate.messageId, quote: candidate.quote }] } }));
  const prepared = await prepare(f), result = await commit(f, prepared.token);
  assert.equal(result.added, 0);
  const saved = await f.store.getOverview(roomKey);
  assert.equal(saved.room.items.length, 0);
  assert.deepEqual(saved.overview.memoryKeywords, []);
  assert.equal(saved.overview.lastAnalyzedTopic.text, "도서관 약속");
});

test("fabricated topic evidence is rejected without memory or metadata writes", async () => {
  const f = fixture(async () => ({ candidates: [{ ...clone(candidate), keywords: ["도서관"] }],
    topic: { text: "도서관 약속", keywords: ["도서관"], evidence: [{ messageId: candidate.messageId, quote: "없는 대사" }] } }));
  await assert.rejects(prepare(f), { code: "DATA" });
  assert.equal(f.calls.set.length, 0);
});

test("prepared candidates remain unpersisted until one-use commit saves pending items with captured source", async () => {
  const f = fixture(), prepared = await prepare(f);
  assert.equal(prepared.reason, "prepared");
  assert.equal((await f.store.get(roomKey)).items.length, 0);
  assert.equal(f.calls.extract.length, 1);
  assert.equal(f.calls.extract[0].modelId, "offline-test-model");
  assert.equal(f.calls.extract[0].apiKey, f.state.apiKey);
  assert.equal("apiKey" in prepared, false);
  const result = await commit(f, prepared.token);
  assert.equal(result.added, 1);
  const item = result.room.items[0];
  assert.equal(item.origin, "automatic");
  assert.equal(item.reviewStatus, "pending");
  assert.equal(item.pinned, false);
  assert.equal(item.source.observationId, "session-a");
  assert.equal(item.source.messageId, "message-ai");
  assert.equal(item.source.version, 2);
  assert.ok(f.calls.validation.some(call => call.target.documentId === "document-a"));
  await assert.rejects(commit(f, prepared.token), { code: "EXPIRED" });
  assert.equal(JSON.stringify(f.saved).includes(f.state.apiKey), false);
});

test("processing history prevents another API call across observation restarts and tabs", async () => {
  const f = fixture(), prepared = await prepare(f);
  await commit(f, prepared.token);
  const reread = snapshot();
  reread.observationId = "new-observation";
  reread.messages.forEach(message => { message.version = 1; });
  reread.target.version = 1;
  const duplicate = await prepare(f, reread, { ...sender, documentId: "document-b", tab: { id: 2 } });
  assert.equal(duplicate.reason, "duplicate");
  assert.equal(duplicate.added, 0);
  assert.equal(f.calls.extract.length, 1);
  // Virtual scrolling may change surrounding context without changing the target answer.
  const fewer = snapshot(); fewer.messages = [fewer.messages.at(-1)];
  assert.equal((await prepare(f, fewer)).reason, "duplicate");
  assert.equal(f.calls.extract.length, 1);
});

test("pre-existing pinned memory and a pin applied while API is pending retain every field", async () => {
  let release;
  const f = fixture(() => new Promise(resolve => { release = resolve; }));
  const initial = await f.store.mutate(roomKey, { type: "add", text: "불을 무서워한다.", category: "character",
    pinned: false, reviewStatus: "pending" });
  const running = prepare(f);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  const pinned = await f.store.mutate(roomKey, { type: "pin", id: initial.room.items[0].id,
    expectedRevision: 1, pinned: true });
  release({ candidates: [clone(candidate)] });
  const prepared = await running, result = await commit(f, prepared.token);
  assert.deepEqual(result.room.items[0], pinned.room.items[0]);
  assert.equal(result.room.items[1].reviewStatus, "pending");
});

test("source movement, edit or regeneration during API call discards the result", async () => {
  for (const change of [f => { f.state.valid = false; }, f => { f.state.route = "https://zeta-ai.io/ko/rooms/room-b"; }]) {
    let release;
    const f = fixture(() => new Promise(resolve => { release = resolve; }));
    const running = prepare(f);
    while (!release) await new Promise(resolve => setImmediate(resolve));
    change(f); release({ candidates: [clone(candidate)] });
    await assert.rejects(running, { code: "CHANGED" });
    assert.equal(f.calls.set.length, 0);
  }
});

test("commit checks settings, key and latest source again; stale token cannot be replayed", async () => {
  for (const [change, code] of [
    [f => { f.state.valid = false; }, "CHANGED"],
    [f => { f.state.settings.enabled = false; f.state.settings.revision++; }, "SETTINGS"],
    [f => { f.state.apiKey = "different-test-key-only"; }, "KEY"]
  ]) {
    const f = fixture(), { token } = await prepare(f);
    change(f);
    await assert.rejects(commit(f, token), { code });
    assert.equal(f.calls.set.length, 0);
    await assert.rejects(commit(f, token), { code: "EXPIRED" });
  }
});

test("malformed model metadata, foreign source, missing evidence, invalid category fail closed", async () => {
  for (const change of [
    value => { value.id = "overwrite-pinned"; }, value => { value.pinned = false; },
    value => { value.messageId = "other-message"; }, value => { value.quote = "not in source"; },
    value => { value.category = "invented"; }, value => { value.reviewStatus = "accepted"; }
  ]) {
    const value = clone(candidate); change(value);
    const f = fixture(async () => ({ candidates: [value] }));
    await assert.rejects(prepare(f), { code: "DATA" });
    assert.equal(f.calls.set.length, 0);
  }
});

test("room binding uses current top route instead of stale sender.tab.url and rejects foreign origins", async () => {
  const f = fixture();
  assert.equal((await prepare(f)).reason, "prepared");
  const invalid = fixture();
  invalid.state.route = "https://zeta-ai.io.evil.example/ko/rooms/room-a";
  await assert.rejects(prepare(invalid), { code: "CHANGED" });
  assert.equal(invalid.calls.extract.length, 0);
});

test("foreign senders and a different document cannot inspect settings or claim a prepared result", async () => {
  const f = fixture(), { token } = await prepare(f);
  for (const who of [{ ...sender, id: "other-extension" }, { ...sender, url: "https://evil.example" }]) {
    await assert.rejects(f.send("ZETA_MEMORY_EXTRACTION_STATUS", {}, who), { code: "SENDER" });
  }
  await assert.rejects(commit(f, token, { ...sender, documentId: "other-document" }), { code: "SENDER" });
  assert.equal((await commit(f, token)).added, 1);
});

test("disabled, missing-key and denied permission never call external API", async () => {
  for (const [change, code] of [
    [f => { f.state.settings.enabled = false; }, "DISABLED"],
    [f => { f.state.apiKey = undefined; }, "KEY"],
    [f => { f.state.hasPermission = false; }, "PERMISSION"]
  ]) {
    const f = fixture(); change(f);
    await assert.rejects(prepare(f), { code });
    assert.equal(f.calls.extract.length, 0);
  }
});

test("concurrent rooms are independent and same-room requests are not charged twice", async () => {
  let release;
  const f = fixture(() => new Promise(resolve => { release = resolve; }));
  const first = prepare(f);
  while (!release) await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(prepare(f), { code: "BUSY" });
  release({ candidates: [clone(candidate)] });
  const prepared = await first;
  await assert.rejects(prepare(f), { code: "BUSY" });
  await f.send("ZETA_MEMORY_EXTRACT_CANCEL", { token: prepared.token });
  assert.equal((await f.store.get(roomKey)).items.length, 0);
});

test("empty extraction is recorded so repeated observation does not repeat paid work", async () => {
  const f = fixture(async () => ({ candidates: [] }));
  const prepared = await prepare(f), result = await commit(f, prepared.token);
  assert.equal(result.added, 0);
  assert.equal(result.reason, "empty");
  assert.equal((await prepare(f)).reason, "duplicate");
  assert.equal(f.calls.extract.length, 1);
});

test("failed writes and quota failures never claim saved data or advance processed history", async () => {
  const f = fixture(), { token } = await prepare(f);
  f.state.failSet = true;
  await assert.rejects(commit(f, token), { code: "STORAGE" });
  f.state.failSet = false;
  assert.equal((await f.store.get(roomKey)).items.length, 0);
  assert.equal((await prepare(f)).reason, "prepared");
  const full = fixture();
  const prepared = await prepare(full);
  await full.store.mutate(roomKey, { type: "add", text: "가".repeat(12000), category: "event" });
  const before = await full.store.get(roomKey);
  await assert.rejects(commit(full, prepared.token), { code: "CAPACITY" });
  assert.deepEqual(await full.store.get(roomKey), before);
  await assert.rejects(prepare(full), { code: "CAPACITY" });
  assert.equal(full.calls.extract.length, 1);
});

test("API errors and timeout responses do not expose secrets or trigger automatic retry", async () => {
  const f = fixture(async () => { throw new Error("secret key + private response body"); });
  let caught;
  try { await prepare(f); } catch (error) { caught = error; }
  assert.equal(caught.code, "API");
  assert.equal(JSON.stringify(Service.safeError(caught)).includes("secret"), false);
  assert.equal(f.calls.extract.length, 1);
  const stalled = fixture(async () => new Promise(() => {}), { requestTimeoutMs: 5 });
  await assert.rejects(prepare(stalled), { code: "TIMEOUT" });
  assert.equal(stalled.calls.extract.length, 1);
});

test("snapshot hash, target and context limits are validated before transmission", async () => {
  for (const change of [s => { s.messages[0].hash = "ffffffff"; }, s => { s.target.version++; },
    s => { s.messages[0].messageId = s.messages[1].messageId; }]) {
    const f = fixture(), value = snapshot(); change(value);
    await assert.rejects(prepare(f, value), { code: "DATA" });
    assert.equal(f.calls.extract.length, 0);
  }
  const f = fixture(), value = snapshot();
  value.messages[0].text = "가".repeat(12000); value.messages[0].hash = Probe.hashText(value.messages[0].text);
  await assert.rejects(prepare(f, value), { code: "LIMIT" });
  assert.equal(f.calls.extract.length, 0);
});

test("prepared results expire without saving and can be cancelled without affecting existing memories", async () => {
  let time = 100;
  const f = fixture(undefined, { now: () => time }), { token } = await prepare(f);
  time += Service.TTL_MS;
  await assert.rejects(commit(f, token), { code: "EXPIRED" });
  assert.equal((await f.store.get(roomKey)).items.length, 0);
});

function workerFixture() {
  const settingsKey = "zetaProbe.memoryExtractionSettings.v1", keyName = "zetaProbe.imageKey.v1.openai";
  const local = {}, session = { [keyName]: "test-secret-never-send-to-content" }, requests = [];
  const area = data => ({
    async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, clone(data[key])])); },
    async set(next) { Object.assign(data, clone(next)); }, async remove(key) { delete data[key]; }
  });
  let listener, topUrl = "https://zeta-ai.io/ko/rooms/room-a";
  const chrome = { runtime: { id: sender.id, getURL: path => `chrome-extension://${sender.id}/${path}`,
    onMessage: { addListener(fn) { listener = fn; } } },
    storage: { local: area(local), session: area(session) },
    permissions: { async contains() { return true; } },
    tabs: { async query() { return [{ id: 1 }]; }, async sendMessage(_tab, message) {
      return message.type === "ZETA_CHARACTER_SCREEN_CONTEXT"
        ? { sourceUrl: topUrl } : { valid: true };
    } } };
  const context = vm.createContext({ chrome, URL, URLSearchParams, TextEncoder, Uint8Array,
    crypto: webcrypto, AbortController, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      requests.push({ url, options: { ...options, body: JSON.parse(options.body) } });
      return { ok: true, async json() { return { choices: [{ finish_reason: "stop", message: {
        content: JSON.stringify({ candidates: [{ ...candidate, keywords: ["도서관"] }],
          topic: { text: "도서관 약속", keywords: ["도서관"],
            evidence: [{ messageId: candidate.messageId, quote: candidate.quote }] } }) } }] }; } };
    } });
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(
    path.join(__dirname, "../extension/src", file), "utf8"), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src/background.js"), "utf8"), context);
  return { local, session, requests, settingsKey, setTopUrl(value) { topUrl = value; }, optionsSender: {
    id: sender.id, frameId: 0, url: `chrome-extension://${sender.id}/options.html` },
    send(message, who = sender) { return new Promise(resolve => listener(message, who, result => resolve(clone(result)))); } };
}

test("worker settings are options-only and selected text model reaches API then pending storage", async () => {
  const f = workerFixture();
  const forbidden = await f.send({ type: "ZETA_MEMORY_EXTRACTION_SETTINGS_GET" });
  assert.equal(forbidden.ok, false);
  const defaults = await f.send({ type: "ZETA_MEMORY_EXTRACTION_SETTINGS_GET" }, f.optionsSender);
  assert.equal(defaults.ok, true);
  assert.equal(defaults.settings.enabled, false);
  const selected = { ...defaults.settings, enabled: true, modelId: "test-selected-text-model" };
  const saved = await f.send({ type: "ZETA_MEMORY_EXTRACTION_SETTINGS_SAVE", settings: selected,
    expectedRevision: 0 }, f.optionsSender);
  assert.equal(saved.ok, true);
  const status = await f.send({ type: "ZETA_MEMORY_EXTRACTION_STATUS" });
  assert.equal(status.settings.modelId, selected.modelId);
  assert.equal(JSON.stringify(status).includes("test-secret"), false);
  const prepared = await f.send({ type: "ZETA_MEMORY_EXTRACT", snapshot: snapshot() });
  assert.equal(prepared.ok, true);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, "https://api.openai.com/v1/chat/completions");
  assert.equal(f.requests[0].options.body.model, selected.modelId);
  const committed = await f.send({ type: "ZETA_MEMORY_EXTRACT_COMMIT", token: prepared.token });
  assert.equal(committed.ok, true);
  assert.equal(committed.added, 1);
  assert.equal(committed.room.items[0].reviewStatus, "pending");
  assert.equal(committed.room.items[0].pinned, false);
  assert.equal(JSON.stringify(f.local).includes("test-secret"), false);
  assert.equal(JSON.stringify(committed).includes("test-secret"), false);
  const overview = await f.send({ type: "ZETA_MEMORY_OVERVIEW_ACTIVE" },
    { id: sender.id, url: `chrome-extension://${sender.id}/popup.html` });
  assert.equal(overview.ok, true);
  assert.equal(overview.overview.lastAnalyzedTopic.text, "도서관 약속");
  assert.equal(overview.overview.memoryKeywords[0].memoryId, committed.room.items[0].id);
  assert.equal(f.requests.length, 1, "popup read must not call the provider again");
  assert.equal(JSON.stringify(overview).includes("test-secret"), false);
  assert.equal((await f.send({ type: "ZETA_MEMORY_OVERVIEW_ACTIVE" })).ok, false);
});

test("worker extraction rejects foreign senders and disabled setting without network activity", async () => {
  const f = workerFixture();
  for (const who of [{ ...sender, id: "evil" }, { ...sender, url: "https://example.com/" }]) {
    const result = await f.send({ type: "ZETA_MEMORY_EXTRACT", snapshot: snapshot() }, who);
    assert.equal(result.ok, false);
    assert.equal(result.code, "SENDER");
  }
  const disabled = await f.send({ type: "ZETA_MEMORY_EXTRACT", snapshot: snapshot() });
  assert.equal(disabled.ok, false);
  assert.equal(disabled.code, "DISABLED");
  assert.equal(f.requests.length, 0);
});

test("offline prompt context reads live top room with no AI settings/key or writes", async () => {
  const f = workerFixture();
  for (const key of Object.keys(f.session)) delete f.session[key];
  const first = await f.send({ type: "ZETA_MEMORY_PROMPT_CONTEXT" });
  assert.equal(first.ok, true); assert.equal(first.roomKey, roomKey);
  f.setTopUrl("https://zeta-ai.io/ko/rooms/room-b");
  assert.equal((await f.send({ type: "ZETA_MEMORY_PROMPT_CONTEXT" })).roomKey, "https://zeta-ai.io:room-b");
  assert.equal(f.requests.length, 0); assert.deepEqual(f.local, {});
  assert.equal((await f.send({ type: "ZETA_MEMORY_PROMPT_CONTEXT" }, f.optionsSender)).ok, false);
  f.setTopUrl("https://zeta-ai.io.evil.example/ko/rooms/room-a");
  assert.equal((await f.send({ type: "ZETA_MEMORY_PROMPT_CONTEXT" })).ok, false);
});
