"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const Collector = require("../extension/src/history-collector.js"), History = require("../extension/src/history-core.js"), Probe = require("../extension/src/core.js");
const msg = id => ({ messageId: String(id), role: id % 2 ? "user" : "assistant", text: `메시지 ${id}`,
  version: 1, hash: Probe.hashText(`메시지 ${id}`), variantKey: null });
function fixture(extra = {}) {
  let time = 1000, index = extra.initialIndex || 0;
  const pages = extra.pages || [[msg(4), msg(5), msg(6)], [msg(2), msg(3), msg(4)], [msg(1), msg(2)]];
  const context = { roomKey: "https://zeta-ai.io:room-1", observationId: "observe", collectionId: "collect", ready: true };
  const progress = [], scrolls = [], controls = { reads: 0, busy: false, onRead: null, onSleep: null };
  const collector = Collector.createCollector({ getContext: () => context, now: () => time, settleMs: 10, quietMs: 20,
    sleep: async ms => { time += ms; controls.onSleep?.(); },
    scroll: async direction => { scrolls.push(direction); index = direction === "bottom" ? 0 : Math.min(index + 1, pages.length - 1); },
    readBatch: async () => {
      controls.reads++; controls.onRead?.();
      return { messages: pages[index], busy: controls.busy, topReached: index === pages.length - 1,
        bottomReached: index === 0, unreadableRows: extra.unreadableRows || 0,
        startEvidence: extra.marker && index === pages.length - 1 ? { kind: "explicit-start-marker" } : null };
    }, onProgress: value => progress.push(value), ...extra.options });
  return { collector, context, controls, progress, scrolls, pages };
}
test("manual traversal reaches earlier mounted pages, dedupes overlaps and leaves a quiet top unconfirmed", async () => {
  const f = fixture(), result = await f.collector.collect();
  assert.deepEqual(result.messages.map(value => value.messageId), ["1", "2", "3", "4", "5", "6"]);
  assert.equal(result.completeness.status, "partial"); assert.equal(result.completeness.topReached, true);
  assert.equal(result.completeness.startEvidence, null);
  assert.equal(result.completeness.endEvidence.messageId, "6");
  assert.ok(result.counts.duplicates > 0); assert.equal(result.counts.gaps, 0);
  assert.equal(History.confirmBeginning(result).completeness.status, "complete");
  assert.equal(f.scrolls[0], "bottom"); assert.equal(f.collector.running, false);
});
test("only a supplied explicit beginning marker can automatically complete contiguous traversal", async () => {
  const f = fixture({ marker: true }), result = await f.collector.collect();
  assert.equal(result.completeness.status, "complete");
  assert.equal(result.completeness.startEvidence.kind, "explicit-start-marker");
});
test("starting in the middle first reads the latest position and does not create a gap", async () => {
  const result = await fixture({ initialIndex: 1 }).collector.collect();
  assert.equal(result.counts.gaps, 0);
  assert.deepEqual(result.messages.map(item => item.messageId), ["1", "2", "3", "4", "5", "6"]);
  assert.equal(result.completeness.endEvidence.messageId, "6");
});
test("a successful partial traversal leaves the oldest message displayed for beginning confirmation", async () => {
  const scroller = { parentElement: null, scrollTop: 400, scrollHeight: 1000, clientHeight: 300,
    isConnected: true, scrollTo({ top }) { this.scrollTop = top; } };
  const document = { querySelector: () => scroller, defaultView: { getComputedStyle: () => ({ overflowY: "auto" }) } };
  let time = 1000;
  const collector = Collector.createCollector({ document, getContext: () => ({ roomKey: "room", observationId: "obs", collectionId: "collection", ready: true }),
    now: () => time, quietMs: 20, settleMs: 10, sleep: async ms => { time += ms; },
    scroll: async direction => { scroller.scrollTop = direction === "bottom" ? 700 : 0; },
    readBatch: async () => ({ messages: scroller.scrollTop ? [msg(2), msg(3)] : [msg(1), msg(2)],
      topReached: scroller.scrollTop === 0, bottomReached: scroller.scrollTop === 700 }) });
  const result = await collector.collect();
  assert.equal(result.completeness.topReached, true); assert.equal(scroller.scrollTop, 0);
  assert.equal(History.confirmBeginning(result).completeness.status, "complete");
});
test("cancellation preserves collected original messages and cannot become complete", async () => {
  const controller = new AbortController(), f = fixture();
  f.controls.onRead = () => { if (f.controls.reads > 4) controller.abort(); };
  const result = await f.collector.collect({ signal: controller.signal });
  assert.equal(result.completeness.status, "cancelled"); assert.ok(result.messages.length >= 3);
  assert.throws(() => History.confirmBeginning(result), { code: "BOUNDARY" });
});
test("room changes and generation during traversal stop without producing an unrelated-room archive", async () => {
  for (const change of [context => { context.roomKey = "https://zeta-ai.io:other"; }, context => { context.ready = false; }]) {
    const f = fixture(); f.controls.onRead = () => { if (f.controls.reads === 5) change(f.context); };
    const result = await f.collector.collect(); assert.equal(result.roomKey, "https://zeta-ai.io:room-1");
    assert.equal(result.completeness.status, "partial"); assert.equal(result.messages.length, 3);
  }
});
test("unreadable rows, missing overlap and changed bodies prevent complete confirmation", async () => {
  const unreadable = await fixture({ unreadableRows: 1, marker: true }).collector.collect();
  assert.equal(unreadable.completeness.status, "partial"); assert.throws(() => History.confirmBeginning(unreadable), { code: "BOUNDARY" });
  const gap = await fixture({ pages: [[msg(4)], [msg(1)]], marker: true }).collector.collect();
  assert.equal(gap.completeness.status, "partial"); assert.equal(gap.counts.gaps, 1);
  const changed = { ...msg(4), text: "수정된 메시지", hash: Probe.hashText("수정된 메시지") };
  const conflict = await fixture({ pages: [[msg(4), msg(5)], [msg(3), changed]], marker: true }).collector.collect();
  assert.equal(conflict.counts.changedMessages, 1); assert.deepEqual(conflict.messages, [msg(4), msg(5)]);
});
test("readiness, concurrent starts, loading and bounded traversal report truthful states", async () => {
  const notReady = fixture(); notReady.context.ready = false;
  await assert.rejects(notReady.collector.collect(), { code: "NOT_READY" });
  const busy = fixture(); busy.controls.busy = true;
  await assert.rejects(busy.collector.collect(), { code: "LOADING" });
  const f = fixture(), first = f.collector.collect();
  await assert.rejects(f.collector.collect(), { code: "BUSY" }); await first;
  const limited = await fixture({ options: { maxSteps: 1 } }).collector.collect();
  assert.equal(limited.completeness.status, "partial"); assert.ok(limited.messages.length > 0);
});
test("DOM batch reader reads every mounted row beyond 250 and explicitly counts unreadable rows", () => {
  const log = { parentElement: null, clientHeight: 200, scrollHeight: 1000, scrollTop: 0,
    getAttribute: () => null, querySelector: () => null };
  const rows = Array.from({ length: 302 }, (_, i) => ({ index: i, parentElement: log, closest: () => null }));
  const document = { querySelector: () => log, querySelectorAll: () => rows,
    defaultView: { getComputedStyle: () => ({ overflowY: "auto" }) } };
  const sandbox = { ZetaHistoryCore: History, ZetaProbeCore: Probe, ZetaMessageDOM: {
    ZETA_ROW_SELECTOR: "verified-zeta-rows", readMessage(row) {
      return { canRead: row.index !== 301, id: row.index === 300 ? null : `message-${row.index}`,
        text: `원문 ${row.index}`, role: row.index === 299 ? "unknown" : "assistant", variantKey: null };
    } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../extension/src/history-collector.js"), "utf8"), sandbox);
  const result = sandbox.ZetaHistoryCollector.readHistoryBatch(document);
  assert.equal(result.messages.length, 300); assert.equal(result.messages[0].messageId, "message-0");
  assert.equal(result.messages.at(-1).role, "unknown"); assert.equal(result.unreadableRows, 2);
  assert.equal(result.topReached, true); assert.equal(result.bottomReached, false); assert.equal(result.startEvidence, null);
  log.getAttribute = name => name === "data-streaming" ? "true" : null;
  assert.equal(sandbox.ZetaHistoryCollector.readHistoryBatch(document).busy, true);
  log.getAttribute = name => name === "data-state" ? "generating" : null;
  assert.equal(sandbox.ZetaHistoryCollector.readHistoryBatch(document).busy, true);
});
test("verified Zeta history ignores narrowed diagnostic row, body and ID selectors", () => {
  const log = { parentElement: null, clientHeight: 200, scrollHeight: 1000, scrollTop: 0,
    getAttribute: () => null, querySelector: () => null };
  const rows = ["user", "assistant"].map((role, index) => ({ role, index, parentElement: log, closest: () => null }));
  const queried = [], options = [];
  const document = { querySelector: () => log,
    querySelectorAll(selector) { queried.push(selector); return selector === "verified-zeta-rows" ? rows : [rows[0]]; },
    defaultView: { getComputedStyle: () => ({ overflowY: "auto" }) } };
  const sandbox = { ZetaHistoryCore: History, ZetaProbeCore: Probe, ZetaMessageDOM: {
    ZETA_ROW_SELECTOR: "verified-zeta-rows", readMessage(row, config) {
      options.push(config);
      return { canRead: true, id: config.idAttribute ? "wrong-custom-id" : `message-${row.index}`,
        text: config.textSelector ? "첫 문단" : "첫 문단\n\n두 번째 서술\n\n마지막 대사", role: row.role, variantKey: null };
    } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../extension/src/history-collector.js"), "utf8"), sandbox);
  const result = sandbox.ZetaHistoryCollector.readHistoryBatch(document, {
    messageSelector: ".only-user", messageTextSelector: ".chat:first-child", messageIdAttribute: "id" });
  assert.deepEqual(queried, ["verified-zeta-rows"]);
  assert.equal(result.messages.length, 2); assert.equal(result.unreadableRows, 0);
  assert.equal(result.messages[1].messageId, "message-1");
  assert.equal(result.messages[1].text, "첫 문단\n\n두 번째 서술\n\n마지막 대사");
  assert.ok(options.every(config => !config.textSelector && !config.idAttribute));
});
test("fallback reader retains readable text but counts a partial-body warning against completeness", () => {
  const log = { parentElement: null, clientHeight: 200, scrollHeight: 200, scrollTop: 0,
    getAttribute: () => null, querySelector: () => null };
  const row = { parentElement: log, closest: () => null };
  const document = { querySelector: () => log, querySelectorAll: selector => selector === ".custom-row" ? [row] : [],
    defaultView: { getComputedStyle: () => ({ overflowY: "auto" }) } };
  const sandbox = { ZetaHistoryCore: History, ZetaProbeCore: Probe, ZetaMessageDOM: {
    ZETA_ROW_SELECTOR: "verified-zeta-rows", readMessage() {
      return { canRead: true, id: "custom-id", text: "읽은 일부", role: "assistant", variantKey: null,
        warnings: ["사용자 지정 본문 선택자가 일부 본문 블록을 포함하지 않습니다."] };
    } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../extension/src/history-collector.js"), "utf8"), sandbox);
  const result = sandbox.ZetaHistoryCollector.readHistoryBatch(document, { messageSelector: ".custom-row" });
  assert.equal(result.messages.length, 1); assert.equal(result.messages[0].text, "읽은 일부");
  assert.equal(result.unreadableRows, 1);
});
