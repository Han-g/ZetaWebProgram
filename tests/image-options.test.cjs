"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Core = require("../extension/src/image-settings-core.js");
const Api = require("../extension/src/image-api-core.js");
const html = fs.readFileSync(path.join(__dirname, "../extension/options.html"), "utf8");
const script = fs.readFileSync(path.join(__dirname, "../extension/options.js"), "utf8");
const clone = value => JSON.parse(JSON.stringify(value));
const settle = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const pngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/amkAAAAASUVORK5CYII=";

// A small DOM harness exercises the real controller, not a duplicate implementation.
class Element {
  constructor(id = "") {
    this.id = id; this.value = ""; this.textContent = ""; this.type = "password";
    this.disabled = false; this.hidden = false; this.children = []; this.attributes = {};
    this.listeners = {}; this.classes = new Set();
    this.classList = { toggle: (name, on) => on ? this.classes.add(name) : this.classes.delete(name) };
  }
  addEventListener(type, callback) { (this.listeners[type] ??= []).push(callback); }
  replaceChildren(...values) { this.children = values; }
  append(...values) { this.children.push(...values); }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; delete this[name]; }
  focus() { this.focused = true; }
}

function setup(overrides = {}) {
  const core = overrides.core || Core;
  const elements = Object.fromEntries([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element(id)]));
  for (const [, id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*\bhidden\b[^>]*>/g)) elements[id].hidden = true;
  const state = {
    settings: clone(core.DEFAULT_SETTINGS), credentials: { google: { hasKey: false }, openai: { hasKey: false } },
    messages: [], permissions: new Set(), permissionCalls: [], gesture: false, saveError: null, keyError: null,
    permissionListeners: { added: [], removed: [] }, keyValues: {}, networkRequests: [], objectUrls: [], revokedUrls: [], pageListeners: {}, storageListeners: [], profileReads: [], clipboardWrites: [], contactPreparations: [], thumbnailGalleries: []
  };
  const chrome = {
    runtime: { async sendMessage(message) {
      state.messages.push(clone(message));
      if (message.type === "ZETA_IMAGE_SETTINGS_GET") return overrides.getSettings ? overrides.getSettings(state)
        : { ok: true, settings: clone(state.settings), credentials: clone(state.credentials) };
      if (message.type === "ZETA_IMAGE_SETTINGS_SAVE") {
        if (state.saveError) return { ok: false, error: state.saveError };
        if (message.expectedRevision !== state.settings.revision) return { ok: false, error: "다른 창에서 설정을 변경했습니다." };
        try { state.settings = { ...core.normalizeSettings(message.settings), revision: state.settings.revision + 1 }; }
        catch (error) { return { ok: false, error: error.message }; }
        return { ok: true, settings: clone(state.settings), credentials: clone(state.credentials) };
      }
      if (message.type === "ZETA_IMAGE_KEY_SET") {
        if (state.keyError) return { ok: false, error: state.keyError };
        state.keyValues[message.providerId] = message.apiKey;
        state.credentials[message.providerId].hasKey = true;
      } else if (message.type === "ZETA_IMAGE_KEY_DELETE") {
        delete state.keyValues[message.providerId];
        state.credentials[message.providerId].hasKey = false;
      } else throw new Error("Unexpected message type");
      return { ok: true, credentials: clone(state.credentials) };
    } },
    storage: { onChanged: { addListener: callback => state.storageListeners.push(callback) } },
    permissions: {
      contains: args => overrides.contains ? overrides.contains(args, state) : Promise.resolve(state.permissions.has(args.origins[0])),
      request: args => {
        state.permissionCalls.push({ origins: [...args.origins], gesture: state.gesture });
        if (overrides.permissionRequest) return overrides.permissionRequest(args, state);
        state.permissions.add(args.origins[0]);
        return Promise.resolve(true);
      },
      onAdded: { addListener: callback => state.permissionListeners.added.push(callback) },
      onRemoved: { addListener: callback => state.permissionListeners.removed.push(callback) }
    }
  };
  const imageService = {
    async verify(payload) {
      state.networkRequests.push({ kind: "verify", payload });
      if (overrides.verify) return overrides.verify(payload, state);
      return { providerId: payload.providerId, modelId: payload.modelId, verifiedAt: 123, scope: "model_metadata" };
    },
    async generate(payload) {
      state.networkRequests.push({ kind: "generate", payload });
      if (overrides.generate) return overrides.generate(payload, state);
      return { providerId: payload.providerId, modelId: payload.modelId, operation: payload.operation, mimeType: "image/png", dataBase64: pngBase64 };
    }
  };
  const context = { ZetaImageSettingsCore: core,
    ZetaProfileImageThumbnails: overrides.missingThumbnails ? undefined : {
      createGallery: ({ container }) => {
        const gallery = { container, entries: [], disposed: false,
          attach(meta, refs) { this.entries.push({ meta: clone(meta), ...refs }); },
          dispose() { this.disposed = true; }
        };
        state.thumbnailGalleries.push(gallery);
        return gallery;
      }
    },
    ZetaProfileImageClipboard: {
      MAX_CONTACT_IMAGES: 9,
      preparePng: image => overrides.preparePng ? overrides.preparePng(image) : Promise.resolve(new Blob([Buffer.from(image.dataBase64, "base64")], { type: "image/png" })),
      prepareContactSheet: images => {
        state.contactPreparations.push(clone(images));
        return overrides.prepareContactSheet ? overrides.prepareContactSheet(images, state) : Promise.resolve({
          blob: new Blob(["contact sheet"], { type: "image/png" }), width: 1584, height: 1640, count: images.length
        });
      },
      writePng: blob => {
        state.clipboardWrites.push({ blob, gesture: state.gesture });
        return overrides.writePng ? overrides.writePng(blob) : Promise.resolve();
      },
      safeError: () => ({ message: "이미지를 복사하지 못했습니다. 다시 눌러 주세요." })
    },
    ZetaProfileImageLoader: overrides.missingProfileLoader ? undefined : {
      load: (meta, options) => {
        state.profileReads.push({ meta: clone(meta), signal: options.signal });
        return overrides.loadProfile ? overrides.loadProfile(meta, options, state)
          : Promise.resolve({ mimeType: "image/png", dataBase64: pngBase64, name: meta.label, sourceUrl: meta.sourceUrl });
      },
      safeError: () => ({ code: "NETWORK", message: "프로필 이미지를 불러오지 못했습니다." })
    },
    ZetaImageApiCore: { ...Api, createClient: () => ({}) },
    ZetaImageRequestService: { createService: () => imageService, safeError: () => ({ code: "NETWORK", message: "요청을 처리하지 못했습니다." }) },
    chrome, Blob, Uint8Array, AbortController, atob, btoa,
    URL: { createObjectURL: blob => { const url = `blob:test-${state.objectUrls.length + 1}`; state.objectUrls.push({ url, blob }); return url; },
      revokeObjectURL: url => state.revokedUrls.push(url) },
    addEventListener: (type, callback) => { (state.pageListeners[type] ??= []).push(callback); }, document: {
    getElementById: id => elements[id], createElement: tagName => Object.assign(new Element(), { tagName: tagName.toUpperCase() })
  }, fetch() { throw new Error("Settings must never call an external API"); } };
  vm.runInNewContext(script, context, { filename: "options.js" });
  function fire(id, type, value) {
    if (value !== undefined) elements[id].value = value;
    state.gesture = true;
    try { for (const callback of elements[id].listeners[type] || []) callback({ preventDefault() {} }); }
    finally { state.gesture = false; }
  }
  function chooseContact(index, checked = true) {
    const input = contactInput(index);
    input.checked = checked;
    state.gesture = true;
    try { for (const callback of input.listeners.change || []) callback({ preventDefault() {} }); }
    finally { state.gesture = false; }
    return input;
  }
  function contactInput(index) {
    const find = element => element.type === "checkbox" ? element : element.children.map(find).find(Boolean);
    return find(elements["profile-contact-choices"].children[index]);
  }
  return { elements, state, fire, chooseContact, contactInput,
    importProfileImages: (images, defaultUrl, options) => context.ZetaImageReferenceUI.importProfileImages(images, defaultUrl, options) };
}

async function readyForRequests(harness) {
  const { state, fire } = harness;
  state.credentials.google.hasKey = true;
  state.permissions.add(Core.getProvider("google").origin);
  fire("reload-settings", "click");
  await settle();
  fire("image-prompt", "input", "은빛 머리의 캐릭터, 차분한 표정");
}

test("image input warns in red above 15,000 without disabling requests and clears the warning at the boundary", async () => {
  for (const providerId of ["google", "openai"]) {
    const h = setup();
    await settle();
    await readyForRequests(h);
    if (providerId === "openai") {
      h.state.credentials.openai.hasKey = true;
      h.state.permissions.add(Core.getProvider("openai").origin);
      h.fire("provider", "change", "openai"); await settle();
      h.fire("settings-form", "submit"); await settle();
    }
    const text = "설".repeat(15001);
    h.fire("image-prompt", "input", text);
    assert.equal(h.elements["prompt-count"].classes.has("error"), true);
    assert.match(h.elements["prompt-count"].textContent, /15,001 \/ 권장 15,000자 · 1자 초과/);
    assert.equal(h.elements["generate-image"].disabled, false);
    h.fire("generation-form", "submit"); await settle();
    const request = h.state.networkRequests.find(item => item.kind === "generate");
    assert.equal(request.payload.prompt, text);
    assert.equal(request.payload.providerId, providerId);
    assert.equal(h.elements["image-prompt"].value, text);
    h.fire("image-prompt", "input", "설".repeat(15000));
    assert.equal(h.elements["prompt-count"].classes.has("error"), false);
    assert.equal(h.elements["generate-image"].disabled, false);
  }
});

test("image input reports real transport limits separately from its advisory warning", async () => {
  const h = setup();
  await settle();
  await readyForRequests(h);
  h.fire("image-prompt", "input", "설".repeat(60001));
  assert.equal(h.elements["generate-image"].disabled, true);
  assert.match(h.elements["generation-readiness"].textContent, /60,000.*전송/);
  h.fire("generation-form", "submit"); await settle();
  assert.equal(h.state.networkRequests.length, 0);

  h.state.credentials.openai.hasKey = true;
  h.state.permissions.add(Core.getProvider("openai").origin);
  h.fire("provider", "change", "openai"); await settle();
  h.fire("settings-form", "submit"); await settle();
  const overhead = Api.analyzePromptLength({ providerId: "openai", operation: "generate", prompt: "" }).transmittedChars;
  h.fire("image-prompt", "input", "설".repeat(32000 - overhead));
  assert.equal(h.elements["generate-image"].disabled, false);
  h.fire("image-prompt", "input", "설".repeat(32001 - overhead));
  assert.equal(h.elements["generate-image"].disabled, true);
  assert.match(h.elements["generation-readiness"].textContent, /작업 안내.*32,000/);
  h.fire("generation-form", "submit"); await settle();
  assert.equal(h.state.networkRequests.length, 0);
});

function referenceFile(harness, { type = "image/png", size, name = "reference.png", bytes = Buffer.from(pngBase64, "base64") } = {}) {
  harness.elements["reference-file"].files = [{ type, size: size ?? bytes.length, name,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }];
  harness.fire("reference-file", "change");
}

test("options loads provider/model/operation choices and keeps provider-specific drafts", async () => {
  const { elements: el, state, fire } = setup();
  await settle();
  assert.equal(el.provider.children.length, 2);
  assert.equal(el.provider.value, "google");
  assert.equal(el.model.children.length, 1);
  assert.equal(el.operation.children.length, 3);
  fire("provider", "change", "openai"); await settle();
  assert.equal(el.model.children.length, 2);
  fire("model", "change", "gpt-image-2.6-sunburst");
  fire("operation", "change", "edit");
  fire("provider", "change", "google"); await settle();
  assert.equal(el.operation.value, "generate");
  fire("provider", "change", "openai"); await settle();
  assert.equal(el.model.value, "gpt-image-2.6-sunburst");
  assert.equal(el.operation.value, "edit");
  assert.equal(state.messages.filter(message => message.type.endsWith("SAVE")).length, 0);
  assert.equal(el["save-settings"].disabled, false);
});

test("options saves complete choices and reloads them without submitting an API key", async () => {
  const { elements: el, state, fire } = setup();
  await settle();
  fire("provider", "change", "openai"); await settle();
  fire("operation", "change", "reference");
  fire("settings-form", "submit"); await settle();
  assert.equal(state.settings.revision, 1);
  assert.equal(state.settings.profiles.openai.operation, "reference");
  const save = state.messages.find(message => message.type === "ZETA_IMAGE_SETTINGS_SAVE");
  assert.equal(save.expectedRevision, 0);
  assert.equal(JSON.stringify(save).includes("apiKey"), false);
  assert.equal(el["save-settings"].disabled, true);
  fire("operation", "change", "edit");
  fire("reload-settings", "click");
  assert.equal(el["discard-controls"].hidden, false);
  assert.equal(el.operation.value, "edit");
  fire("confirm-reload", "click"); await settle();
  assert.equal(el.operation.value, "reference");
  assert.equal(el["discard-controls"].hidden, true);
});

test("key registration clears the input, preserves choices, and does not imply authentication", async () => {
  const { elements: el, state, fire } = setup();
  await settle();
  fire("operation", "change", "edit");
  fire("api-key", "input", "test-only-key-no-real-credential");
  fire("toggle-key", "click");
  assert.equal(el["api-key"].type, "text");
  fire("key-form", "submit"); await settle();
  assert.equal(el["api-key"].value, "");
  assert.equal(el["api-key"].type, "password");
  assert.match(el["key-state"].textContent, /인증 미검증/);
  assert.equal(el.operation.value, "edit");
  assert.equal(el["save-settings"].disabled, false);
  assert.equal(state.settings.revision, 0);
  assert.equal(Object.values(el).some(element => element.textContent.includes("test-only-key-no-real-credential")), false);
});

test("failed key registration retains input and does not echo key-related errors", async () => {
  const { elements: el, state, fire } = setup();
  await settle();
  const key = "test-only-invalid-key-sentinel";
  state.keyError = `Rejected credential: ${key}`;
  fire("api-key", "input", key);
  fire("key-form", "submit"); await settle();
  assert.equal(el["api-key"].value, key);
  assert.equal(el.status.textContent.includes(key), false);
  assert.equal(el.status.classes.has("error"), true);
  assert.equal(el["key-state"].textContent, "등록된 키 없음");
});

test("provider switch clears an unsubmitted key; delete only targets the selected provider", async () => {
  const { elements: el, state, fire } = setup();
  await settle();
  state.credentials.google.hasKey = true;
  state.credentials.openai.hasKey = true;
  state.keyValues.google = "test-google-key";
  state.keyValues.openai = "test-openai-key";
  fire("reload-settings", "click"); await settle();
  fire("api-key", "input", "test-google-unsubmitted-key");
  fire("provider", "change", "openai"); await settle();
  assert.equal(el["api-key"].value, "");
  fire("delete-key", "click"); await settle();
  assert.equal(state.credentials.openai.hasKey, false);
  assert.equal(state.credentials.google.hasKey, true);
  assert.equal(state.keyValues.google, "test-google-key");
});

test("permission request begins synchronously inside the click and targets only selected origin", async () => {
  const waiting = deferred();
  const { elements: el, state, fire } = setup({ permissionRequest: () => waiting.promise });
  await settle();
  fire("provider", "change", "openai"); await settle();
  fire("grant-permission", "click");
  assert.equal(state.permissionCalls.length, 1);
  assert.equal(state.permissionCalls[0].gesture, true);
  assert.deepEqual(state.permissionCalls[0].origins, ["https://api.openai.com/*"]);
  assert.equal(el.provider.disabled, true);
  waiting.resolve(false); await settle();
  assert.equal(el.provider.disabled, false);
  assert.match(el.status.textContent, /허용되지 않았습니다/);
  assert.equal(state.messages.length, 1);
});

test("outdated permission responses cannot override another provider's permission status", async () => {
  const delayed = deferred(); let googleReads = 0;
  const { elements: el, fire } = setup({ contains: args => {
    if (args.origins[0].includes("google") && ++googleReads > 1) return delayed.promise;
    return Promise.resolve(!args.origins[0].includes("google"));
  } });
  await settle();
  fire("provider", "change", "openai"); await settle();
  fire("provider", "change", "google");
  fire("provider", "change", "openai"); await settle();
  assert.match(el["permission-state"].textContent, /허용되어 있습니다/);
  delayed.resolve(false); await settle();
  assert.equal(el.provider.value, "openai");
  assert.match(el["permission-state"].textContent, /허용되어 있습니다/);
  assert.equal(el["grant-permission"].disabled, true);
});

test("save conflicts preserve the draft until the user chooses to reload", async () => {
  const { elements: el, state, fire } = setup();
  await settle();
  fire("operation", "change", "edit");
  state.settings.revision = 1;
  fire("settings-form", "submit"); await settle();
  assert.equal(el.operation.value, "edit");
  assert.match(el.status.textContent, /다른 창에서 설정을 변경/);
  assert.equal(el["save-settings"].disabled, false);
  fire("reload-settings", "click");
  fire("cancel-reload", "click");
  assert.equal(el.operation.value, "edit");
  fire("reload-settings", "click");
  fire("confirm-reload", "click"); await settle();
  assert.equal(el.operation.value, "generate");
});

test("model changes filter unsupported operations and reset a now-incompatible selection", async () => {
  const providers = clone(Core.PROVIDERS);
  providers[1].models[1].operations = ["generate"];
  const core = {
    ...Core, PROVIDERS: providers,
    getProvider: id => providers.find(provider => provider.id === id),
    getModel: (providerId, modelId) => providers.find(provider => provider.id === providerId).models.find(model => model.id === modelId)
  };
  const { elements: el, fire } = setup({ core });
  await settle();
  fire("provider", "change", "openai"); await settle();
  fire("operation", "change", "edit");
  fire("model", "change", "gpt-image-2.6-sunburst");
  assert.equal(el.operation.children.length, 1);
  assert.equal(el.operation.value, "generate");
});

test("metadata verification is explicit, scoped to the selected model, and cleared after a model change", async () => {
  const h = setup(), { elements: el, state, fire } = h;
  await settle();
  assert.equal(el["verify-key"].disabled, true);
  await readyForRequests(h);
  assert.equal(state.networkRequests.length, 0);
  assert.equal(el["verify-key"].disabled, false);
  fire("verify-key", "click"); await settle();
  assert.equal(state.networkRequests.length, 1);
  assert.equal(state.networkRequests[0].kind, "verify");
  assert.equal(state.networkRequests[0].payload.modelId, "gemini-nano-banana-2.1");
  assert.match(el["verification-state"].textContent, /정보 조회에 성공/);
  assert.match(el["verification-state"].textContent, /생성 권한이나 결제/);
  fire("provider", "change", "openai"); await settle();
  assert.equal(el["verification-state"].textContent.includes("조회에 성공"), false);
});

test("generation only runs on the paid submit action with saved choices and a prompt", async () => {
  const h = setup(), { elements: el, state, fire } = h;
  await settle();
  fire("generation-form", "submit"); await settle();
  assert.equal(state.networkRequests.length, 0);
  await readyForRequests(h);
  assert.equal(state.networkRequests.length, 0);
  assert.match(el["generation-summary"].textContent, /Google Gemini.*이미지 1장.*1:1/);
  assert.equal(el["generate-image"].disabled, false);
  fire("generation-form", "submit"); await settle();
  assert.equal(state.networkRequests.length, 1);
  const payload = state.networkRequests[0].payload;
  assert.equal(payload.operation, "generate");
  assert.equal(payload.expectedRevision, 0);
  assert.equal(payload.referenceImage, undefined);
  assert.equal(payload.apiKey, undefined);
  assert.equal(el["image-result"].hidden, false);
  assert.equal(el["result-image"].src, el["download-image"].href);
  assert.match(el["download-image"].download, /^zeta-image-google-\d+\.png$/);
});

test("an unsaved selection or newly typed key blocks a paid request", async () => {
  const h = setup(), { elements: el, state, fire } = h;
  await settle(); await readyForRequests(h);
  fire("operation", "change", "reference");
  fire("generation-form", "submit"); await settle();
  assert.equal(state.networkRequests.length, 0);
  assert.match(el.status.textContent, /먼저 저장/);
  fire("operation", "change", "generate");
  fire("api-key", "input", "test-key-not-yet-registered");
  fire("generation-form", "submit"); await settle();
  assert.equal(state.networkRequests.length, 0);
  assert.match(el.status.textContent, /먼저 등록/);
});

test("reference and edit require a valid bounded image; new generation never sends it", async () => {
  const h = setup(), { elements: el, state, fire } = h;
  await settle(); await readyForRequests(h);
  fire("operation", "change", "reference");
  fire("settings-form", "submit"); await settle();
  assert.equal(el["reference-field"].hidden, false);
  assert.equal(el["generate-image"].disabled, true);
  fire("generation-form", "submit"); await settle();
  assert.equal(state.networkRequests.length, 0);
  referenceFile(h, { size: 5 * 1024 * 1024 + 1 }); await settle();
  assert.equal(el["generate-image"].disabled, true);
  referenceFile(h, { type: "image/svg+xml" }); await settle();
  assert.equal(el["generate-image"].disabled, true);
  referenceFile(h); await settle();
  assert.equal(el["generate-image"].disabled, false);
  assert.equal(state.networkRequests.length, 0);
  fire("generation-form", "submit"); await settle();
  assert.equal(state.networkRequests[0].payload.referenceImage.mimeType, "image/png");
  assert.equal(state.networkRequests[0].payload.referenceImage.dataBase64, pngBase64);
  fire("operation", "change", "generate");
  fire("settings-form", "submit"); await settle();
  assert.equal(el["reference-field"].hidden, true);
  fire("generation-form", "submit"); await settle();
  assert.equal(state.networkRequests[1].payload.referenceImage, undefined);
});

test("a pending generation locks inputs, cancellation aborts once and ignores late results", async () => {
  const pending = deferred();
  const h = setup({ generate: () => pending.promise }), { elements: el, state, fire } = h;
  await settle(); await readyForRequests(h);
  fire("generation-form", "submit");
  assert.equal(el.provider.disabled, true);
  assert.equal(el["api-key"].disabled, true);
  assert.equal(el["image-prompt"].disabled, true);
  assert.equal(el["reference-file"].disabled, true);
  assert.equal(el["cancel-request"].disabled, false);
  fire("generation-form", "submit");
  assert.equal(state.networkRequests.length, 1);
  fire("cancel-request", "click");
  assert.equal(state.networkRequests[0].payload.signal.aborted, true);
  pending.resolve({ providerId: "google", modelId: "gemini-nano-banana-2.1", operation: "generate", mimeType: "image/png", dataBase64: pngBase64 });
  await settle();
  assert.notEqual(el["image-result"].hidden, false);
  assert.equal(state.objectUrls.length, 0);
  assert.equal(el.provider.disabled, false);
  assert.match(el.status.textContent, /요금 취소는 보장되지 않습니다/);
  assert.equal(state.networkRequests.length, 1);
});

test("failed generation does not echo request errors or remove the preceding result", async () => {
  let calls = 0;
  const h = setup({ generate: payload => {
    if (++calls > 1) throw new Error("credential-sentinel must never reach UI");
    return { providerId: payload.providerId, modelId: payload.modelId, operation: payload.operation, mimeType: "image/png", dataBase64: pngBase64 };
  } }), { elements: el, state, fire } = h;
  await settle(); await readyForRequests(h);
  fire("generation-form", "submit"); await settle();
  const previous = el["result-image"].src;
  fire("generation-form", "submit"); await settle();
  assert.equal(el["result-image"].src, previous);
  assert.equal(state.revokedUrls.includes(previous), false);
  assert.equal(el.status.textContent.includes("credential-sentinel"), false);
  assert.equal(state.networkRequests.length, 2);
});

test("replacement results revoke old blobs and pagehide aborts a request and releases previews", async () => {
  const pending = deferred(); let calls = 0;
  const h = setup({ generate: payload => {
    if (++calls > 2) return pending.promise;
    return { providerId: payload.providerId, modelId: payload.modelId, operation: payload.operation, mimeType: "image/png", dataBase64: pngBase64 };
  } }), { elements: el, state, fire } = h;
  await settle(); await readyForRequests(h);
  referenceFile(h); await settle();
  const referenceUrl = el["reference-preview"].src;
  fire("generation-form", "submit"); await settle();
  const firstResult = el["result-image"].src;
  fire("generation-form", "submit"); await settle();
  assert.equal(state.revokedUrls.includes(firstResult), true);
  const lastResult = el["result-image"].src;
  fire("generation-form", "submit");
  for (const callback of state.pageListeners.pagehide || []) callback();
  assert.equal(state.networkRequests[2].payload.signal.aborted, true);
  assert.equal(state.revokedUrls.includes(referenceUrl), true);
  assert.equal(state.revokedUrls.includes(lastResult), true);
  pending.resolve({}); await settle();
});

test("a session-key change invalidates metadata verification without displaying storage values", async () => {
  const h = setup(), { elements: el, state, fire } = h;
  await settle(); await readyForRequests(h);
  fire("verify-key", "click"); await settle();
  assert.match(el["verification-state"].textContent, /조회에 성공/);
  for (const callback of state.storageListeners) callback({ [Core.keyStorageKey("google")]: { newValue: "private-key-sentinel" } }, "session");
  await settle();
  assert.equal(el["verification-state"].textContent.includes("조회에 성공"), false);
  assert.equal(Object.values(el).some(element => element.textContent.includes("private-key-sentinel")), false);
});

const profileMeta = (name = "luna", source = "fantasy-world") => ({ label: `${name} · 사진 1`,
  url: `https://image.zeta-ai.io/profile-image/${name}.webp`, sourceUrl: `https://zeta-ai.io/ko/plots/${source}/profile` });
const anotherPng = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aK1cAAAAASUVORK5CYII=";

test("cached photo list leaves full-size API reference opt-in while thumbnails are managed separately", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta()], undefined, { load: false }); await settle();
  assert.equal(h.elements["profile-image-card"].hidden, false);
  assert.equal(h.state.profileReads.length, 0);
  assert.equal(h.state.clipboardWrites.length, 0);
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  assert.equal(h.elements["profile-image-preview-wrap"].hidden, true);
  h.fire("use-profile-image", "click"); await settle();
  assert.equal(h.state.profileReads.length, 1);
  assert.equal(h.elements["copy-profile-image"].disabled, false);
  assert.equal(h.state.networkRequests.length, 0);
});

test("profile copy writes actual PNG during the click without an API key or a generation request", async () => {
  const h = setup(); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  h.importProfileImages([profileMeta()]); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, false);
  assert.equal(h.state.clipboardWrites.length, 0);
  h.fire("copy-profile-image", "click"); await settle();
  assert.equal(h.state.clipboardWrites.length, 1);
  assert.equal(h.state.clipboardWrites[0].gesture, true);
  assert.equal(h.state.clipboardWrites[0].blob.type, "image/png");
  assert.deepEqual(Buffer.from(await h.state.clipboardWrites[0].blob.arrayBuffer()), Buffer.from(pngBase64, "base64"));
  assert.equal(h.state.networkRequests.length, 0);
  assert.match(h.elements["profile-copy-status"].textContent, /복사했습니다/);
});

test("late PNG preparation cannot copy a previous selection and duplicate copy clicks are ignored", async () => {
  const first = deferred(), write = deferred(); let preparations = 0;
  const second = new Blob(["second"], { type: "image/png" });
  const h = setup({ preparePng: () => ++preparations === 1 ? first.promise : Promise.resolve(second), writePng: () => write.promise });
  await settle(); h.importProfileImages([profileMeta("first"), profileMeta("second")]); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  h.fire("profile-image-choice", "change", "1"); await settle();
  first.resolve(new Blob(["old"], { type: "image/png" })); await settle();
  h.fire("copy-profile-image", "click"); h.fire("copy-profile-image", "click");
  assert.equal(h.state.clipboardWrites.length, 1);
  assert.equal(h.state.clipboardWrites[0].blob, second);
  assert.equal(h.elements["profile-image-choice"].disabled, true);
  write.resolve(); await settle();
  assert.match(h.elements["profile-copy-status"].textContent, /second/);
  h.importProfileImages([]); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, true);
  h.fire("copy-profile-image", "click");
  assert.equal(h.state.clipboardWrites.length, 1);
});

test("copy errors allow retry without changing the image or exposing exception text", async () => {
  let attempts = 0;
  const h = setup({ writePng: async () => { if (++attempts === 1) throw new Error("private-sentinel"); } });
  await settle(); h.importProfileImages([profileMeta()]); await settle();
  const preview = h.elements["profile-image-preview"].src;
  h.fire("copy-profile-image", "click"); await settle();
  assert.equal(h.elements["copy-profile-image"].disabled, false);
  assert.match(h.elements["profile-copy-status"].textContent, /다시 눌러/);
  assert.ok(!h.elements["profile-copy-status"].textContent.includes("private-sentinel"));
  assert.equal(h.elements["profile-image-preview"].src, preview);
  h.fire("copy-profile-image", "click"); await settle();
  assert.match(h.elements["profile-copy-status"].textContent, /복사했습니다/);
});

test("page close discards pending PNG conversion without writing the clipboard", async () => {
  const conversion = deferred(), h = setup({ preparePng: () => conversion.promise });
  await settle(); h.importProfileImages([profileMeta()]); await settle();
  for (const listener of h.state.pageListeners.pagehide) listener();
  conversion.resolve(new Blob(["late"], { type: "image/png" })); await settle();
  h.fire("copy-profile-image", "click");
  assert.equal(h.state.clipboardWrites.length, 0);
});

test("imported profile image is previewed and attached on paid generation with only the operation auto-saved", async () => {
  const h = setup(), { elements: el, state, fire } = h;
  await settle(); await readyForRequests(h);
  h.importProfileImages([profileMeta()]); await settle();
  assert.equal(state.profileReads.length, 1);
  assert.equal(el["profile-image-preview-wrap"].hidden, false);
  assert.equal(el.operation.value, "reference");
  assert.equal(state.settings.profiles.google.operation, "reference");
  assert.equal(state.settings.providerId, "google");
  assert.equal(state.settings.profiles.google.modelId, Core.DEFAULT_SETTINGS.profiles.google.modelId);
  assert.equal(state.messages.filter(message => message.type === "ZETA_IMAGE_SETTINGS_SAVE").length, 1);
  assert.equal(state.networkRequests.length, 0);
  assert.equal(el["generate-image"].disabled, false);
  fire("generation-form", "submit"); await settle();
  assert.equal(state.networkRequests.length, 1);
  assert.equal(state.networkRequests[0].payload.operation, "reference");
  assert.equal(state.networkRequests[0].payload.referenceImage.dataBase64, pngBase64);
  assert.equal(state.networkRequests[0].payload.expectedRevision, state.settings.revision);
});

test("initial settings loading delays attachment selection without losing an already loaded profile image", async () => {
  const initial = deferred(); let reads = 0;
  const h = setup({ getSettings: state => ++reads === 1 ? initial.promise
    : Promise.resolve({ ok: true, settings: clone(state.settings), credentials: clone(state.credentials) }) });
  h.importProfileImages([profileMeta()]); await settle();
  assert.equal(h.elements["profile-image-preview-wrap"].hidden, false);
  assert.equal(h.state.messages.some(message => message.type === "ZETA_IMAGE_SETTINGS_SAVE"), false);
  initial.resolve({ ok: true, settings: clone(h.state.settings), credentials: clone(h.state.credentials) }); await settle();
  assert.equal(h.elements.operation.value, "reference");
  assert.equal(h.state.settings.profiles.google.operation, "reference");
  assert.equal(h.elements["reference-preview-wrap"].hidden, false);
});

test("full-size profile preview loads only the selected image and late results cannot replace a newer selection", async () => {
  const first = deferred();
  const h = setup({ loadProfile: meta => meta.url.includes("luna") ? first.promise
    : Promise.resolve({ mimeType: "image/png", dataBase64: anotherPng }) });
  await settle(); await readyForRequests(h);
  h.importProfileImages([profileMeta("luna"), profileMeta("silvara")]); await settle();
  assert.equal(h.state.profileReads.length, 1);
  assert.equal(h.elements["profile-image-choice"].children.length, 2);
  h.fire("profile-image-choice", "change", "1"); await settle();
  assert.equal(h.state.profileReads[0].signal.aborted, true);
  assert.equal(h.state.profileReads.length, 2);
  first.resolve({ mimeType: "image/png", dataBase64: pngBase64 }); await settle();
  h.fire("generation-form", "submit"); await settle();
  assert.equal(h.state.networkRequests[0].payload.referenceImage.dataBase64, anotherPng);
  assert.match(h.elements["reference-state"].textContent, /silvara/);
});

test("changing the applied profile clears the old automatic reference before the replacement finishes", async () => {
  const next = deferred(); let read = 0;
  const h = setup({ loadProfile: () => ++read === 1 ? Promise.resolve({ mimeType: "image/png", dataBase64: pngBase64 }) : next.promise });
  await settle(); await readyForRequests(h);
  h.importProfileImages([profileMeta()]); await settle();
  const oldUrl = h.elements["reference-preview"].src;
  h.importProfileImages([profileMeta("other", "another-world")]); await settle();
  assert.equal(h.elements["reference-preview-wrap"].hidden, true);
  assert.equal(h.state.revokedUrls.includes(oldUrl), true);
  assert.equal(h.elements["generate-image"].disabled, true);
  h.fire("generation-form", "submit"); await settle();
  assert.equal(h.state.networkRequests.length, 0);
  next.resolve({ mimeType: "image/png", dataBase64: anotherPng }); await settle();
  h.fire("generation-form", "submit"); await settle();
  assert.equal(h.state.networkRequests[0].payload.referenceImage.dataBase64, anotherPng);
});

test("an accepted plot change clears previous inputs, attachments and generated URLs while keeping credentials and settings", async () => {
  const h = setup(), { elements: el, state, fire } = h;
  await settle(); await readyForRequests(h);
  fire("operation", "change", "reference"); fire("settings-form", "submit"); await settle();
  fire("verify-key", "click"); await settle();
  const settings = clone(state.settings), verification = el["verification-state"].textContent;
  referenceFile(h, { name: "previous-plot.png" }); await settle();
  fire("generation-form", "submit"); await settle();
  const previous = [el["reference-preview"].src, el["result-image"].src];
  assert.ok(previous.every(Boolean));
  const oldPrompt = el["image-prompt"].value;
  h.importProfileImages([profileMeta()], undefined, { load: false }); await settle();
  assert.equal(el["image-prompt"].value, oldPrompt);
  assert.equal(el["image-result"].hidden, false);
  assert.equal(el["reference-preview"].src, previous[0]);
  h.importProfileImages([], undefined, { load: false, newPlot: true }); await settle();
  assert.equal(el["image-prompt"].value, "");
  assert.equal(el["image-result"].hidden, true);
  assert.equal(el["result-image"].src, undefined);
  assert.equal(el["download-image"].href, undefined);
  assert.equal(el["download-image"].download, undefined);
  assert.equal(el["result-metadata"].textContent, "");
  assert.equal(el["reference-preview-wrap"].hidden, true);
  assert.equal(el["reference-preview"].src, undefined);
  assert.doesNotMatch(el["send-target"].textContent + el["reference-state"].textContent, /previous-plot/);
  for (const url of previous) assert.equal(state.revokedUrls.filter(item => item === url).length, 1);
  assert.deepEqual(state.settings, settings);
  assert.equal(state.credentials.google.hasKey, true);
  assert.equal(el["verification-state"].textContent, verification);
  fire("image-prompt", "input", "새 작품"); fire("generation-form", "submit"); await settle();
  assert.equal(el["generate-image"].disabled, true, "old manual reference must not enable submission");
  assert.deepEqual(state.networkRequests.map(item => item.kind), ["verify", "generate"]);
});

test("a plot change invalidates a slow file read before loading a new reference and never unlocks a newer request", async () => {
  const file = deferred(), generation = deferred();
  const h = setup({ loadProfile: async () => ({ mimeType: "image/png", dataBase64: anotherPng }),
    generate: () => generation.promise }), { elements: el, state, fire } = h;
  await settle(); await readyForRequests(h);
  el["reference-file"].files = [{ type: "image/png", name: "previous.png", size: 64, arrayBuffer: () => file.promise }];
  fire("reference-file", "change");
  assert.equal(el["image-prompt"].disabled, true);
  h.importProfileImages([profileMeta("new", "current")], undefined, { load: true, newPlot: true }); await settle();
  assert.equal(el["image-prompt"].disabled, false);
  fire("image-prompt", "input", "현재 작품"); fire("generation-form", "submit");
  assert.equal(state.networkRequests.length, 1);
  assert.equal(state.networkRequests[0].payload.referenceImage.dataBase64, anotherPng);
  file.resolve(Buffer.from(pngBase64, "base64")); await settle();
  assert.equal(el["image-prompt"].disabled, true);
  assert.doesNotMatch(el["reference-state"].textContent, /previous/);
  generation.resolve({ ...state.networkRequests[0].payload, mimeType: "image/png", dataBase64: anotherPng }); await settle();
  assert.equal(el["image-result"].hidden, false);
});

test("a plot change aborts old generation and discards the previous result even when it arrives after a new one", async () => {
  const pending = deferred();
  const h = setup({ generate: (payload, state) => state.networkRequests.length === 1 ? pending.promise :
    { ...payload, mimeType: "image/png", dataBase64: anotherPng } }), { elements: el, state, fire } = h;
  await settle(); await readyForRequests(h);
  fire("generation-form", "submit");
  const old = state.networkRequests[0].payload;
  h.importProfileImages([], undefined, { newPlot: true });
  assert.ok(old.signal.aborted);
  assert.equal(el["image-prompt"].disabled, false);
  assert.equal(el["image-prompt"].value, "");
  fire("image-prompt", "input", "새 장면"); fire("generation-form", "submit"); await settle();
  const result = el["result-image"].src;
  assert.ok(result);
  pending.resolve({ ...old, mimeType: "image/png", dataBase64: pngBase64 }); await settle();
  assert.equal(el["result-image"].src, result);
  assert.equal(state.objectUrls.length, 1);
  assert.equal(state.networkRequests.length, 2);
});

test("manual attachments are preserved until the explicit profile replacement action", async () => {
  const h = setup({ loadProfile: async () => ({ mimeType: "image/png", dataBase64: anotherPng }) });
  await settle(); await readyForRequests(h);
  h.fire("operation", "change", "reference"); h.fire("settings-form", "submit"); await settle();
  referenceFile(h); await settle();
  const manualUrl = h.elements["reference-preview"].src;
  h.importProfileImages([profileMeta()]); await settle();
  assert.equal(h.elements["reference-preview"].src, manualUrl);
  assert.match(h.elements["use-profile-image"].textContent, /첨부 파일 대신/);
  h.fire("generation-form", "submit"); await settle();
  assert.equal(h.state.networkRequests[0].payload.referenceImage.dataBase64, pngBase64);
  h.fire("use-profile-image", "click"); await settle();
  h.fire("generation-form", "submit"); await settle();
  assert.equal(h.state.networkRequests[1].payload.referenceImage.dataBase64, anotherPng);
});

test("selecting a file during a profile download cancels the read and keeps the file", async () => {
  const pending = deferred();
  const h = setup({ loadProfile: () => pending.promise });
  await settle(); await readyForRequests(h);
  h.fire("operation", "change", "reference"); h.fire("settings-form", "submit"); await settle();
  h.importProfileImages([profileMeta()]);
  referenceFile(h); await settle();
  assert.equal(h.state.profileReads[0].signal.aborted, true);
  pending.resolve({ mimeType: "image/png", dataBase64: anotherPng }); await settle();
  h.fire("generation-form", "submit"); await settle();
  assert.equal(h.state.networkRequests[0].payload.referenceImage.dataBase64, pngBase64);
  assert.match(h.elements["reference-state"].textContent, /reference.png/);
});

test("clearing an automatic reference restores the preceding operation and does not send the preview", async () => {
  const h = setup(); await settle(); await readyForRequests(h);
  h.importProfileImages([profileMeta()]); await settle();
  h.fire("clear-profile-image", "click"); await settle();
  assert.equal(h.elements.operation.value, "generate");
  assert.equal(h.state.settings.profiles.google.operation, "generate");
  assert.equal(h.elements["reference-preview-wrap"].hidden, true);
  h.fire("generation-form", "submit"); await settle();
  assert.equal(h.state.networkRequests[0].payload.referenceImage, undefined);
  h.importProfileImages([]); await settle();
  assert.equal(h.elements["profile-image-card"].hidden, true);
});

test("profile load errors block automatic reference generation and a retry can recover", async () => {
  let reads = 0;
  const h = setup({ loadProfile: async () => {
    if (++reads === 1) throw new Error("private-url-sentinel");
    return { mimeType: "image/png", dataBase64: pngBase64 };
  } });
  await settle(); await readyForRequests(h);
  h.importProfileImages([profileMeta()]); await settle();
  assert.equal(h.elements["profile-image-preview-wrap"].hidden, true);
  assert.equal(h.elements["generate-image"].disabled, true);
  assert.match(h.elements["profile-image-status"].textContent, /불러오지 못했습니다/);
  assert.ok(!h.elements["profile-image-status"].textContent.includes("private-url-sentinel"));
  h.fire("use-profile-image", "click"); await settle();
  assert.equal(h.elements["generate-image"].disabled, false);
  assert.equal(h.state.networkRequests.length, 0);
});

test("profile imports never auto-save unrelated provider or model drafts", async () => {
  const h = setup(); await settle();
  h.fire("provider", "change", "openai"); await settle();
  h.fire("model", "change", "gpt-image-2.6-sunburst");
  h.importProfileImages([profileMeta()]); await settle();
  assert.equal(h.elements.provider.value, "openai");
  assert.equal(h.elements.model.value, "gpt-image-2.6-sunburst");
  assert.equal(h.elements.operation.value, "reference");
  assert.equal(h.state.messages.some(message => message.type === "ZETA_IMAGE_SETTINGS_SAVE"), false);
  assert.equal(h.state.settings.providerId, "google");
  h.fire("settings-form", "submit"); await settle();
  assert.equal(h.state.settings.profiles.openai.operation, "reference");
});

test("operation auto-save failure retains the draft and reports failure instead of silently using text-only generation", async () => {
  const h = setup(); await settle(); await readyForRequests(h);
  h.state.saveError = "conflict";
  h.importProfileImages([profileMeta()]); await settle();
  assert.equal(h.elements.operation.value, "reference");
  assert.equal(h.state.settings.profiles.google.operation, "generate");
  assert.equal(h.elements["generate-image"].disabled, true);
  assert.match(h.elements["profile-image-status"].textContent, /저장하지 못했습니다/);
  assert.equal(h.state.networkRequests.length, 0);
});

test("an explicit operation choice made during download is preserved", async () => {
  const pending = deferred();
  const h = setup({ loadProfile: () => pending.promise }); await settle(); await readyForRequests(h);
  h.importProfileImages([profileMeta()]);
  h.fire("operation", "change", "generate");
  pending.resolve({ mimeType: "image/png", dataBase64: pngBase64 }); await settle();
  assert.equal(h.elements.operation.value, "generate");
  assert.equal(h.state.messages.some(message => message.type === "ZETA_IMAGE_SETTINGS_SAVE"), false);
  h.fire("generation-form", "submit"); await settle();
  assert.equal(h.state.networkRequests[0].payload.referenceImage, undefined);
});

test("page close aborts a pending image read and ignores its late result", async () => {
  const pending = deferred();
  const h = setup({ loadProfile: () => pending.promise }); await settle();
  h.importProfileImages([profileMeta()]);
  for (const callback of h.state.pageListeners.pagehide || []) callback();
  assert.equal(h.state.profileReads[0].signal.aborted, true);
  pending.resolve({ mimeType: "image/png", dataBase64: pngBase64 }); await settle();
  assert.equal(h.state.objectUrls.length, 0);
  assert.equal(h.state.messages.some(message => message.type === "ZETA_IMAGE_SETTINGS_SAVE"), false);
});

test("contact sheet uses source order and reuses the current loaded image without changing API settings", async () => {
  const h = setup(), { elements: el, state, fire, chooseContact } = h;
  await settle();
  h.importProfileImages([profileMeta("first"), profileMeta("second"), profileMeta("third")]); await settle();
  const settings = clone(state.settings), messageCount = state.messages.length, singlePreview = el["profile-image-preview"].src;
  chooseContact(2); chooseContact(0); chooseContact(1);
  assert.equal(el["profile-contact-count"].textContent, "선택 3 / 9장");
  assert.equal(el["copy-profile-contact"].disabled, true);
  assert.equal(state.profileReads.length, 1, "checking boxes alone never loads additional full-size API references");
  fire("prepare-profile-contact", "click"); await settle();
  assert.deepEqual(state.profileReads.map(read => read.meta.label), ["first · 사진 1", "second · 사진 1", "third · 사진 1"]);
  assert.equal(state.contactPreparations.length, 1);
  assert.equal(state.contactPreparations[0].length, 3);
  assert.equal(state.contactPreparations[0][0].dataBase64, pngBase64);
  assert.deepEqual(state.contactPreparations[0].slice(1).map(image => image.name), ["second · 사진 1", "third · 사진 1"]);
  assert.equal(el["profile-contact-preview-wrap"].hidden, false);
  assert.match(el["profile-contact-status"].textContent, /3장.*1584 × 1640/);
  assert.equal(state.clipboardWrites.length, 0, "preparation does not write the clipboard");
  assert.deepEqual(state.settings, settings); assert.equal(state.messages.length, messageCount);
  assert.equal(el["profile-image-preview"].src, singlePreview); assert.equal(el["profile-image-choice"].value, "0");
  fire("copy-profile-contact", "click");
  assert.equal(state.clipboardWrites.length, 1); assert.equal(state.clipboardWrites[0].gesture, true);
  assert.equal(state.clipboardWrites[0].blob, state.objectUrls.find(item => item.url === el["profile-contact-preview"].src).blob);
  await settle();
  assert.match(el["profile-contact-status"].textContent, /3장을 모은 이미지 1장을 복사했습니다/);
  assert.equal(state.networkRequests.length, 0); assert.equal(state.permissionCalls.length, 0);
});

test("contact preparation from cached metadata does not enable API references or save settings", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta("first"), profileMeta("second")], undefined, { load: false });
  h.chooseContact(1); h.chooseContact(0);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.state.profileReads.length, 2);
  assert.equal(h.elements.operation.value, "generate");
  assert.equal(h.elements["profile-image-preview-wrap"].hidden, true);
  assert.equal(h.elements["reference-preview-wrap"].hidden, true);
  assert.equal(h.state.messages.some(message => message.type === "ZETA_IMAGE_SETTINGS_SAVE"), false);
  assert.equal(h.state.networkRequests.length, 0);
});

test("changing contact selection releases the old preview and disables copying until rebuilt", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta("first"), profileMeta("second")], undefined, { load: false });
  h.chooseContact(0); h.chooseContact(1); h.fire("prepare-profile-contact", "click"); await settle();
  const oldPreview = h.elements["profile-contact-preview"].src;
  h.chooseContact(0, false);
  assert.equal(h.elements["profile-contact-preview-wrap"].hidden, true);
  assert.equal(h.state.revokedUrls.includes(oldPreview), true);
  assert.equal(h.elements["copy-profile-contact"].disabled, true);
  h.fire("copy-profile-contact", "click"); assert.equal(h.state.clipboardWrites.length, 0);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.state.contactPreparations[1].length, 1);
  assert.equal(h.state.contactPreparations[1][0].name, "second · 사진 1");
});

test("changing contact selection aborts downloads and ignores late reads and conversions", async () => {
  for (const phase of ["download", "conversion"]) {
    const late = deferred();
    const h = setup(phase === "download" ? { loadProfile: () => late.promise } : { prepareContactSheet: () => late.promise });
    await settle(); h.importProfileImages([profileMeta("first"), profileMeta("second")], undefined, { load: false });
    h.chooseContact(0); h.fire("prepare-profile-contact", "click"); await settle();
    const signal = h.state.profileReads[0].signal;
    h.chooseContact(1);
    assert.equal(signal.aborted, true);
    late.resolve(phase === "download" ? { mimeType: "image/png", dataBase64: pngBase64 }
      : { blob: new Blob(["late sheet"], { type: "image/png" }), width: 800, height: 828, count: 1 });
    await settle();
    assert.equal(h.state.objectUrls.length, 0);
    assert.equal(h.elements["profile-contact-preview-wrap"].hidden, true);
    assert.equal(h.elements["copy-profile-contact"].disabled, true);
    assert.equal(h.elements["prepare-profile-contact"].disabled, false);
    h.fire("copy-profile-contact", "click"); assert.equal(h.state.clipboardWrites.length, 0);
  }
});

test("contact image failure never produces an incomplete sheet and can be retried", async () => {
  let failed = false;
  const h = setup({ loadProfile: async meta => {
    if (meta.url.includes("second") && !failed) { failed = true; throw new Error("private image source"); }
    return { mimeType: "image/png", dataBase64: pngBase64, name: meta.label };
  } });
  await settle(); h.importProfileImages([profileMeta("first"), profileMeta("second"), profileMeta("third")], undefined, { load: false });
  h.chooseContact(0); h.chooseContact(1); h.chooseContact(2);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.state.profileReads.length, 2); assert.equal(h.state.contactPreparations.length, 0);
  assert.equal(h.elements["copy-profile-contact"].disabled, true);
  assert.match(h.elements["profile-contact-status"].textContent, /second.*일부 사진을 제외한 합성본은 만들지 않았습니다/);
  assert.doesNotMatch(h.elements["profile-contact-status"].textContent, /private/);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.state.contactPreparations.length, 1); assert.equal(h.state.contactPreparations[0].length, 3);
  assert.equal(h.elements["copy-profile-contact"].disabled, false);
});

test("contact conversion failure allows a full retry without exposing decoder details", async () => {
  let attempts = 0;
  const h = setup({ prepareContactSheet: async images => {
    if (++attempts === 1) throw new Error("private decoder detail");
    return { blob: new Blob(["sheet"], { type: "image/png" }), width: 800, height: 828, count: images.length };
  } });
  await settle(); h.importProfileImages([profileMeta()], undefined, { load: false }); h.chooseContact(0);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.elements["prepare-profile-contact"].disabled, false);
  assert.equal(h.elements["copy-profile-contact"].disabled, true);
  assert.doesNotMatch(h.elements["profile-contact-status"].textContent, /private/);
  h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.elements["copy-profile-contact"].disabled, false); assert.equal(attempts, 2);
});

test("contact choices exclude duplicate URLs and enforce a nine-image selection limit", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta("same"), profileMeta("same"), ...Array.from({ length: 9 }, (_, index) => profileMeta(`photo-${index}`))], undefined, { load: false });
  const choices = h.elements["profile-contact-choices"].children;
  assert.equal(choices.length, 10);
  for (let index = 0; index < 9; index++) h.chooseContact(index);
  assert.equal(h.contactInput(9).disabled, true);
  assert.equal(h.chooseContact(9).checked, false, "even dispatched changes cannot exceed the cap");
  assert.equal(h.elements["profile-contact-count"].textContent, "선택 9 / 9장");
  assert.match(h.elements["profile-contact-status"].textContent, /최대 9장/);
  h.chooseContact(0, false);
  assert.equal(h.contactInput(9).disabled, false);
  h.chooseContact(9); h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.state.contactPreparations[0].length, 9);
});

test("page close cancels pending contact reads and conversions and releases a completed preview", async () => {
  for (const phase of ["download", "conversion", "completed"]) {
    const late = deferred();
    const h = setup(phase === "download" ? { loadProfile: () => late.promise } : phase === "conversion" ? { prepareContactSheet: () => late.promise } : {});
    await settle(); h.importProfileImages([profileMeta()], undefined, { load: false }); h.chooseContact(0);
    h.fire("prepare-profile-contact", "click"); await settle();
    const preview = h.elements["profile-contact-preview"].src, urlsBefore = h.state.objectUrls.length;
    for (const listener of h.state.pageListeners.pagehide) listener();
    if (phase !== "completed") assert.equal(h.state.profileReads[0].signal.aborted, true);
    if (preview) assert.equal(h.state.revokedUrls.includes(preview), true);
    late.resolve(phase === "download" ? { mimeType: "image/png", dataBase64: pngBase64 }
      : { blob: new Blob(["late sheet"], { type: "image/png" }), width: 800, height: 828, count: 1 });
    await settle();
    assert.equal(h.state.objectUrls.length, urlsBefore);
    assert.equal(h.elements["profile-contact-preview-wrap"].hidden, true);
    h.fire("copy-profile-contact", "click"); assert.equal(h.state.clipboardWrites.length, 0);
  }
});

test("contact copy permission failure can retry while duplicate clicks and selection changes are blocked", async () => {
  const pending = deferred(); let attempts = 0;
  const h = setup({ writePng: () => ++attempts === 1 ? Promise.reject(Object.assign(new Error("private denied"), { name: "NotAllowedError" })) : pending.promise });
  await settle(); h.importProfileImages([profileMeta()], undefined, { load: false }); h.chooseContact(0);
  h.fire("prepare-profile-contact", "click"); await settle();
  const preview = h.elements["profile-contact-preview"].src;
  h.fire("copy-profile-contact", "click"); await settle();
  assert.equal(h.elements["copy-profile-contact"].disabled, false);
  assert.match(h.elements["profile-contact-status"].textContent, /다시 눌러/);
  assert.doesNotMatch(h.elements["profile-contact-status"].textContent, /private/);
  h.fire("copy-profile-contact", "click"); h.fire("copy-profile-contact", "click");
  assert.equal(h.state.clipboardWrites.length, 2); assert.equal(h.state.clipboardWrites[1].gesture, true);
  assert.equal(h.elements["copy-profile-contact"].disabled, true);
  assert.equal(h.chooseContact(0, false).checked, true);
  assert.equal(h.elements["profile-contact-preview"].src, preview);
  pending.resolve(); await settle();
  assert.equal(h.elements["copy-profile-contact"].disabled, false);
  assert.match(h.elements["profile-contact-status"].textContent, /복사했습니다/);
});

test("each contact checkbox contains its own named image preview and a separate retry action", async () => {
  const h = setup(); await settle();
  const metas = [profileMeta("portrait"), profileMeta("landscape")];
  h.importProfileImages(metas, undefined, { load: false });
  const gallery = h.state.thumbnailGalleries[0];
  assert.equal(gallery.container, h.elements["profile-contact-choices"]);
  assert.equal(gallery.entries.length, 2);
  gallery.entries.forEach((entry, index) => {
    assert.deepEqual(entry.meta, metas[index]);
    const label = entry.card.children[0], input = h.contactInput(index);
    assert.equal(entry.card.tagName, "ARTICLE");
    assert.equal(label.tagName, "LABEL");
    assert.equal(label.children.includes(input), true);
    assert.equal(input.attributes["aria-label"], `${index + 1}. ${metas[index].label}`);
    assert.equal(entry.image.alt, `${metas[index].label} 미리보기`);
    assert.equal(entry.image.hidden, true);
    assert.equal(label.children[1].children.includes(entry.image), true);
    assert.equal(label.children[1].children.includes(entry.status), true);
    assert.equal(entry.retry.type, "button");
    assert.equal(entry.retry.hidden, true);
    assert.match(entry.retry.attributes["aria-label"], /미리보기 다시 불러오기/);
    assert.equal(entry.card.children.includes(entry.retry), true);
    assert.equal(label.children.includes(entry.retry), false, "retry must not toggle the wrapping checkbox label");
  });
  assert.equal(h.state.profileReads.length, 0, "full-size API preview stays opt-in on cached imports");
  assert.equal(h.state.networkRequests.length, 0);
  assert.match(h.elements["profile-image-status"].textContent, /작은 사진/);
});

test("thumbnail completion and failure leave selection, combined result and API choices unchanged", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta("first"), profileMeta("second")], undefined, { load: false });
  h.chooseContact(0); h.chooseContact(1);
  h.fire("prepare-profile-contact", "click"); await settle();
  const preview = h.elements["profile-contact-preview"].src;
  const messageCount = h.state.messages.length, settings = clone(h.state.settings);
  const [first, second] = h.state.thumbnailGalleries[0].entries;
  first.image.src = "blob:thumbnail-only"; first.image.hidden = false; first.status.textContent = "";
  second.status.textContent = "사진을 불러오지 못했습니다."; second.retry.hidden = false;
  assert.equal(h.contactInput(0).checked, true); assert.equal(h.contactInput(1).checked, true);
  assert.equal(first.card.classes.has("selected"), true); assert.equal(second.card.classes.has("selected"), true);
  assert.equal(h.elements["profile-contact-count"].textContent, "선택 2 / 9장");
  assert.equal(h.elements["profile-contact-preview"].src, preview);
  assert.equal(h.elements["copy-profile-contact"].disabled, false);
  assert.equal(h.elements["profile-image-preview-wrap"].hidden, true);
  assert.equal(h.elements["reference-preview-wrap"].hidden, true);
  assert.equal(h.state.messages.length, messageCount); assert.deepEqual(h.state.settings, settings);
  h.chooseContact(0, false);
  assert.equal(first.card.classes.has("selected"), false);
  assert.equal(second.card.classes.has("selected"), true);
  assert.equal(h.state.networkRequests.length, 0);
});

test("replacing or closing the profile list disposes its thumbnail gallery", async () => {
  const h = setup(); await settle();
  h.importProfileImages([profileMeta("first")], undefined, { load: false });
  const first = h.state.thumbnailGalleries[0];
  h.chooseContact(0);
  h.importProfileImages([profileMeta("second")], undefined, { load: false });
  const second = h.state.thumbnailGalleries[1];
  assert.equal(first.disposed, true); assert.equal(second.disposed, false);
  assert.equal(second.entries.length, 1); assert.equal(second.entries[0].meta.label, "second · 사진 1");
  assert.equal(h.contactInput(0).checked, false);
  assert.equal(h.elements["profile-contact-count"].textContent, "선택 0 / 9장");
  for (const callback of h.state.pageListeners.pagehide) callback();
  assert.equal(second.disposed, true);
  assert.equal(h.state.networkRequests.length, 0);
});

test("missing thumbnail module reports a fallback while checkbox selection and copying remain usable", async () => {
  const h = setup({ missingThumbnails: true }); await settle();
  h.importProfileImages([profileMeta()], undefined, { load: false });
  const card = h.elements["profile-contact-choices"].children[0];
  const thumbStatus = card.children[0].children[1].children[1];
  assert.match(thumbStatus.textContent, /미리보기를 사용할 수 없습니다/);
  h.chooseContact(0); h.fire("prepare-profile-contact", "click"); await settle();
  assert.equal(h.elements["copy-profile-contact"].disabled, false);
  h.fire("copy-profile-contact", "click"); await settle();
  assert.equal(h.state.clipboardWrites.length, 1);
  assert.equal(h.state.networkRequests.length, 0);
});
