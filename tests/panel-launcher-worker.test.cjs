"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");
const id = "extension-id";
const frameUrl = "https://frame.pingpong.ai/v1/index.html#run=example&host=https%3A%2F%2Fzeta-ai.io&locale=ko";
const sender = { id, frameId: 0, url: "https://zeta-ai.io/ko/rooms/example", tab: { id: 7 } };
function fixture(reply = async () => ({ ok: true })) {
  let listener;
  const calls = [];
  const storage = { get() { throw new Error("Launcher must not read storage"); },
    set() { throw new Error("Launcher must not write storage"); }, remove() { throw new Error("Launcher must not delete storage"); } };
  const chrome = { runtime: { id, onMessage: { addListener(fn) { listener = fn; } } },
    storage: { local: storage, session: storage },
    tabs: { async sendMessage(tabId, message) { calls.push({ tabId, ...structuredClone(message) }); return reply(); } } };
  const context = vm.createContext({ chrome, URL, URLSearchParams, TextEncoder, crypto: webcrypto });
  context.importScripts = (...names) => names.forEach(name => vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src", name), "utf8"), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src/background.js"), "utf8"), context);
  return { calls, send(who = sender, url = frameUrl, type = "ZETA_PROBE_OPEN_CHAT") {
    return new Promise(resolve => listener({ type, frameUrl: url }, who, result => resolve(structuredClone(result))));
  } };
}

test("outer launcher relays only an open command within its own tab", async () => {
  const f = fixture();
  assert.deepEqual(await f.send(), { ok: true });
  assert.deepEqual(f.calls, [{ tabId: 7, type: "ZETA_PROBE_OPEN_CHAT_FRAME", frameUrl }]);
});

test("outer launcher relays toggle separately from the popup's explicit open command", async () => {
  const f = fixture();
  assert.deepEqual(await f.send(sender, frameUrl, "ZETA_PROBE_TOGGLE_CHAT"), { ok: true });
  assert.deepEqual(f.calls, [{ tabId: 7, type: "ZETA_PROBE_TOGGLE_CHAT_FRAME", frameUrl }]);
});

test("foreign extensions, inner frames and unrelated frame hosts cannot relay panel controls", async () => {
  const f = fixture();
  for (const who of [{ ...sender, id: "foreign" }, { ...sender, frameId: 2 },
    { ...sender, url: "https://frame.pingpong.ai/v1/index.html" },
    { ...sender, url: "https://zeta-ai.io.evil.example/" }, { ...sender, url: "http://zeta-ai.io/" },
    { ...sender, url: "https://secret@zeta-ai.io/" }, { ...sender, url: "https://other.zeta-ai.io/" }]) {
    for (const type of ["ZETA_PROBE_OPEN_CHAT", "ZETA_PROBE_TOGGLE_CHAT"]) {
      assert.equal((await f.send(who, frameUrl, type)).ok, false);
    }
  }
  for (const url of ["https://evil.example/", frameUrl.replace("https%3A%2F%2Fzeta-ai.io", "https%3A%2F%2Fevil.example"),
    frameUrl.replace("frame.pingpong.ai", "frame.pingpong.ai.evil.example")]) {
    for (const type of ["ZETA_PROBE_OPEN_CHAT", "ZETA_PROBE_TOGGLE_CHAT"]) {
      assert.equal((await f.send(sender, url, type)).ok, false);
    }
  }
  assert.equal(f.calls.length, 0);
});

test("missing chat receivers and negative acknowledgements never report opening success", async () => {
  for (const reply of [async () => undefined, async () => ({ ok: false }), async () => { throw new Error("private chrome error"); }]) {
    for (const type of ["ZETA_PROBE_OPEN_CHAT", "ZETA_PROBE_TOGGLE_CHAT"]) {
      const f = fixture(reply), response = await f.send(sender, frameUrl, type);
      assert.equal(response.ok, false);
      assert.equal(response.error.includes("private"), false);
    }
  }
});
