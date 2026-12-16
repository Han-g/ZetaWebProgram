"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Context = require("../extension/src/character-context-store.js");
const Design = require("../extension/src/character-design-core.js");
const fs = require("node:fs");
const path = require("node:path");

test("reopened cache includes all five long books by default and permits an explicit JSON handoff", async () => {
  const fields = { episode: "축제 전날, 기록관과 처음 만난다.", character: "첫 방문자", target: "지도 제작자" };
  const sources = Array.from({ length: 5 }, (_, i) => ({ label: "설정집 " + (i + 1), url: "https://zeta-ai.io/ko/lorebooks/source-" + i }));
  const lorebooks = sources.map(({ url, label }, i) => ({ url, title: label, text: "지도".repeat(16000) + i }));
  const data = {};
  const storage = { async set(values) { Object.assign(data, structuredClone(values)); },
    async get(key) { return { [key]: structuredClone(data[key]) }; } };
  await Context.createStore({ storage }).save({ fields: { concept: "", worldbook: "", ...fields }, sources, lorebooks });
  const { context } = await Context.createStore({ storage }).load();
  assert.equal(context.fields.target, undefined);
  const request = Design.buildRequest(context.fields, { sources: context.sources, lorebooks: context.lorebooks });
  assert.deepEqual(Object.keys(data), [Context.STORAGE_KEY]);
  assert.equal(request.requiresContextFile, false);
  assert.ok(request.text.length > Design.MAX_INLINE_CHARS);
  const file = Design.withDelivery(request, "file");
  assert.equal(file.requiresContextFile, true);
  assert.equal(file.text, request.fileRequestText);
  assert.equal(file.contextText, request.contextText);
  const { kind, references } = JSON.parse(file.contextText);
  assert.equal(kind, "zeta-character-context");
  for (const book of lorebooks) {
    assert.equal(references.find(item => item.url === book.url).text, book.text);
    assert.ok(request.text.includes(book.text));
    assert.ok(!file.text.includes(book.text));
  }
  assert.deepEqual(Design.withDelivery(file, "inline"), request);
});

test("distribution excludes AI origins, credentials, remote upload code and generation controls", () => {
  const root = path.join(__dirname, "../extension");
  const read = file => fs.readFileSync(path.join(root, file), "utf8");
  const manifest = JSON.parse(read("manifest.json"));
  assert.deepEqual(manifest.permissions, ["storage", "downloads"]);
  assert.deepEqual(manifest.optional_host_permissions ?? [], []);
  assert.deepEqual(manifest.host_permissions ?? [], []);
  assert.deepEqual(manifest.optional_permissions ?? [], []);
  assert.match(manifest.content_security_policy.extension_pages, /connect-src 'self' https:\/\/image\.zeta-ai\.io(?:;|$)/);
  const assets = [...fs.readdirSync(root), ...fs.readdirSync(path.join(root, "src")).map(name => "src/" + name)];
  for (const file of assets.filter(name => /\.(?:js|html|json)$/.test(name))) {
    assert.doesNotMatch(read(file), /generativelanguage\.googleapis\.com|api\.openai\.com|x-goog-api-key|chrome\.permissions\.request|ZETA_IMAGE_KEY_|ZETA_IMAGE_SETTINGS_(?:GET|SAVE)|ZetaCharacterDesignService|ZetaImageRequestService|ZetaCharacterContextFiles|ZetaImageSettingsCore/i, file);
    for (const field of read(file).match(/<input\b[^>]*type="password"[^>]*>/gi) || []) {
      assert.ok(["options.html","popup.html"].includes(file));
      assert.match(field, /id="privacy-(pass|confirm|proof|new|again)"/);
      assert.match(field, /autocomplete="off"/);
      assert.doesNotMatch(field, /name=|api[-_ ]?key/i);
    }
  }
  const html = read("options.html");
  for (const old of ["api-key", "generation-form", "recommend-design-api", "design-reuse-context", "workspace-settings"]) assert.ok(!html.includes('id="' + old + '"'), old);
  const ids = new Set(Array.from(html.matchAll(/\sid="([^"]+)"/g), match => match[1]));
  for (const match of html.matchAll(/(?:aria-controls|aria-labelledby|aria-describedby|for)="([^"]+)"/g)) {
    for (const id of match[1].split(/\s+/)) assert.ok(ids.has(id), "Broken control reference " + id);
  }
  for (const id of ["build-design-request", "copy-design-request", "parse-design-response", "build-design-revision", "apply-design-revision", "copy-local-prompt", "copy-edited-prompt", "copy-profile-contact", "export-character-json", "export-character-txt"]) {
    assert.ok(ids.has(id), id);
  }
});
