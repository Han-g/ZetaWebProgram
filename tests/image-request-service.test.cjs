"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../extension/src/image-settings-core.js");
const Api = require("../extension/src/image-api-core.js");
const Service = require("../extension/src/image-request-service.js");
const clone = value => structuredClone(value);
const png = { mimeType: "image/png", dataBase64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1cAAAAASUVORK5CYII=" };
function fixture(providerId = "google", operation = "generate") {
  const settings = clone(Core.DEFAULT_SETTINGS);
  settings.providerId = providerId;
  settings.profiles[providerId].operation = operation;
  const state = { settings, calls: [], allowed: true, stored: {
    [Core.keyStorageKey("google")]: "test-google-key-not-a-real-key",
    [Core.keyStorageKey("openai")]: "test-openai-key-not-a-real-key"
  } };
  const chromeApi = {
    permissions: { async contains() { return state.allowed; } },
    storage: { session: { async get(key) { return { [key]: state.stored[key] }; } } },
    runtime: { async sendMessage(message) { assert.equal(message.type, "ZETA_IMAGE_SETTINGS_GET"); return { ok: true, settings: clone(state.settings) }; } }
  };
  const client = {
    async verify(request) { state.calls.push({ kind: "verify", request }); return { providerId: request.providerId, modelId: request.modelId, scope: "model_metadata" }; },
    async generate(request) { state.calls.push({ kind: "generate", request }); return { providerId: request.providerId, modelId: request.modelId, operation: request.operation, ...png }; }
  };
  const request = { expectedRevision: settings.revision, providerId,
    modelId: settings.profiles[providerId].modelId, operation, prompt: "테스트 캐릭터",
    ...(operation === "generate" ? {} : { referenceImage: clone(png) }) };
  return { state, chromeApi, client, request, service: Service.createService({ chromeApi, client }) };
}
test("image service passes selected model/work and only the selected provider's session key to transport", async () => {
  for (const provider of ["google", "openai"]) for (const operation of ["generate", "reference", "edit"]) {
    const { service, state, request } = fixture(provider, operation);
    const result = await service.generate(request);
    assert.equal(state.calls.length, 1);
    assert.equal(state.calls[0].request.apiKey, state.stored[Core.keyStorageKey(provider)]);
    assert.equal(state.calls[0].request.modelId, request.modelId);
    assert.equal(state.calls[0].request.operation, operation);
    assert.equal(result.operation, operation);
    assert.equal(JSON.stringify(result).includes("test-"), false);
  }
});
test("metadata authentication does not submit a generation", async () => {
  const { service, state, request } = fixture("openai");
  const result = await service.verify(request);
  assert.equal(state.calls[0].kind, "verify");
  assert.equal(result.scope, "model_metadata");
  assert.equal(result.apiKey, undefined);
});
test("changed settings or ungranted permission prevent all external requests", async () => {
  for (const mutate of [f => f.state.settings.revision++, f => f.state.settings.providerId = "openai",
    f => f.state.settings.profiles.google.operation = "edit", f => f.state.allowed = false,
    f => delete f.state.stored[Core.keyStorageKey("google")]]) {
    const f = fixture(); mutate(f);
    await assert.rejects(f.service.generate(f.request));
    assert.equal(f.state.calls.length, 0);
  }
});
test("invalid inputs are rejected before reading any key or making a request", async () => {
  const f = fixture();
  let keyReads = 0;
  f.chromeApi.storage.session.get = async () => { keyReads++; return {}; };
  for (const patch of [{ modelId: "not-a-model" }, { operation: "edit" }, { prompt: "" }, { referenceImage: png }]) {
    await assert.rejects(f.service.generate({ ...f.request, ...patch }));
  }
  assert.equal(keyReads, 0);
  assert.equal(f.state.calls.length, 0);
});
test("duplicate submit is blocked and a failed request permits a later explicit attempt", async () => {
  const f = fixture();
  let release;
  f.client.generate = () => new Promise(resolve => { release = resolve; });
  const pending = f.service.generate(f.request);
  await assert.rejects(f.service.generate(f.request), { code: "BUSY" });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  release({ ...png }); await pending;
  f.client.generate = async () => { throw new Api.ImageApiError("QUOTA"); };
  await assert.rejects(f.service.generate(f.request), { code: "QUOTA" });
  f.client.generate = async () => png;
  assert.deepEqual(await f.service.generate(f.request), png);
});
test("cancelled preparation never reaches transport, and storage errors cannot disclose a secret", async () => {
  const f = fixture(), abort = new AbortController();
  f.chromeApi.storage.session.get = async key => { abort.abort(); return { [key]: f.state.stored[key] }; };
  await assert.rejects(f.service.generate({ ...f.request, signal: abort.signal }), { code: "CANCELLED" });
  assert.equal(f.state.calls.length, 0);
  f.chromeApi.storage.session.get = async () => { throw new Error("test-secret-do-not-display"); };
  try { await f.service.generate(f.request); assert.fail("expected rejection"); }
  catch (error) {
    assert.equal(Service.safeError(error).code, "KEY_READ");
    assert.equal(JSON.stringify(Service.safeError(error)).includes("test-secret"), false);
  }
});
test("request is snapshotted before asynchronous preparation", async () => {
  const f = fixture("openai", "edit"), request = clone(f.request);
  const pending = f.service.generate(request);
  request.providerId = "google"; request.prompt = "mutated"; request.referenceImage.dataBase64 = "broken";
  await pending;
  assert.equal(f.state.calls[0].request.providerId, "openai");
  assert.equal(f.state.calls[0].request.prompt, f.request.prompt);
  assert.deepEqual(f.state.calls[0].request.referenceImage, png);
});

test("saved selections reach the real transport's HTTP payload for all nine provider/model/work combinations", async () => {
  for (const provider of Core.PROVIDERS) for (const model of provider.models) for (const operation of model.operations) {
    const f = fixture(provider.id, operation), wire = [];
    f.state.settings.profiles[provider.id].modelId = model.id;
    f.request.modelId = model.id;
    const client = Api.createClient({ fetchImpl: async (url, options) => {
      wire.push({ url, options });
      const payload = provider.id === "openai" ? { data: [{ b64_json: png.dataBase64 }] }
        : { status: "completed", steps: [{ type: "model_output", content: [{ type: "image", mime_type: png.mimeType, data: png.dataBase64 }] }] };
      return new Response(JSON.stringify(payload), { status: 200 });
    } });
    const service = Service.createService({ chromeApi: f.chromeApi, client });
    const result = await service.generate(f.request);
    assert.equal(wire.length, 1);
    const body = JSON.parse(wire[0].options.body);
    assert.equal(body.model, model.id);
    assert.equal(result.modelId, model.id);
    assert.equal(result.operation, operation);
    if (provider.id === "openai") {
      assert.equal(wire[0].url.endsWith(operation === "generate" ? "/generations" : "/edits"), true);
      assert.equal(!!body.images, operation !== "generate");
    } else {
      assert.equal(wire[0].url, "https://generativelanguage.googleapis.com/v1beta/interactions");
      assert.equal(body.input.some(part => part.type === "image"), operation !== "generate");
    }
    assert.equal(wire[0].url.includes("test-"), false);
  }
});
