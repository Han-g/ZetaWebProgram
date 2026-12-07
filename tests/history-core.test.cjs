"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const History = require("../extension/src/history-core.js"), Probe = require("../extension/src/core.js");
const identity = { roomKey: "https://zeta-ai.io:room-1", observationId: "observe-1", collectionId: "collect-1", startedAt: 1000 };
const msg = (id, text = `대화 ${id}`, role = "assistant", variantKey = null) =>
  ({ messageId: id, text, role, version: 1, hash: Probe.hashText(text), variantKey });
function archive(messages = [msg("1", "안녕", "user"), msg("2")]) {
  const capture = History.createCapture(identity); capture.addBatch(messages);
  return capture.finish({ topReached: true, endEvidence: { kind: "observed-latest-position", messageId: messages.at(-1).messageId } });
}
test("overlapping backwards batches merge chronologically by stable ID and preserve equal text with different IDs", () => {
  const capture = History.createCapture(identity);
  capture.addBatch([msg("3"), msg("4", "같은 말"), msg("5", "같은 말")]);
  capture.addBatch([msg("1"), msg("2"), msg("3"), msg("4", "같은 말")]);
  const result = capture.finish();
  assert.deepEqual(result.messages.map(item => item.messageId), ["1", "2", "3", "4", "5"]);
  assert.equal(result.counts.duplicates, 2); assert.equal(result.counts.gaps, 0);
  assert.equal(result.completeness.status, "partial");
  assert.deepEqual(History.normalizeArchive(JSON.parse(JSON.stringify(result))), result);
});
test("a changed body, role or active variant never becomes a second message with the same ID", () => {
  for (const changed of [msg("1", "바뀐 말"), msg("1", "대화 1", "user"), msg("1", "대화 1", "assistant", "slide:2")]) {
    const capture = History.createCapture(identity); capture.addBatch([msg("1")]);
    assert.throws(() => capture.addBatch([changed]), { code: "CHANGED" });
    const result = capture.finish(); assert.deepEqual(result.messages, [msg("1")]);
    assert.equal(result.counts.changedMessages, 1);
  }
});
test("identical duplicate DOM rows are removed but cannot establish unambiguous chronology", () => {
  const capture = History.createCapture(identity); capture.addBatch([msg("1"), msg("2"), msg("1")]);
  const result = capture.finish();
  assert.deepEqual(result.messages.map(item => item.messageId), ["1", "2"]);
  assert.equal(result.counts.duplicates, 1); assert.equal(result.counts.gaps, 1);
});
test("nonoverlap or contradictory overlap marks an unconfirmed gap instead of claiming complete history", () => {
  const capture = History.createCapture(identity); capture.addBatch([msg("3"), msg("4")]);
  capture.addBatch([msg("1")]);
  const result = capture.finish({ topReached: true, endEvidence: { kind: "observed-latest-position", messageId: "4" } });
  assert.equal(result.completeness.contiguous, false);
  assert.throws(() => History.confirmBeginning(result), { code: "BOUNDARY" });
  const second = History.createCapture(identity); second.addBatch([msg("3"), msg("4")]);
  second.addBatch([msg("1"), msg("4")]); assert.equal(second.stats().gaps, 1);
});
test("complete status requires explicit matching boundaries, continuity and readable unchanged rows", () => {
  const value = archive();
  assert.throws(() => History.normalizeArchive({ ...value, completeness: { ...value.completeness, status: "complete" } }), { code: "BOUNDARY" });
  const confirmed = History.confirmBeginning(value);
  assert.equal(confirmed.completeness.status, "complete");
  assert.deepEqual(confirmed.completeness.startEvidence, { kind: "user-confirmed", messageId: "1" });
  assert.equal(value.completeness.status, "partial");
  for (const change of [{ topReached: false }, { endEvidence: null }, { status: "cancelled" }]) {
    assert.throws(() => History.confirmBeginning({ ...value, completeness: { ...value.completeness, ...change } }), { code: "BOUNDARY" });
  }
  for (const key of ["unreadableRows", "changedMessages"]) {
    assert.throws(() => History.confirmBeginning({ ...value, counts: { ...value.counts, [key]: 1 } }), { code: "BOUNDARY" });
  }
});
test("chunking covers every Unicode character exactly once with full original hashes and bounded distinct-ID chunks", () => {
  const values = [msg("1", "A".repeat(100)), msg("2", "😀".repeat(26005), "user"),
    ...Array.from({ length: 27 }, (_, index) => msg(`later-${index}`, `다음 ${index}`))];
  const chunks = History.buildChunks(archive(values));
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 12); assert.ok(chunk.reduce((n, entry) => n + [...entry.text].length, 0) <= 12000);
    assert.equal(new Set(chunk.map(entry => entry.messageId)).size, chunk.length);
  }
  for (const original of values) {
    const parts = chunks.flat().filter(entry => entry.messageId === original.messageId);
    assert.equal(parts.map(entry => entry.text).join(""), original.text);
    let offset = 0;
    for (const part of parts) {
      assert.equal(part.partStart, offset); assert.equal(part.hash, original.hash);
      offset += [...part.text].length; assert.equal(part.partEnd, offset);
    }
  }
});
test("unknown speaker text is retained in archive but blocks extraction instead of disappearing", () => {
  const value = archive([msg("1", "본문은 보존", "unknown")]);
  assert.equal(value.messages[0].text, "본문은 보존");
  assert.throws(() => History.buildChunks(value), { code: "ROLE" });
});
test("malformed IDs, hashes, duplicate archive IDs and counters are rejected", () => {
  const value = archive();
  assert.throws(() => History.normalizeArchive({ ...value, messages: [{ ...value.messages[0], hash: "00000000" }] }), { code: "MESSAGE" });
  assert.throws(() => History.normalizeArchive({ ...value, messages: [value.messages[0], value.messages[0]] }), { code: "DUPLICATE" });
  assert.throws(() => History.normalizeArchive({ ...value, counts: { ...value.counts, characters: 0 } }), { code: "ARCHIVE" });
  assert.throws(() => History.createCapture({ ...identity, roomKey: "" }), { code: "IDENTITY" });
});
test("archive byte limit preserves previously captured rows without truncating an oversized message", () => {
  const capture = History.createCapture(identity); capture.addBatch([msg("safe")]);
  const huge = msg("huge", "x".repeat(History.MAX_ARCHIVE_BYTES));
  assert.throws(() => capture.addBatch([huge, msg("safe")]), { code: "LIMIT" });
  assert.deepEqual(capture.finish().messages, [msg("safe")]);
});
