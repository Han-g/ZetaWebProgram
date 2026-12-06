"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ExportCore = require("../extension/src/export-core.js");
const report = {
  schemaVersion: 1, extensionVersion: "0.3.0", frame: { origin: "https://frame.pingpong.ai", isTop: false },
  messages: [{ key: "m1", role: "assistant" }], messageTexts: [{ key: "m1", text: "안녕 🌸\n\n둘째 문단 / % + #" }]
};
const sender = { id: "test-extension", tab: { id: 7, url: "https://zeta-ai.io/ko/rooms/room-a" },
  frameId: 13, url: "https://frame.pingpong.ai/v1/index.html" };

function worker(storage = {}, overrides = {}) {
  let listener;
  const calls = [];
  const api = {
    runtime: { id: sender.id, onMessage: { addListener: value => { listener = value; } } },
    storage: { local: { get: async key => ({ [key]: storage[key] }), set: async value => Object.assign(storage, value) } },
    downloads: {
      download: async options => { calls.push(options); return 42; },
      search: async () => [{ id: 42, byExtensionId: sender.id, state: "complete", filename: "C:\\Downloads\\ZetaWebProgram\\reports\\report.json" }],
      ...overrides
    }
  };
  const context = vm.createContext({ chrome: api, URL, TextEncoder });
  context.importScripts = (...names) => names.forEach(name => vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src", name), "utf8"), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension/src/background.js"), "utf8"), context);
  return { calls, send: (message, from = sender) => new Promise(resolve => listener(message, from, resolve)) };
}

test("download folders accept nested Korean paths and normalize Windows separators", () => {
  assert.deepEqual(ExportCore.normalizeSettings({ folder: " 제타\\보고서 ", saveAs: false }), { folder: "제타/보고서", saveAs: false });
  for (const folder of ["", "/tmp", "D:\\Study", "\\\\server\\folder", "../reports", "a/../b", "a/./b", "a//b", "a/", "a/ name", "a/name.", "a/name ", "CON", "nul.txt", "LPT1", "x\u0000y", "a?b", "a|b"]) {
    // Surrounding whitespace is trimmed for the whole input; an internal segment must still be rejected.
    if (folder === "a/name ") continue;
    assert.throws(() => ExportCore.normalizeSettings({ folder, saveAs: false }), undefined, folder);
  }
  assert.throws(() => ExportCore.normalizeSettings({ folder: "a/name /b", saveAs: false }));
  assert.throws(() => ExportCore.normalizeSettings({ folder: "reports", saveAs: "false" }));
});

test("download JSON preserves Korean, emoji and paragraphs without overwriting existing files", () => {
  const options = ExportCore.makeDownload(report, ExportCore.DEFAULT_SETTINGS, new Date("2026-12-05T14:00:00Z"));
  assert.equal(options.filename, "ZetaWebProgram/reports/zeta-probe-2026-12-05T14-00-00-000Z.json");
  assert.equal(options.saveAs, false);
  assert.equal(options.conflictAction, "uniquify");
  assert.deepEqual(JSON.parse(decodeURIComponent(options.url.split(",")[1])), report);
  assert.equal(ExportCore.makeDownload(report, { folder: "제타", saveAs: true }).saveAs, true);
});

test("invalid or oversized reports fail before requesting a download", () => {
  assert.throws(() => ExportCore.makeDownload({ schemaVersion: 2 }, ExportCore.DEFAULT_SETTINGS));
  assert.throws(() => ExportCore.makeDownload({ ...report, messageTexts: [{ text: "x".repeat(ExportCore.MAX_REPORT_BYTES) }] }, ExportCore.DEFAULT_SETTINGS), /8 MiB/);
});

test("sandboxed frame exports through the worker without document or object URLs", async () => {
  const instance = worker();
  const response = await instance.send({ type: "ZETA_PROBE_EXPORT", report });
  assert.equal(response.ok, true);
  assert.equal(response.download.id, 42);
  assert.equal(response.download.state, "in_progress", "starting a download must not report completed");
  assert.match(instance.calls[0].url, /^data:application\/json;charset=utf-8,/);
  assert.equal(instance.calls[0].filename.startsWith("ZetaWebProgram/reports/"), true);
  assert.equal(instance.calls[0].saveAs, false);
  assert.deepEqual(JSON.parse(decodeURIComponent(instance.calls[0].url.split(",")[1])), report);
});

test("global folder settings survive worker recreation and are used by another frame", async () => {
  const storage = {};
  const first = worker(storage);
  const settings = { folder: "제타/진단", saveAs: false };
  assert.equal((await first.send({ type: "ZETA_PROBE_EXPORT_SETTINGS_SAVE", settings })).ok, true);
  const second = worker(storage);
  assert.equal((await second.send({ type: "ZETA_PROBE_EXPORT_SETTINGS_GET" })).settings.folder, settings.folder);
  await second.send({ type: "ZETA_PROBE_EXPORT", report }, { ...sender, frameId: 0, url: sender.tab.url });
  assert.equal(second.calls[0].filename.startsWith("제타/진단/"), true);
  assert.deepEqual(Object.keys(storage), [ExportCore.SETTINGS_KEY]);
  assert.equal(JSON.stringify(storage).includes("messageTexts"), false);
  assert.equal((await second.send({ type: "ZETA_PROBE_EXPORT_SETTINGS_SAVE", settings: { folder: "../bad", saveAs: false } })).ok, false);
  assert.equal(storage[ExportCore.SETTINGS_KEY].folder, settings.folder);
});

test("download status reports completion, progress and cancellation without returning the data URL", async () => {
  for (const state of ["in_progress", "complete", "interrupted"]) {
    const instance = worker({}, { search: async () => [{ id: 42, byExtensionId: sender.id, filename: "C:/Downloads/a.json", state,
      error: state === "interrupted" ? "USER_CANCELED" : undefined, url: "data:application/json,private", finalUrl: "private" }] });
    const response = await instance.send({ type: "ZETA_PROBE_EXPORT_STATUS", downloadId: 42 });
    assert.equal(response.ok, true);
    assert.equal(response.download.state, state);
    assert.equal(response.download.error, state === "interrupted" ? "USER_CANCELED" : null);
    assert.deepEqual(Object.keys(response.download).sort(), ["error", "filename", "id", "state"]);
  }
});

test("unauthorized pages and other extensions cannot request exports or inspect downloads", async () => {
  const instance = worker();
  for (const from of [{ ...sender, id: "other" }, { ...sender, url: "https://zeta-ai.io.attacker.example/" },
    { ...sender, url: "http://zeta-ai.io/" }, { ...sender, url: "data:text/html,hello" }, { ...sender, tab: undefined }]) {
    assert.equal((await instance.send({ type: "ZETA_PROBE_EXPORT", report }, from)).ok, false);
  }
  assert.equal(instance.calls.length, 0);
  const foreign = worker({}, { search: async () => [{ id: 42, byExtensionId: "other", state: "complete", filename: "private" }] });
  const response = await foreign.send({ type: "ZETA_PROBE_EXPORT_STATUS", downloadId: 42 });
  assert.equal(response.ok, false);
  assert.equal("download" in response, false);
});

test("download API failures propagate instead of showing false success", async () => {
  const failed = worker({}, { download: async () => { throw new Error("FILE_ACCESS_DENIED"); } });
  const response = await failed.send({ type: "ZETA_PROBE_EXPORT", report });
  assert.equal(response.ok, false);
  assert.equal(response.error, "FILE_ACCESS_DENIED");
  assert.equal("download" in response, false);
  const missing = worker({}, { search: async () => [] });
  assert.equal((await missing.send({ type: "ZETA_PROBE_EXPORT_STATUS", downloadId: 42 })).ok, false);
});

test("room context continues to resolve from the top-level tab", async () => {
  const response = await worker().send({ type: "ZETA_PROBE_CONTEXT" });
  assert.equal(response.topRoom.id, "room-a");
  assert.equal(response.frameId, 13);
});
