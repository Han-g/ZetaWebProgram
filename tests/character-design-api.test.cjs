"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Design = require("../extension/src/character-design-core.js");
const Api = require("../extension/src/character-design-api.js");
const fields = { episode: "밤의 항구에서 경비대장의 분실 장부를 발견한다.", concept: "마법이 없는 항구 도시", character: "시민을 지키는 경비대장", worldbook: "숨겨진 설정집 원문" };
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

test("revision transport requests exactly one character and preserves fixed edits through response validation", async () => {
  const f = fixture(), original = outputFor(f.request);
  const id = original.candidates[0].id;
  const request = Design.buildRevisionRequest(fields, { sources }, original, id, { ability: "화염 마법", personality: "다정하다" });
  const output = { ...original, requestId: request.requestId, candidates: [{ ...original.candidates[0],
    ...request.revision.locked, target: `이름: ${request.revision.name}\n역할·직업: 화염 마법 실습생\n목표·배경: 안전 훈련을 받는다.` }] };
  f.state.payload = envelope(output);
  await f.client.recommend({ request, apiKey: key });
  const body = JSON.parse(f.calls[0].options.body);
  assert.equal(body.generationConfig.responseJsonSchema.properties.candidates.minItems, 1);
  assert.equal(body.generationConfig.responseJsonSchema.properties.candidates.maxItems, 1);
  assert.match(body.systemInstruction.parts[0].text, /선택한 인물 하나의 수정본/);
  output.candidates[0].ability = "옛 능력을 유지함";
  f.state.payload = envelope(output);
  await assert.rejects(f.client.recommend({ request, apiKey: key }), { code: "INVALID_RESULT" });
});

test("episode-only and episode plus five lorebooks reach the transport and expose only read text as evidence", async () => {
  for (const full of [false, true]) {
    const f = fixture();
    const links = full ? [{ url: "https://zeta-ai.io/ko/plots/episode-profile/profile" },
      ...Array.from({ length: 5 }, (_, index) => ({ url: `https://zeta-ai.io/ko/lorebooks/book-${index + 1}` }))] : [];
    const input = full ? fields : { episode: fields.episode };
    const request = Design.buildRequest(input, { sources: links, creativity: "faithful" });
    const output = outputFor(request);
    output.candidates.forEach(candidate => { candidate.sourceIds = ["episode"]; candidate.rationale = `근거: "${fields.episode}"에서 만나는 인물. 보완: 기록관 역할.`; });
    f.state.payload = envelope(output);
    const result = await f.client.recommend({ request, apiKey: key });
    assert.equal(result.response.candidates.length, 3);
    const body = JSON.parse(f.calls[0].options.body);
    assert.ok(body.contents[0].parts[0].text.includes(fields.episode));
    assert.match(body.systemInstruction.parts[0].text, /episode의 시작 상황·역할·관계를 기본 기준/);
    assert.ok(body.systemInstruction.parts[0].text.includes(Design.JSON_STRING_RULE));
    if (full) assert.match(body.systemInstruction.parts[0].text, /본문 미열람 사실만/);
    const ids = body.generationConfig.responseJsonSchema.properties.candidates.items.properties.sourceIds.items.enum;
    assert.ok(ids.includes("episode")); assert.ok(ids.every(id => id !== "profile" && !id.startsWith("lorebook-")));
    assert.equal(request.sourceIds.length, full ? 9 : 1);
  }
});

test("Gemini can cite collected book text but cannot cite unread neighbors, both inline and attached", async () => {
  const links = [...sources, { url: "https://zeta-ai.io/ko/lorebooks/two" }];
  const book = { url: links[1].url, title: "관계 설정", text: "서로를 지킨다." };
  const request = Design.buildRequest(fields, { sources: links, lorebooks: [book] });
  const output = outputFor(request);
  output.unknowns = ["lorebook-1 본문 미열람"];
  output.candidates[0].sourceIds = ["episode", "lorebook-2"];
  for (const reuse of [false, true]) {
    const f = fixture();
    f.state.payload = envelope(output);
    const reference = reuse ? { fileUri: "https://generativelanguage.googleapis.com/v1beta/files/ref", mimeType: "text/plain" } : undefined;
    const result = await f.client.recommend({ request, apiKey: key, reference });
    assert.deepEqual(result.response.candidates[0].sourceIds, ["episode", "lorebook-2"]);
    const body = JSON.parse(f.calls[0].options.body);
    const ids = body.generationConfig.responseJsonSchema.properties.candidates.items.properties.sourceIds.items.enum;
    assert.ok(ids.includes("lorebook-2")); assert.ok(!ids.includes("lorebook-1"));
    assert.match(body.systemInstruction.parts[0].text, /본문을 제공한 설정집 ID는 lorebook-2/);
    assert.equal(body.contents[0].parts.at(-1).text.includes(book.text), !reuse);
  }
  for (const unknowns of [[], ["lorebook-10 미열람"]]) {
    assert.throws(() => Api.validateOutput(JSON.stringify({ ...output, unknowns }), request), { code: "INVALID_RESULT" });
  }
  output.candidates[0].sourceIds.push("lorebook-1");
  assert.throws(() => Api.validateOutput(JSON.stringify(output), request), { code: "INVALID_RESULT" });
});

test("a large request never sends the attachment instructions without a file", async () => {
  const f = fixture(), links = [...sources, { url: "https://zeta-ai.io/ko/lorebooks/big" }];
  const request = Design.buildRequest(fields, { sources: links, lorebooks: links.map(({ url }) =>
    ({ url, title: "관계", text: "가".repeat(50000) })) });
  await assert.rejects(f.client.recommend({ request, apiKey: key }), { code: "CONTEXT_REQUIRED" });
  assert.equal(f.calls.length, 0);
});

test("a link-only request cannot assert a book was read by adding a source ID", async () => {
  const f = fixture();
  const request = { ...f.request, readLorebookIds: ["lorebook-1"] };
  await assert.rejects(f.client.recommend({ request, apiKey: key }), { code: "INVALID_REQUEST" });
  assert.equal(f.calls.length, 0);
});

test("Gemini accepts all ten sources and asks for named abilities with inline and file references", async () => {
  const recommendedProfile = "[추천 대화 프로필 1]\n별호: 공명자\n■ 사용 무공\n무극멸신공(無極滅神功)";
  const links = [{ url: "https://zeta-ai.io/ko/plots/episode-profile/profile" },
    ...Array.from({ length: 5 }, (_, index) => ({ url: `https://zeta-ai.io/ko/lorebooks/book-${index + 1}` }))];
  const request = Design.buildRequest({ ...fields, recommendedProfile }, { sources: links, count: 5 });
  assert.equal(request.sourceIds.length, 10);
  for (const reuse of [false, true]) {
    const f = fixture(), result = outputFor(request);
    for (const candidate of result.candidates) candidate.sourceIds = ["episode", "recommended-player-profiles"];
    f.state.payload = envelope(result);
    const reference = reuse ? { fileUri: "https://generativelanguage.googleapis.com/v1beta/files/test-1", mimeType: "text/plain" } : undefined;
    await f.client.recommend({ request, apiKey: key, reference });
    const body = JSON.parse(f.calls[0].options.body);
    const properties = body.generationConfig.responseJsonSchema.properties.candidates.items.properties;
    assert.ok(properties.sourceIds.items.enum.includes("recommended-player-profiles"));
    assert.match(properties.ability.description, /고유 무공명/);
    assert.match(properties.target.description, /별호/);
    assert.match(body.systemInstruction.parts[0].text, /recommended-player-profiles/);
    const text = body.contents[0].parts.at(-1).text;
    assert.match(text, /고유 무공명/);
    assert.equal(text.includes("공명자"), !reuse);
  }
});

test("reusable file separates stable source text from changing character requests without losing copy text", () => {
  const first = Design.buildRequest({ ...fields, target: "바다를 연구하는 학자" }, { sources, count: 3 });
  const next = Design.buildRequest({ ...fields, target: "육지를 연구하는 학자" }, { sources, count: 5 });
  assert.equal(first.contextText, next.contextText);
  assert.notEqual(first.requestId, next.requestId);
  assert.notEqual(first.fileRequestText, next.fileRequestText);
  const context = JSON.parse(first.contextText);
  assert.equal(context.kind, "zeta-character-context");
  assert.equal(context.references.find(ref => ref.id === "concept").text, fields.concept);
  assert.equal(context.references.find(ref => ref.id === "lorebook-1").url, sources[0].url);
  assert.equal(context.references.some(ref => ref.text === fields.worldbook), false);
  assert.equal(first.contextText.includes("바다를 연구하는 학자"), false);
  assert.equal(first.fileRequestText.includes(fields.concept), false);
  assert.equal(first.fileRequestText.includes(fields.character), false);
  assert.ok(first.fileRequestText.includes("바다를 연구하는 학자"));
  assert.ok(first.text.includes(fields.concept));
  assert.ok(first.text.includes("바다를 연구하는 학자"));
  assert.notEqual(first.contextText, Design.buildRequest({ ...fields, concept: "새로운 항구" }, { sources }).contextText);
});

test("Gemini reusable reference requests send fileData and new traits, never duplicate source text", async () => {
  const f = fixture();
  const reference = { fileUri: "https://generativelanguage.googleapis.com/v1beta/files/reference-123", mimeType: "text/plain" };
  await f.client.recommend({ ...f.input, reference });
  const body = JSON.parse(f.calls[0].options.body);
  assert.deepEqual(body.contents[0].parts, [{ fileData: reference }, { text: f.request.fileRequestText }]);
  assert.equal(f.calls[0].options.body.includes(fields.concept), false);
  assert.equal(f.calls[0].options.body.includes(fields.character), false);
  assert.match(body.systemInstruction.parts[0].text, /リンク|링크/);
  assert.equal(body.generationConfig.responseJsonSchema.properties.requestId.enum[0], f.request.requestId);
});

test("untrusted reference locations and missing short request are rejected before network access", async () => {
  for (const fileUri of ["https://example.com/v1beta/files/reference", "https://generativelanguage.googleapis.com/v1beta/files/a?key=secret",
    "https://generativelanguage.googleapis.com/v1beta/files/../a", "http://generativelanguage.googleapis.com/v1beta/files/a"]) {
    const f = fixture();
    await assert.rejects(f.client.recommend({ ...f.input, reference: { fileUri, mimeType: "text/plain" } }), { code: "INVALID_REQUEST" });
    assert.equal(f.calls.length, 0);
  }
  const f = fixture();
  await assert.rejects(f.client.recommend({ ...f.input, request: { ...f.request, fileRequestText: "" },
    reference: { fileUri: "https://generativelanguage.googleapis.com/v1beta/files/a", mimeType: "text/plain" } }), { code: "INVALID_REQUEST" });
  assert.equal(f.calls.length, 0);
});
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
