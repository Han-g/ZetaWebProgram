"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Popup = require("../extension/src/memory-overview-popup.js");
const clone = value => structuredClone(value);
const settle = async () => { for (let n = 0; n < 4; n++) await new Promise(resolve => setImmediate(resolve)); };
const roomKey = "https://zeta-ai.io:popup-room";
function item(id, fields = {}) { return { id, text: `도서관에서 만난 ${id}`, category: "promise", pinned: false,
  reviewStatus: "pending", revision: 1, createdAt: 100, origin: "automatic", source: { messageId: `message-${id}`, version: 1 }, ...fields }; }
function response() {
  return { ok: true, context: { tabId: 1, roomKey }, room: { roomKey, revision: 3, items: [
    item("a", { pinned: true, reviewStatus: "accepted" }), item("b", { createdAt: 200 }), item("c", { reviewStatus: "rejected" })
  ] }, overview: { roomKey, memoryKeywords: [
    { memoryId: "a", memoryRevision: 1, keywords: ["도서관"] },
    { memoryId: "b", memoryRevision: 1, keywords: ["만난"] },
    { memoryId: "c", memoryRevision: 1, keywords: ["제외키워드"] }
  ], lastAnalyzedTopic: { text: "다음 만남 장소를 정하는 대화", keywords: ["만남"], analyzedAt: 1000, messageCount: 4 } }, topicStatus: "current" };
}
class Element {
  constructor(tag = "div") { this.tagName = tag; this.children = []; this.listeners = {}; this.attrs = {}; this.value = "visible"; this._text = ""; this.hidden = false; this.disabled = false; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(""); }
  set innerHTML(_) { throw new Error("Unsafe HTML renderer"); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this._text = ""; this.children = nodes; }
  addEventListener(type, fn) { this.listeners[type] = fn; }
  setAttribute(key, value) { this.attrs[key] = value; }
  click() { this.listeners.click?.(); }
}
function event() {
  const listeners = new Set(); return { addListener(fn) { listeners.add(fn); }, removeListener(fn) { listeners.delete(fn); }, fire(...args) { for (const listener of listeners) listener(...args); }, count() { return listeners.size; } };
}
function setup(send = async () => response()) {
  const ids = ["memory-overview", "memory-overview-status", "memory-overview-refresh", "memory-review-filter", "memory-overview-items",
    "memory-filter-status", "memory-overview-keywords", "memory-keywords-note", "memory-topic-keywords", "memory-topic-text", "memory-topic-meta",
    "memory-topic-status", "memory-overview-room", "memory-overview-counts"];
  const nodes = Object.fromEntries(ids.map(id => [id, new Element()])), calls = [], timers = new Map(); let serial = 0;
  const storage = event(), activated = event(), updated = event();
  const controller = Popup.createController({ document: { getElementById: id => nodes[id], createElement: tag => new Element(tag) },
    chromeApi: { runtime: { async sendMessage(message) { calls.push(clone(message)); return send(message); } },
      storage: { onChanged: storage }, tabs: { onActivated: activated, onUpdated: updated } },
    delay(fn) { const id = ++serial; timers.set(id, fn); return id; }, cancelDelay(id) { timers.delete(id); } });
  return { nodes, calls, controller, storage, activated, updated, timers,
    flush() { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(fn => fn()); } };
}

test("popup reads local overview only and renders stored counts, topic and memory details", async () => {
  const fixture = response(), original = clone(fixture), ui = setup(async () => fixture); await settle();
  assert.deepEqual(ui.calls, [{ type: "ZETA_MEMORY_OVERVIEW_ACTIVE" }]);
  assert.equal(ui.nodes["memory-overview"].hidden, false);
  assert.match(ui.nodes["memory-overview-counts"].textContent, /저장 3개 · 채택 1개 · 검토 대기 1개/);
  assert.match(ui.nodes["memory-overview-counts"].textContent, /거절 1개 · 고정 1개/);
  assert.equal(ui.nodes["memory-topic-text"].textContent, fixture.overview.lastAnalyzedTopic.text);
  assert.match(ui.nodes["memory-topic-meta"].textContent, /메시지 4개 기준/);
  assert.match(ui.nodes["memory-topic-status"].textContent, /일치합니다/);
  assert.match(ui.nodes["memory-overview-items"].textContent, /고정 · 약속 · 채택/);
  assert.match(ui.nodes["memory-overview-items"].textContent, /메시지 ID: message-a/);
  assert.equal(ui.nodes["memory-overview-items"].children.length, 2);
  assert.deepEqual(fixture, original, "Rendering must not mutate memories or overview");
});

test("keyword click filters actual memories and rejected/stale/deleted keyword refs are excluded", async () => {
  const value = response(); value.overview.memoryKeywords.push(
    { memoryId: "b", memoryRevision: 0, keywords: ["오래된 단어"] }, { memoryId: "gone", memoryRevision: 1, keywords: ["삭제된 단어"] });
  const ui = setup(async () => value); await settle();
  const chips = ui.nodes["memory-overview-keywords"];
  assert.deepEqual(chips.children.map(node => node.textContent), ["전체", "도서관 (1)", "만난 (1)"]);
  chips.children[1].click();
  assert.equal(ui.nodes["memory-overview-items"].children.length, 1);
  assert.match(ui.nodes["memory-overview-items"].textContent, /message-a/);
  assert.equal(chips.children[1].attrs["aria-pressed"], "true");
  chips.children[0].click();
  ui.nodes["memory-review-filter"].value = "rejected"; ui.nodes["memory-review-filter"].listeners.change();
  assert.equal(ui.nodes["memory-overview-items"].children.length, 1);
  assert.match(ui.nodes["memory-overview-items"].textContent, /message-c/);
});

test("legacy memories remain visible with honest empty keyword/topic states", async () => {
  const value = response(); value.overview = null; const ui = setup(async () => value); await settle();
  assert.match(ui.nodes["memory-keywords-note"].textContent, /아직 저장된 키워드가 없습니다/);
  assert.match(ui.nodes["memory-topic-text"].textContent, /아직 저장된 분석 주제가 없습니다/);
  assert.equal(ui.nodes["memory-topic-status"].textContent, "");
  assert.equal(ui.nodes["memory-overview-items"].children.length, 2);
});

test("empty room and failed/unsupported queries never masquerade as saved memories", async () => {
  const value = response(); value.room.items = []; value.overview.memoryKeywords = [];
  const ui = setup(async () => value); await settle();
  assert.match(ui.nodes["memory-overview-items"].textContent, /저장된 기억이 없습니다/);
  const rejected = setup(async () => ({ ok: false, error: "제타 채팅방에서 열어 주세요." })); await settle();
  assert.equal(rejected.nodes["memory-overview"].hidden, true);
  assert.equal(rejected.nodes["memory-overview-status"].textContent, "제타 채팅방에서 열어 주세요.");
  const broken = setup(async () => { throw new Error("secret transport detail"); }); await settle();
  assert.equal(broken.nodes["memory-overview-status"].textContent.includes("secret"), false);
  assert.equal(broken.nodes["memory-overview-refresh"].disabled, false);
});

test("changed or unverifiable dialogue is labeled as a previous analysis", async () => {
  for (const state of ["changed", "different_target", "unverified"]) {
    const value = response(); value.topicStatus = state; const ui = setup(async () => value); await settle();
    assert.equal(ui.nodes["memory-topic-status"].textContent.includes("일치합니다"), false);
    assert.match(ui.nodes["memory-topic-status"].textContent, /이전 분석|마지막으로 저장/);
  }
});

test("active tab change immediately hides prior room and drops late responses", async () => {
  let resolveOld, resolveNew;
  const promises = [new Promise(resolve => { resolveOld = resolve; }), new Promise(resolve => { resolveNew = resolve; })];
  const ui = setup(() => promises.shift()); ui.activated.fire({ tabId: 2 });
  assert.equal(ui.nodes["memory-overview"].hidden, true);
  ui.flush(); resolveOld(response()); await settle();
  assert.equal(ui.nodes["memory-overview"].hidden, true);
  const next = response(); next.room.roomKey = "https://zeta-ai.io:second"; next.context = { tabId: 2, roomKey: next.room.roomKey }; next.overview.roomKey = next.room.roomKey;
  resolveNew(next); await settle(); assert.match(ui.nodes["memory-overview-room"].textContent, /second/);
});

test("storage refresh is scoped and debounced; destroy detaches popup listeners", async () => {
  const ui = setup(); await settle(); const key = `zetaProbe.memory.v3.${encodeURIComponent(roomKey)}`;
  ui.storage.fire({ [key]: {} }, "session"); ui.storage.fire({ unrelated: {} }, "local");
  assert.equal(ui.timers.size, 0);
  ui.storage.fire({ [key]: {} }, "local"); ui.storage.fire({ [key]: {} }, "local");
  assert.equal(ui.timers.size, 1); ui.flush(); await settle(); assert.equal(ui.calls.length, 2);
  ui.updated.fire(99, { url: "irrelevant" }); assert.equal(ui.timers.size, 0);
  ui.updated.fire(1, { url: "new room" }); assert.equal(ui.nodes["memory-overview"].hidden, true);
  ui.controller.destroy(); assert.equal(ui.timers.size, 0); assert.equal(ui.storage.count(), 0); assert.equal(ui.activated.count(), 0);
});

test("untrusted memory and topic strings are rendered as text, never HTML", async () => {
  const value = response(); value.room.items[0].text = "<img src=x onerror=alert(1)>";
  value.overview.lastAnalyzedTopic.text = "<script>bad()</script>";
  const ui = setup(async () => value); await settle();
  assert.match(ui.nodes["memory-overview-items"].textContent, /<img src=x onerror=alert\(1\)>/);
  assert.equal(ui.nodes["memory-topic-text"].textContent, "<script>bad()</script>");
});
