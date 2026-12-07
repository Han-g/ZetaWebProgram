"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Service = require("../extension/src/lorebook-reader-service.js");
const profile = "https://zeta-ai.io/ko/plots/story-1/profile";
const lorebook = "https://zeta-ai.io/ko/lorebooks/book-1";
const settle = () => new Promise(resolve => setImmediate(resolve));
function fixture(options = {}) {
  const state = { created: [], removed: [], messages: [], source: { id: 4, url: profile + "?fromRoom=true" },
    target: { id: 12, url: lorebook, status: "complete" }, reads: 0 };
  const chromeApi = { runtime: { id: "extension-id" }, tabs: {
    async create(value) { state.created.push(value); return options.create ? options.create(state) : { ...state.target }; },
    async get(id) { return options.get ? options.get(id, state) : { ...(id === 4 ? state.source : state.target) }; },
    async sendMessage(id, value, settings) {
      state.messages.push({ id, value, settings });
      if (value.type === "ZETA_CHARACTER_SCREEN_CONTEXT") {
        return options.context ? options.context(id, state, settings) : { ok: true, sourceUrl: id === 4 ? state.source.url : state.target.url };
      }
      state.reads++;
      if (options.message) return options.message(state);
      return { ok: true, kind: "lorebook", fields: { worldbook: "달빛 도시\n금속 장치 금지" }, sourceUrl: lorebook, warnings: [] };
    },
    async remove(id) { state.removed.push(id); if (options.remove) return options.remove(id, state); }
  } };
  const service = Service.createService({ chromeApi, timeoutMs: options.timeoutMs ?? 150, pollMs: 2 });
  const request = { url: lorebook, sender: { id: "extension-id", tab: { id: 4 }, frameId: 0, url: profile + "?fromRoom=true" } };
  return { service, state, request, chromeApi };
}
function reply(text = "설정집 원문") {
  return { ok: true, kind: "lorebook", fields: { worldbook: text }, sourceUrl: lorebook, warnings: [] };
}
test("linked lorebook opens inactive and reads the top frame twice before closing its own tab", async () => {
  const { service, state, request } = fixture();
  const result = await service.read(request);
  assert.deepEqual(state.created, [{ url: lorebook, active: false }]);
  const reads = state.messages.filter(call => call.value.type === "ZETA_CHARACTER_SCREEN_READ");
  assert.equal(reads.length, 2);
  for (const call of reads) assert.deepEqual(call, { id: 12,
    value: { type: "ZETA_CHARACTER_SCREEN_READ", kind: "lorebook" }, settings: { frameId: 0 } });
  assert.deepEqual(result, { fields: { worldbook: "달빛 도시\n금속 장치 금지" }, sourceUrl: lorebook, warnings: [] });
  assert.deepEqual(state.removed, [12]);
});
test("foreign senders, chat frames and unrelated links never create a tab", async () => {
  for (const mutate of [r => r.sender.id = "foreign", r => r.sender.frameId = 2,
    r => r.sender.url = "https://frame.pingpong.ai/rooms/1", r => r.sender.url = "https://zeta-ai.io.evil.example/ko/plots/one/profile",
    r => r.sender.url = "http://zeta-ai.io/ko/plots/one/profile", r => r.sender.url = "https://user@zeta-ai.io/ko/plots/one/profile",
    r => r.sender.url = "https://zeta-ai.io:8443/ko/plots/one/profile", r => r.sender.documentId = "",
    r => r.url = "https://evil.example/ko/lorebooks/book-1", r => r.url = "https://sub.zeta-ai.io/ko/lorebooks/book-1",
    r => r.url += "?token=secret", r => r.url += "#secret", r => r.url = "https://zeta-ai.io/ko/plots/other/profile"] ) {
    const f = fixture(); mutate(f.request);
    await assert.rejects(f.service.read(f.request));
    assert.equal(f.state.created.length, 0);
    assert.equal(f.state.removed.length, 0);
  }
});

test("SPA navigation from a room uses the current profile instead of the sender's original route", async () => {
  const f = fixture();
  f.request.sender.url = "https://zeta-ai.io/ko/rooms/previous-room";
  const result = await f.service.read(f.request);
  assert.equal(result.fields.worldbook, "달빛 도시\n금속 장치 금지");
  assert.deepEqual(f.state.messages[0], { id: 4, value: { type: "ZETA_CHARACTER_SCREEN_CONTEXT" }, settings: { frameId: 0 } });
  assert.deepEqual(f.state.removed, [12]);
});

test("a current room or editor route is rejected even when the sender previously opened a profile", async () => {
  for (const url of ["https://zeta-ai.io/ko/rooms/current", "https://zeta-ai.io/ko/plots/story-1/edit"]) {
    const f = fixture();
    f.state.source.url = url;
    await assert.rejects(f.service.read(f.request), { code: "SOURCE" });
    assert.equal(f.state.created.length, 0);
    assert.equal(f.state.removed.length, 0);
  }
});

test("a current profile on a different origin is rejected before any lorebook is opened", async () => {
  const f = fixture();
  f.state.source.url = "https://other.zeta-ai.io/ko/plots/story-1/profile";
  await assert.rejects(f.service.read(f.request), { code: "CHANGED" });
  assert.equal(f.state.created.length, 0);
});

test("source context requests bind to sender.documentId when Chrome provides one", async () => {
  const f = fixture();
  f.request.sender.documentId = "7ced7790-f6df-4b99-bc5d-643ef942ff14";
  f.request.sender.url = "https://zeta-ai.io/ko/rooms/previous-room";
  await f.service.read(f.request);
  const sourceCalls = f.state.messages.filter(call => call.id === 4);
  assert.ok(sourceCalls.length > 1);
  assert.ok(sourceCalls.every(call => call.settings.documentId === f.request.sender.documentId && call.settings.frameId === 0));
  assert.ok(f.state.messages.filter(call => call.id === 12).every(call => !Object.hasOwn(call.settings, "documentId")));
});

test("a replaced source document at the same URL aborts without retrying an unbound frame", async () => {
  let sourceChecks = 0;
  const f = fixture({ context(id, state, settings) {
    if (id === 4) {
      assert.equal(settings.documentId, "7ced7790-f6df-4b99-bc5d-643ef942ff14");
      if (++sourceChecks >= 3) throw new Error("document no longer exists");
    }
    return { ok: true, sourceUrl: id === 4 ? state.source.url : state.target.url };
  } });
  f.request.sender.documentId = "7ced7790-f6df-4b99-bc5d-643ef942ff14";
  await assert.rejects(f.service.read(f.request), { code: "CHANGED" });
  assert.deepEqual(f.state.removed, [12]);
  assert.equal(f.state.reads, 0);
});

test("supported locale variants and trailing slashes use canonical profile and lorebook URLs", async () => {
  for (const locale of ["", "en/", "pt-BR/"]) {
    const target = `https://zeta-ai.io/${locale}lorebooks/book-1`;
    const f = fixture({ message() { return { ...reply(), sourceUrl: target + "/" }; } });
    f.request.url = target + "/";
    f.request.sender.url = `https://zeta-ai.io/${locale}rooms/previous-room`;
    f.state.source.url = `https://zeta-ai.io/${locale}plots/story-1/profile/`;
    f.state.target.url = target + "/";
    const result = await f.service.read(f.request);
    assert.equal(result.sourceUrl, target);
    assert.deepEqual(f.state.created, [{ url: target, active: false }]);
  }
});
test("a loading receiver and changing content require a fresh pair of matching snapshots", async () => {
  const f = fixture({ message(state) {
    if (state.reads === 1) throw new Error("receiving end missing");
    return reply(state.reads === 2 ? "처음 일부" : "완성된 설정집");
  } });
  const result = await f.service.read(f.request);
  assert.equal(result.fields.worldbook, "완성된 설정집");
  assert.equal(f.state.reads, 4);
});
test("about:blank with a valid pending URL is treated as loading instead of read content", async () => {
  let checks = 0;
  const f = fixture({ get(id, state) {
    if (id === 4) return state.source;
    return ++checks === 1 ? { id, url: "about:blank", pendingUrl: lorebook } : state.target;
  } });
  await f.service.read(f.request);
  assert.equal(f.state.reads, 2);
  assert.deepEqual(f.state.removed, [12]);
});
test("content-script context verifies tabs without URL metadata or extra host permissions", async () => {
  const f = fixture({ get(id) { return { id, status: "complete" }; } });
  const result = await f.service.read(f.request);
  assert.equal(result.fields.worldbook, "달빛 도시\n금속 장치 금지");
  const contexts = f.state.messages.filter(call => call.value.type === "ZETA_CHARACTER_SCREEN_CONTEXT");
  assert.ok(contexts.some(call => call.id === 4));
  assert.ok(contexts.some(call => call.id === 12));
  assert.ok(contexts.every(call => call.settings.frameId === 0));
  assert.equal(f.state.reads, 2);
  assert.deepEqual(f.state.removed, [12]);
});
test("a missing source context aborts before creating a new tab", async () => {
  const f = fixture({ get(id) { return { id }; }, context() { throw new Error("source was reloaded"); } });
  await assert.rejects(f.service.read(f.request), { code: "CONNECTION" });
  assert.equal(f.state.created.length, 0);
});

test("a hanging initial source context times out without opening a tab and releases the busy source", async () => {
  let hang = true;
  const f = fixture({ timeoutMs: 25, context(id, state) {
    if (hang) return new Promise(() => {});
    return { ok: true, sourceUrl: id === 4 ? state.source.url : state.target.url };
  } });
  await assert.rejects(f.service.read(f.request), { code: "TIMEOUT" });
  assert.equal(f.state.created.length, 0);
  hang = false;
  await f.service.read(f.request);
  assert.deepEqual(f.state.removed, [12]);
});
test("a loading target context is retried, while a changed context URL is rejected", async () => {
  let targetPings = 0;
  const f = fixture({ get(id) { return { id }; }, context(id) {
    if (id === 4) return { ok: true, sourceUrl: profile };
    if (++targetPings === 1) throw new Error("receiver loading");
    return { ok: true, sourceUrl: lorebook };
  } });
  await f.service.read(f.request);
  assert.equal(f.state.reads, 2);
  const g = fixture({ get(id) { return { id }; }, context(id) {
    return { ok: true, sourceUrl: id === 4 ? profile : "https://zeta-ai.io/ko/lorebooks/different" };
  } });
  await assert.rejects(g.service.read(g.request), { code: "REDIRECT" });
  assert.deepEqual(g.state.removed, [12]);
});
test("redirects and mismatched response sources abort and clean up only the created tab", async () => {
  for (const options of [
    { get(id, state) { return id === 4 ? state.source : { ...state.target, url: "https://evil.example/" }; } },
    { message() { return { ...reply(), sourceUrl: "https://zeta-ai.io/ko/lorebooks/other" }; } }
  ]) {
    const f = fixture(options);
    await assert.rejects(f.service.read(f.request));
    assert.deepEqual(f.state.removed, [12]);
  }
});
test("moving away from the original profile rejects a completed snapshot", async () => {
  const f = fixture({ message(state) {
    if (state.reads === 2) state.source.url = "https://zeta-ai.io/ko/plots/different/profile";
    return reply();
  } });
  await assert.rejects(f.service.read(f.request), { code: "CHANGED" });
  assert.deepEqual(f.state.removed, [12]);
});
test("oversized source content is rejected without truncation", async () => {
  const f = fixture({ message() { return reply("가".repeat(40001)); } });
  await assert.rejects(f.service.read(f.request), { code: "LIMIT" });
  assert.deepEqual(f.state.removed, [12]);
});
test("a hanging content request times out and closes the created tab", async () => {
  const f = fixture({ timeoutMs: 25, message() { return new Promise(() => {}); } });
  await assert.rejects(f.service.read(f.request), { code: "TIMEOUT" });
  assert.deepEqual(f.state.removed, [12]);
});
test("a tab created after timeout is still cleaned up when creation eventually resolves", async () => {
  let finishCreation;
  const f = fixture({ timeoutMs: 25, create() { return new Promise(resolve => { finishCreation = resolve; }); } });
  await assert.rejects(f.service.read(f.request), { code: "TIMEOUT" });
  assert.deepEqual(f.state.removed, []);
  finishCreation({ id: 12 });
  await settle();
  assert.deepEqual(f.state.removed, [12]);
});
test("one source cannot start another read while its current tab is being read", async () => {
  let unblock;
  const f = fixture({ message(state) { return state.reads === 1 ? new Promise(resolve => { unblock = resolve; }) : reply(); } });
  const first = f.service.read(f.request);
  while (!unblock) await settle();
  await assert.rejects(f.service.read(f.request), { code: "BUSY" });
  unblock(reply()); await first;
  assert.equal(f.state.created.length, 1);
});
test("invalid created IDs never cause the existing source tab to be closed", async () => {
  const f = fixture({ create() { return { id: 4 }; } });
  await assert.rejects(f.service.read(f.request), { code: "UNAVAILABLE" });
  assert.deepEqual(f.state.removed, []);
});
test("browser error details are not returned and cleanup failure is stated in warnings", async () => {
  const f = fixture({ create() { throw new Error("secret detail"); } });
  await assert.rejects(f.service.read(f.request), error => !Service.safeError(error).message.includes("secret"));
  const g = fixture({ remove() { throw new Error("browser detail"); } });
  const result = await g.service.read(g.request);
  assert.match(result.warnings[0], /직접 닫아/);
  assert.equal(JSON.stringify(result).includes("browser detail"), false);
});
