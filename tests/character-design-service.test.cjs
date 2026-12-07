"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Design = require("../extension/src/character-design-core.js");
const Api = require("../extension/src/character-design-api.js");
const Settings = require("../extension/src/image-settings-core.js");
const Service = require("../extension/src/character-design-service.js");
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
  const input = { fields: { concept: "마법 없는 항구", character: "경비대장", worldbook: "증기 기관 시대" }, sources: [], count: 3 };
  return { state, chromeApi, client, input, service: Service.createService({ chromeApi, client }) };
}
test("service reuses only the Google session key without touching memory or image selections", async () => {
  const f = fixture(), result = await f.service.recommend(f.input);
  assert.equal(f.state.calls.length, 1); assert.equal(f.state.calls[0].apiKey, f.state.key);
  assert.deepEqual(Object.keys(result), ["requestId", "text", "response"]);
  assert.equal(JSON.stringify(result).includes(f.state.key), false);
  assert.equal(result.requestId, Design.buildRequest(f.input.fields).requestId);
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
