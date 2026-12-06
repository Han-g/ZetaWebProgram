"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../extension/src/image-settings-core.js");
const draft = () => structuredClone(Core.DEFAULT_SETTINGS);

test("image settings defaults are detached and the provider catalogue is immutable", () => {
  const first = Core.normalizeSettings();
  first.profiles.google.operation = "edit";
  assert.equal(Core.normalizeSettings().profiles.google.operation, "generate");
  assert.equal(Core.getProvider("google").origin, "https://generativelanguage.googleapis.com/*");
  assert.equal(Core.getModel("openai", "gpt-image-2.6-sunburst").operations.includes("edit"), true);
  assert.equal(Object.isFrozen(Core.PROVIDERS[0].models[0].operations), true);
});

test("image settings retain each provider's independent model and operation", () => {
  const value = draft();
  value.providerId = "openai";
  value.profiles.openai = { modelId: "gpt-image-2.6-sunburst", operation: "edit" };
  value.profiles.google.operation = "reference";
  assert.deepEqual(Core.normalizeSettings(value), value);
});

test("unknown providers, cross-provider models and unsupported operations are rejected", () => {
  for (const mutate of [
    value => { value.providerId = "unknown"; },
    value => { value.profiles.google.modelId = "gpt-image-2.6-flare"; },
    value => { value.profiles.openai.modelId = "text-model"; },
    value => { value.profiles.google.operation = "video"; },
    value => { value.profiles.openai.operation = null; }
  ]) {
    const value = draft(); mutate(value);
    assert.throws(() => Core.normalizeSettings(value));
  }
  assert.throws(() => Core.getProvider("__proto__"));
  assert.throws(() => Core.keyStorageKey("constructor"));
});

test("credentials and arbitrary fields cannot be smuggled into local image settings", () => {
  const secret = "unit-test-secret-not-a-real-key";
  for (const mutate of [
    value => { value.apiKey = secret; },
    value => { value.profiles.google.apiKey = secret; },
    value => { value.profiles.apiKey = secret; },
    value => { value.endpoint = "https://example.com"; },
    value => { value.profiles.openai.headers = { authorization: secret }; }
  ]) {
    const value = draft(); mutate(value);
    assert.throws(() => Core.normalizeSettings(value), error => !error.message.includes(secret));
  }
});

test("invalid schemas, partial profiles and noninteger revisions fail rather than reset", () => {
  for (const revision of [-1, 0.5, "1", NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => Core.normalizeSettings({ ...draft(), revision }));
  }
  for (const value of [null, [], {}, { ...draft(), schemaVersion: 2 },
    { ...draft(), profiles: { google: draft().profiles.google } },
    { ...draft(), profiles: { ...draft().profiles, google: null } }]) {
    assert.throws(() => Core.normalizeSettings(value));
  }
});

test("API key validation trims edges without assuming a vendor prefix and never echoes input", () => {
  assert.equal(Core.normalizeApiKey("  future-format_0123456789\n"), "future-format_0123456789");
  assert.equal(Core.normalizeApiKey("a".repeat(4096)).length, 4096);
  for (const value of [undefined, null, 42, "", "short", "a".repeat(4097), "unit test-key-0123456789",
    "unit-test\nkey-0123456789", "unit-test-key-한글0123456789", "unit-test-key-\u007f0123456789"]) {
    assert.throws(() => Core.normalizeApiKey(value), error => typeof error.message === "string"
      && (typeof value !== "string" || value.length < 16 || !error.message.includes(value)));
  }
});

test("only this extension's top-level options page may configure keys or image settings", () => {
  const id = "abcdefghijklmnopabcdefghijklmnop";
  const valid = { id, url: `chrome-extension://${id}/options.html`, frameId: 0 };
  assert.equal(Core.allowedSettingsSender(valid, id), true);
  assert.equal(Core.allowedSettingsSender({ ...valid, frameId: undefined, url: valid.url + "#api" }, id), true);
  for (const sender of [
    null, {}, { ...valid, id: "other-extension" }, { ...valid, frameId: 1 },
    { ...valid, frameId: null }, { ...valid, url: "https://zeta-ai.io/ko/rooms/123" },
    { ...valid, url: `chrome-extension://${id}/popup.html` },
    { ...valid, url: `chrome-extension://other/options.html` },
    { ...valid, url: valid.url + "?source=zeta" },
    { ...valid, url: `https://${id}/options.html` },
    { ...valid, url: `chrome-extension://${id}/other/options.html` }
  ]) assert.equal(Core.allowedSettingsSender(sender, id), false);
});
