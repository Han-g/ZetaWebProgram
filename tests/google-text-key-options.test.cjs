"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const Core = require("../extension/src/image-settings-core.js");
const code = fs.readFileSync(path.join(__dirname, "../extension/src/google-text-key-options.js"), "utf8");
const KEY = "fake-google-secret-only-for-tests-1234";
function fixture() {
  const ids = ["form", "key", "save", "delete", "permission", "state"];
  const names = { form: "google-text-key-form", key: "google-text-key", save: "google-text-key-save",
    delete: "google-text-key-delete", permission: "google-text-permission", state: "google-text-key-state" };
  const nodes = new Map(ids.map(id => [names[id], { value: "", textContent: "", disabled: false, handlers: {},
    classList: { toggle() {} }, setAttribute() {}, addEventListener(type, handler) { this.handlers[type] = handler; } }]));
  const state = { requests: [], permissions: [], hasKey: false, allowed: false, fail: false, pending: null, events: {} };
  const setup = { open: false }, setupLink = { handlers: {}, addEventListener(type, handler) { this.handlers[type] = handler; } };
  nodes.set("character-api-setup", setup);
  const context = { ZetaImageSettingsCore: Core, document: { getElementById: id => nodes.get(id),
    querySelectorAll: selector => selector === 'a[href="#character-api-setup"]' ? [setupLink] : [] },
    addEventListener: (name, callback) => { state.events[name] = callback; }, chrome: {
      runtime: { async sendMessage(message) {
        state.requests.push(structuredClone(message));
        if (state.fail) throw new Error(KEY);
        if (message.type === "ZETA_IMAGE_KEY_SET") {
          if (state.pending) await state.pending;
          state.hasKey = true;
        } else if (message.type === "ZETA_IMAGE_KEY_DELETE") state.hasKey = false;
        else if (message.type !== "ZETA_IMAGE_SETTINGS_GET") throw new Error("unexpected mutation");
        return { ok: true, credentials: { google: { hasKey: state.hasKey } } };
      } },
      permissions: { async contains() { return state.allowed; }, async request(value) {
        state.permissions.push(structuredClone(value)); state.allowed = true; return true;
      }, onAdded: { addListener(cb) { state.onAdded = cb; } }, onRemoved: { addListener(cb) { state.onRemoved = cb; } } },
      storage: { onChanged: { addListener(cb) { state.onStorage = cb; } } }
    } };
  vm.runInNewContext(code, context);
  const el = id => nodes.get(names[id]);
  return { state, el, setup, setupLink, settle: () => new Promise(resolve => setImmediate(resolve)),
    trigger: (id, event) => el(id).handlers[event]({ preventDefault() {} }) };
}
test("Google key setup only reads key presence and permissions on load", async () => {
  const f = fixture(); await f.settle();
  assert.deepEqual(f.state.requests, [{ type: "ZETA_IMAGE_SETTINGS_GET" }]);
  assert.equal(f.state.permissions.length, 0); assert.equal(f.el("key").value, "");
  assert.match(f.el("state").textContent, /키 필요/); assert.equal(f.el("save").disabled, true);
});
test("Google key registration reuses session credential route without changing image model settings", async () => {
  const f = fixture(); await f.settle();
  f.el("key").value = KEY; f.trigger("key", "input"); await f.trigger("form", "submit");
  assert.deepEqual(f.state.requests.find(item => item.type === "ZETA_IMAGE_KEY_SET"),
    { type: "ZETA_IMAGE_KEY_SET", providerId: "google", apiKey: KEY });
  assert.equal(f.el("key").value, ""); assert.doesNotMatch(f.el("state").textContent, /fake-google/);
  assert.match(f.el("state").textContent, /인증 미검증/);
  assert.equal(f.state.requests.some(item => /SETTINGS_SAVE|MEMORY|GENERATE/.test(item.type)), false);
});
test("Google permission and deletion remain explicit and fixed to shared Google credential", async () => {
  const f = fixture(); await f.settle(); await f.trigger("permission", "click");
  assert.deepEqual(f.state.permissions, [{ origins: ["https://generativelanguage.googleapis.com/*"] }]);
  assert.equal(f.state.requests.some(item => item.type.includes("SETTINGS_SAVE")), false);
  f.state.hasKey = true; f.state.onStorage({ [Core.keyStorageKey("google")]: {} }, "session"); await f.settle();
  await f.trigger("delete", "click");
  assert.deepEqual(f.state.requests.find(item => item.type === "ZETA_IMAGE_KEY_DELETE"),
    { type: "ZETA_IMAGE_KEY_DELETE", providerId: "google" });
  assert.match(f.el("state").textContent, /키 필요/);
  assert.match(f.el("state").textContent, /캐릭터 추천·이미지 생성/);
  assert.doesNotMatch(f.el("state").textContent, /기억/);
});

test("recommendation key setup link opens its details without granting access or making API requests", async () => {
  const f = fixture(); await f.settle();
  const before = structuredClone(f.state.requests);
  assert.equal(f.setup.open, false);
  f.setupLink.handlers.click();
  assert.equal(f.setup.open, true);
  assert.deepEqual(f.state.requests, before);
  assert.deepEqual(f.state.permissions, []);
});
test("failed registration never displays raw errors or keys and blocks duplicate submit", async () => {
  const f = fixture(); await f.settle();
  f.el("key").value = KEY; f.state.fail = true; await f.trigger("form", "submit");
  assert.equal(f.el("key").value, ""); assert.doesNotMatch(f.el("state").textContent, /fake-google/);
  f.state.fail = false; let finish;
  f.state.pending = new Promise(resolve => { finish = resolve; }); f.el("key").value = KEY;
  const first = f.trigger("form", "submit"); await f.trigger("form", "submit");
  assert.equal(f.state.requests.filter(item => item.type === "ZETA_IMAGE_KEY_SET").length, 2);
  finish(); await first;
});
test("invalid key never sends and closing page clears typed secret", async () => {
  const f = fixture(); await f.settle();
  f.el("key").value = "invalid key"; await f.trigger("form", "submit");
  assert.equal(f.state.requests.length, 1);
  f.el("key").value = KEY; f.state.events.pagehide(); assert.equal(f.el("key").value, "");
});
