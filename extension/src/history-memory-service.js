/* Explicit historical extraction. Immutable collected chunks, never the current DOM tail. */
(function (root, factory) {
  const common = typeof module === "object" && module.exports;
  const api = factory(common ? require("./core.js") : root.ZetaProbeCore,
    common ? require("./memory-core.js") : root.ZetaMemoryCore,
    common ? require("./export-core.js") : root.ZetaExportCore,
    common ? require("./image-settings-core.js") : root.ZetaImageSettingsCore,
    common ? require("./memory-extraction-core.js") : root.ZetaMemoryExtractionCore,
    common ? require("./memory-extraction-api.js") : root.ZetaMemoryExtractionApi,
    common ? require("./memory-extraction-service.js") : root.ZetaMemoryExtractionService);
  if (common) module.exports = api;
  else root.ZetaHistoryMemoryService = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Probe, Memory, Export, Keys, Settings, Api, Extraction) {
  "use strict";
  const TYPES = Object.freeze(["ZETA_HISTORY_EXTRACT", "ZETA_HISTORY_EXTRACT_CANCEL", "ZETA_HISTORY_EXTRACT_STATUS"]);
  const MESSAGES = Object.freeze({
    SENDER: "현재 제타 채팅방의 대화 수집 영역에서 실행해 주세요.",
    DATA: "수집한 대화 구간의 본문·출처·분할 범위를 확인하지 못했습니다. 원문은 그대로 유지합니다.",
    CHANGED: "방이나 수집 자료가 바뀌어 이번 구간을 저장하지 않았습니다. 현재 방에서 대화를 다시 수집해 주세요.",
    SETTINGS: "기억 추출 설정이 바뀌었거나 올바르지 않습니다. 제공자와 텍스트 모델을 확인해 주세요.",
    KEY: "선택한 제공자의 API 키가 없거나 바뀌었습니다. 기억 추출 설정에서 키를 등록해 주세요.",
    PERMISSION: "선택한 제공자의 API 접속 권한이 없습니다. 설정에서 접속을 허용해 주세요.",
    BUSY: "이 방의 대화 구간을 이미 추출하고 있습니다. 진행 중인 작업을 기다리거나 중단해 주세요.",
    CANCELLED: "구간 추출을 중단했습니다. 이미 저장한 기억과 수집 원문은 유지합니다.",
    TIMEOUT: "이번 구간의 AI 응답 시간이 초과되었습니다. 자동 재시도하지 않았으며 완료한 구간은 유지합니다.",
    RATE_LIMIT: "API 요청 한도나 잔액에 도달해 구간 추출을 멈췄습니다. 자동 재시도하지 않으며 완료한 구간은 유지합니다.",
    API: "이번 구간의 기억을 추출하지 못했습니다. API 키·모델·연결 상태를 확인해 주세요. 완료한 구간은 유지합니다.",
    CAPACITY: "이 방의 기억 100개 또는 12,000자 한도에 도달해 추출을 멈췄습니다. 기존 고정 기억과 완료한 구간은 유지합니다.",
    STORAGE: "이번 구간의 기억을 저장하지 못했습니다. 기존 기억과 수집 원문은 유지합니다."
  });
  class HistoryMemoryError extends Error {
    constructor(code) { super(MESSAGES[code] || MESSAGES.DATA); this.name = "HistoryMemoryError"; this.code = Object.hasOwn(MESSAGES, code) ? code : "DATA"; }
  }
  const fail = code => { throw new HistoryMemoryError(code); };
  function safeError(error) {
    const code = error instanceof HistoryMemoryError ? error.code : "API";
    return { code, message: MESSAGES[code] };
  }
  const id = (value, max = 512) => typeof value === "string" && !!value.trim()
    && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
  const exact = (value, fields) => value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
  const integer = value => Number.isSafeInteger(value) && value >= 0;
  function normalizeChunk(value) {
    if (!Array.isArray(value) || !value.length || value.length > 12) fail("DATA");
    let count = 0;
    const seen = new Set();
    const chunk = value.map(item => {
      if (!exact(item, ["messageId", "role", "text", "version", "hash", "variantKey", "partStart", "partEnd"])
        || !id(item.messageId) || seen.has(item.messageId) || !["user", "assistant"].includes(item.role)
        || typeof item.text !== "string" || !item.text.trim() || !Number.isSafeInteger(item.version) || item.version < 1
        || typeof item.hash !== "string" || !/^[a-f0-9]{8}$/.test(item.hash)
        || !(item.variantKey === null || id(item.variantKey))
        || !integer(item.partStart) || !integer(item.partEnd) || item.partEnd <= item.partStart
        || [...item.text].length !== item.partEnd - item.partStart) fail("DATA");
      seen.add(item.messageId); count += item.partEnd - item.partStart;
      return { messageId: item.messageId, role: item.role, text: item.text, version: item.version,
        hash: item.hash, variantKey: item.variantKey, partStart: item.partStart, partEnd: item.partEnd };
    });
    if (count > 12000) fail("DATA");
    return chunk;
  }
  async function fingerprint(roomKey, value, cryptoApi = globalThis.crypto) {
    // Reloads reset observation/version numbers. Content and split boundaries identify completed work.
    const chunk = normalizeChunk(value).map(({ version, ...entry }) => entry);
    const data = JSON.stringify({ kind: "history-v1", roomKey, chunk });
    const digest = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(data));
    return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  }
  function createService({ chromeApi = globalThis.chrome, memoryStore, settingsStore, client,
    cryptoApi = globalThis.crypto, requestTimeoutMs = 25000, validationTimeoutMs = 3000 } = {}) {
    const activeRooms = new Map(), activeCollections = new Map();
    function senderIdentity(sender) {
      if (!Export.allowedSender(sender, chromeApi.runtime.id) || sender.tab.id < 0 || sender.frameId < 0) fail("SENDER");
      const url = new URL(sender.url);
      if (url.username || url.password || url.port) fail("SENDER");
      return { tabId: sender.tab.id, frameId: sender.frameId,
        documentId: typeof sender.documentId === "string" && sender.documentId ? sender.documentId : null };
    }
    const sameSender = (left, right) => ["tabId", "frameId", "documentId"].every(key => left[key] === right[key]);
    const target = binding => ({ frameId: binding.frameId, ...(binding.documentId ? { documentId: binding.documentId } : {}) });
    const check = entry => { if (entry.controller.signal.aborted) fail(entry.timedOut ? "TIMEOUT" : "CANCELLED"); };
    async function bounded(promise, ms, code, entry) {
      let timer, abort;
      const waits = [promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new HistoryMemoryError(code)), ms);
      })];
      if (entry) waits.push(new Promise((_, reject) => {
        abort = () => reject(new HistoryMemoryError(entry.timedOut ? "TIMEOUT" : "CANCELLED"));
        if (entry.controller.signal.aborted) abort();
        else entry.controller.signal.addEventListener("abort", abort, { once: true });
      }));
      try { return await Promise.race(waits); }
      finally { clearTimeout(timer); if (abort) entry.controller.signal.removeEventListener("abort", abort); }
    }
    async function settings() {
      try { return Settings.normalizeSettings(await settingsStore.get()); } catch { fail("SETTINGS"); }
    }
    async function credentials(selection) {
      // An explicit bulk action does not enable, or depend on, automatic extraction.
      let provider, values;
      try { provider = Keys.getProvider(selection.providerId); } catch { fail("SETTINGS"); }
      try { if (!await chromeApi.permissions.contains({ origins: [provider.origin] })) fail("PERMISSION"); }
      catch (error) { if (error instanceof HistoryMemoryError) throw error; fail("PERMISSION"); }
      try { values = await chromeApi.storage.session.get(Keys.keyStorageKey(provider.id)); }
      catch { fail("KEY"); }
      try { return Keys.normalizeApiKey(values[Keys.keyStorageKey(provider.id)]); } catch { fail("KEY"); }
    }
    async function validateTop(binding, roomKey, entry) {
      try {
        const reply = await bounded(chromeApi.tabs.sendMessage(binding.tabId,
          { type: "ZETA_CHARACTER_SCREEN_CONTEXT" }, { frameId: 0 }), validationTimeoutMs, "CHANGED", entry);
        const url = new URL(reply?.sourceUrl), room = Probe.parseRoom(url.href);
        if (url.protocol !== "https:" || url.username || url.password || url.port
          || !(url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io"))
          || !room.id || `${url.origin}:${room.id}` !== roomKey) fail("CHANGED");
      } catch (error) { if (entry) check(entry); fail("CHANGED"); }
    }
    function requestIdentity(message) {
      if (!id(message.roomKey, 2048) || !id(message.observationId, 128) || !id(message.collectionId, 128)
        || !integer(message.chunkIndex)) fail("DATA");
      return { roomKey: message.roomKey, observationId: message.observationId,
        collectionId: message.collectionId, chunkIndex: message.chunkIndex };
    }
    async function getChunk(entry) {
      check(entry); await validateTop(entry.binding, entry.identity.roomKey, entry); check(entry);
      let response;
      try { response = await bounded(chromeApi.tabs.sendMessage(entry.binding.tabId,
        { type: "ZETA_HISTORY_CHUNK_GET", ...entry.identity }, target(entry.binding)), validationTimeoutMs, "CHANGED", entry); }
      catch { check(entry); fail("CHANGED"); }
      check(entry);
      if (response?.ok !== true || !Object.keys(entry.identity).every(key => response[key] === entry.identity[key])) fail("CHANGED");
      return normalizeChunk(response.chunk);
    }
    async function validateEntry(entry) {
      check(entry);
      const selection = await settings(); check(entry);
      if (JSON.stringify(selection) !== JSON.stringify(entry.settings)) fail("SETTINGS");
      if (await credentials(selection) !== entry.apiKey) fail("KEY");
      check(entry); await validateTop(entry.binding, entry.identity.roomKey, entry); check(entry);
      let result;
      try { result = await bounded(chromeApi.tabs.sendMessage(entry.binding.tabId,
        { type: "ZETA_HISTORY_CHUNK_VALIDATE", ...entry.identity, chunk: entry.chunk }, target(entry.binding)),
      validationTimeoutMs, "CHANGED", entry); }
      catch { check(entry); fail("CHANGED"); }
      check(entry); if (result?.valid !== true) fail("CHANGED");
      return true;
    }
    async function extract(message, binding) {
      const identity = requestIdentity(message);
      if (activeRooms.has(identity.roomKey) || activeCollections.has(identity.collectionId) || activeRooms.size >= 20) fail("BUSY");
      const entry = { identity, binding, controller: new AbortController(), timedOut: false };
      activeRooms.set(identity.roomKey, entry); activeCollections.set(identity.collectionId, entry);
      let timer;
      try {
        entry.chunk = await getChunk(entry);
        entry.settings = await settings(); check(entry);
        entry.apiKey = await credentials(entry.settings); check(entry);
        entry.fingerprint = await fingerprint(identity.roomKey, entry.chunk, cryptoApi); check(entry);
        let room;
        try {
          if (await memoryStore.hasExtraction(identity.roomKey, entry.fingerprint)) {
            room = await memoryStore.get(identity.roomKey); await validateEntry(entry);
            return { room, added: 0, changed: false, reason: "duplicate", chunkIndex: identity.chunkIndex };
          }
          room = await memoryStore.get(identity.roomKey);
        } catch (error) { if (error instanceof HistoryMemoryError) throw error; fail("STORAGE"); }
        check(entry);
        if (room.items.length >= Memory.MAX_ITEMS || [...room.items.map(item => item.text).join("\n\n")].length >= Memory.TEXT_LIMIT) fail("CAPACITY");
        await validateEntry(entry);
        timer = setTimeout(() => { entry.timedOut = true; entry.controller.abort(); }, requestTimeoutMs);
        let response;
        try {
          response = await bounded(client.extract({ providerId: entry.settings.providerId, modelId: entry.settings.modelId, apiKey: entry.apiKey,
            messages: entry.chunk.map(({ messageId, role, text }) => ({ messageId, role, text })),
            memories: room.items.map(({ text, category, pinned, reviewStatus }) => ({ text, category, pinned, reviewStatus })),
            signal: entry.controller.signal }), requestTimeoutMs, "TIMEOUT", entry);
        } catch (error) {
          check(entry);
          if (error instanceof HistoryMemoryError) throw error;
          if (error?.code === "RATE_LIMIT") fail("RATE_LIMIT");
          fail("API");
        } finally { clearTimeout(timer); }
        check(entry);
        let patches;
        try {
          const result = Api.normalizeResult(response, entry.chunk);
          patches = Extraction.candidatePatches(result, { ...identity, messages: entry.chunk });
        } catch { fail("DATA"); }
        await validateEntry(entry);
        try {
          // No overview write: an older historical segment must not replace the latest analysis topic.
          const result = await memoryStore.applyExtraction(identity.roomKey,
            { fingerprint: entry.fingerprint, patches }, () => validateEntry(entry));
          return { ...result, chunkIndex: identity.chunkIndex };
        } catch (error) {
          if (error instanceof HistoryMemoryError) throw error;
          if (/100|12,000|12000|한도/.test(String(error?.message))) fail("CAPACITY");
          fail("STORAGE");
        }
      } finally {
        clearTimeout(timer); entry.controller.abort();
        if (activeRooms.get(identity.roomKey) === entry) activeRooms.delete(identity.roomKey);
        if (activeCollections.get(identity.collectionId) === entry) activeCollections.delete(identity.collectionId);
      }
    }
    function cancel(message, binding) {
      if (!id(message.collectionId, 128)) fail("DATA");
      const entry = activeCollections.get(message.collectionId);
      if (entry && !sameSender(entry.binding, binding)) fail("SENDER");
      if (entry) entry.controller.abort();
      return { cancelled: true, active: !!entry };
    }
    async function status(message, binding) {
      if (message.roomKey !== undefined) {
        if (!id(message.roomKey, 2048)) fail("DATA");
        await validateTop(binding, message.roomKey);
      }
      const selection = await settings();
      try { await credentials(selection); return { settings: selection, ready: true, code: null, reason: "" }; }
      catch (error) { const safe = safeError(error); return { settings: selection, ready: false, code: safe.code, reason: safe.message }; }
    }
    async function handle(message, sender) {
      const binding = senderIdentity(sender);
      if (message?.type === "ZETA_HISTORY_EXTRACT") return extract(message, binding);
      if (message?.type === "ZETA_HISTORY_EXTRACT_CANCEL") return cancel(message, binding);
      if (message?.type === "ZETA_HISTORY_EXTRACT_STATUS") return status(message, binding);
      fail("DATA");
    }
    return Object.freeze({ handle });
  }
  return Object.freeze({ TYPES, HistoryMemoryError, normalizeChunk, fingerprint, createService, safeError });
});
