/* Derived display metadata. Never changes a memory's text, pin, review state or source. */
(function (root, factory) {
  const common = typeof module === "object" && module.exports;
  const api = factory(common ? require("./memory-core.js") : root.ZetaMemoryCore,
    common ? require("./core.js") : root.ZetaProbeCore);
  if (common) module.exports = api;
  else root.ZetaMemoryOverviewCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Memory, Probe) {
  "use strict";
  const PREFIX = "zetaProbe.memoryOverview.v1.";
  const object = value => value && typeof value === "object" && !Array.isArray(value);
  const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  const fail = () => { throw new Error("저장된 기억 키워드·주제 정보를 확인하지 못했습니다. 기존 데이터를 보존했습니다."); };
  const integer = (value, min = 0) => Number.isSafeInteger(value) && value >= min;
  const text = (value, max) => typeof value === "string" && value.trim() === value && value.length > 0
    && [...value].length <= max && !/[\x00-\x1f\x7f]/.test(value);
  function storageKey(roomKey) { Memory.storageKey(roomKey); return PREFIX + encodeURIComponent(roomKey); }
  function emptyRoom(roomKey) { storageKey(roomKey); return { schemaVersion: 1, roomKey, memoryKeywords: [], lastAnalyzedTopic: null }; }
  function keywords(value, body) {
    if (!Array.isArray(value) || value.length > 5 || new Set(value).size !== value.length
      || value.some(word => !text(word, 30) || (body !== undefined && !body.includes(word)))) fail();
    return value.slice();
  }
  function source(value) {
    if (!exact(value, ["messageId", "hash", "variantKey"]) || !text(value.messageId, 512)
      || typeof value.hash !== "string" || !/^[a-f0-9]{8}$/i.test(value.hash)
      || !(value.variantKey === null || text(value.variantKey, 512))) fail();
    return { messageId: value.messageId, hash: value.hash, variantKey: value.variantKey };
  }
  function storedTopic(value) {
    if (value === null) return null;
    if (!exact(value, ["text", "keywords", "analyzedAt", "sourceTarget", "sourceMessages", "messageCount"])
      || !text(value.text, 240) || !integer(value.analyzedAt)
      || !Array.isArray(value.sourceMessages) || !integer(value.messageCount, 1)
      || value.messageCount > 12 || value.sourceMessages.length !== value.messageCount) fail();
    const sourceMessages = value.sourceMessages.map(source), sourceTarget = source(value.sourceTarget);
    if (new Set(sourceMessages.map(item => item.messageId)).size !== sourceMessages.length
      || JSON.stringify(sourceMessages.at(-1)) !== JSON.stringify(sourceTarget)) fail();
    return { text: value.text, keywords: keywords(value.keywords, value.text), analyzedAt: value.analyzedAt,
      sourceTarget, sourceMessages, messageCount: value.messageCount };
  }
  function normalize(value, room) {
    room = Memory.normalizeRoom(room);
    if (value === undefined) return emptyRoom(room.roomKey);
    if (!exact(value, ["schemaVersion", "roomKey", "memoryKeywords", "lastAnalyzedTopic"])
      || value.schemaVersion !== 1 || value.roomKey !== room.roomKey
      || !Array.isArray(value.memoryKeywords) || value.memoryKeywords.length > Memory.MAX_ITEMS) fail();
    const seen = new Set();
    const all = value.memoryKeywords.map(entry => {
      if (!exact(entry, ["memoryId", "memoryRevision", "keywords"]) || !text(entry.memoryId, 128)
        || !integer(entry.memoryRevision, 1) || seen.has(entry.memoryId)) fail();
      seen.add(entry.memoryId);
      return { memoryId: entry.memoryId, memoryRevision: entry.memoryRevision, keywords: keywords(entry.keywords) };
    });
    const byId = new Map(room.items.map(item => [item.id, item]));
    const memoryKeywords = all.filter(entry => {
      const item = byId.get(entry.memoryId);
      return item && item.revision === entry.memoryRevision && item.reviewStatus !== "rejected"
        && entry.keywords.every(word => item.text.includes(word));
    });
    return { schemaVersion: 1, roomKey: room.roomKey, memoryKeywords, lastAnalyzedTopic: storedTopic(value.lastAnalyzedTopic) };
  }
  function validateSnapshot(value, roomKey) {
    if (!object(value) || value.roomKey !== roomKey || !text(value.observationId, 256)
      || !Array.isArray(value.messages) || !value.messages.length || value.messages.length > 12) fail();
    const seen = new Set(); let count = 0;
    for (const item of value.messages) {
      if (!object(item) || !text(item.messageId, 512) || seen.has(item.messageId)
        || !["user", "assistant"].includes(item.role) || typeof item.text !== "string" || !item.text.trim()
        || !integer(item.version, 1) || item.hash !== Probe.hashText(item.text)
        || !(item.variantKey === null || text(item.variantKey, 512))) fail();
      seen.add(item.messageId); count += [...item.text].length;
    }
    const last = value.messages.at(-1);
    if (count > 12000 || last.role !== "assistant" || !object(value.target)
      || !["messageId", "version", "hash", "variantKey"].every(key => value.target[key] === last[key])) fail();
    return value;
  }
  function applyExtraction(previous, room, patches, input) {
    const next = normalize(previous, room);
    if (!exact(input, ["keywords", "topic", "snapshot", "analyzedAt"]) || !integer(input.analyzedAt)
      || !Array.isArray(input.keywords) || input.keywords.length !== patches.length) fail();
    const snapshot = validateSnapshot(input.snapshot, room.roomKey);
    const indexed = new Map(next.memoryKeywords.map(entry => [entry.memoryId, entry]));
    patches.forEach((patch, index) => {
      const words = keywords(input.keywords[index], patch.text);
      const item = room.items.find(item => item.text === patch.text && item.reviewStatus !== "rejected");
      if (item && words.length) indexed.set(item.id, { memoryId: item.id, memoryRevision: item.revision, keywords: words });
    });
    next.memoryKeywords = [...indexed.values()];
    if (input.topic !== null) {
      const topic = input.topic;
      if (!exact(topic, ["text", "keywords", "evidence"]) || !text(topic.text, 240)
        || !Array.isArray(topic.evidence) || topic.evidence.length < 1 || topic.evidence.length > 3) fail();
      const words = keywords(topic.keywords, topic.text);
      for (const evidence of topic.evidence) {
        if (!exact(evidence, ["messageId", "quote"]) || typeof evidence.quote !== "string"
          || !evidence.quote.trim() || [...evidence.quote].length > 1000
          || !snapshot.messages.some(item => item.messageId === evidence.messageId && item.text.includes(evidence.quote))) fail();
      }
      if (!next.lastAnalyzedTopic || input.analyzedAt >= next.lastAnalyzedTopic.analyzedAt) {
        const ref = item => source({ messageId: item.messageId, hash: item.hash, variantKey: item.variantKey });
        next.lastAnalyzedTopic = { text: topic.text, keywords: words, analyzedAt: input.analyzedAt,
          sourceTarget: ref(snapshot.messages.at(-1)), sourceMessages: snapshot.messages.map(ref), messageCount: snapshot.messages.length };
      }
    }
    return normalize(next, room);
  }
  function afterMutation(previous, before, after) {
    const next = normalize(previous, before), beforeById = new Map(before.items.map(item => [item.id, item]));
    next.memoryKeywords = next.memoryKeywords.flatMap(entry => {
      const old = beforeById.get(entry.memoryId), item = after.items.find(item => item.id === entry.memoryId);
      return item && old.text === item.text && item.reviewStatus !== "rejected"
        ? [{ ...entry, memoryRevision: item.revision }] : [];
    });
    return normalize(next, after);
  }
  return Object.freeze({ PREFIX, storageKey, emptyRoom, normalize, applyExtraction, afterMutation });
});
