"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const script = fs.readFileSync(require("node:path").join(__dirname, "../extension/src/character-import-client.js"), "utf8");
const token = "12345678-1234-1234-1234-123456789abc";
const settle = async () => { for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)); };
function run({ hash = `#character-context=${token}`, response = { ok: true, context: { fields: { concept: "세계관" } } }, missingUI = false } = {}) {
  const state = { messages: [], imported: [], urls: [], status: { textContent: "", hidden: true, classList: { toggle() {} } } };
  vm.runInNewContext(script, {
    location: { hash, pathname: "/options.html" }, document: { getElementById: () => state.status },
    history: { replaceState: (...args) => state.urls.push(args) },
    chrome: { runtime: { sendMessage: async message => { state.messages.push({ ...message }); return response; } } },
    ZetaCharacterPromptUI: missingUI ? undefined : { importContext: context => state.imported.push(context) },
    fetch() { throw new Error("No network call belongs in an import handoff"); }
  });
  return state;
}
test("context link consumes only its token and hands source fields to the form without generating", async () => {
  const state = run(); await settle();
  assert.deepEqual(state.messages, [{ type: "ZETA_CHARACTER_CONTEXT_TAKE", token }]);
  assert.equal(state.imported[0].fields.concept, "세계관");
  assert.deepEqual(state.urls, [[null, "", "/options.html"]]);
});
test("the extension form receives lorebook text without adding source data to URLs or token requests", async () => {
  const url = "https://zeta-ai.io/ko/lorebooks/current";
  const context = { fields: { episode: "첫 만남" }, sources: [{ url }], lorebooks: [{ url, title: "매뉴얼", text: "조건\n구체적인 특징" }] };
  const state = run({ response: { ok: true, context } }); await settle();
  assert.deepEqual(state.imported, [context]);
  assert.deepEqual(state.messages, [{ type: "ZETA_CHARACTER_CONTEXT_TAKE", token }]);
  assert.deepEqual(state.urls, [[null, "", "/options.html"]]);
});
test("normal settings pages and malformed import URLs never request source data", async () => {
  const plain = run({ hash: "" }), invalid = run({ hash: "#character-context=not-a-token" }); await settle();
  assert.equal(plain.messages.length, 0); assert.equal(invalid.messages.length, 0);
  assert.match(invalid.status.textContent, /올바르지/);
});
test("missing form modules do not consume one-use data and expiration never populates a form", async () => {
  const missing = run({ missingUI: true }), expired = run({ response: { ok: false, error: "not-reflected" } }); await settle();
  assert.equal(missing.messages.length, 0); assert.equal(expired.imported.length, 0);
  assert.match(expired.status.textContent, /만료/);
  assert.equal(expired.status.textContent.includes("not-reflected"), false);
});
