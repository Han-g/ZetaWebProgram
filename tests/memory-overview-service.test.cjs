"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const Service = require("../extension/src/memory-overview-service.js");
const roomKey = "https://zeta-ai.io:room-a";
const sender = { id: "test-extension", url: "chrome-extension://test-extension/popup.html" };
const source = { messageId: "a1", hash: "12345678", variantKey: null };
function setup() {
  const state = { tabId: 7, url: "https://zeta-ai.io/ko/rooms/room-a", reads: 0, calls: 0,
    live: { roomKey, messages: [{ ...source, role: "assistant", stableId: true }] } };
  const topic = { text: "도서관에서 만날 약속", keywords: ["도서관"], analyzedAt: 10,
    sourceTarget: source, sourceMessages: [source], messageCount: 1 };
  const saved = { room: { roomKey, revision: 0, items: [] }, overview: { schemaVersion: 1, roomKey,
    memoryKeywords: [], lastAnalyzedTopic: topic } };
  const chromeApi = { runtime: { id: sender.id, getURL: path => `chrome-extension://${sender.id}/${path}` },
    tabs: { async query() { return [{ id: state.tabId }]; }, async sendMessage(_id, message) {
      state.calls++;
      if (message.type === "ZETA_CHARACTER_SCREEN_CONTEXT") return { sourceUrl: state.url };
      if (state.live instanceof Error) throw state.live;
      return state.live;
    } } };
  const memoryStore = { async getOverview(key) { state.reads++; assert.equal(key, roomKey);
    if (state.onRead) await state.onRead(); return structuredClone(saved); } };
  const service = Service.createService({ chromeApi, memoryStore, timeoutMs: 100 });
  return { state, saved, service };
}
test("popup reads only the active live room and returns stored metadata without API access", async () => {
  const f = setup(), result = await f.service.read(sender);
  assert.deepEqual(result.room, f.saved.room);
  assert.equal(result.context.tabId, 7);
  assert.equal(result.topicStatus, "current");
  assert.equal(f.state.reads, 1);
});
test("web content scripts, foreign extensions, and options pages cannot invoke popup route", async () => {
  for (const who of [{ ...sender, id: "foreign" }, { ...sender, url: "https://zeta-ai.io/ko/rooms/room-a", tab: { id: 7 } },
    { ...sender, url: sender.url.replace("popup", "options") }, { ...sender, tab: { id: 7 } }]) {
    const f = setup(); await assert.rejects(f.service.read(who), /팝업/); assert.equal(f.state.reads, 0);
  }
});
test("unsupported or non-room screens cannot disclose room memory", async () => {
  for (const url of ["https://zeta-ai.io.evil.example/ko/rooms/room-a", "https://zeta-ai.io/ko/plots/a/profile",
    "https://name@zeta-ai.io/ko/rooms/room-a", "https://zeta-ai.io:8443/ko/rooms/room-a"]) {
    const f = setup(); f.state.url = url; await assert.rejects(f.service.read(sender)); assert.equal(f.state.reads, 0);
  }
});
test("navigation or active-tab switch during the read discards the response", async () => {
  for (const move of [state => { state.tabId = 8; }, state => { state.url = "https://zeta-ai.io/ko/rooms/room-b"; }]) {
    const f = setup(); f.state.onRead = () => move(f.state);
    await assert.rejects(f.service.read(sender), /바뀌었습니다/);
  }
});
test("edited source, later dialogue and unloaded source are explicitly distinguished", async () => {
  const f = setup(); f.state.live.messages[0].hash = "87654321";
  assert.equal((await f.service.read(sender)).topicStatus, "changed");
  f.state.live.messages[0].hash = source.hash;
  f.state.live.messages.push({ messageId: "u2", role: "user", hash: "abcdef12", variantKey: null });
  assert.equal((await f.service.read(sender)).topicStatus, "different_target");
  f.state.live = new Error("disconnected");
  assert.equal((await f.service.read(sender)).topicStatus, "unverified");
});
test("missing or foreign source reply does not claim the summary is current", async () => {
  const f = setup(); f.state.live.roomKey = "other-room";
  assert.equal((await f.service.read(sender)).topicStatus, "unverified");
  f.state.live = { roomKey, messages: [] };
  assert.equal((await f.service.read(sender)).topicStatus, "unverified");
});
