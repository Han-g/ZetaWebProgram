"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const Reader = require("../extension/src/character-screen-reader.js");
const Adapter = require("../extension/src/character-adapter.js");
const manifest = require("../extension/manifest.json");
const flush = () => new Promise(resolve => setImmediate(resolve));
const profile = "https://zeta-ai.io/ko/plots/demo/profile";

// Exercise the browser entrypoints in their actual manifest order. A denied
// frame must not inspect even a single URL or create a connection nonce.
function surface({ child = false, omitGate = false } = {}) {
  const requests = [], messages = new Set(), events = new Map(), polls = new Set();
  const access = { urls: 0, dom: 0, panels: 0, posted: 0, closed: 0, nonces: 0 };
  const location = { get href() {
    ++access.urls;
    return child ? "https://frame.pingpong.ai/v2/index.html#host=https%3A%2F%2Fzeta-ai.io" : profile;
  } };
  const node = () => ({ style: {}, dataset: {}, setAttribute() {}, attachShadow: node,
    addEventListener() {}, append() {}, remove() { --access.panels; } });
  const document = {
    location,
    getElementById() { ++access.dom; return null; },
    createElement() { ++access.dom; return node(); },
    querySelectorAll() { ++access.dom; return []; },
    body: { append() { ++access.panels; } }
  };
  const runtime = {
    id: "this-extension",
    onMessage: { addListener: fn => messages.add(fn), removeListener: fn => messages.delete(fn) },
    sendMessage(message) {
      return new Promise((resolve, reject) => requests.push({ message: structuredClone(message), resolve, reject }));
    }
  };
  const context = vm.createContext({
    location, document, chrome: { runtime }, URL, URLSearchParams,
    crypto: { randomUUID() { ++access.nonces; return webcrypto.randomUUID(); } },
    setInterval(fn) { polls.add(fn); return fn; }, clearInterval(fn) { polls.delete(fn); },
    addEventListener(type, fn) {
      if (!events.has(type)) events.set(type, new Set());
      events.get(type).add(fn);
    },
    removeEventListener(type, fn) { events.get(type)?.delete(fn); },
    MessageChannel: class {
      constructor() {
        this.port1 = { postMessage() {}, close() { ++access.closed; } };
        this.port2 = { postMessage() {}, close() {} };
      }
    },
    parent: { postMessage() { ++access.posted; } }
  });
  vm.runInContext(child ? "window=globalThis;top=parent" : "window=top=parent=globalThis", context);
  const files = manifest.content_scripts[0].js;
  assert.equal(files[0], "src/privacy-content.js");
  for (const file of files.slice(omitGate ? 1 : 0)) {
    const source = fs.readFileSync(path.resolve(__dirname, "../extension", file), "utf8");
    vm.runInContext(source, context, { filename: file });
  }
  function dispatch(type, sender = { id: runtime.id }) {
    const replies = [];
    for (const fn of [...messages]) fn({ type }, sender, reply => replies.push(reply));
    return replies;
  }
  return { access, requests, messages, polls, events, dispatch, runtime,
    emit(type) { for (const fn of [...(events.get(type) || [])]) fn({ persisted: true }); },
    change(sender) { return dispatch("ZCA_ACCESS_CHANGED", sender); },
    async answer(allowed, index = requests.length - 1) {
      assert.deepEqual(requests[index].message, { type: "ZCA_ACCESS" });
      requests[index].resolve({ ok: true, allowed });
      await flush();
    }
  };
}
function untouched(f) {
  assert.equal(f.polls.size, 0);
  assert.deepEqual(Object.values(f.access), [0, 0, 0, 0, 0, 0]);
}
test("content entrypoints do nothing before grant, after denial, or with a missing gate", async () => {
  for (const child of [true, false]) {
    untouched(surface({ child, omitGate: true }));
    const f = surface({ child });
    untouched(f);
    await f.answer(false);
    assert.equal(f.messages.size, 1);
    for (const type of ["ZETA_CHARACTER_SCREEN_CONTEXT", "ZETA_CHARACTER_COLLECT", "ZETA_PROFILE_EDITOR_PROBE"]) {
      assert.deepEqual(f.dispatch(type), []);
    }
    f.change({ id: "other" }); f.change({ id: "this-extension", tab: { id: 1 } });
    assert.equal(f.requests.length, 1);
    untouched(f);
  }
});
test("unlock mounts one panel and relock synchronously retires readers and editor probes", async () => {
  const f = surface();
  await f.answer(false);
  const replies = f.change();
  await f.answer(true);
  assert.equal(replies[0]?.ok, true);
  assert.equal(f.access.panels, 1);
  assert.equal(f.messages.size, 3);
  assert.equal(f.dispatch("ZETA_CHARACTER_SCREEN_CONTEXT")[0].sourceUrl, profile);
  f.change();
  assert.equal(f.access.panels, 0);
  assert.equal(f.messages.size, 1);
  assert.equal(f.events.get("message").size, 0);
  assert.equal(f.polls.size, 0);
  const frozen = { ...f.access };
  await f.answer(false);
  f.dispatch("ZETA_PROFILE_EDITOR_PROBE"); f.dispatch("ZETA_CHARACTER_COLLECT");
  assert.deepEqual(f.access, frozen);
  f.change(); await f.answer(true);
  assert.equal(f.access.panels, 1);
  assert.equal(f.messages.size, 3);
});
test("lock closes the child message port, polling loop and listeners even on a failed recheck", async () => {
  const f = surface({ child: true });
  await f.answer(true);
  assert.equal(f.access.posted, 1);
  assert.equal(f.polls.size, 1);
  const [latePoll] = f.polls;
  f.change(); f.requests.at(-1).reject(new Error("worker stopped")); await flush();
  assert.equal(f.access.closed, 1);
  assert.equal(f.access.panels, 0);
  assert.equal(f.messages.size, 1);
  assert.equal(f.polls.size, 0);
  const frozen = { ...f.access };
  latePoll(); f.emit("hashchange"); f.emit("popstate");
  assert.deepEqual(f.access, frozen);
});
test("extension invalidation stops stale iframe work without a final worker message", async () => {
  const f = surface({ child: true });
  await f.answer(true);
  const before = f.access.urls;
  f.runtime.id = undefined;
  for (const poll of f.polls) poll();
  assert.equal(f.polls.size, 0);
  assert.equal(f.access.closed, 1);
  assert.equal(f.access.urls, before);
  assert.equal(f.access.posted, 1);
});
test("stale or malformed grants cannot restart a locked frame and bfcache always rechecks", async () => {
  const f = surface({ child: true });
  f.change(); await f.answer(false); await f.answer(true, 0);
  f.change(); await f.answer("true");
  untouched(f);
  f.change(); await f.answer(true);
  f.emit("pagehide");
  assert.equal(f.access.closed, 1);
  const frozen = { ...f.access };
  f.emit("pageshow");
  assert.equal(f.requests.length, 5);
  await f.answer(false);
  assert.deepEqual(f.access, frozen);
});
test("revocation during import prevents any further page access, navigation or handoff", async () => {
  let release, actions, current = true;
  const win = { get location() { assert.ok(current); return { href: profile }; } };
  win.top = win;
  const adapter = Adapter.install({ doc: {}, win,
    chromeApi: { runtime: { onMessage: { addListener() {}, removeListener() {} }, sendMessage: () => assert.fail("handoff") } },
    reader: { prepareDocument: () => new Promise(resolve => { release = resolve; }) },
    prompts: { createService() { return { collect() { assert.fail("continued reading"); } }; } },
    panels: { mount(callbacks) { actions = callbacks; return { destroy() {} }; } }
  });
  const pending = actions.onImport();
  current = false; adapter.destroy(); release();
  await assert.rejects(pending, /설정이나 페이지/);
  await assert.rejects(actions.onImport(), /연결이 종료/);
  await assert.rejects(actions.onOpenOptions(), /연결이 종료/);
  await assert.rejects(Reader.prepareDocument({ get querySelectorAll() { assert.fail("DOM"); } }, profile, { isCurrent: () => false }), /취소/);
});
