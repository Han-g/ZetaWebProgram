"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const id = "abcdefghijklmnopabcdefghijklmnop";
const profile = "https://zeta-ai.io/ko/plots/example/profile";
const popup = { id, url: `chrome-extension://${id}/popup.html`, frameId: 0 };
function fixture(unlocked = true, tabs = [{ id: 7 }]) {
  let listener, storageChanged;
  const state = { reads: [], writes: [], removals: [], calls: [], created: [], queries: [], network: 0,
    local: { "zetaProbe.roomMemory.v1": { rooms: [{ memories: [{ id: "keep", text: "고정 설정", pinned: true, reviewStatus: "accepted" }] }] } }, session: {} };
  const before = JSON.stringify(state.local);
  const area = name => ({
    async get(keys) { state.reads.push({ name, keys: structuredClone(keys) }); return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, structuredClone(state[name][key])])); },
    async set(values) { state.writes.push({ name, keys: Object.keys(values) }); Object.assign(state[name], structuredClone(values)); },
    async remove(keys) { state.removals.push({ name, keys }); for (const key of Array.isArray(keys) ? keys : [keys]) delete state[name][key]; }
  });
  const context = { fields: { concept: "바다의 왕국", character: "기록관", worldbook: "" }, sources: [{ label: "캐릭터 프로필", url: profile }], warnings: [],
    profileImage: { url: "https://image.zeta-ai.io/profile-image/example/character/image.webp", sourceUrl: profile, label: "캐릭터 이미지" } };
  const chrome = {
    runtime: { id, getURL: value => `chrome-extension://${id}/${value}`, onMessage: { addListener(value) { listener = value; } }, async openOptionsPage() { state.calls.push("openOptions"); } },
    storage: { local: area("local"), session: area("session"), onChanged: { addListener(fn) { storageChanged = fn; } } },
    tabs: {
      async query(filter) { state.queries.push(structuredClone(filter)); return tabs; },
      async sendMessage(tabId, message, options) {
        state.calls.push({ tabId, message: structuredClone(message), options: structuredClone(options) });
        return message.type === "ZETA_CHARACTER_SCREEN_CONTEXT" ? { ok: true, sourceUrl: profile } : { ok: true, ...structuredClone(context) };
      },
      async create(options) { state.created.push(structuredClone(options)); return { id: 100 }; }
    }
  };
  const scope = vm.createContext({ chrome, URL, TextEncoder, TextDecoder, crypto: webcrypto, setTimeout, clearTimeout,
    fetch() { state.network++; throw new Error("No implicit API calls"); } });
  scope.importScripts = (...names) => names.forEach(name => vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src", name), "utf8"), scope));
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src/background.js"), "utf8"), scope);
  // Isolate the worker routing tests from the password and encryption tests.
  scope.ZetaPrivacyVault = { state: async () => ({ consented: unlocked, unlocked }), sessionArea: chrome.storage.session };
  return { state, before, context, async change(area, changes) {
    const start = state.calls.length;
    storageChanged(changes, area);
    await new Promise(resolve => setImmediate(resolve));
    return state.calls.slice(start);
  }, send(message, sender = popup) {
    return new Promise(resolve => {
      let sent = false;
      const pending = listener(message, sender, value => { sent = true; resolve(structuredClone(value)); });
      if (!sent && pending !== true) resolve(undefined);
    });
  } };
}

test("worker notifies already-open tabs on consent, device mode and session transitions without disclosing vault data", async () => {
  const tabs = [7, 8].map(id => ({ id, get url() { throw Error("do not inspect tab URLs"); } }));
  const f = fixture(false, tabs);
  const device = { version: 1, mode: "device", salt: "demo" };
  const password = { version: 1, salt: "legacy" };
  const session = { salt: "legacy", key: "test-only" };
  const expected = tabs.map(({ id }) => ({ tabId: id, message: { type: "ZCA_ACCESS_CHANGED" }, options: undefined }));
  const transitions = [
    ["local", { zcaConsentV1: { newValue: true } }],
    ["local", { zcaVaultV1: { newValue: device } }],
    ["local", { zcaVaultV1: { oldValue: device, newValue: password } }],
    ["session", { zcaVaultSessionV1: { newValue: session } }],
    ["session", { zcaVaultSessionV1: { oldValue: session } }],
    ["local", { zcaVaultV1: { oldValue: password, newValue: device } }],
    ["local", { zcaConsentV1: { oldValue: true } }],
    ["local", { zcaVaultV1: { oldValue: device } }]
  ];
  for (const [area, changes] of transitions) {
    assert.deepEqual(await f.change(area, changes), expected, area + " " + Object.keys(changes)[0]);
  }
  assert.deepEqual(await f.change("local", { "zetaCharacter.workingDraft.v1": { newValue: {} } }), []);
  assert.deepEqual(await f.change("local", { zcaVaultV1: { oldValue: password, newValue: { ...password, recovery: {} } } }), []);
  assert.deepEqual(await f.change("session", { "zetaProbe.characterImport.v1": { newValue: {} } }), []);
  assert.deepEqual(f.state.queries, transitions.map(() => ({})));
  assert.deepEqual([f.state.reads, f.state.writes, f.state.created], [[], [], []]);
});

test("a pending access check cannot grant access after consent is withdrawn", async () => {
  const f = fixture();
  const pending = f.send({ type: "ZCA_ACCESS" }, { id });
  await f.change("local", { zcaConsentV1: { oldValue: true } });
  assert.deepEqual(await pending, { ok: true, allowed: false });
});

test("locked worker denies all live routes before touching a site or handing off a record", async () => {
  const f = fixture(false);
  const blind = { id, get url() { throw Error("must not read URL while locked"); } };
  assert.deepEqual(await f.send({ type: "ZCA_ACCESS" }, blind), { ok: true, allowed: false });
  for (const type of ["ZETA_CHARACTER_IMPORT_ACTIVE","ZETA_CHARACTER_CONTEXT_OPEN","ZETA_CHARACTER_CONTEXT_TAKE",
    "ZETA_PROFILE_EDITOR_INSPECT","ZETA_PROFILE_EDITOR_OPEN","ZETA_PROFILE_EDITOR_APPLY","ZETA_IMAGE_SETTINGS_OPEN"]) {
    assert.equal((await f.send({type}, blind))?.code, "LOCKED", type);
  }
  assert.deepEqual([f.state.calls,f.state.created,f.state.reads,f.state.writes], [[],[],[],[]]);
});

test("startup and retired dialogue routes never read, migrate, overwrite or delete saved memories", async () => {
  const f = fixture();
  assert.deepEqual(f.state.reads, []);
  for (const type of ["ZETA_MEMORY_GET", "ZETA_MEMORY_SAVE", "ZETA_MEMORY_AUTO_EXTRACT", "ZETA_MEMORY_JSON_IMPORT", "ZETA_HISTORY_COLLECT", "ZETA_PROBE_REPORT", "ZETA_PROBE_CONFIG_SAVE"]) {
    const result = await f.send({ type, memories: [], reset: true });
    assert.equal(result.ok, false);
    assert.equal(result.code, "FEATURE_UNAVAILABLE");
  }
  assert.deepEqual(f.state.reads, []);
  assert.deepEqual(f.state.writes, []);
  assert.deepEqual(f.state.removals, []);
  assert.equal(JSON.stringify(f.state.local), f.before);
  assert.equal(f.state.network, 0);
});

test("real worker imports five lorebook URLs and a reference image through only one options tab", async () => {
  const f = fixture();
  const links = Array.from({ length: 5 }, (_, index) => `https://zeta-ai.io/ko/lorebooks/book-${index + 1}`);
  f.context.fields.worldbook = `설정집 링크만 수집 · 본문 미수집\n${links.join("\n")}`;
  f.context.sources.push(...links.map((url, index) => ({ label: `설정집 ${index + 1}`, url })));
  assert.deepEqual(await f.send({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" }), { ok: true, opened: true });
  assert.equal(f.state.created.length, 1);
  const url = f.state.created[0].url, token = new URL(url).hash.split("=")[1];
  assert.equal(new URL(url).pathname, "/options.html");
  const options = { id, url, frameId: 0, tab: { id: 100 } };
  const result = await f.send({ type: "ZETA_CHARACTER_CONTEXT_TAKE", token }, options);
  assert.equal(result.ok, true);
  assert.deepEqual(result.context.fields, { ...f.context.fields, episode: "" });
  assert.deepEqual(result.context.sources, f.context.sources);
  assert.deepEqual(result.context.profileImage, f.context.profileImage);
  assert.equal((await f.send({ type: "ZETA_CHARACTER_CONTEXT_TAKE", token }, options)).code, "EXPIRED");
  assert.ok(f.state.reads.every(item => item.name === "session" && item.keys === "zetaProbe.characterImport.v1"));
  assert.ok(f.state.writes.every(item => item.name === "session" && item.keys.join() === "zetaProbe.characterImport.v1"));
  assert.equal(JSON.stringify(f.state.local), f.before);
  assert.equal(f.state.network, 0);
});

test("worker retains profile editing sender validation and rejects retired lorebook body routes without side effects", async () => {
  const f = fixture();
  assert.equal((await f.send({ type: "ZETA_PROFILE_EDITOR_INSPECT" })).code, "SENDER");
  for (const sender of [popup, { id, url: profile, frameId: 0, tab: { id: 7 } }]) {
    const lorebook = await f.send({ type: "ZETA_CHARACTER_LOREBOOK_READ", url: "https://zeta-ai.io/ko/lorebooks/example" }, sender);
    assert.equal(lorebook.ok, false);
    assert.equal(lorebook.code, "FEATURE_UNAVAILABLE");
    assert.match(lorebook.error, /이전 설정집 연결/);
  }
  assert.equal(f.state.created.length, 0);
  assert.deepEqual(f.state.calls, []);
  assert.deepEqual(f.state.reads, []);
  assert.deepEqual(f.state.writes, []);
  assert.deepEqual(f.state.removals, []);
  assert.equal(JSON.stringify(f.state.local), f.before);
  assert.equal(f.state.network, 0);
});

test("real worker preserves an episode-only import without changing existing local memories or drafts", async () => {
  const f = fixture();
  f.context.fields = { episode: "야간 도서관\n사서와 처음 만나는 방문자\n마지막 대사까지 그대로", concept: "", character: "", worldbook: "" };
  await f.send({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" });
  const url = f.state.created[0].url, token = new URL(url).hash.split("=")[1];
  const result = await f.send({ type: "ZETA_CHARACTER_CONTEXT_TAKE", token }, { id, url, frameId: 0, tab: { id: 100 } });
  assert.equal(result.ok, true);
  assert.deepEqual(result.context.fields, f.context.fields);
  assert.deepEqual(result.context.profileImage, f.context.profileImage);
  assert.equal(JSON.stringify(f.state.local), f.before);
  assert.ok(f.state.writes.every(item => item.name === "session"));
  assert.equal(f.state.network, 0);
});

test("the store worker opens only its own workspace and ignores retired key and provider routes", async () => {
  const f = fixture();
  const page = { id, url: profile, frameId: 0, tab: { id: 7 } };
  const options = { id, url: "chrome-extension://" + id + "/options.html", frameId: 0 };
  for (const sender of [options, popup, page]) {
    for (const type of ["ZETA_IMAGE_SETTINGS_GET", "ZETA_IMAGE_SETTINGS_SAVE", "ZETA_IMAGE_KEY_SET", "ZETA_IMAGE_KEY_DELETE"]) {
      assert.equal(await f.send({ type, apiKey: "test-only" }, sender), undefined);
    }
  }
  for (const sender of [popup, page]) {
    assert.deepEqual(await f.send({ type: "ZETA_IMAGE_SETTINGS_OPEN", url: "https://example.org/" }, sender), { ok: true, opened: true });
    assert.deepEqual(f.state.created.at(-1), { url: options.url, active: true });
  }
  assert.equal((await f.send({ type: "ZETA_IMAGE_SETTINGS_OPEN" }, { ...page, url: "https://example.org/" })).ok, false);
  assert.equal(f.state.created.length, 2);
  assert.deepEqual([f.state.reads, f.state.writes, f.state.removals], [[], [], []]);
  assert.equal(f.state.network, 0);
});
