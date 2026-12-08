"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Store = require("../extension/src/character-draft-store.js");
function snapshot() {
  return {
    fields: { concept: "달빛 도시", worldbook: "", character: "기존 인물", target: "이름: 렌\n성격: 침착", appearance: "흑발", scene: "", constraints: "" },
    traits: { gender: { option: "male", custom: "" }, height: { option: "other", custom: "" } },
    context: { sources: [], profileImages: [], warnings: [], createdAt: null },
    recommendation: { present: true, values: { appearance: "흑발", personality: "침착", ability: "기록" }, variant: 0, inputs: "before", edited: true, rationale: "추천 이유", warnings: "참고" },
    design: { count: 3, requestSeed: null, responseText: '{"unfinished":', validatedText: "", selectedId: "", drafts: [], applied: null },
    generated: { text: "이전 생성 결과", inputs: "before" }, imagePrompt: "직접 고친 이미지 요청문", workflow: "prompt",
    profileDraft: { name: "렌", description: "설명\n보존", visible: true }
  };
}
function storage(initial = {}) {
  const data = structuredClone(initial), calls = [];
  return { data, calls, async get(key) { calls.push({ kind: "get", key }); return { [key]: structuredClone(data[key]) }; },
    async set(values) { calls.push({ kind: "set", keys: Object.keys(values) }); Object.assign(data, structuredClone(values)); } };
}
function sharedLocks() {
  let queue = Promise.resolve(); const calls = [];
  return { calls, request(name, options, action) {
    calls.push({ name, options }); const result = queue.then(action); queue = result.catch(() => {}); return result;
  } };
}

test("draft survives a new store with incomplete AI text, invalid in-progress custom input and all character data intact", async () => {
  const area = storage({ "zetaProbe.memory.v3.room": { pinned: true }, unrelated: "keep" });
  const first = Store.createStore({ storage: area, now: () => 1234 }), input = snapshot();
  const saved = await first.save(input, { expectedRevision: 0 });
  assert.equal(saved.revision, 1); assert.equal(saved.savedAt, 1234);
  const second = Store.createStore({ storage: area }), loaded = await second.load();
  assert.deepEqual(loaded.snapshot, Store.normalize(input));
  assert.equal(loaded.snapshot.design.responseText, '{"unfinished":');
  assert.equal(loaded.snapshot.traits.height.option, "other"); assert.equal(loaded.snapshot.traits.height.custom, "");
  assert.equal(loaded.snapshot.profileDraft.description, "설명\n보존");
  assert.deepEqual(area.data["zetaProbe.memory.v3.room"], { pinned: true }); assert.equal(area.data.unrelated, "keep");
  assert.ok(area.calls.every(call => call.key === Store.STORAGE_KEY || call.keys?.join() === Store.STORAGE_KEY));
  loaded.snapshot.fields.target = "changed return value";
  assert.equal((await first.load()).snapshot.fields.target, input.fields.target);
});

test("source metadata is bounded to public profile image URLs while drafts can start without any source", async () => {
  const value = snapshot();
  const profile = "https://zeta-ai.io/ko/plots/example/profile";
  value.context.sources = [{ url: profile }];
  value.context.profileImages = [{ url: "https://image.zeta-ai.io/profile-image/person/portrait.webp?w=300", sourceUrl: profile, label: "사진" }];
  assert.equal(Store.normalize(value).context.profileImages[0].label, "사진");
  value.context.profileImages[0].url = "https://attacker.invalid/private.png";
  assert.throws(() => Store.normalize(value), { code: "INVALID" });
  value.context.profileImages[0].url = "data:image/png;base64,secret";
  assert.throws(() => Store.normalize(value), { code: "INVALID" });
});

test("unknown credential/token/image fields are rejected at nested boundaries before storage", async () => {
  const area = storage(), store = Store.createStore({ storage: area });
  for (const add of [s => { s.apiKey = "secret"; }, s => { s.fields.apiKey = "secret"; }, s => { s.profileDraft.token = "live-target"; },
    s => { s.design.requestSeed = { fields: s.fields, count: 3, sources: [], apiKey: "secret" }; },
    s => { s.context.profileImages = [{ url: "x", sourceUrl: "x", label: "x", dataBase64: "private" }]; }]) {
    const value = snapshot(); add(value); assert.throws(() => store.save(value, { expectedRevision: 0 }), { code: "INVALID" });
  }
  assert.deepEqual(area.data, {}); assert.equal(area.calls.length, 0);
});

test("oversized snapshots reject without clipping and malformed records do not get silently reset", async () => {
  const area = storage(), store = Store.createStore({ storage: area });
  const long = snapshot(); long.design.responseText = "가".repeat(200001);
  assert.throws(() => store.save(long, { expectedRevision: 0 }), { code: "SIZE" });
  assert.equal(long.design.responseText.length, 200001);
  const huge = snapshot();
  for (const key of Object.keys(huge.fields)) huge.fields[key] = "가".repeat(40000);
  huge.design.responseText = "나".repeat(200000); huge.generated.inputs = "다".repeat(300000);
  huge.recommendation.inputs = "라".repeat(200000); huge.design.validatedText = "마".repeat(40000);
  huge.imagePrompt = "바".repeat(40000);
  assert.throws(() => store.save(huge, { expectedRevision: 0 }), { code: "SIZE" });
  area.data[Store.STORAGE_KEY] = { schemaVersion: 99, revision: 2, savedAt: 100, snapshot: snapshot() };
  await assert.rejects(store.load(), { code: "INVALID" });
  await assert.rejects(store.save(snapshot(), { expectedRevision: 0 }), { code: "INVALID" });
  assert.equal(area.data[Store.STORAGE_KEY].schemaVersion, 99);
});

test("optimistic revisions prevent an older tab from overwriting a newer draft", async () => {
  const area = storage(), locks = sharedLocks();
  const a = Store.createStore({ storage: area, locks, now: () => 200 }), b = Store.createStore({ storage: area, locks, now: () => 201 });
  assert.equal(await a.load(), null); assert.equal(await b.load(), null);
  const newDraft = snapshot(); newDraft.fields.target = "newer tab";
  const outcomes = await Promise.allSettled([a.save(newDraft, { expectedRevision: 0 }), b.save(snapshot(), { expectedRevision: 0 })]);
  assert.equal(outcomes[0].status, "fulfilled"); assert.equal(outcomes[1].reason.code, "CONFLICT");
  assert.equal((await b.load()).snapshot.fields.target, "newer tab");
  await assert.rejects(a.save(snapshot(), { expectedRevision: 0 }), { code: "CONFLICT" });
  assert.ok(locks.calls.every(call => call.options.mode === "exclusive"));
});

test("fallback stores sharing one storage wrapper serialize and queued saves snapshot input immediately", async () => {
  const area = storage(), a = Store.createStore({ storage: area, locks: null, now: () => 200 }), b = Store.createStore({ storage: area, locks: null, now: () => 200 });
  const input = snapshot(); const first = a.save(input, { expectedRevision: 0 }); input.fields.target = "mutated later";
  const second = b.save(snapshot(), { expectedRevision: 0 });
  await first; await assert.rejects(second, { code: "CONFLICT" });
  assert.equal((await a.load()).snapshot.fields.target, snapshot().fields.target);
});

test("quota and read failures stay private and cannot advance the stored revision", async () => {
  const area = storage(), store = Store.createStore({ storage: area, now: () => 1000 });
  await store.save(snapshot(), { expectedRevision: 0 });
  const originalSet = area.set; area.set = async () => { throw new Error("private-storage-sentinel"); };
  await assert.rejects(store.save(snapshot(), { expectedRevision: 1 }), error => {
    assert.deepEqual(Store.safeError(error), { code: "STORAGE", message: error.message });
    assert.ok(!error.message.includes("private-storage-sentinel")); return true;
  });
  assert.equal(area.data[Store.STORAGE_KEY].revision, 1);
  area.set = originalSet;
  const recovered = await store.save(snapshot(), { expectedRevision: 1 }); assert.equal(recovered.revision, 2);
});
