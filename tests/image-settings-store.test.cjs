"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Core = require("../extension/src/image-settings-core.js");
const { createStore } = require("../extension/src/image-settings-store.js");
const clone = value => structuredClone(value);
const fakeKey = "unit-test-secret-not-a-real-key";
function storage(initial = {}) {
  const values = clone(initial), calls = { get: [], set: [], remove: [] };
  const control = { failGet: false, failSet: false, failRemove: false };
  return { values, calls, control, api: {
    async get(keys) {
      calls.get.push(clone(keys));
      if (control.failGet) throw new Error(`raw storage failure: ${fakeKey}`);
      return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, clone(values[key])]));
    },
    async set(next) {
      calls.set.push(clone(next));
      if (control.failSet) throw new Error(`raw storage failure: ${fakeKey}`);
      Object.assign(values, clone(next));
    },
    async remove(key) {
      calls.remove.push(key);
      if (control.failRemove) throw new Error(`raw storage failure: ${fakeKey}`);
      delete values[key];
    }
  } };
}
function fixture(localInitial = {}, sessionInitial = {}) {
  const local = storage(localInitial), session = storage(sessionInitial);
  const store = createStore({ localStorage: local.api, sessionStorage: session.api });
  return { local, session, store };
}

test("an empty installation loads defaults without modifying any storage", async () => {
  const { local, session, store } = fixture({ "existing-memory": { text: "preserve" } });
  assert.deepEqual(await store.get(), { settings: clone(Core.DEFAULT_SETTINGS),
    credentials: { google: { hasKey: false }, openai: { hasKey: false } } });
  assert.deepEqual(local.calls.set, []);
  assert.deepEqual(session.calls.set, []);
  assert.deepEqual(local.values, { "existing-memory": { text: "preserve" } });
});

test("API keys are independent session entries and replies contain presence only", async () => {
  const { local, session, store } = fixture();
  const google = await store.setKey("google", " " + fakeKey + " ");
  const openai = await store.setKey("openai", fakeKey + "-openai");
  assert.equal(google.credentials.google.hasKey, true);
  assert.equal(openai.credentials.openai.hasKey, true);
  assert.equal(session.values[Core.keyStorageKey("google")], fakeKey);
  assert.equal(session.values[Core.keyStorageKey("openai")], fakeKey + "-openai");
  assert.equal(JSON.stringify([google, openai, await store.get()]).includes(fakeKey), false);
  assert.deepEqual(local.calls.set, []);
  assert.equal((await store.deleteKey("google")).credentials.google.hasKey, false);
  assert.equal((await store.get()).credentials.openai.hasKey, true);
  assert.equal(session.values[Core.keyStorageKey("google")], undefined);
  assert.deepEqual(local.values, {});
});

test("a restarted worker reads session state and cleared session removes credentials only", async () => {
  const { local, session, store } = fixture();
  await store.setKey("google", fakeKey);
  const draft = clone(Core.DEFAULT_SETTINGS); draft.providerId = "openai";
  await store.save(draft, 0);
  const restarted = createStore({ localStorage: local.api, sessionStorage: session.api });
  assert.equal((await restarted.get()).credentials.google.hasKey, true);
  const afterBrowserRestart = createStore({ localStorage: local.api, sessionStorage: storage().api });
  const loaded = await afterBrowserRestart.get();
  assert.equal(loaded.credentials.google.hasKey, false);
  assert.equal(loaded.settings.providerId, "openai");
  assert.equal(loaded.settings.revision, 1);
});

test("settings saves retain both provider profiles, increment revision and exclude keys", async () => {
  const { local, session, store } = fixture({ "zetaProbe.memory.v3.room": { pinned: true } });
  await store.setKey("openai", fakeKey);
  const draft = clone(Core.DEFAULT_SETTINGS);
  draft.providerId = "openai";
  draft.profiles.openai = { modelId: "gpt-image-2.6-sunburst", operation: "edit" };
  draft.profiles.google.operation = "reference";
  const saved = await store.save(draft, 0);
  assert.equal(saved.settings.revision, 1);
  assert.deepEqual(saved.settings.profiles, draft.profiles);
  assert.equal(saved.credentials.openai.hasKey, true);
  assert.equal(JSON.stringify(local.values).includes(fakeKey), false);
  assert.deepEqual(local.values["zetaProbe.memory.v3.room"], { pinned: true });
  assert.equal(session.calls.set.length, 1);
  assert.deepEqual((await store.get()).settings, saved.settings);
});

test("concurrent settings windows cannot overwrite a newer revision", async () => {
  const { local, store } = fixture();
  const a = clone(Core.DEFAULT_SETTINGS), b = clone(Core.DEFAULT_SETTINGS);
  a.profiles.google.operation = "reference";
  b.profiles.google.operation = "edit";
  const results = await Promise.allSettled([store.save(a, 0), store.save(b, 0)]);
  assert.equal(results[0].status, "fulfilled");
  assert.equal(results[1].status, "rejected");
  assert.match(results[1].reason.message, /다른 설정 화면/);
  assert.equal(local.calls.set.length, 1);
  assert.equal((await store.get()).settings.profiles.google.operation, "reference");
});

test("a queued save snapshots the input and stale or invalid revision requests never write", async () => {
  const { local, store } = fixture();
  const draft = clone(Core.DEFAULT_SETTINGS);
  const saving = store.save(draft, 0);
  draft.profiles.google.operation = "edit";
  assert.equal((await saving).settings.profiles.google.operation, "generate");
  for (const expected of [undefined, -1, 0.5, "1", 1]) {
    await assert.rejects(store.save(clone(Core.DEFAULT_SETTINGS), expected));
  }
  await assert.rejects(store.save(clone(Core.DEFAULT_SETTINGS), 0));
  assert.equal(local.calls.set.length, 1);
});

test("malformed stored settings are neither reset nor overwritten by a new draft", async () => {
  const malformed = { ...clone(Core.DEFAULT_SETTINGS), apiKey: fakeKey };
  const { local, store } = fixture({ [Core.SETTINGS_KEY]: malformed });
  await assert.rejects(store.get(), error => !error.message.includes(fakeKey));
  await assert.rejects(store.save(clone(Core.DEFAULT_SETTINGS), 0));
  assert.deepEqual(local.values[Core.SETTINGS_KEY], malformed);
  assert.equal(local.calls.set.length, 0);
});

test("invalid incoming keys/settings are rejected without touching storage", async () => {
  const { local, session, store } = fixture();
  await assert.rejects(store.setKey("google", "short"));
  await assert.rejects(store.setKey("other", fakeKey));
  await assert.rejects(store.deleteKey("other"));
  await assert.rejects(store.save({ ...clone(Core.DEFAULT_SETTINGS), apiKey: fakeKey }, 0));
  assert.equal(local.calls.get.length + session.calls.get.length, 0);
  assert.equal(local.calls.set.length + session.calls.set.length, 0);
});

test("storage failures are redacted and a failed operation does not poison the queue", async () => {
  const { local, session, store } = fixture();
  for (const [fixturePart, flag, operation] of [
    [local, "failGet", () => store.get()],
    [local, "failSet", () => store.save(clone(Core.DEFAULT_SETTINGS), 0)],
    [session, "failGet", () => store.get()],
    [session, "failSet", () => store.setKey("google", fakeKey)],
    [session, "failRemove", () => store.deleteKey("google")]
  ]) {
    fixturePart.control[flag] = true;
    await assert.rejects(operation(), error => !error.message.includes(fakeKey)
      && !error.message.includes("raw storage failure"));
    fixturePart.control[flag] = false;
  }
  assert.equal((await store.setKey("google", fakeKey)).credentials.google.hasKey, true);
  assert.equal((await store.save(clone(Core.DEFAULT_SETTINGS), 0)).settings.revision, 1);
});

test("missing session storage never falls back to local storage and does not break store creation", async () => {
  const local = storage();
  const store = createStore({ localStorage: local.api });
  await assert.rejects(store.setKey("openai", fakeKey), /세션 저장소/);
  await assert.rejects(store.deleteKey("openai"), /세션 저장소/);
  await assert.rejects(store.get(), /세션 저장소/);
  await assert.rejects(store.save(clone(Core.DEFAULT_SETTINGS), 0), /세션 저장소/);
  assert.deepEqual(local.values, {});
});

test("malformed session credentials can be deleted or replaced without exposing their value", async () => {
  const { store, session } = fixture({}, { [Core.keyStorageKey("google")]: { apiKey: fakeKey } });
  assert.equal((await store.get()).credentials.google.hasKey, false);
  await store.deleteKey("google");
  assert.equal(session.values[Core.keyStorageKey("google")], undefined);
  await store.setKey("google", fakeKey);
  assert.equal((await store.get()).credentials.google.hasKey, true);
});
