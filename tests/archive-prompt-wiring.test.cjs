"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const root = path.resolve(__dirname, "..");

function browserLoad(files) {
  const blocked = new Proxy({}, { get() { throw new Error("Offline module loading must not access Chrome or clipboard"); } });
  const context = vm.createContext({ TextEncoder, URL, URLSearchParams, structuredClone,
    chrome: blocked, navigator: blocked, fetch() { throw new Error("Unexpected external request"); } });
  for (const file of files) vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  assert.equal(typeof context.ZetaProbePanel.mount, "function");
  const History = context.ZetaHistoryCore, Prompt = context.ZetaArchivePromptCore;
  const text = "저장한 파일의 원문만 사용한다.";
  const capture = History.createCapture({ roomKey: "file-room", observationId: "file-observation", collectionId: "file-collection", startedAt: 1000 });
  capture.addBatch([{ messageId: "saved-message", role: "user", text, version: 1,
    hash: context.ZetaProbeCore.hashText(text), variantKey: null }]);
  const archive = capture.finish();
  const result = Prompt.build(Prompt.parse(JSON.stringify(archive)));
  assert.equal(result.summary.messageCount, 1);
  assert.equal(result.summary.status, "partial");
  assert.ok(result.text.includes(text));
}

test("actual manifest loads the archive prompt before panel without CommonJS or browser services", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "extension/manifest.json"), "utf8"));
  const files = manifest.content_scripts[0].js;
  const panelIndex = files.indexOf("src/panel.js");
  assert.ok(panelIndex >= 0);
  browserLoad(files.slice(0, panelIndex + 1).map(file => path.join(root, "extension", file)));
  assert.equal(manifest.version, JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version);
});

for (const file of ["demo/index.html", "tests/interaction.html", "tests/memory-integration.html",
  "tests/memory-extraction-integration.html", "tests/memory-panel.html", "tests/panel-layout.html"]) {
  test(`${file} loads browser dependencies in the right order for offline file conversion`, () => {
    const htmlPath = path.join(root, file), html = fs.readFileSync(htmlPath, "utf8");
    const scripts = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map(match => path.resolve(path.dirname(htmlPath), match[1]));
    const required = new Set(["core.js", "history-core.js", "archive-prompt-core.js", "panel.js"]);
    const selected = scripts.filter(script => required.has(path.basename(script)));
    assert.equal(selected.length, required.size);
    browserLoad(selected);
  });
}
