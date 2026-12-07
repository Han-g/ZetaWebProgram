"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Design = require("../extension/src/character-design-core.js");
const Api = require("../extension/src/character-design-api.js");
const fields = { concept: "마법이 없는 항구 도시", character: "시민을 지키는 경비대장", worldbook: "숨겨진 설정집 원문" };
const sources = [{ url: "https://zeta-ai.io/ko/lorebooks/test-book", label: "설정집" }];
const key = "test-google-key-not-a-real-key";
function outputFor(request) {
  return { schemaVersion: 1, requestId: request.requestId, worldSummary: "마법이 없는 항구 도시", castSummary: "시민을 지키는 경비대장",
    unknowns: request.sourceIds.filter(id => id === "profile" || id.startsWith("lorebook-")).map(id => `${id}: 본문 미열람`),
    candidates: Array.from({ length: request.count }, (_, n) => ({ id: `kind-${n + 1}`, title: `기록관 ${n + 1}`,
      target: "이름: 하린\n역할·직업: 기록관", appearance: "갈색 머리와 녹색 외투", personality: "신중하며 말수가 적다",
      ability: "위조 문서 감별. 충분한 관찰 시간이 필요하다", scene: "기록실", constraints: "마법 제외",
      rationale: "경비대장의 역할과 다른 정보 제공자", sourceIds: ["concept"], uncertainties: ["기록관은 창작 제안"] })) };
}
function envelope(output, patch = {}) {
  return { candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify(output) }] } }], ...patch };
}
function fixture(count = 3) {
  const request = Design.buildRequest(fields, { sources, count });
  const calls = [];
  const state = { status: 200, payload: envelope(outputFor(request)) };
  const client = Api.createClient({ fetchImpl: async (url, options) => {
    calls.push({ url, options }); return new Response(JSON.stringify(state.payload), { status: state.status });
  } });
  return { request, calls, state, client, input: { request, apiKey: key } };
}
test("Gemini character requests use a fixed text model and strict 3/5 candidate schemas without images or tools", async () => {
  for (const count of [3, 5]) {
    const f = fixture(count), result = await f.client.recommend(f.input);
    assert.equal(result.response.candidates.length, count);
    assert.equal(result.requestId, f.request.requestId);
    assert.equal(f.calls.length, 1);
    const wire = f.calls[0], body = JSON.parse(wire.options.body);
    assert.equal(wire.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    assert.equal(wire.url.includes(key), false);
    assert.equal(wire.options.headers["x-goog-api-key"], key);
    assert.equal(wire.options.credentials, "omit"); assert.equal(wire.options.redirect, "error");
    assert.equal(body.generationConfig.responseMimeType, "application/json");
    assert.equal(body.generationConfig.responseJsonSchema.properties.candidates.minItems, count);
    assert.equal(body.generationConfig.responseJsonSchema.properties.candidates.maxItems, count);
    assert.equal(body.tools, undefined); assert.equal(wire.options.body.includes("inlineData"), false);
    assert.equal(wire.options.body.includes("숨겨진 설정집 원문"), false);
    assert.match(body.systemInstruction.parts[0].text, /본문은 읽지 못했습니다/);
    assert.equal(JSON.stringify(result).includes(key), false);
  }
});
test("429 and RESOURCE_EXHAUSTED stop after one request with a manual-copy fallback message", async () => {
  for (const state of [{ status: 429, payload: { error: { message: key } } },
    { status: 400, payload: { error: { status: "RESOURCE_EXHAUSTED", message: key } } },
    { status: 200, payload: { error: { code: 429, message: key } } }]) {
    const f = fixture(); Object.assign(f.state, state);
    await assert.rejects(f.client.recommend(f.input), error => {
      const safe = Api.safeError(error);
      assert.equal(safe.code, "RATE_LIMIT"); assert.match(safe.message, /복사/);
      assert.equal(JSON.stringify(safe).includes(key), false); return true;
    });
    assert.equal(f.calls.length, 1);
  }
});
test("blocked, partial, mismatched and malformed outputs never become usable candidates", async () => {
  const changes = [
    payload => { payload.promptFeedback = { blockReason: "SAFETY" }; },
    payload => { payload.candidates[0].finishReason = "MAX_TOKENS"; },
    payload => { payload.candidates[0].content.parts[0].text = "not JSON"; },
    payload => { const out = JSON.parse(payload.candidates[0].content.parts[0].text); out.requestId = "another"; payload.candidates[0].content.parts[0].text = JSON.stringify(out); },
    payload => { payload.candidates.push(payload.candidates[0]); },
    payload => { payload.candidates = [null]; },
    payload => { payload.candidates[0].content.parts[0].thought = true; }
  ];
  for (const change of changes) {
    const f = fixture(); change(f.state.payload);
    await assert.rejects(f.client.recommend(f.input));
    assert.equal(f.calls.length, 1);
  }
});
test("unread linked sources cannot be asserted as evidence or omitted from unknowns", async () => {
  for (const mutate of [out => out.candidates[0].sourceIds.push("lorebook-1"), out => { out.unknowns = []; }]) {
    const f = fixture(), out = outputFor(f.request); mutate(out); f.state.payload = envelope(out);
    await assert.rejects(f.client.recommend(f.input), { code: "INVALID_RESULT" });
  }
});
test("invalid request and pre-cancelled requests never fetch", async () => {
  const f = fixture(), controller = new AbortController(); controller.abort();
  await assert.rejects(f.client.recommend({ ...f.input, signal: controller.signal }), { code: "CANCELLED" });
  await assert.rejects(f.client.recommend({ ...f.input, request: { ...f.request, count: 4 } }), { code: "INVALID_REQUEST" });
  await assert.rejects(f.client.recommend({ ...f.input, apiKey: "short" }), { code: "AUTH" });
  assert.equal(f.calls.length, 0);
});
test("abort and timeout settle even when a transport does not settle; no retry is scheduled", async () => {
  for (const kind of ["cancel", "timeout"]) {
    let calls = 0, wireSignal;
    const controller = new AbortController(), request = Design.buildRequest(fields);
    const client = Api.createClient({ timeoutMs: 15, fetchImpl: (_url, options) => {
      calls++; wireSignal = options.signal;
      if (kind === "cancel") queueMicrotask(() => controller.abort());
      return new Promise(() => {});
    } });
    await assert.rejects(client.recommend({ request, apiKey: key, signal: controller.signal }),
      { code: kind === "cancel" ? "CANCELLED" : "TIMEOUT" });
    assert.equal(calls, 1); assert.equal(wireSignal.aborted, true);
  }
});
test("oversized wire bodies and oversized recommendation text are refused", async () => {
  const request = Design.buildRequest(fields);
  for (const http of [new Response("x".repeat(Api.MAX_HTTP_BYTES + 1)),
    new Response("{}", { headers: { "content-length": String(Api.MAX_HTTP_BYTES + 1) } }),
    new Response(JSON.stringify(envelope(outputFor(request), { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "x".repeat(40001) }] } }] })))]) {
    const client = Api.createClient({ fetchImpl: async () => http });
    await assert.rejects(client.recommend({ request, apiKey: key }), { code: "INVALID_RESULT" });
  }
});
test("provider and network errors cannot disclose credentials or server response text", async () => {
  const request = Design.buildRequest(fields);
  const client = Api.createClient({ fetchImpl: async () => { throw new Error(key); } });
  await assert.rejects(client.recommend({ request, apiKey: key }), error => {
    assert.deepEqual(Api.safeError(error).code, "NETWORK"); assert.equal(error.message.includes(key), false); return true;
  });
  for (const status of [401, 403, 500]) {
    const f = fixture(); f.state.status = status; f.state.payload = { error: { message: key } };
    await assert.rejects(f.client.recommend(f.input), error => {
      assert.equal(JSON.stringify(Api.safeError(error)).includes(key), false); return true;
    });
  }
  const f = fixture(), output = outputFor(f.request);
  output.worldSummary = key; f.state.payload = envelope(output);
  await assert.rejects(f.client.recommend(f.input), { code: "INVALID_RESULT" });
});
