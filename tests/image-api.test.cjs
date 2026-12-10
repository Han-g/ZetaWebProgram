"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Api = require("../extension/src/image-api-core.js");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=";
const image = { mimeType: "image/png", dataBase64: png };
const secret = "test-only-api-key-never-real";
const prompt = "테스트 캐릭터의 푸른 머리와 회색 제복을 유지해 주세요.";
const openai = { providerId: "openai", modelId: "gpt-image-2.6-flare", operation: "generate", prompt, apiKey: secret };
const google = { ...openai, providerId: "google", modelId: "gemini-nano-banana-2.1" };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...headers } });
const openaiResult = { data: [{ b64_json: png }], output_format: "png", usage: { input_tokens: 123, output_tokens: 234, total_tokens: 357, prompt: "must-not-return" } };
const googleResult = { status: "completed", steps: [
  { type: "thought", summary: [{ type: "image", mime_type: "image/png", data: "must-ignore" }] },
  { type: "model_output", content: [{ type: "text", text: "must-not-return" }, { type: "image", mime_type: "image/png", data: png }] }
], usage: { total_input_tokens: 45, total_output_tokens: 1120, total_tokens: 1165, private: secret } };

test("both OpenAI models produce one-image JSON requests with the exact chosen model", async () => {
  for (const modelId of ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"]) {
    const calls = [];
    const client = Api.createClient({ fetchImpl: async (url, init) => { calls.push({ url, init }); return json(openaiResult); } });
    const result = await client.generate({ ...openai, modelId });
    assert.equal(calls.length, 1);
    const { url, init } = calls[0], body = JSON.parse(init.body);
    assert.equal(url, "https://api.openai.com/v1/images/generations");
    assert.equal(init.method, "POST");
    assert.equal(init.headers.Authorization, `Bearer ${secret}`);
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.deepEqual({ ...body, prompt: "checked" }, { model: modelId, prompt: "checked", n: 1, size: "1024x1024", quality: "medium", output_format: "png" });
    assert.ok(body.prompt.endsWith(prompt));
    assert.equal(body.images, undefined);
    assert.equal(result.modelId, modelId);
    assert.equal(result.dataBase64, png);
    assert.equal(JSON.stringify(result).includes(secret), false);
    assert.deepEqual(result.usage, { input_tokens: 123, output_tokens: 234, total_tokens: 357 });
  }
});

test("OpenAI reference and edit both upload the selected file to edits with distinct instructions", async () => {
  const prompts = [];
  for (const operation of ["reference", "edit"]) {
    const client = Api.createClient({ fetchImpl: async (url, init) => {
      assert.equal(url, "https://api.openai.com/v1/images/edits");
      const body = JSON.parse(init.body);
      assert.deepEqual(body.images, [{ image_url: `data:image/png;base64,${png}` }]);
      assert.equal(body.model, openai.modelId);
      assert.equal(body.n, 1);
      assert.ok(body.prompt.endsWith(prompt));
      prompts.push(body.prompt);
      return json(openaiResult);
    } });
    assert.equal((await client.generate({ ...openai, operation, referenceImage: image })).operation, operation);
  }
  assert.notEqual(prompts[0], prompts[1]);
  assert.match(prompts[0], /visual reference/);
  assert.match(prompts[1], /Edit the supplied image/);
});

test("Google uses current Interactions REST, headers, selected model and image-only 1K output", async () => {
  for (const operation of ["generate", "reference", "edit"]) {
    let calls = 0;
    const client = Api.createClient({ fetchImpl: async (url, init) => {
      calls++;
      assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/interactions");
      assert.equal(url.includes(secret), false);
      assert.equal(init.headers["x-goog-api-key"], secret);
      assert.equal(init.headers["Api-Revision"], "2026-05-20");
      const body = JSON.parse(init.body);
      assert.equal(body.model, google.modelId);
      assert.equal(body.store, false);
      assert.deepEqual(body.response_format, { type: "image", mime_type: "image/png", aspect_ratio: "1:1", image_size: "1K" });
      assert.equal(body.input.length, operation === "generate" ? 1 : 2);
      assert.equal(body.input[0].type, "text");
      assert.ok(body.input[0].text.endsWith(prompt));
      if (operation !== "generate") assert.deepEqual(body.input[1], { type: "image", mime_type: "image/png", data: png });
      assert.equal(body.tools, undefined);
      return json(googleResult);
    } });
    const result = await client.generate({ ...google, operation, ...(operation === "generate" ? {} : { referenceImage: image }) });
    assert.equal(result.operation, operation);
    assert.equal(result.dataBase64, png);
    assert.equal(JSON.stringify(result).includes("must-ignore"), false);
    assert.equal(JSON.stringify(result).includes("must-not-return"), false);
    assert.equal(JSON.stringify(result).includes(secret), false);
    assert.equal(calls, 1);
  }
});

test("model metadata authentication uses GET and sends keys in headers, never URL or body", async () => {
  for (const request of [openai, google]) {
    let calls = 0;
    const client = Api.createClient({ fetchImpl: async (url, init) => {
      calls++;
      const isOpenai = request.providerId === "openai";
      assert.equal(url, isOpenai ? `https://api.openai.com/v1/models/${request.modelId}` : `https://generativelanguage.googleapis.com/v1beta/models/${request.modelId}`);
      assert.equal(url.includes(secret), false);
      assert.equal(init.method, "GET");
      assert.equal(init.body, undefined);
      assert.equal(isOpenai ? init.headers.Authorization : init.headers["x-goog-api-key"], isOpenai ? `Bearer ${secret}` : secret);
      return json(isOpenai ? { id: request.modelId } : { name: `models/${request.modelId}` });
    } });
    const result = await client.verify(request);
    assert.equal(result.scope, "model_metadata");
    assert.equal(result.modelId, request.modelId);
    assert.ok(Number.isFinite(result.verifiedAt));
    assert.equal(JSON.stringify(result).includes(secret), false);
    assert.equal(calls, 1);
  }
});

test("invalid choices and image requirements fail before any external request", async () => {
  let calls = 0;
  const client = Api.createClient({ fetchImpl: async () => { calls++; throw new Error("must not execute"); } });
  const cases = [
    [{ ...openai, providerId: "evil" }, "INVALID_SELECTION"],
    [{ ...openai, modelId: google.modelId }, "INVALID_SELECTION"],
    [{ ...openai, operation: "delete" }, "INVALID_SELECTION"],
    [{ ...openai, prompt: "  " }, "INVALID_PROMPT"],
    [{ ...google, prompt: "a".repeat(60001) }, "PROMPT_TOO_LARGE"],
    [{ ...openai, prompt: "a".repeat(32000) }, "PROVIDER_PROMPT_TOO_LARGE"],
    [{ ...openai, operation: "edit" }, "IMAGE_REQUIRED"],
    [{ ...openai, operation: "reference" }, "IMAGE_REQUIRED"],
    [{ ...openai, referenceImage: image }, "UNEXPECTED_IMAGE"],
    [{ ...openai, apiKey: "" }, "AUTH"]
  ];
  for (const [request, code] of cases) await assert.rejects(client.generate(request), error => error.code === code);
  assert.equal(calls, 0);
});

test("15,000 characters is advisory and longer prompts reach both providers unchanged", async () => {
  assert.equal(Api.MAX_PROMPT_CHARS, 15000);
  for (const provider of [openai, google]) {
    for (const size of [15000, 15001]) {
      const text = "설".repeat(size);
      const budget = Api.analyzePromptLength({ ...provider, prompt: text });
      assert.equal(budget.withinLimit, size === 15000);
      assert.equal(budget.excessChars, size - 15000);
      assert.equal(budget.errorCode, null);
      const sent = [];
      const client = Api.createClient({ fetchImpl: async (_url, init) => {
        sent.push(JSON.parse(init.body));
        return json(provider.providerId === "openai" ? openaiResult : googleResult);
      } });
      await client.generate({ ...provider, prompt: text });
      assert.equal(sent.length, 1);
      const transmitted = provider.providerId === "openai" ? sent[0].prompt : sent[0].input[0].text;
      assert.equal(transmitted.slice(-size), text);
      assert.equal(transmitted.length, budget.transmittedChars);
    }
  }
});

test("OpenAI transport limit includes operation instructions and blocks overflow before fetching", async () => {
  for (const operation of ["generate", "reference", "edit"]) {
    const chosen = { ...openai, operation, ...(operation !== "generate" ? { referenceImage: image } : {}) };
    const overhead = Api.analyzePromptLength({ ...chosen, prompt: "" }).transmittedChars;
    const exact = "경".repeat(Api.OPENAI_PROMPT_CHARS - overhead);
    const built = Api.buildGenerationRequest({ ...chosen, prompt: exact }, secret);
    assert.equal(JSON.parse(built.body).prompt.length, 32000);
    assert.equal(built.request.prompt, exact);
    let calls = 0;
    const client = Api.createClient({ fetchImpl: async () => { calls++; return json(openaiResult); } });
    await assert.rejects(client.generate({ ...chosen, prompt: exact + "계" }), { code: "PROVIDER_PROMPT_TOO_LARGE" });
    assert.equal(calls, 0);
  }
  assert.equal(Api.normalizeGenerationRequest({ ...google, prompt: "구".repeat(60000) }).prompt.length, 60000);
});

test("normalized request is detached and excludes keys or arbitrary transport fields", () => {
  const input = { ...openai, operation: "reference", referenceImage: { ...image, filename: "private.png" }, url: "https://evil.example/", other: secret };
  const result = Api.normalizeGenerationRequest(input);
  input.referenceImage.dataBase64 = "changed";
  assert.deepEqual(Object.keys(result), ["providerId", "modelId", "operation", "prompt", "referenceImage"]);
  assert.deepEqual(result.referenceImage, image);
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test("images require canonical base64, matching magic bytes and input size limit", () => {
  assert.deepEqual(Api.normalizeImage(image), image);
  const jpeg = { mimeType: "image/jpeg", dataBase64: Buffer.from([255, 216, 255, 224]).toString("base64") };
  const webp = { mimeType: "image/webp", dataBase64: Buffer.from("RIFF0000WEBPVP8 ").toString("base64") };
  assert.deepEqual(Api.normalizeImage(jpeg), jpeg);
  assert.deepEqual(Api.normalizeImage(webp), webp);
  for (const value of [null, { ...image, mimeType: "image/svg+xml" }, { ...image, mimeType: "image/jpeg" },
    { ...image, dataBase64: `data:image/png;base64,${png}` }, { ...image, dataBase64: png + "\n" },
    { ...image, dataBase64: Buffer.from("<svg>hello</svg>").toString("base64") }, { ...image, dataBase64: "@@==" }]) {
    assert.throws(() => Api.normalizeImage(value), error => error.code === "INVALID_IMAGE");
  }
  assert.throws(() => Api.normalizeImage({ ...image, dataBase64: "A".repeat(4 * Math.ceil(Api.MAX_INPUT_BYTES / 3) + 4) }), error => error.code === "INPUT_TOO_LARGE");
  const boundary = Buffer.alloc(Api.MAX_INPUT_BYTES);
  Buffer.from(png, "base64").copy(boundary);
  assert.equal(Api.normalizeImage({ ...image, dataBase64: boundary.toString("base64") }).dataBase64.length, boundary.toString("base64").length);
});

test("provider errors are classified without leaking body, key or prompt and never retried", async () => {
  const cases = [
    [401, {}, "AUTH"], [400, { code: "API_KEY_INVALID" }, "AUTH"], [403, {}, "FORBIDDEN"],
    [404, {}, "MODEL_UNAVAILABLE"], [429, {}, "RATE_LIMIT"],
    [429, { code: "insufficient_quota" }, "QUOTA"], [400, { code: "moderation_blocked" }, "SAFETY"],
    [400, {}, "REQUEST"], [500, {}, "SERVER"]
  ];
  for (const [status, details, code] of cases) {
    let calls = 0;
    const client = Api.createClient({ fetchImpl: async () => { calls++; return json({ error: { ...details, message: `${secret} ${prompt}` } }, status); } });
    await assert.rejects(client.generate(openai), error => {
      const safe = Api.safeError(error);
      assert.equal(safe.code, code);
      assert.equal(JSON.stringify(safe).includes(secret), false);
      assert.equal(JSON.stringify(safe).includes(prompt), false);
      return true;
    });
    assert.equal(calls, 1);
  }
  assert.equal(JSON.stringify(Api.safeError(new Error(secret))).includes(secret), false);
});

test("HTTP failure with malformed or oversized error payload still reports safe status", async () => {
  for (const response of [new Response("secret-not-json", { status: 401 }), json({ error: { message: secret } }, 403, { "Content-Length": "999999999" })]) {
    const client = Api.createClient({ fetchImpl: async () => response });
    await assert.rejects(client.verify(openai), error => ["AUTH", "FORBIDDEN"].includes(error.code));
  }
});

test("metadata mismatch, remote URL and missing or multiple finished images are not successes", async () => {
  await assert.rejects(Api.createClient({ fetchImpl: async () => json({ id: "other" }) }).verify(openai), error => error.code === "RESPONSE");
  for (const payload of [{ data: [{ url: "https://example.com/private.png" }] }, { data: [] },
    { data: [{ b64_json: png }, { b64_json: png }] }, { data: [{ b64_json: "bad" }] }]) {
    assert.throws(() => Api.parseGenerationResponse(openai, payload), error => error.code === "RESPONSE");
  }
  for (const payload of [{ status: "in_progress", steps: googleResult.steps }, { status: "completed", steps: [googleResult.steps[0]] },
    { status: "completed", steps: [{ type: "model_output", content: [{ type: "image", uri: "https://example.com/" }] }] },
    { status: "completed", steps: [googleResult.steps[1], googleResult.steps[1]] }]) {
    assert.throws(() => Api.parseGenerationResponse(google, payload), error => error.code === "RESPONSE");
  }
});

test("JSON parse, output size and network failures are sanitized", async () => {
  await assert.rejects(Api.createClient({ fetchImpl: async () => new Response("not JSON") }).generate(openai), error => error.code === "RESPONSE");
  await assert.rejects(Api.createClient({ fetchImpl: async () => json(openaiResult, 200, { "Content-Length": String(30 * 1024 * 1024) }) }).generate(openai), error => error.code === "OUTPUT_TOO_LARGE");
  await assert.rejects(Api.createClient({ fetchImpl: async () => { throw new Error(secret); } }).generate(openai), error => error.code === "NETWORK" && !error.message.includes(secret));
});

test("cancelled and timed-out requests make no automatic retry and release abort listeners", async () => {
  let calls = 0;
  const fetchImpl = async (_url, init) => {
    calls++;
    return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error(secret)), { once: true }));
  };
  const alreadyCancelled = new AbortController(); alreadyCancelled.abort();
  await assert.rejects(Api.createClient({ fetchImpl }).generate({ ...openai, signal: alreadyCancelled.signal }), error => error.code === "CANCELLED");
  assert.equal(calls, 0);
  await assert.rejects(Api.createClient({ fetchImpl, timeoutMs: 5 }).generate(openai), error => error.code === "TIMEOUT");
  assert.equal(calls, 1);
  const controller = new AbortController();
  const pending = Api.createClient({ fetchImpl }).generate({ ...google, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, error => error.code === "CANCELLED");
  assert.equal(calls, 2);
});
