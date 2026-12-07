"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../extension/src/memory-extraction-core.js");
const Settings = require("../extension/src/memory-extraction-settings.js");
const Api = require("../extension/src/memory-extraction-api.js");
const candidate = { text: "내일 오후 세 시에 도서관에서 만나기로 했다.", category: "promise", messageId: "message-a", quote: "내일 오후 세 시에 도서관에서 만나자.", keywords: ["도서관", "내일 오후 세 시"] };
const topic = { text: "도서관에서 만날 시간과 장소를 정하는 대화", keywords: ["도서관", "시간", "장소"],
  evidence: [{ messageId: candidate.messageId, quote: candidate.quote }] };
function request(providerId = "openai") {
  return { providerId, modelId: Core.getProvider(providerId).defaultModel, apiKey: "test-not-a-real-api-secret",
    messages: [{ messageId: "message-a", role: "assistant", text: candidate.quote }],
    memories: [{ text: "다현은 불을 무서워한다.", category: "character", pinned: true, reviewStatus: "accepted" }] };
}
function fixture(providerId = "openai", output = { candidates: [candidate], topic }) {
  const calls = [], payload = providerId === "google"
    ? { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(output) }] } }] }
    : { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(output) } }] };
  const response = { ok: true, status: 200, async json() { return payload; } };
  const client = Api.createClient({ fetchImpl: async (url, options) => { calls.push({ url, options }); return response; } });
  return { client, calls, payload, response, input: request(providerId) };
}
test("memory extraction settings default to disabled and reject credentials or arbitrary endpoints", () => {
  assert.equal(Core.DEFAULT_SETTINGS.enabled, false);
  assert.equal(Core.normalizeSettings().providerId, "openai");
  for (const patch of [{ apiKey: "secret" }, { endpoint: "https://attacker.invalid" }, { providerId: "custom" },
    { modelId: "../bad?key=secret" }, { modelId: "bad/model" }, { enabled: "true" }]) {
    assert.throws(() => Core.normalizeSettings({ ...Core.DEFAULT_SETTINGS, ...patch }));
  }
  assert.equal(Core.normalizeSettings({ ...Core.DEFAULT_SETTINGS, modelId: "custom-text-model-2026" }).modelId, "custom-text-model-2026");
});
test("settings writes serialize and stale writes never undo a saved disable", async () => {
  const values = {}, writes = [];
  const store = Settings.createStore({ storage: {
    async get(key) { return { [key]: structuredClone(values[key]) }; },
    async set(value) { writes.push(structuredClone(value)); Object.assign(values, structuredClone(value)); }
  } });
  assert.deepEqual(await store.get(), Core.DEFAULT_SETTINGS);
  const enabled = await store.save({ ...Core.DEFAULT_SETTINGS, enabled: true }, 0);
  const results = await Promise.allSettled([
    store.save({ ...enabled, enabled: false }, 1), store.save({ ...enabled, modelId: "other-model" }, 1)
  ]);
  assert.equal(results[0].status, "fulfilled"); assert.equal(results[1].status, "rejected");
  assert.equal((await store.get()).enabled, false); assert.equal(writes.length, 2);
});
test("failed or malformed settings storage never resets or reports a save", async () => {
  let writes = 0;
  const bad = Settings.createStore({ storage: { async get(key) { return { [key]: { schemaVersion: 999 } }; }, async set() { writes++; } } });
  await assert.rejects(bad.get()); await assert.rejects(bad.save(Core.DEFAULT_SETTINGS, 0)); assert.equal(writes, 0);
  const fail = Settings.createStore({ storage: { async get() { return {}; }, async set() { throw new Error("secret details"); } } });
  await assert.rejects(fail.save(Core.DEFAULT_SETTINGS, 0), error => !error.message.includes("secret"));
});
test("OpenAI request uses selected text model, strict schema and isolated data", async () => {
  const f = fixture(); f.input.modelId = "gpt-6.1-terra";
  assert.deepEqual(await f.client.extract(f.input), { candidates: [candidate], topic });
  const { url, options } = f.calls[0], body = JSON.parse(options.body);
  assert.equal(url, "https://api.openai.com/v1/chat/completions");
  assert.equal(body.model, f.input.modelId); assert.equal(body.store, false);
  assert.equal(body.response_format.json_schema.strict, true);
  assert.deepEqual(body.response_format.json_schema.schema.required, ["candidates", "topic"]);
  assert.ok(body.response_format.json_schema.schema.properties.candidates.items.required.includes("keywords"));
  assert.deepEqual(JSON.parse(body.messages[1].content), { messages: f.input.messages, memories: f.input.memories });
  assert.equal(options.headers.Authorization, `Bearer ${f.input.apiKey}`);
  assert.equal(options.credentials, "omit"); assert.equal(options.redirect, "error");
  assert.equal(options.body.includes(f.input.apiKey), false);
});
test("Google request uses chosen model in fixed path and puts key only in header", async () => {
  const f = fixture("google");
  assert.deepEqual(await f.client.extract(f.input), { candidates: [candidate], topic });
  const { url, options } = f.calls[0], body = JSON.parse(options.body);
  assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
  assert.equal(url.includes(f.input.apiKey), false); assert.equal(options.headers["x-goog-api-key"], f.input.apiKey);
  assert.equal(body.generationConfig.responseMimeType, "application/json");
  assert.equal(body.generationConfig.responseJsonSchema.additionalProperties, false);
  assert.deepEqual(JSON.parse(body.contents[0].parts[0].text).messages, f.input.messages);
});
test("requests reject excessive or ambiguous inputs before calling external API", async () => {
  for (const patch of [{ messages: [] }, { messages: Array(13).fill(request().messages[0]) },
    { messages: [{ ...request().messages[0], text: "x".repeat(12001) }] }, { modelId: "x?key=secret" },
    { memories: [{ ...request().memories[0], pinned: "false" }] }, { apiKey: "bad\nkey" }]) {
    const f = fixture(); await assert.rejects(f.client.extract({ ...f.input, ...patch })); assert.equal(f.calls.length, 0);
  }
});
test("empty valid extraction is accepted without inventing memory", async () => {
  for (const provider of ["openai", "google"]) {
    const f = fixture(provider, { candidates: [], topic: null }); assert.deepEqual(await f.client.extract(f.input), { candidates: [], topic: null });
  }
});
test("malformed, invented source, unsupported category and extra mutation flags reject entire batch", async () => {
  for (const output of [{ candidates: [{ ...candidate, pinned: false }] }, { candidates: [{ ...candidate, messageId: "invented" }] },
    { candidates: [{ ...candidate, quote: "없던 근거" }] }, { candidates: [{ ...candidate, category: "unsafe" }] },
    { candidates: [{ ...candidate, text: " " }] }, { candidates: [candidate], roomKey: "fake" }, { candidates: Array(9).fill(candidate) }]) {
    const f = fixture("openai", { topic: null, ...output });
    await assert.rejects(f.client.extract(f.input), { code: "INVALID_RESULT" });
  }
});

test("a grounded topic can be returned when no new memory is extracted", async () => {
  for (const provider of ["openai", "google"]) {
    const output = { candidates: [], topic }, f = fixture(provider, output);
    assert.deepEqual(await f.client.extract(f.input), output);
    assert.equal(f.calls.length, 1);
  }
});

test("keyword validation rejects invented, duplicate, oversized and injected values", async () => {
  for (const keywords of [["없던 단어"], ["도서관", " 도서관 "], ["가".repeat(31)],
    ["도서관", "내일", "오후", "세", "시", "만나기"], [" "], "도서관", [{ text: "도서관" }]]) {
    const f = fixture("openai", { candidates: [{ ...candidate, keywords }], topic: null });
    await assert.rejects(f.client.extract(f.input), { code: "INVALID_RESULT" });
  }
  const withoutKeywords = { ...candidate }; delete withoutKeywords.keywords;
  await assert.rejects(fixture("google", { candidates: [withoutKeywords], topic }).client.extract(request("google")), { code: "INVALID_RESULT" });
  const empty = { ...candidate, keywords: [] };
  assert.deepEqual(Api.normalizeResult({ candidates: [empty], topic: null }, request().messages), { candidates: [empty], topic: null });
});

test("topics require bounded exact source evidence and reject extra mutation fields", async () => {
  for (const invalid of [
    { ...topic, evidence: [] }, { ...topic, evidence: Array(4).fill(topic.evidence[0]) },
    { ...topic, evidence: [topic.evidence[0], topic.evidence[0]] },
    { ...topic, evidence: [{ messageId: "invented", quote: candidate.quote }] },
    { ...topic, evidence: [{ messageId: candidate.messageId, quote: "없는 대사" }] },
    { ...topic, evidence: [{ messageId: candidate.messageId, quote: candidate.quote, pinned: false }] },
    { ...topic, keywords: ["없는 주제"] }, { ...topic, keywords: ["시간", "시간"] },
    { ...topic, text: "가".repeat(241) }, { ...topic, text: " " }, { ...topic, pinned: false }
  ]) {
    const f = fixture("openai", { candidates: [candidate], topic: invalid });
    await assert.rejects(f.client.extract(f.input), { code: "INVALID_RESULT" });
  }
  for (const output of [{ candidates: [candidate] }, { candidates: [], topic: undefined },
    { candidates: [], topic: null, roomKey: "injected" }]) {
    assert.throws(() => Api.normalizeResult(output, request().messages), { code: "INVALID_RESULT" });
  }
});

test("popup topic and keywords reject control characters before reaching storage", () => {
  for (const control of ["\n", "\r", "\t", "\u0000", "\u007f"]) {
    const body = `도서관${control}약속`;
    const messages = [{ messageId: "message-a", role: "assistant", text: body }];
    const fact = { ...candidate, text: body, quote: body, keywords: [body] };
    assert.throws(() => Api.normalizeResult({ candidates: [fact], topic: null }, messages), { code: "INVALID_RESULT" });
    const summary = { text: body, keywords: [], evidence: [{ messageId: "message-a", quote: body }] };
    assert.throws(() => Api.normalizeResult({ candidates: [], topic: summary }, messages), { code: "INVALID_RESULT" });
    // Even a trailing control character must not silently become a valid keyword through trim().
    assert.throws(() => Api.normalizeResult({ candidates: [{ ...candidate, keywords: [`도서관${control}`] }],
      topic: null }, request().messages), { code: "INVALID_RESULT" });
  }
});
test("provider refusals and truncated outputs do not become memories", async () => {
  for (const provider of ["openai", "google"]) {
    const f = fixture(provider);
    if (provider === "openai") f.payload.choices[0].finish_reason = "length";
    else f.payload.candidates[0].finishReason = "MAX_TOKENS";
    await assert.rejects(f.client.extract(f.input), { code: "INCOMPLETE" });
  }
  const f = fixture(); f.payload.choices[0].message.refusal = "refused";
  await assert.rejects(f.client.extract(f.input), { code: "INCOMPLETE" });
});
test("transport errors never leak request or provider error bodies and never retry", async () => {
  for (const status of [401, 403, 404, 429, 500]) {
    const f = fixture(); f.response.ok = false; f.response.status = status;
    f.response.json = () => { throw new Error("must not read a provider error body"); };
    await assert.rejects(f.client.extract(f.input), error => {
      assert.equal(Api.safeError(error).message.includes(f.input.apiKey), false); return true;
    });
    assert.equal(f.calls.length, 1);
  }
  const client = Api.createClient({ fetchImpl: async () => { throw new Error("Authorization: secret"); } });
  await assert.rejects(client.extract(request()), error => !Api.safeError(error).message.includes("secret"));
});
test("aborted request never emits a successful extraction", async () => {
  const f = fixture(), controller = new AbortController(); controller.abort(); f.input.signal = controller.signal;
  await assert.rejects(f.client.extract(f.input), { code: "CANCELLED" }); assert.equal(f.calls.length, 0);
  const later = new AbortController(); const client = Api.createClient({ fetchImpl: async () => {
    later.abort(); return { ok: true, async json() { return {}; } };
  } });
  await assert.rejects(client.extract({ ...request(), signal: later.signal }), { code: "CANCELLED" });
});
