"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const Store = require("../extension/src/character-draft-store.js");
function snapshot() {
  return {
    fields: { episode: "", concept: "달빛 도시", worldbook: "", character: "기존 인물", recommendedProfile: "", target: "이름: 렌\n성격: 침착", appearance: "흑발", scene: "", constraints: "" },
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

test("legacy v1 drafts gain episode, creativity and recommendation mode defaults while AI text and candidate edits remain exact", async () => {
  const legacy = snapshot(); delete legacy.fields.episode; delete legacy.fields.recommendedProfile;
  legacy.design.requestSeed = { fields: structuredClone(legacy.fields), sources: [], count: 3 };
  legacy.design.validatedText = '{"schemaVersion":1,"candidates":[]}';
  legacy.design.selectedId = "candidate-1";
  legacy.design.drafts = [{ id: "candidate-1", edits: { title: "직접 수정", target: "이름: 렌", appearance: "흑발",
    personality: "나만의 편집 성격", ability: "기록", scene: "", constraints: "" } }];
  const record = { schemaVersion: 1, revision: 9, savedAt: 1234, snapshot: legacy };
  const area = storage({ [Store.STORAGE_KEY]: record }), store = Store.createStore({ storage: area });
  const migrated = (await store.load()).snapshot;
  assert.equal(migrated.fields.episode, "");
  assert.equal(migrated.fields.recommendedProfile, "");
  assert.equal(migrated.design.creativity, "balanced");
  assert.equal(migrated.design.requestSeed.fields.episode, "");
  assert.equal(migrated.design.requestSeed.fields.recommendedProfile, "");
  assert.equal(migrated.design.requestSeed.creativity, "balanced");
  const defaultModes = { target: "recommend", appearance: "recommend", scene: "recommend", constraints: "recommend" };
  assert.deepEqual(migrated.design.fieldModes, defaultModes);
  assert.deepEqual(migrated.design.requestSeed.fieldModes, defaultModes);
  assert.equal(migrated.design.responseText, legacy.design.responseText);
  assert.equal(migrated.design.responseOriginalText, "");
  assert.equal(migrated.design.validatedText, legacy.design.validatedText);
  assert.equal(migrated.design.selectedId, legacy.design.selectedId);
  assert.deepEqual(migrated.design.drafts, legacy.design.drafts);
  assert.deepEqual(migrated.generated, legacy.generated);
  assert.deepEqual(migrated.profileDraft, legacy.profileDraft);
  assert.deepEqual(area.data[Store.STORAGE_KEY], record);
  assert.ok(!area.calls.some(call => call.kind === "set"));
});

test("field modes and original request modes survive reopening independently without changing character or AI text", async () => {
  const value = snapshot();
  value.design.fieldModes = { target: "manual", appearance: "recommend", scene: "manual", constraints: "manual" };
  value.design.requestSeed = { fields: structuredClone(value.fields), sources: [], count: 3,
    fieldModes: { appearance: "manual", constraints: "manual" } };
  const original = structuredClone(value);
  const area = storage(), first = Store.createStore({ storage: area, now: () => 1234 });
  await first.save(value, { expectedRevision: 0 });
  const loaded = await Store.createStore({ storage: area }).load();
  assert.deepEqual(loaded.snapshot.design.fieldModes, original.design.fieldModes);
  assert.deepEqual(loaded.snapshot.design.requestSeed.fieldModes,
    { target: "recommend", appearance: "manual", scene: "recommend", constraints: "manual" });
  assert.deepEqual(loaded.snapshot.fields, original.fields);
  assert.deepEqual(loaded.snapshot.design.requestSeed.fields, original.design.requestSeed.fields);
  assert.equal(loaded.snapshot.design.responseText, original.design.responseText);
  assert.deepEqual(loaded.snapshot.recommendation, original.recommendation);
  assert.deepEqual(loaded.snapshot.profileDraft, original.profileDraft);
  assert.deepEqual(value, original);
  loaded.snapshot.design.fieldModes.target = "recommend";
  assert.equal((await first.load()).snapshot.design.fieldModes.target, "manual");
});

test("invalid field mode maps cannot overwrite either current choices or original request bindings", async () => {
  const original = snapshot();
  original.design.fieldModes = { target: "manual" };
  const area = storage(), store = Store.createStore({ storage: area, now: () => 1234 });
  await store.save(original, { expectedRevision: 0 });
  const record = structuredClone(area.data[Store.STORAGE_KEY]);
  const callsBefore = area.calls.length;
  for (const invalid of [undefined, null, [], "manual", true, { target: "auto" }, { target: undefined },
    { scene: null }, { constraints: 1 }, { appearance: "MANUAL" }, { unknown: "manual" }]) {
    for (const boundary of ["design", "requestSeed"]) {
      const value = snapshot();
      if (boundary === "requestSeed") {
        value.design.requestSeed = { fields: value.fields, sources: [], count: 3, fieldModes: invalid };
      } else value.design.fieldModes = invalid;
      assert.throws(() => store.save(value, { expectedRevision: 1 }), { code: "INVALID" });
    }
  }
  assert.equal(area.calls.length, callsBefore);
  assert.deepEqual(area.data[Store.STORAGE_KEY], record);
});

test("multiple recommended profiles survive draft and request-seed storage without changing character or AI edits", async () => {
  const value = snapshot(), area = storage(), store = Store.createStore({ storage: area, now: () => 1234 });
  value.fields.recommendedProfile = "[추천 대화 프로필 1]\n이름: 신입\n설명: 첫날 입학\n\n[추천 대화 프로필 2]\n이름: 선배\n설명: 기숙사 안내자";
  value.design.requestSeed = { fields: { ...value.fields }, sources: [], count: 3 };
  value.design.drafts = [{ id: "candidate-1", edits: { title: "제목", target: "원하는 역할", appearance: "붉은 코트",
    personality: "수동 성격", ability: "수동 능력", scene: "", constraints: "" } }];
  await store.save(value, { expectedRevision: 0 });
  const restored = (await store.load()).snapshot;
  assert.equal(restored.fields.recommendedProfile, value.fields.recommendedProfile);
  assert.equal(restored.design.requestSeed.fields.recommendedProfile, value.fields.recommendedProfile);
  assert.equal(restored.fields.target, value.fields.target);
  assert.equal(restored.design.responseText, value.design.responseText);
  assert.deepEqual(restored.design.drafts, value.design.drafts);
  const saved = structuredClone(area.data);
  for (const recommendedProfile of [undefined, null, 1, [], {}]) {
    assert.throws(() => store.save({ ...value, fields: { ...value.fields, recommendedProfile } }, { expectedRevision: 1 }), { code: "INVALID" });
  }
  assert.deepEqual(area.data, saved);
});

function withBooks() {
  const draft = snapshot();
  draft.context.lorebooks = Array.from({ length: 5 }, (_, index) => ({
    url: "https://zeta-ai.io/ko/lorebooks/example-" + index,
    title: "설정집 " + index, text: "글".repeat(49998) + "끝" + index
  }));
  draft.context.sources = [{ url: "https://zeta-ai.io/ko/plots/example/profile" },
    ...draft.context.lorebooks.map(({ url }) => ({ url }))];
  draft.design.requestSeed = { fields: structuredClone(draft.fields), sources: structuredClone(draft.context.sources),
    lorebooks: structuredClone(draft.context.lorebooks), count: 3 };
  return draft;
}

test("five large books round-trip once on disk and independently through edit, reload and previous-draft recovery", async () => {
  const draft = withBooks(), area = storage(), first = Store.createStore({ storage: area, now: () => 1234 });
  draft.design.responseText = "작".repeat(200000);
  draft.generated.inputs = "문".repeat(300000);
  draft.recommendation.inputs = "자".repeat(200000);
  await first.save(draft, { expectedRevision: 0 });
  const saved = area.data[Store.STORAGE_KEY].snapshot;
  assert.equal(JSON.stringify(saved).split("글끝4").length, 2);
  const restored = (await Store.createStore({ storage: area }).load()).snapshot;
  assert.deepEqual(restored.context.lorebooks, draft.context.lorebooks);
  assert.deepEqual(restored.design.requestSeed.lorebooks, draft.design.requestSeed.lorebooks);
  assert.equal(restored.design.responseText, draft.design.responseText);
  restored.context.lorebooks[0].text = "본문이 갱신되었다";
  assert.equal(restored.design.requestSeed.lorebooks[0].text, draft.context.lorebooks[0].text);
  await first.save(restored, { expectedRevision: 1 });
  const updated = (await first.load()).snapshot;
  assert.equal(updated.context.lorebooks[0].text, "본문이 갱신되었다");
  assert.deepEqual(updated.design.requestSeed.lorebooks, draft.design.requestSeed.lorebooks);
  await first.save(snapshot(), { expectedRevision: 2, previous: draft });
  assert.equal((await first.load()).snapshot.context.lorebooks, undefined);
  const previous = (await first.loadPrevious()).snapshot;
  assert.deepEqual(previous.context.lorebooks, draft.context.lorebooks);
  assert.deepEqual(previous.design.requestSeed.lorebooks, draft.design.requestSeed.lorebooks);
});

test("draft rejects detached or malformed book data without replacing the last saved state", async () => {
  const draft = withBooks(), area = storage(), store = Store.createStore({ storage: area, now: () => 1234 });
  await store.save(draft, { expectedRevision: 0 });
  const before = structuredClone(area.data);
  for (const change of [s => { s.context.lorebooks = null; }, s => { s.context.lorebooks[0].apiKey = "secret"; },
    s => { s.context.lorebooks[0].url += "-other"; }, s => { s.design.requestSeed.lorebooks[0].text += "!"; },
    s => { s.design.requestSeed.sources[0].url = "https://zeta-ai.io/ko/plots/other/profile"; },
    s => { s.design.requestSeed.lorebooks[0].url += "-other"; }]) {
    const bad = structuredClone(draft);
    change(bad);
    assert.throws(() => store.save(bad, { expectedRevision: 1 }), { code: "INVALID" });
  }
  assert.deepEqual(area.data, before);
  area.data[Store.STORAGE_KEY].snapshot.context.lorebooks = [];
  await assert.rejects(store.load(), { code: "INVALID" });
});

test("episode and creativity survive round trips and invalid creativity cannot replace a saved draft", async () => {
  const area = storage(), store = Store.createStore({ storage: area, now: () => 1234 });
  let revision = 0;
  for (const mode of ["faithful", "balanced", "expansive"]) {
    const value = snapshot();
    value.fields.episode = "제목: 야간 도서관\n시작 상황과 첫 대사를 그대로 보존한다.";
    value.design.creativity = mode;
    value.design.requestSeed = { fields: value.fields, sources: [], count: 3, creativity: mode };
    await store.save(value, { expectedRevision: revision++ });
    const restored = (await store.load()).snapshot;
    assert.equal(restored.fields.episode, value.fields.episode);
    assert.equal(restored.design.creativity, mode);
    assert.equal(restored.design.requestSeed.creativity, mode);
    assert.equal(restored.design.responseText, value.design.responseText);
  }
  for (const invalid of [undefined, null, "wild", 0, {}]) {
    const value = snapshot(); value.design.creativity = invalid;
    assert.throws(() => store.save(value, { expectedRevision: revision }), { code: "INVALID" });
  }
  const extra = snapshot(); extra.fields.arbitrary = "do not store";
  assert.throws(() => store.save(extra, { expectedRevision: revision }), { code: "INVALID" });
  assert.equal((await store.load()).revision, revision);
});

test("legacy recommendation, applied-summary and output fingerprints remain evidence instead of being rebound by storage", async () => {
  const Prompt = require("../extension/src/character-prompt-core.js");
  const Traits = require("../extension/src/character-traits-core.js");
  const legacy = snapshot(); delete legacy.fields.episode; legacy.traits = {};
  const fieldNames = ["concept", "worldbook", "character", "target", "appearance", "scene", "constraints"];
  const sourceNames = ["concept", "worldbook", "character"];
  const sourceFingerprint = JSON.stringify([sourceNames.map(key => legacy.fields[key]), legacy.context.sources]);
  const designInputs = JSON.stringify({ fields: legacy.fields, sources: legacy.context.sources, count: 3 });
  legacy.recommendation.inputs = JSON.stringify([JSON.stringify(fieldNames.map(key => Prompt.cleanCharacterField(key, legacy.fields[key]))),
    legacy.context.sources, JSON.stringify(Traits.normalize(legacy.traits))]);
  legacy.design.applied = { id: "candidate-1", title: "항구 기록관", rationale: "항구의 기록을 다루는 역할", uncertainties: [],
    referenceSummary: { concept: "달빛 도시", character: "기존 인물" }, sourceFingerprint,
    requestId: "design-0123456789abcdef", designInputs };
  legacy.generated.inputs = JSON.stringify([legacy.fields, legacy.recommendation.values, legacy.context.sources, legacy.design.applied]);
  const area = storage({ [Store.STORAGE_KEY]: { schemaVersion: 1, revision: 7, savedAt: 1234, snapshot: legacy } });
  const restored = (await Store.createStore({ storage: area }).load()).snapshot;
  assert.equal(restored.fields.episode, "");
  assert.equal(restored.design.creativity, "balanced");
  assert.equal(restored.recommendation.inputs, legacy.recommendation.inputs);
  assert.equal(restored.design.applied.sourceFingerprint, sourceFingerprint);
  assert.equal(restored.design.applied.designInputs, designInputs);
  assert.equal(restored.generated.inputs, legacy.generated.inputs);
  assert.deepEqual(restored.design.applied, legacy.design.applied);
  assert.deepEqual(area.data[Store.STORAGE_KEY].snapshot, legacy);
});

test("cleared request output is stored separately from AI bindings and older drafts default to visible", async () => {
  const original = snapshot();
  assert.equal(Store.normalize(original).design.requestOutputCleared, false);
  original.design.requestOutputCleared = true;
  const area = storage(), store = Store.createStore({ storage: area, now: () => 1234 });
  await store.save(original, { expectedRevision: 0 });
  const restored = (await store.load()).snapshot;
  assert.equal(restored.design.requestOutputCleared, true);
  assert.equal(restored.design.responseText, original.design.responseText);
  assert.deepEqual(restored.fields, original.fields);
  for (const invalid of [null, 1, "true"]) {
    original.design.requestOutputCleared = invalid;
    assert.throws(() => Store.normalize(original), { code: "INVALID" });
  }
});

test("common JSON imports restore without a request seed and preserve the separate requested candidate count", async () => {
  const original = snapshot();
  original.design.responseMode = "import";
  original.design.importInputs = JSON.stringify({ fields: original.fields, sources: [] });
  original.design.validatedText = JSON.stringify({ schemaVersion: 1, candidates: [{ title: "항구 기록관", target: "이름: 하린",
    appearance: "검은 단발", personality: "차분함", ability: "기록 대조", rationale: "항구 인물과 어울림" }] });
  original.design.responseText = original.design.validatedText;
  const area = storage(), first = Store.createStore({ storage: area, now: () => 1234 });
  await first.save(original, { expectedRevision: 0 });
  const restored = (await Store.createStore({ storage: area }).load()).snapshot;
  assert.equal(restored.design.responseMode, "import");
  assert.equal(restored.design.importInputs, original.design.importInputs);
  assert.equal(restored.design.requestSeed, null);
  assert.equal(restored.design.count, 3);
  assert.equal(JSON.parse(restored.design.validatedText).candidates.length, 1);
  assert.equal(restored.design.responseText, original.design.responseText);
  assert.deepEqual(restored.fields, original.fields);
});

test("older draft records keep request binding by default and invalid import modes cannot overwrite them", async () => {
  const oldSnapshot = snapshot();
  const area = storage({ [Store.STORAGE_KEY]: { schemaVersion: 1, revision: 4, savedAt: 1234, snapshot: oldSnapshot } });
  const store = Store.createStore({ storage: area });
  assert.equal((await store.load()).snapshot.design.responseMode, "request");
  assert.equal((await store.load()).snapshot.design.importInputs, null);
  assert.equal(Store.normalize({ ...oldSnapshot, design: { ...oldSnapshot.design, responseMode: "request" } }).design.responseMode, "request");
  for (const invalid of [undefined, null, "external", "IMPORT", true, 1, {}, []]) {
    const value = snapshot(); value.design.responseMode = invalid;
    assert.throws(() => store.save(value, { expectedRevision: 4 }), { code: "INVALID" });
  }
  const badCount = snapshot(); badCount.design.responseMode = "import"; badCount.design.count = 1;
  assert.throws(() => store.save(badCount, { expectedRevision: 4 }), { code: "INVALID" });
  for (const invalid of [undefined, false, 1, {}, []]) {
    const value = snapshot(); value.design.importInputs = invalid;
    assert.throws(() => store.save(value, { expectedRevision: 4 }), { code: "INVALID" });
  }
  const longSignature = snapshot(); longSignature.design.importInputs = "x".repeat(200001);
  assert.throws(() => store.save(longSignature, { expectedRevision: 4 }), { code: "SIZE" });
  assert.equal(area.data[Store.STORAGE_KEY].revision, 4);
  assert.deepEqual(area.data[Store.STORAGE_KEY].snapshot, oldSnapshot);
  assert.ok(!area.calls.some(call => call.kind === "set"));
});

test("quote-repair originals survive reopening with invalid quotes, raw newlines and whitespace intact", async () => {
  const original = snapshot();
  original.design.responseOriginalText = ' \r\n{"title":"그는 "기록관"이다",\n"target":"이름: 렌\n관계: 동료"}\t ';
  original.design.responseText = '{"title":"그는 \\"기록관\\"이다","target":"이름: 렌\\n관계: 동료"}';
  const area = storage(), first = Store.createStore({ storage: area, now: () => 1234 });
  await first.save(original, { expectedRevision: 0 });
  const restored = (await Store.createStore({ storage: area }).load()).snapshot;
  assert.equal(restored.design.responseOriginalText, original.design.responseOriginalText);
  assert.equal(restored.design.responseText, original.design.responseText);
  assert.equal(area.data[Store.STORAGE_KEY].schemaVersion, 1);
  assert.equal(area.data[Store.STORAGE_KEY].snapshot.design.responseOriginalText, original.design.responseOriginalText);
});

test("quote-repair originals accept the response limit and reject invalid or oversized replacements without writing", async () => {
  const original = snapshot(); original.design.responseOriginalText = "원".repeat(40000);
  const area = storage(), store = Store.createStore({ storage: area, now: () => 1234 });
  await store.save(original, { expectedRevision: 0 });
  const saved = structuredClone(area.data[Store.STORAGE_KEY]);
  const callsBefore = area.calls.length;
  for (const invalid of [undefined, null, true, 1, {}, []]) {
    const value = snapshot(); value.design.responseOriginalText = invalid;
    assert.throws(() => store.save(value, { expectedRevision: 1 }), { code: "INVALID" });
  }
  const oversized = snapshot(); oversized.design.responseOriginalText = "원".repeat(40001);
  assert.throws(() => store.save(oversized, { expectedRevision: 1 }), { code: "SIZE" });
  assert.equal(oversized.design.responseOriginalText.length, 40001);
  assert.equal(area.calls.length, callsBefore);
  assert.deepEqual(area.data[Store.STORAGE_KEY], saved);
  assert.equal((await Store.createStore({ storage: area }).load()).snapshot.design.responseOriginalText, original.design.responseOriginalText);
});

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

test("long generated prompts and API drafts survive storage without clipping source, character or AI results", async () => {
  const Prompt = require("../extension/src/character-prompt-core.js");
  const original = snapshot();
  original.fields = { ...original.fields, concept: "설".repeat(20000), worldbook: "", character: "인".repeat(20000) };
  const prompt = Prompt.buildCharacterPrompt(original.fields);
  assert.ok(prompt.length > 40000 && prompt.length < 60000);
  original.generated.text = prompt;
  original.imagePrompt = prompt;
  const area = storage(), first = Store.createStore({ storage: area });
  await first.save(original, { expectedRevision: 0 });
  const restored = (await Store.createStore({ storage: area }).load()).snapshot;
  assert.equal(restored.generated.text, prompt);
  assert.equal(restored.imagePrompt, prompt);
  assert.deepEqual(restored.fields, original.fields);
  assert.equal(restored.design.responseText, original.design.responseText);
  for (const key of ["generated", "imagePrompt"]) {
    const invalid = snapshot();
    if (key === "generated") invalid.generated.text = "초".repeat(60001);
    else invalid.imagePrompt = "초".repeat(60001);
    assert.throws(() => first.save(invalid, { expectedRevision: 1 }), { code: "SIZE" });
  }
  assert.equal((await first.load()).snapshot.generated.text, prompt);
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
