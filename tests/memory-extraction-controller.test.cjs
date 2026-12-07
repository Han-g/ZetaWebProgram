"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Controller = require("../extension/src/memory-extraction-controller.js");
const clone = value => structuredClone(value);
const settle = async () => { for (let n = 0; n < 5; n++) await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
function message(id, role = "assistant", fields = {}) {
  return { messageId: id, role, text: `${id} 본문`, stableId: true, version: 1, hash: "a123bcde",
    variantKey: null, state: "completion_candidate", lastChangedAt: 1000, ...fields };
}
function setup({ enabled = true, state = "completion_candidate", handler } = {}) {
  const fixture = { view: { roomKey: "https://zeta-ai.io:room-a", observationId: "session-a", paused: false,
    memoryLoading: false, interaction: { generating: false, editing: false },
    messages: [message("u1", "user"), message("a1", "assistant", { state })] },
    settings: { enabled, revision: 1, providerId: "openai", modelId: "model" }, calls: [], states: [], saved: [] };
  fixture.controller = Controller.createController({ getView: () => fixture.view, now: () => 5000,
    onState: state => fixture.states.push(clone(state)), onSaved: room => fixture.saved.push(clone(room)),
    request: async (type, data = {}) => {
      fixture.calls.push({ type, data: clone(data) });
      if (type === "ZETA_MEMORY_EXTRACTION_STATUS") return { settings: fixture.settings };
      if (handler) { const result = handler(type, data, fixture); if (result !== undefined) return result; }
      if (type === "ZETA_MEMORY_EXTRACT") return { token: "token-a", reason: "prepared", count: 1 };
      if (type === "ZETA_MEMORY_EXTRACT_COMMIT") return { room: { roomKey: fixture.view.roomKey }, added: 1, reason: "saved" };
      if (type === "ZETA_MEMORY_EXTRACT_CANCEL") return { cancelled: true };
      throw new Error("unexpected message");
    } });
  fixture.count = type => fixture.calls.filter(call => call.type === type).length;
  return fixture;
}

test("disabled settings never send conversation; only settings lookup runs", async () => {
  const f = setup({ enabled: false }); await f.controller.refreshSettings(); f.controller.tick();
  assert.equal(await f.controller.extractNow(), false); await settle();
  assert.equal(f.count("ZETA_MEMORY_EXTRACT"), 0); assert.equal(f.controller.getState().canExtract, false);
});

test("confirmed stable reply is extracted and committed exactly once across DOM polls", async () => {
  const f = setup(); await f.controller.refreshSettings();
  for (let n = 0; n < 10; n++) f.controller.tick(); await settle();
  f.controller.tick(); await settle();
  assert.equal(f.count("ZETA_MEMORY_EXTRACT"), 1); assert.equal(f.count("ZETA_MEMORY_EXTRACT_COMMIT"), 1);
  assert.equal(f.saved.length, 1); assert.match(f.controller.getState().status, /검토 대기 기억 1개 저장 완료/);
  const snapshot = f.calls.find(call => call.type === "ZETA_MEMORY_EXTRACT").data.snapshot;
  assert.equal(snapshot.messages[0].role, "user"); assert.equal(snapshot.target.messageId, "a1");
  assert.equal(snapshot.observationId, "session-a"); assert.equal(Object.hasOwn(snapshot, "apiKey"), false);
});

test("baseline and quiet-only states require explicit extraction instead of paid automatic calls", async () => {
  for (const state of ["unknown", "settled_candidate"]) {
    const f = setup({ state }); await f.controller.refreshSettings(); f.controller.tick(); await settle();
    assert.equal(f.count("ZETA_MEMORY_EXTRACT"), 0);
    assert.equal(await f.controller.extractNow(), true); assert.equal(f.count("ZETA_MEMORY_EXTRACT"), 1);
  }
});

test("streaming, editing, interrupted, passive candidate switch and recent changes never extract", async () => {
  for (const mutate of [
    f => { f.view.interaction.generating = true; }, f => { f.view.interaction.editing = true; },
    f => { f.view.messages.at(-1).state = "interrupted"; }, f => { f.view.messages.at(-1).state = "variant_selected"; },
    f => { f.view.messages.at(-1).lastChangedAt = 4500; }, f => { f.view.messages.at(-1).stableId = false; },
    f => { f.view.messages.push(message("u2", "user")); }, f => { f.view.memoryLoading = true; }
  ]) {
    const f = setup(); mutate(f); await f.controller.refreshSettings(); f.controller.tick();
    assert.equal(await f.controller.extractNow(), false); await settle(); assert.equal(f.count("ZETA_MEMORY_EXTRACT"), 0);
  }
});

test("changed answer discards late API token and automatically processes the new completed version", async () => {
  const gate = deferred(); let calls = 0;
  const f = setup({ handler: type => type === "ZETA_MEMORY_EXTRACT" && ++calls === 1 ? gate.promise : undefined });
  await f.controller.refreshSettings(); f.controller.tick(); await settle();
  Object.assign(f.view.messages.at(-1), { text: "새 답변", version: 2, hash: "12345678" });
  f.controller.tick(); gate.resolve({ token: "old-token", reason: "prepared" }); await settle();
  assert.equal(f.count("ZETA_MEMORY_EXTRACT_COMMIT"), 0); assert.equal(f.count("ZETA_MEMORY_EXTRACT_CANCEL"), 1);
  f.controller.tick(); await settle(); assert.equal(f.count("ZETA_MEMORY_EXTRACT_COMMIT"), 1);
  assert.equal(f.calls.filter(call => call.type === "ZETA_MEMORY_EXTRACT").at(-1).data.snapshot.target.version, 2);
});

test("navigation and a changed context message invalidate a captured snapshot", async () => {
  const f = setup(); await f.controller.refreshSettings();
  const snapshot = Controller.capture(f.view, { now: 5000 }); assert.equal(f.controller.isCurrent(snapshot), true);
  f.view.messages[0].text += " 수정"; assert.equal(f.controller.isCurrent(snapshot), false);
  f.view.messages[0].text = snapshot.messages[0].text; f.view.roomKey = "https://zeta-ai.io:room-b";
  assert.equal(f.controller.isCurrent(snapshot), false);
  f.view.roomKey = snapshot.roomKey; f.view.observationId = "new-session"; assert.equal(f.controller.isCurrent(snapshot), false);
});

test("a click invalidates immediately before DOM content changes", async () => {
  const gate = deferred(), f = setup({ handler: type => type === "ZETA_MEMORY_EXTRACT" ? gate.promise : undefined });
  await f.controller.refreshSettings(); f.controller.tick(); await settle();
  const snapshot = f.calls.find(call => call.type === "ZETA_MEMORY_EXTRACT").data.snapshot;
  f.controller.invalidate(); assert.equal(f.controller.isCurrent(snapshot), false);
  gate.resolve({ token: "old-token", reason: "prepared" }); await settle();
  f.controller.tick(); await settle(); assert.equal(f.count("ZETA_MEMORY_EXTRACT"), 1); assert.equal(f.saved.length, 0);
});

test("failed requests never loop automatically but explicit retry can succeed", async () => {
  let fail = true;
  const f = setup({ handler: type => { if (type === "ZETA_MEMORY_EXTRACT" && fail) throw new Error("API 키를 등록해 주세요."); } });
  await f.controller.refreshSettings(); f.controller.tick(); await settle(); f.controller.tick(); await settle();
  assert.equal(f.count("ZETA_MEMORY_EXTRACT"), 1); assert.match(f.controller.getState().status, /실패/);
  f.view.messages.unshift(message("newly-visible", "user"));
  f.controller.tick(); await settle(); assert.equal(f.count("ZETA_MEMORY_EXTRACT"), 1);
  fail = false; assert.equal(await f.controller.extractNow(), true); assert.equal(f.saved.length, 1);
});

test("stored duplicates do not commit again", async () => {
  const f = setup({ handler: type => type === "ZETA_MEMORY_EXTRACT" ? { reason: "duplicate", added: 0 } : undefined });
  await f.controller.refreshSettings(); await f.controller.extractNow();
  assert.equal(f.count("ZETA_MEMORY_EXTRACT_COMMIT"), 0); assert.match(f.controller.getState().status, /이미 처리/);
});

test("settings changes invalidate prepared work and preserve existing memory", async () => {
  const gate = deferred(), f = setup({ handler: type => type === "ZETA_MEMORY_EXTRACT" ? gate.promise : undefined });
  await f.controller.refreshSettings(); f.controller.tick(); await settle();
  f.settings = { ...f.settings, enabled: false, revision: 2 }; await f.controller.refreshSettings();
  gate.resolve({ token: "old-token", reason: "prepared" }); await settle();
  assert.equal(f.count("ZETA_MEMORY_EXTRACT_COMMIT"), 0); assert.equal(f.saved.length, 0);
});

test("capture uses complete recent messages within both limits, never clips an oversized answer", () => {
  const f = setup();
  f.view.messages = Array.from({ length: 20 }, (_, index) => message(`m${index}`, index === 19 ? "assistant" : "user"));
  let snapshot = Controller.capture(f.view, { now: 5000 });
  assert.equal(snapshot.messages.length, 12); assert.equal(snapshot.messages[0].messageId, "m8");
  f.view.messages = [message("old", "user", { text: "x".repeat(11999) }), message("a")];
  snapshot = Controller.capture(f.view, { now: 5000 }); assert.equal(snapshot.messages.length, 1);
  f.view.messages.at(-1).text = "🌸".repeat(12001);
  assert.throws(() => Controller.capture(f.view, { now: 5000 }), /12,000/);
});
