"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Design = require("../extension/src/character-design-core.js");
const Api = require("../extension/src/character-design-api.js");
const Settings = require("../extension/src/image-settings-core.js");
const Service = require("../extension/src/character-design-service.js");
const Files = require("../extension/src/character-context-files.js");
function resultFor(request) {
  const response = { schemaVersion: 1, requestId: request.requestId, worldSummary: "항구 도시", castSummary: "경비대장",
    unknowns: request.sourceIds.filter(id => id === "profile" || id.startsWith("lorebook-")).map(id => `${id}: 미열람`),
    candidates: Array.from({ length: request.count }, (_, n) => ({ id: `kind-${n + 1}`, title: "기록관", target: "신중한 기록관",
      appearance: "짧은 머리", personality: "신중함", ability: "문서 감별, 시간 필요", scene: "기록실", constraints: "마법 제외",
      rationale: "경비대와 협력", sourceIds: ["concept"], uncertainties: ["창작 제안"] })) };
  return { requestId: request.requestId, text: JSON.stringify(response), response };
}
function fixture() {
  const keyName = Settings.keyStorageKey("google"), state = { allowed: true, key: "test-google-key-not-a-real-key", calls: [], reads: [] };
  const chromeApi = { permissions: { async contains(value) { assert.deepEqual(value, { origins: ["https://generativelanguage.googleapis.com/*"] }); return state.allowed; } },
    storage: { session: { async get(name) { state.reads.push(name); assert.equal(name, keyName); return { [name]: state.key }; } } } };
  const client = { async recommend(value) { state.calls.push(value); return resultFor(value.request); } };
  const input = { fields: { episode: "야간 항구에서 분실 장부를 찾는 경비대장을 만난다.", concept: "마법 없는 항구", character: "경비대장", worldbook: "증기 기관 시대" }, sources: [], count: 3 };
  return { state, chromeApi, client, input, service: Service.createService({ chromeApi, client }) };
}

test("service keeps the current profile mode and drops previous suggestions even for old callers", async () => {
  const f = fixture();
  f.input.fields.recommendedProfile = "[추천 대화 프로필 1]\n별호: 공명자\n사용 무공: 무극멸신공";
  for (const profileMode of ["off", "creative", "template", "tone"]) {
    const options = { profileMode, priorSuggestions: { target: "이전 추천" } };
    const expected = Design.buildRequest(f.input.fields, { profileMode });
    const result = await f.service.recommend({ ...f.input, ...options });
    assert.equal(result.requestId, expected.requestId);
    assert.equal(f.state.calls.at(-1).request.text, expected.text);
    assert.doesNotMatch(JSON.stringify(f.state.calls.at(-1).request), /priorSuggestions|이전 추천/);
    assert.equal(expected.contextText.includes("공명자"), profileMode !== "off");
    assert.equal(expected.text.includes("고유 무공명"), ["template", "creative"].includes(profileMode));
  }
});

test("Gemini transport starts a standalone turn scoped to the current work", async () => {
  const f = fixture(), request = Design.buildRequest(f.input.fields);
  let body;
  const client = Api.createClient({ fetchImpl: async (_, options) => {
    body = JSON.parse(options.body);
    const content = { parts: [{ text: resultFor(request).text }] };
    return new Response(JSON.stringify({ candidates: [{ finishReason: "STOP", content }] }));
  } });
  const service = Service.createService({ chromeApi: f.chromeApi, client });
  await service.recommend({ ...f.input, priorSuggestions: { target: "한도겸" } });
  assert.match(body.systemInstruction.parts[0].text, /이전 대화·다른 작품·저장된 기억/);
  assert.deepEqual(body.contents, [{ role: "user", parts: [{ text: request.text }] }]);
  assert.doesNotMatch(JSON.stringify(body), /한도겸|priorSuggestions/);
});

test("service snapshots field modes and rejects changed manual values without applying the AI reply", async () => {
  const f = fixture();
  f.input.fields.target = "이름: 지호\n역할: 기록관";
  f.input.fields.scene = "";
  f.input.fieldModes = { target: "manual", scene: "manual" };
  f.client.recommend = async value => {
    f.state.calls.push(value);
    const result = resultFor(value.request);
    for (const candidate of result.response.candidates) Object.assign(candidate, value.request.manualFields);
    result.text = JSON.stringify(result.response);
    return result;
  };
  const pending = f.service.recommend(f.input);
  f.input.fieldModes.target = "recommend";
  const result = await pending;
  assert.equal(f.state.calls[0].request.fieldModes.target, "manual");
  assert.equal(result.response.candidates[0].target, f.input.fields.target);
  assert.equal(result.response.candidates[0].scene, "");
  f.input.fieldModes.target = "manual";
  f.client.recommend = async value => resultFor(value.request);
  await assert.rejects(f.service.recommend(f.input), { code: "INVALID_RESULT" });
  f.input.fields.target = "";
  await assert.rejects(f.service.recommend(f.input), { code: "INVALID_REQUEST" });
});

test("revision uses the existing key and one-candidate transport and rejects altered fixed traits", async () => {
  const f = fixture(), initial = Design.buildRequest(f.input.fields), original = resultFor(initial).response;
  const input = { ...f.input, response: original, id: "kind-1", edits: { personality: "다정함", ability: "화염 마법" } };
  const expected = Design.buildRevisionRequest(input.fields, { sources: [], count: 3 }, original, input.id, input.edits);
  f.client.recommend = async value => {
    f.state.calls.push(value);
    const response = { ...original, requestId: value.request.requestId, candidates: [{ ...original.candidates[0], ...input.edits,
      target: "역할·직업: 화염 마법 실습생\n목표·배경: 안전한 불꽃을 연구한다." }] };
    return { requestId: value.request.requestId, text: JSON.stringify(response) };
  };
  const result = await f.service.revise(input);
  assert.equal(f.state.calls.length, 1); assert.equal(f.state.calls[0].request.count, 1);
  assert.equal(f.state.calls[0].request.requestId, expected.requestId);
  assert.equal(f.state.calls[0].apiKey, f.state.key);
  assert.equal(result.response.candidates[0].ability, input.edits.ability);
  assert.equal(JSON.stringify(result).includes(f.state.key), false);
  f.client.recommend = async value => {
    const response = { ...original, requestId: value.request.requestId, candidates: [original.candidates[0]] };
    return { requestId: value.request.requestId, text: JSON.stringify(response) };
  };
  await assert.rejects(f.service.revise(input), { code: "INVALID_RESULT" });
  f.state.allowed = false;
  await assert.rejects(f.service.revise(input), { code: "PERMISSION_REQUIRED" });
});

test("revision snapshots edits before storage waits and shares the busy and cancellation guards", async () => {
  const f = fixture(), original = resultFor(Design.buildRequest(f.input.fields)).response;
  const controller = new AbortController(), input = { ...f.input, response: original, id: "kind-1", edits: { ability: "화염 마법" }, signal: controller.signal };
  let release;
  f.client.recommend = value => new Promise(resolve => { release = () => resolve(resultFor(value.request)); f.state.calls.push(value); });
  const pending = f.service.revise(input);
  input.edits.ability = "바뀐 능력";
  await assert.rejects(f.service.recommend(f.input), { code: "BUSY" });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.state.calls[0].request.revision.locked.ability, "화염 마법");
  controller.abort(); release();
  await assert.rejects(pending, { code: "CANCELLED" });
});
test("service reuses only the Google session key without touching memory or image selections", async () => {
  const f = fixture(), result = await f.service.recommend(f.input);
  assert.equal(f.state.calls.length, 1); assert.equal(f.state.calls[0].apiKey, f.state.key);
  assert.deepEqual(Object.keys(result), ["requestId", "text", "response"]);
  assert.equal(JSON.stringify(result).includes(f.state.key), false);
  assert.equal(result.requestId, Design.buildRequest(f.input.fields).requestId);
});

test("service binds creativity for recommendation and revision before asynchronous preparation", async () => {
  const f = fixture();
  f.input.creativity = "expansive";
  const original = resultFor(Design.buildRequest(f.input.fields, { creativity: "expansive" })).response;
  await f.service.recommend(f.input);
  assert.equal(f.state.calls[0].request.creativity, "expansive");
  const input = { ...f.input, creativity: "faithful", response: original, id: "kind-1", edits: { ability: "장부 대조" } };
  f.client.recommend = async value => {
    f.state.calls.push(value);
    const output = { ...original, requestId: value.request.requestId,
      candidates: [{ ...original.candidates[0], ...input.edits }] };
    return { requestId: value.request.requestId, text: JSON.stringify(output) };
  };
  const pending = f.service.revise(input); input.creativity = "expansive";
  await pending;
  assert.equal(f.state.calls[1].request.creativity, "faithful");
  f.input.creativity = "invalid";
  await assert.rejects(f.service.recommend(f.input), { code: "INVALID_REQUEST" });
  assert.equal(f.state.calls.length, 2);
});
test("missing key, permission failure and invalid input prevent requests", async () => {
  for (const [mutate, code] of [
    [f => { f.state.allowed = false; }, "PERMISSION_REQUIRED"],
    [f => { f.state.key = undefined; }, "KEY_REQUIRED"],
    [f => { f.input.count = 4; }, "INVALID_REQUEST"],
    [f => { f.chromeApi.permissions.contains = async () => { throw new Error("secret"); }; }, "PERMISSION_REQUIRED"]
  ]) {
    const f = fixture(); mutate(f); await assert.rejects(f.service.recommend(f.input), { code });
    assert.equal(f.state.calls.length, 0);
  }
});
test("large lorebooks need explicit file reuse and snapshot full context before permission awaits", async () => {
  const f = fixture(), uploaded = [];
  const sources = [1, 2].map(i => ({ url: `https://zeta-ai.io/ko/lorebooks/big-${i}` }));
  const lorebooks = sources.map(({ url }) => ({ url, title: "계약", text: "가".repeat(50000) }));
  const input = { ...f.input, sources, lorebooks };
  const service = Service.createService({ chromeApi: f.chromeApi, client: f.client, contextStore: {
    async ensure({ text }) {
      uploaded.push(text);
      return { fileUri: "https://generativelanguage.googleapis.com/v1beta/files/books", mimeType: "text/plain" };
    }
  } });
  await assert.rejects(service.recommend(input), error => {
    assert.equal(error.code, "CONTEXT_REQUIRED");
    assert.match(Service.safeError(error).message, /참고 자료 JSON/);
    return true;
  });
  assert.deepEqual(f.state.reads, []); assert.deepEqual(uploaded, []); assert.deepEqual(f.state.calls, []);
  const request = Design.buildRequest(input.fields, { sources, lorebooks });
  const pending = service.recommend({ ...input, reuseContext: true });
  lorebooks[0].text = "다른 작품";
  const result = await pending;
  assert.equal(result.requestId, request.requestId);
  assert.deepEqual(uploaded, [request.contextText]);
  assert.equal(f.state.calls.length, 1);
  assert.equal(f.state.calls[0].request.text, request.fileRequestText);
  assert.equal(f.state.calls[0].reference.mimeType, "text/plain");
});

test("service snapshots sources and desired traits before asynchronous reads", async () => {
  const f = fixture();
  f.input.sources = [{ url: "https://zeta-ai.io/ko/lorebooks/a", label: "설정집" }];
  const before = Design.buildRequest(f.input.fields, { sources: f.input.sources, count: f.input.count });
  const pending = f.service.recommend(f.input);
  f.input.fields.concept = "changed"; f.input.sources[0].url = "https://zeta-ai.io/ko/lorebooks/b"; f.input.count = 5;
  await pending;
  assert.equal(f.state.calls[0].request.requestId, before.requestId);
  assert.equal(f.state.calls[0].request.text, before.text);
});
test("duplicate requests are blocked and rate limit errors do not retry or alter state", async () => {
  const f = fixture(); let release;
  f.client.recommend = value => new Promise(resolve => { release = () => resolve(resultFor(value.request)); });
  const pending = f.service.recommend(f.input);
  await assert.rejects(f.service.recommend(f.input), { code: "BUSY" });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  release(); await pending;
  let calls = 0;
  f.client.recommend = async () => { calls++; throw new Api.CharacterDesignApiError("RATE_LIMIT"); };
  await assert.rejects(f.service.recommend(f.input), { code: "RATE_LIMIT" });
  assert.equal(calls, 1);
  f.client.recommend = async value => resultFor(value.request);
  assert.equal((await f.service.recommend(f.input)).response.candidates.length, 3);
});
test("cancelled preparation and a late cancelled result never return candidates", async () => {
  for (const when of ["storage", "response"]) {
    const f = fixture(), controller = new AbortController();
    if (when === "storage") f.chromeApi.storage.session.get = async name => { controller.abort(); return { [name]: f.state.key }; };
    else f.client.recommend = async value => { controller.abort(); return resultFor(value.request); };
    await assert.rejects(f.service.recommend({ ...f.input, signal: controller.signal }), { code: "CANCELLED" });
  }
});
test("service validates the returned request identity and JSON instead of trusting client objects", async () => {
  for (const mutate of [result => { result.requestId = "other"; }, result => { result.text = "not json"; },
    result => { const out = JSON.parse(result.text); out.worldSummary = "test-google-key-not-a-real-key"; result.text = JSON.stringify(out); },
    result => { const out = JSON.parse(result.text); out.candidates = []; result.text = JSON.stringify(out); }]) {
    const f = fixture();
    f.client.recommend = async value => { const result = resultFor(value.request); mutate(result); return result; };
    await assert.rejects(f.service.recommend(f.input), { code: "INVALID_RESULT" });
  }
});
test("storage and unknown errors are sanitized without credential leakage", async () => {
  const f = fixture();
  f.chromeApi.storage.session.get = async () => { throw new Error(f.state.key); };
  await assert.rejects(f.service.recommend(f.input), error => {
    const safe = Service.safeError(error);
    assert.equal(safe.code, "KEY_READ"); assert.equal(JSON.stringify(safe).includes(f.state.key), false); return true;
  });
  assert.equal(JSON.stringify(Service.safeError(new Error(f.state.key))).includes(f.state.key), false);
});

test("reference mode ensures the stable context before generation and returns only status metadata", async () => {
  const f = fixture(), uploads = [], reference = { fileUri: "https://generativelanguage.googleapis.com/v1beta/files/context-123",
    mimeType: "text/plain", name: "files/context-123", reused: true, expiresAt: Date.now() + 3600000 };
  const service = Service.createService({ chromeApi: f.chromeApi, client: f.client, contextStore: {
    async ensure(value) { uploads.push(value); return reference; }
  } });
  const controller = new AbortController();
  const input = { ...f.input, reuseContext: true, signal: controller.signal };
  const pending = service.recommend(input);
  input.fields = { concept: "later" }; input.reuseContext = false;
  const result = await pending;
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].text, Design.buildRequest(f.input.fields).contextText);
  assert.equal(uploads[0].apiKey, f.state.key);
  assert.equal(uploads[0].signal, controller.signal);
  assert.equal(f.state.calls[0].reference, reference);
  assert.deepEqual(result.context, { mode: "file", reused: true, expiresAt: reference.expiresAt });
  assert.equal(JSON.stringify(result).includes(reference.fileUri), false);
  assert.equal(JSON.stringify(result).includes(f.state.key), false);
});

test("reference permission, key, upload limits and cancellation do not silently resend full source", async () => {
  for (const code of ["AUTH", "RATE_LIMIT", "STORAGE", "NETWORK", "TIMEOUT"]) {
    const f = fixture(); let attempts = 0;
    const service = Service.createService({ chromeApi: f.chromeApi, client: f.client, contextStore: {
      async ensure() { attempts++; throw new Files.CharacterContextFilesError(code); }
    } });
    await assert.rejects(service.recommend({ ...f.input, reuseContext: true }), error => {
      assert.equal(Service.safeError(error).code, code); return true;
    });
    assert.equal(attempts, 1); assert.equal(f.state.calls.length, 0);
    await service.recommend({ ...f.input, reuseContext: false });
    assert.equal(attempts, 1); assert.equal(f.state.calls.length, 1);
    assert.equal(f.state.calls[0].reference, undefined);
  }
  const f = fixture(), controller = new AbortController();
  const service = Service.createService({ chromeApi: f.chromeApi, client: f.client, contextStore: {
    async ensure() { controller.abort(); return {}; }
  } });
  await assert.rejects(service.recommend({ ...f.input, reuseContext: true, signal: controller.signal }), { code: "CANCELLED" });
  assert.equal(f.state.calls.length, 0);
});
