"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Core = require("../extension/src/memory-extraction-core.js");
const code = fs.readFileSync(path.join(__dirname, "../extension/src/memory-extraction-options.js"), "utf8");
const ids = ["memory-extraction-form", "memory-extraction-enabled", "memory-extraction-provider", "memory-extraction-model",
  "memory-extraction-save", "memory-extraction-reload", "memory-extraction-permission", "memory-extraction-state", "memory-extraction-target"];
function fixture() {
  const elements = new Map();
  function element() {
    return { value: "", checked: false, disabled: false, textContent: "", children: [], handlers: {},
      classList: { toggle() {} }, append(child) { this.children.push(child); },
      addEventListener(name, handler) { this.handlers[name] = handler; } };
  }
  for (const id of ids) elements.set(id, element());
  const state = { saved: structuredClone(Core.DEFAULT_SETTINGS), requests: [], permissions: [], confirm: false, failSave: false };
  const context = { ZetaMemoryExtractionCore: Core,
    document: { getElementById: id => elements.get(id), createElement: element },
    confirm: () => state.confirm,
    chrome: {
      runtime: { async sendMessage(message) {
        state.requests.push(structuredClone(message));
        if (message.type === "ZETA_MEMORY_EXTRACTION_SETTINGS_GET") return { ok: true, settings: structuredClone(state.saved) };
        if (message.type === "ZETA_IMAGE_SETTINGS_GET") return { ok: true, credentials: { openai: { hasKey: true }, google: { hasKey: false } } };
        if (message.type === "ZETA_MEMORY_EXTRACTION_SETTINGS_SAVE") {
          if (state.failSave) return { ok: false, error: "테스트 저장 실패" };
          state.saved = { ...structuredClone(message.settings), revision: state.saved.revision + 1 };
          return { ok: true, settings: structuredClone(state.saved) };
        }
        throw new Error("unexpected runtime message");
      } },
      permissions: { async contains() { return true; }, async request(value) { state.permissions.push(structuredClone(value)); return true; },
        onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
      storage: { onChanged: { addListener(handler) { state.onStorage = handler; } } }
    }
  };
  vm.runInNewContext(code, context);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const el = id => elements.get(`memory-extraction-${id}`);
  const trigger = (id, name) => el(id).handlers[name]({ preventDefault() {} });
  return { state, el, trigger, settle };
}
test("settings screen loads disabled without generating or reading credentials", async () => {
  const f = fixture(); await f.settle();
  assert.equal(f.el("enabled").checked, false); assert.equal(f.el("model").value, Core.DEFAULT_SETTINGS.modelId);
  assert.match(f.el("target").textContent, /키 등록됨/);
  assert.deepEqual(f.state.requests.map(item => item.type), ["ZETA_MEMORY_EXTRACTION_SETTINGS_GET", "ZETA_IMAGE_SETTINGS_GET"]);
  assert.equal(f.state.permissions.length, 0);
});
test("choosing provider and text model saves only explicit extraction settings", async () => {
  const f = fixture(); await f.settle();
  f.el("provider").value = "google"; f.trigger("provider", "change"); await f.settle();
  assert.equal(f.el("model").value, "gemini-3.5-flash-lite");
  f.el("model").value = "custom-text-model"; f.el("enabled").checked = true;
  await f.trigger("form", "submit");
  const save = f.state.requests.find(item => item.type === "ZETA_MEMORY_EXTRACTION_SETTINGS_SAVE");
  assert.equal(save.settings.providerId, "google"); assert.equal(save.settings.modelId, "custom-text-model");
  assert.equal(save.settings.enabled, true); assert.equal(save.expectedRevision, 0);
  assert.equal(save.settings.apiKey, undefined); assert.match(f.el("state").textContent, /저장했습니다/);
});
test("permission request is separate, uses selected fixed origin, and does not enable extraction", async () => {
  const f = fixture(); await f.settle();
  f.el("provider").value = "google"; f.trigger("provider", "change"); await f.settle();
  await f.trigger("permission", "click");
  assert.deepEqual(f.state.permissions, [{ origins: ["https://generativelanguage.googleapis.com/*"] }]);
  assert.equal(f.state.saved.enabled, false);
  assert.equal(f.state.requests.some(item => item.type.includes("SAVE")), false);
});
test("failed save and declined reload preserve user's draft", async () => {
  const f = fixture(); await f.settle();
  f.el("enabled").checked = true; f.el("model").value = "keep-my-model"; f.state.failSave = true;
  await f.trigger("form", "submit");
  assert.equal(f.el("model").value, "keep-my-model"); assert.equal(f.el("enabled").checked, true);
  f.trigger("reload", "click"); await f.settle();
  assert.equal(f.el("model").value, "keep-my-model");
  f.state.confirm = true; f.trigger("reload", "click"); await f.settle();
  assert.equal(f.el("model").value, Core.DEFAULT_SETTINGS.modelId); assert.equal(f.el("enabled").checked, false);
});
