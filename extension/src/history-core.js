/* Full message archives and lossless extraction chunks. No storage or network access. */
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("./core.js") : root.ZetaProbeCore);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaHistoryCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Probe) {
  "use strict";
  const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024, MAX_MESSAGES = 50000;
  const MAX_CHUNK_MESSAGES = 12, MAX_CHUNK_CHARS = 12000;
  const clone = value => JSON.parse(JSON.stringify(value));
  const object = value => value && typeof value === "object" && !Array.isArray(value);
  const identifier = (value, max = 512) => typeof value === "string" && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  class HistoryError extends Error {
    constructor(code, message) { super(message); this.name = "HistoryError"; this.code = code; }
  }
  const fail = (code, message) => { throw new HistoryError(code, message); };
  function safeError(error) {
    return error instanceof HistoryError ? { code: error.code, message: error.message }
      : { code: "HISTORY_FAILED", message: "대화 수집을 완료하지 못했습니다. 수집 상태와 현재 방을 확인해 주세요." };
  }
  function bytes(value) { return new TextEncoder().encode(JSON.stringify(value, null, 2)).byteLength; }
  function roomIdentity(value) {
    if (!object(value) || !identifier(value.roomKey, 2048) || !identifier(value.observationId, 256)
      || !identifier(value.collectionId, 256)) fail("IDENTITY", "대화를 수집할 방과 관찰 세션을 확인하지 못했습니다.");
    return { roomKey: value.roomKey, observationId: value.observationId, collectionId: value.collectionId };
  }
  function message(value) {
    if (!object(value) || !identifier(value.messageId) || !["user", "assistant", "unknown"].includes(value.role)
      || typeof value.text !== "string" || !value.text.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value.text)
      || !Number.isSafeInteger(value.version) || value.version < 1 || value.hash !== Probe.hashText(value.text)
      || !(value.variantKey === null || identifier(value.variantKey))) {
      fail("MESSAGE", "메시지 ID·본문·발화자·버전을 확인하지 못했습니다. 원문을 임의로 줄이지 않았습니다.");
    }
    return { messageId: value.messageId, role: value.role, text: value.text, version: value.version,
      hash: value.hash, variantKey: value.variantKey };
  }
  function evidence(value, kinds, messages, edge) {
    if (value === null) return null;
    if (!object(value) || !kinds.includes(value.kind) || value.messageId !== messages[edge === "first" ? 0 : messages.length - 1]?.messageId) {
      fail("BOUNDARY", "대화의 처음 또는 마지막 경계 근거가 수집 원문과 맞지 않습니다.");
    }
    return { kind: value.kind, messageId: value.messageId };
  }
  function normalizeArchive(value) {
    if (!object(value) || value.kind !== "zeta-chat-archive" || value.schemaVersion !== 1
      || typeof value.collectedAt !== "string" || !Number.isFinite(Date.parse(value.collectedAt))
      || new Date(value.collectedAt).toISOString() !== value.collectedAt || !Array.isArray(value.messages)
      || value.messages.length > MAX_MESSAGES) fail("ARCHIVE", "대화 원문 JSON 형식을 확인해 주세요.");
    const identity = roomIdentity(value), messages = value.messages.map(message);
    if (new Set(messages.map(item => item.messageId)).size !== messages.length) fail("DUPLICATE", "원문 JSON에 중복 메시지 ID가 있습니다.");
    const current = value.completeness, count = value.counts;
    if (!object(current) || !["complete", "partial", "cancelled"].includes(current.status)
      || typeof current.reason !== "string" || current.reason.length > 500
      || typeof current.contiguous !== "boolean" || typeof current.topReached !== "boolean"
      || !object(count) || !["messages", "duplicates", "characters", "batches", "gaps", "changedMessages", "unreadableRows"].every(key => integer(count[key]))) {
      fail("ARCHIVE", "수집 범위와 완료 상태를 확인하지 못했습니다.");
    }
    const characters = messages.reduce((total, item) => total + [...item.text].length, 0);
    if (count.messages !== messages.length || count.characters !== characters
      || current.contiguous !== (count.gaps === 0)) fail("ARCHIVE", "수집 건수나 연속 구간 정보가 원문과 맞지 않습니다.");
    const startEvidence = evidence(current.startEvidence, ["user-confirmed", "explicit-start-marker"], messages, "first");
    const endEvidence = evidence(current.endEvidence, ["observed-latest-position"], messages, "last");
    if (current.status === "complete" && (!messages.length || !startEvidence || !endEvidence || !current.contiguous
      || !current.topReached || count.changedMessages || count.unreadableRows)) fail("BOUNDARY", "처음부터 끝까지 수집했다는 근거가 부족합니다.");
    const result = { kind: "zeta-chat-archive", schemaVersion: 1, ...identity, collectedAt: value.collectedAt,
      completeness: { status: current.status, reason: current.reason, startEvidence, endEvidence,
        contiguous: current.contiguous, topReached: current.topReached },
      counts: { messages: messages.length, duplicates: count.duplicates, characters, batches: count.batches,
        gaps: count.gaps, changedMessages: count.changedMessages, unreadableRows: count.unreadableRows }, messages };
    if (bytes(result) > MAX_ARCHIVE_BYTES) fail("LIMIT", "원문 JSON의 16 MiB 한도에 도달했습니다. 일부 본문을 잘라 저장하지 않았습니다.");
    return result;
  }
  function createCapture(input) {
    const identity = roomIdentity(input);
    const at = input.startedAt ?? Date.now();
    if (!integer(at) || !Number.isFinite(new Date(at).getTime())) fail("TIME", "수집 시각을 확인하지 못했습니다.");
    let messages = [], duplicates = 0, batches = 0, gaps = 0, changedMessages = 0, unreadableRows = 0;
    function stats() { return { messages: messages.length, duplicates,
      characters: messages.reduce((total, item) => total + [...item.text].length, 0), batches, gaps, changedMessages, unreadableRows }; }
    function addBatch(inputMessages, { direction = "older", unreadableRows: unreadable = 0 } = {}) {
      if (!Array.isArray(inputMessages) || !["older", "newer"].includes(direction) || !integer(unreadable)) fail("BATCH", "대화 수집 구간이 올바르지 않습니다.");
      const incoming = [], seen = new Map(), indexed = new Map(messages.map((item, index) => [item.messageId, { item, index }]));
      let repeats = 0, repeatedWithinBatch = false;
      for (const raw of inputMessages) {
        const item = message(raw), previous = seen.get(item.messageId) || indexed.get(item.messageId)?.item;
        if (previous && JSON.stringify(previous) !== JSON.stringify(item)) {
          changedMessages++; fail("CHANGED", "수집 중 같은 메시지의 본문이나 선택 답변이 바뀌었습니다. 현재 수집본을 다시 확인해 주세요.");
        }
        if (previous) repeats++;
        if (seen.has(item.messageId)) repeatedWithinBatch = true;
        if (!seen.has(item.messageId)) { seen.set(item.messageId, item); incoming.push(item); }
      }
      const fresh = incoming.filter(item => !indexed.has(item.messageId));
      const overlap = incoming.filter(item => indexed.has(item.messageId));
      let gap = repeatedWithinBatch;
      if (messages.length && fresh.length) {
        if (!overlap.length) gap = true;
        else {
          const overlapPositions = overlap.map(item => indexed.get(item.messageId).index);
          const start = direction === "older" ? 0 : messages.length - overlap.length;
          if (!overlapPositions.every((position, index) => position === start + index)) gap = true;
          const expected = direction === "older" ? [...fresh, ...overlap] : [...overlap, ...fresh];
          if (!incoming.every((item, index) => item.messageId === expected[index]?.messageId)) gap = true;
        }
      } else if (overlap.some((item, index) => index && indexed.get(overlap[index - 1].messageId).index >= indexed.get(item.messageId).index)) gap = true;
      const next = direction === "older" ? [...fresh, ...messages] : [...messages, ...fresh];
      if (next.length > MAX_MESSAGES || bytes(next) > MAX_ARCHIVE_BYTES - 8192) fail("LIMIT", "원문 수집 한도(50,000개·16 MiB)에 도달했습니다. 이미 읽은 본문은 보존합니다.");
      messages = next; duplicates += repeats; batches++; gaps += Number(gap); unreadableRows += unreadable;
      return stats();
    }
    function finish({ status = "partial", reason = "처음 대화 경계가 확인되지 않았습니다.", startEvidence = null,
      endEvidence = null, topReached = false } = {}) {
      return normalizeArchive({ kind: "zeta-chat-archive", schemaVersion: 1, ...identity,
        collectedAt: new Date(at).toISOString(), completeness: { status, reason, startEvidence, endEvidence,
          contiguous: gaps === 0, topReached }, counts: stats(), messages });
    }
    return Object.freeze({ addBatch, finish, stats });
  }
  function confirmBeginning(value) {
    const archive = normalizeArchive(value), c = archive.completeness;
    if (c.status === "cancelled" || !c.topReached || !c.endEvidence || !c.contiguous || !archive.messages.length
      || archive.counts.unreadableRows || archive.counts.changedMessages) fail("BOUNDARY", "연속된 원문과 최신 위치·맨 위 도달을 확인한 수집본만 처음 대화로 확인할 수 있습니다.");
    archive.completeness = { ...c, status: "complete", reason: "사용자가 수집된 첫 메시지를 대화의 처음으로 확인했습니다.",
      startEvidence: { kind: "user-confirmed", messageId: archive.messages[0].messageId } };
    return normalizeArchive(archive);
  }
  function buildChunks(value) {
    const archive = normalizeArchive(value);
    if (archive.messages.some(item => item.role === "unknown")) fail("ROLE", "발화자를 구분하지 못한 메시지가 있어 구간 추출을 시작하지 않았습니다. 원문 JSON은 저장할 수 있습니다.");
    const chunks = []; let current = [], chars = 0;
    const flush = () => { if (current.length) chunks.push(current); current = []; chars = 0; };
    for (const item of archive.messages) {
      const points = [...item.text]; let offset = 0;
      while (offset < points.length) {
        if (current.length === MAX_CHUNK_MESSAGES || chars === MAX_CHUNK_CHARS || current.some(entry => entry.messageId === item.messageId)) flush();
        const length = Math.min(points.length - offset, MAX_CHUNK_CHARS - chars);
        current.push({ ...clone(item), text: points.slice(offset, offset + length).join(""), partStart: offset, partEnd: offset + length });
        chars += length; offset += length;
        if (offset < points.length) flush();
      }
    }
    flush(); return chunks;
  }
  return Object.freeze({ MAX_ARCHIVE_BYTES, MAX_MESSAGES, MAX_CHUNK_MESSAGES, MAX_CHUNK_CHARS, HistoryError,
    safeError, normalizeArchive, createCapture, confirmBeginning, buildChunks });
});
