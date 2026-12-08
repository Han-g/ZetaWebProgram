"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const extensionId = "abcdefghijklmnopabcdefghijklmnop";
const optionsSender = { id: extensionId, url: `chrome-extension://${extensionId}/options.html`, frameId: 0, tab: { id: 9 } };
const siteSender = { id: extensionId, url: "https://frame.pingpong.ai/v1/index.html", frameId: 4,
  tab: { id: 8, url: "https://zeta-ai.io/ko/rooms/test-room" } };
function area(values) {
  return {
    async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, structuredClone(values[key])])); },
    async set(next) { Object.assign(values, structuredClone(next)); },
    async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete values[key]; }
  };
}
function worker(localValues = {}, sessionValues = {}) {
  let listener;
  const calls = { opened: 0, created: [], network: 0 };
  const chrome = {
    runtime: { id: extensionId, getURL: file => `chrome-extension://${extensionId}/${file}`, onMessage: { addListener(value) { listener = value; } },
      async openOptionsPage() { calls.opened++; } },
    tabs: { async create(options) { calls.opened++; calls.created.push(structuredClone(options)); return { id: 10 }; } },
    storage: { local: area(localValues), session: area(sessionValues) }
  };
  const context = vm.createContext({ chrome, URL, TextEncoder, crypto: webcrypto,
    fetch() { calls.network++; throw new Error("Network is forbidden in settings tests"); } });
  context.importScripts = (...names) => names.forEach(name => vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src", name), "utf8"), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src/background.js"), "utf8"), context);
  return { calls, localValues, sessionValues, send(message, sender = optionsSender) {
    return new Promise(resolve => listener(message, sender, result => resolve(structuredClone(result))));
  } };
}

test("settings worker saves provider/model/operation and keeps keys session-only across worker restarts", async () => {
  const local = { existingMemory: "keep" }, session = {}, first = worker(local, session);
  const initial = await first.send({ type: "ZETA_IMAGE_SETTINGS_GET" });
  assert.equal(initial.ok, true);
  assert.equal(initial.credentials.openai.hasKey, false);
  const settings = initial.settings;
  settings.providerId = "openai";
  settings.profiles.openai.modelId = "gpt-image-2.6-sunburst";
  settings.profiles.openai.operation = "edit";
  const saved = await first.send({ type: "ZETA_IMAGE_SETTINGS_SAVE", settings, expectedRevision: settings.revision });
  assert.equal(saved.ok, true);
  const secret = "test-only-openai-not-a-real-key";
  const registered = await first.send({ type: "ZETA_IMAGE_KEY_SET", providerId: "openai", apiKey: secret });
  assert.equal(registered.ok, true);
  assert.equal(registered.credentials.openai.hasKey, true);
  assert.equal(JSON.stringify(registered).includes(secret), false);
  assert.equal(JSON.stringify(local).includes(secret), false);
  assert.equal(JSON.stringify(session).includes(secret), true);
  assert.equal(local.existingMemory, "keep");
  const second = worker(local, session);
  const restored = await second.send({ type: "ZETA_IMAGE_SETTINGS_GET" });
  assert.equal(restored.settings.providerId, "openai");
  assert.equal(restored.settings.profiles.openai.modelId, "gpt-image-2.6-sunburst");
  assert.equal(restored.settings.profiles.openai.operation, "edit");
  assert.equal(restored.credentials.openai.hasKey, true);
  assert.equal(JSON.stringify(restored).includes(secret), false);
  const newSession = await worker(local, {}).send({ type: "ZETA_IMAGE_SETTINGS_GET" });
  assert.deepEqual(newSession.settings, restored.settings);
  assert.equal(newSession.credentials.openai.hasKey, false);
  const removed = await second.send({ type: "ZETA_IMAGE_KEY_DELETE", providerId: "openai" });
  assert.equal(removed.credentials.openai.hasKey, false);
  assert.equal(JSON.stringify(session).includes(secret), false);
  assert.equal(first.calls.network + second.calls.network, 0);
});

test("settings and credential routes reject site frames, popup and other extension senders before storage access", async () => {
  const instance = worker();
  const messages = [
    { type: "ZETA_IMAGE_SETTINGS_GET" }, { type: "ZETA_IMAGE_SETTINGS_SAVE", settings: {} },
    { type: "ZETA_IMAGE_KEY_SET", providerId: "openai", apiKey: "test-only-must-not-be-stored" },
    { type: "ZETA_IMAGE_KEY_DELETE", providerId: "openai" }
  ];
  for (const sender of [siteSender, { ...optionsSender, id: "other" },
    { ...optionsSender, url: `chrome-extension://${extensionId}/popup.html` },
    { ...optionsSender, frameId: 3 }, { ...optionsSender, url: "https://zeta-ai.io/options.html" }]) {
    for (const message of messages) assert.equal((await instance.send(message, sender)).ok, false);
  }
  assert.deepEqual(instance.localValues, {});
  assert.deepEqual(instance.sessionValues, {});
});

test("site may open settings but cannot supply an alternative settings URL", async () => {
  const instance = worker();
  assert.equal((await instance.send({ type: "ZETA_IMAGE_SETTINGS_OPEN", url: "https://invalid.example/" }, siteSender)).ok, true);
  assert.equal(instance.calls.opened, 1);
  assert.deepEqual(instance.calls.created, [{ url: `chrome-extension://${extensionId}/options.html`, active: true }]);
  assert.equal((await instance.send({ type: "ZETA_IMAGE_SETTINGS_OPEN" }, { ...siteSender, id: "other" })).ok, false);
  assert.equal(instance.calls.opened, 1);
});

test("popup can open a fresh token-free generation page without a collected profile or storage access", async () => {
  const instance = worker({ pinnedMemory: { pinned: true } });
  const sender = { id: extensionId, url: `chrome-extension://${extensionId}/popup.html` };
  assert.deepEqual(await instance.send({ type: "ZETA_IMAGE_SETTINGS_OPEN" }, sender), { ok: true, opened: true });
  assert.deepEqual(instance.calls.created, [{ url: `chrome-extension://${extensionId}/options.html`, active: true }]);
  assert.deepEqual(instance.localValues, { pinnedMemory: { pinned: true } });
  assert.deepEqual(instance.sessionValues, {});
  assert.equal(instance.calls.network, 0);
  for (const invalid of [{ ...sender, id: "another" }, { ...sender, frameId: 1 },
    { ...sender, url: sender.url + "?redirect=elsewhere" }, { ...sender, url: `https://zeta-ai.io/popup.html` }]) {
    assert.equal((await instance.send({ type: "ZETA_IMAGE_SETTINGS_OPEN" }, invalid)).ok, false);
  }
  assert.equal(instance.calls.created.length, 1);
});

test("stale settings revisions fail without undoing newer provider selection", async () => {
  const instance = worker();
  const { settings } = await instance.send({ type: "ZETA_IMAGE_SETTINGS_GET" });
  const updated = structuredClone(settings);
  updated.providerId = "openai";
  assert.equal((await instance.send({ type: "ZETA_IMAGE_SETTINGS_SAVE", settings: updated, expectedRevision: settings.revision })).ok, true);
  assert.equal((await instance.send({ type: "ZETA_IMAGE_SETTINGS_SAVE", settings, expectedRevision: settings.revision })).ok, false);
  assert.equal((await instance.send({ type: "ZETA_IMAGE_SETTINGS_GET" })).settings.providerId, "openai");
});
