/* Two-phase extraction: validate a live source, prepare candidates, then commit locally. */
(function (root, factory) {
  const common = typeof module === "object" && module.exports;
  const api = factory(common ? require("./core.js") : root.ZetaProbeCore,
    common ? require("./memory-core.js") : root.ZetaMemoryCore,
    common ? require("./image-settings-core.js") : root.ZetaImageSettingsCore,
    common ? require("./export-core.js") : root.ZetaExportCore,
    common ? require("./memory-extraction-api.js") : root.ZetaMemoryExtractionApi);
  if (common) module.exports = api;
  else root.ZetaMemoryExtractionService = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Probe, Memory, Keys, Export, Api) {
  "use strict";
  const TYPES = Object.freeze(["ZETA_MEMORY_EXTRACTION_STATUS", "ZETA_MEMORY_EXTRACT",
    "ZETA_MEMORY_EXTRACT_COMMIT", "ZETA_MEMORY_EXTRACT_CANCEL"]);
  const TTL_MS = 120000, MAX_JOBS = 20;
  const messages = Object.freeze({
    SENDER: "현재 제타 채팅방의 확장 프로그램에서만 기억을 추출할 수 있습니다.",
    DATA: "추출할 대화의 내용·출처를 확인하지 못했습니다. 현재 대화를 다시 확인해 주세요.",
    LIMIT: "추출 범위가 메시지 12개 또는 12,000자를 초과했습니다. 본문을 잘라내지 않았습니다.",
    DISABLED: "자동 기억 추출이 꺼져 있습니다. 설정 화면에서 제공자·텍스트 모델을 선택하고 켜 주세요.",
    SETTINGS: "기억 추출 설정이 바뀌었습니다. 현재 설정으로 다시 시도해 주세요.",
    KEY: "선택한 제공자의 API 키가 없거나 바뀌었습니다. 설정 화면에서 키를 등록해 주세요.",
    PERMISSION: "선택한 제공자의 API 접속 권한이 없습니다. 설정 화면에서 접속을 허용해 주세요.",
    CHANGED: "대화가 이동·수정·재생성되었거나 연결이 끊겨 이전 추출 결과를 저장하지 않았습니다.",
    BUSY: "이 방의 기억 추출 또는 저장이 진행 중입니다. 완료 후 다시 시도해 주세요.",
    EXPIRED: "기억 추출 결과가 만료되었거나 이미 처리되었습니다. 현재 대화에서 다시 시도해 주세요.",
    TIMEOUT: "기억 추출 응답 시간이 초과되었습니다. 자동 재시도하지 않았습니다.",
    API: "핵심 내용을 추출하지 못했습니다. API 키·모델·사용 한도와 연결 상태를 확인해 주세요.",
    STORAGE: "기억을 저장하지 못했습니다. 기존 기억은 유지했습니다. 다시 시도해 주세요.",
    CAPACITY: "이 방의 기억 100개 또는 내용 합계 12,000자 한도로 추출·저장을 진행하지 못했습니다. 기존 기억은 유지했습니다. 용량을 정리한 뒤 다시 추출해 주세요."
  });
  class ExtractionError extends Error {
    constructor(code) { super(messages[code]); this.name = "MemoryExtractionError"; this.code = code; }
  }
  const fail = code => { throw new ExtractionError(code); };
  function safeError(error) {
    const code = error instanceof ExtractionError && Object.hasOwn(messages, error.code) ? error.code : "API";
    return { code, message: messages[code] };
  }
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const exact = (value, keys) => object(value) && Object.keys(value).length === keys.length
    && keys.every(key => Object.hasOwn(value, key));
  const id = (value, limit = 512) => typeof value === "string" && !!value.trim()
    && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value);
  function normalizeSnapshot(value) {
    if (!exact(value, ["roomKey", "observationId", "messages", "target"])
      || !id(value.roomKey, 2048) || !id(value.observationId, 128)
      || !Array.isArray(value.messages) || !value.messages.length) fail("DATA");
    if (value.messages.length > 12) fail("LIMIT");
    const seen = new Set();
    let chars = 0;
    const list = value.messages.map(item => {
      if (!exact(item, ["messageId", "role", "text", "version", "hash", "variantKey"])
        || !id(item.messageId) || seen.has(item.messageId) || !["user", "assistant"].includes(item.role)
        || typeof item.text !== "string" || !item.text.trim() || !Number.isSafeInteger(item.version) || item.version < 1
        || item.hash !== Probe.hashText(item.text) || !(item.variantKey === null || id(item.variantKey))) fail("DATA");
      seen.add(item.messageId); chars += [...item.text].length;
      return { messageId: item.messageId, role: item.role, text: item.text,
        version: item.version, hash: item.hash, variantKey: item.variantKey };
    });
    if (chars > 12000) fail("LIMIT");
    const target = value.target, last = list.at(-1);
    if (!exact(target, ["messageId", "version", "hash", "variantKey"])
      || last.role !== "assistant" || !["messageId", "version", "hash", "variantKey"].every(key => target[key] === last[key])) fail("DATA");
    return { roomKey: value.roomKey, observationId: value.observationId, messages: list, target: { ...target } };
  }
  async function fingerprint(snapshot, cryptoApi = globalThis.crypto) {
    // Observation/version numbers reset on reload. Content identity deliberately excludes them.
    // The DOM's recent context window can change with scrolling. Charge only once for
    // the same target body/variant, even when surrounding messages become visible.
    const target = snapshot.messages.at(-1);
    const value = JSON.stringify({ roomKey: snapshot.roomKey,
      target: { messageId: target.messageId, text: target.text, variantKey: target.variantKey } });
    const bytes = await cryptoApi.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return [...new Uint8Array(bytes)].map(value => value.toString(16).padStart(2, "0")).join("");
  }
  function candidatePatches(result, snapshot) {
    if (exact(result, ["candidates", "topic"])) {
      try { result = Api.normalizeResult(result, snapshot.messages); } catch { fail("DATA"); }
      result = { candidates: result.candidates.map(({ keywords, ...candidate }) => candidate) };
    }
    if (!exact(result, ["candidates"]) || !Array.isArray(result.candidates) || result.candidates.length > 8) fail("DATA");
    const sourceById = new Map(snapshot.messages.map(message => [message.messageId, message]));
    return result.candidates.map(candidate => {
      if (!exact(candidate, ["text", "category", "messageId", "quote"])
        || typeof candidate.quote !== "string" || !candidate.quote.trim()) fail("DATA");
      const message = sourceById.get(candidate.messageId);
      if (!message || !message.text.includes(candidate.quote)) fail("DATA");
      let text, category, source;
      try {
        text = Memory.normalizeText(candidate.text);
        category = candidate.category;
        if (!["character", "relationship", "event", "promise", "situation"].includes(category)) fail("DATA");
        source = Memory.normalizeSource({ roomKey: snapshot.roomKey, messageId: message.messageId,
          version: message.version, hash: message.hash, variantKey: message.variantKey,
          observationId: snapshot.observationId }, snapshot.roomKey);
      } catch { fail("DATA"); }
      // No model-supplied id, approval, pin flag, revision, timestamps or source metadata.
      return { text, category, source };
    });
  }
  function createService({ chromeApi = globalThis.chrome, memoryStore, settingsStore, client,
    cryptoApi = globalThis.crypto, now = Date.now, requestTimeoutMs = 25000, validationTimeoutMs = 3000 } = {}) {
    const pending = new Map(), activeRooms = new Set();
    const ownId = chromeApi?.runtime?.id;
    function senderIdentity(sender) {
      if (!Export.allowedSender(sender, ownId) || sender.tab.id < 0 || sender.frameId < 0) fail("SENDER");
      const url = new URL(sender.url);
      if (url.username || url.password || url.port) fail("SENDER");
      return { tabId: sender.tab.id, frameId: sender.frameId,
        documentId: typeof sender.documentId === "string" && sender.documentId ? sender.documentId : null };
    }
    const sameSender = (left, right) => ["tabId", "frameId", "documentId"].every(key => left[key] === right[key]);
    function cleanup() {
      for (const [token, entry] of pending) if (!entry.committing && (now() < entry.createdAt || now() - entry.createdAt >= TTL_MS)) pending.delete(token);
    }
    async function bounded(promise, ms, code) {
      let timer;
      try { return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new ExtractionError(code)), ms);
      })]); } finally { clearTimeout(timer); }
    }
    async function settings() {
      try { return await settingsStore.get(); } catch { fail("SETTINGS"); }
    }
    async function credentials(selection) {
      if (!selection.enabled) fail("DISABLED");
      let provider, values;
      try { provider = Keys.getProvider(selection.providerId); } catch { fail("SETTINGS"); }
      try {
        if (!await chromeApi.permissions.contains({ origins: [provider.origin] })) fail("PERMISSION");
      } catch (error) { if (error instanceof ExtractionError) throw error; fail("PERMISSION"); }
      try { values = await chromeApi.storage.session.get(Keys.keyStorageKey(provider.id)); }
      catch { fail("KEY"); }
      try { return Keys.normalizeApiKey(values[Keys.keyStorageKey(provider.id)]); } catch { fail("KEY"); }
    }
    async function validateCurrent(binding, snapshot) {
      try {
        // Tab.url/sender.url can lag a SPA route; ask the current top content script.
        const top = await bounded(chromeApi.tabs.sendMessage(binding.tabId,
          { type: "ZETA_CHARACTER_SCREEN_CONTEXT" }, { frameId: 0 }), validationTimeoutMs, "CHANGED");
        const url = new URL(top?.sourceUrl), room = Probe.parseRoom(url.href);
        if (url.protocol !== "https:" || url.username || url.password || url.port
          || !(url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io"))
          || !room.id || `${url.origin}:${room.id}` !== snapshot.roomKey) fail("CHANGED");
        const options = binding.documentId ? { documentId: binding.documentId } : { frameId: binding.frameId };
        const response = await bounded(chromeApi.tabs.sendMessage(binding.tabId,
          { type: "ZETA_MEMORY_EXTRACTION_SNAPSHOT_VALIDATE", snapshot }, options), validationTimeoutMs, "CHANGED");
        if (response?.valid !== true) fail("CHANGED");
      } catch { fail("CHANGED"); }
    }
    async function readyEntry(entry) {
      const current = await settings();
      if (JSON.stringify(current) !== JSON.stringify(entry.settings)) fail("SETTINGS");
      if (await credentials(current) !== entry.apiKey) fail("KEY");
      await validateCurrent(entry.binding, entry.snapshot);
      return true;
    }
    async function prepare(value, sender) {
      const binding = senderIdentity(sender), snapshot = normalizeSnapshot(value);
      cleanup();
      if (activeRooms.has(snapshot.roomKey) || [...pending.values()].some(entry => entry.snapshot.roomKey === snapshot.roomKey)
        || pending.size + activeRooms.size >= MAX_JOBS) fail("BUSY");
      activeRooms.add(snapshot.roomKey);
      const controller = new AbortController();
      let timer;
      try {
        const selection = await settings(), apiKey = await credentials(selection);
        await validateCurrent(binding, snapshot);
        const digest = await fingerprint(snapshot, cryptoApi);
        try {
          if (await memoryStore.hasExtraction(snapshot.roomKey, digest)) {
            return { reason: "duplicate", added: 0, room: await memoryStore.get(snapshot.roomKey) };
          }
        } catch { fail("STORAGE"); }
        let room;
        try { room = await memoryStore.get(snapshot.roomKey); } catch { fail("STORAGE"); }
        if (room.items.length >= Memory.MAX_ITEMS || [...room.items.map(item => item.text).join("\n\n")].length >= Memory.TEXT_LIMIT) fail("CAPACITY");
        const entry = { binding, snapshot, fingerprint: digest, settings: selection, apiKey,
          createdAt: now(), committing: false };
        timer = setTimeout(() => controller.abort(), requestTimeoutMs);
        let response;
        try {
          response = await bounded(client.extract({ providerId: selection.providerId, modelId: selection.modelId, apiKey,
            messages: snapshot.messages.map(({ messageId, role, text }) => ({ messageId, role, text })),
            memories: room.items.map(({ text, category, pinned, reviewStatus }) => ({ text, category, pinned, reviewStatus })),
            signal: controller.signal }), requestTimeoutMs, "TIMEOUT");
        } catch (error) { if (controller.signal.aborted || error?.code === "TIMEOUT") fail("TIMEOUT"); fail("API"); }
        clearTimeout(timer);
        entry.patches = candidatePatches(response, snapshot);
        if (Object.hasOwn(response, "topic")) {
          // Revalidate metadata independently of the API transport. It cannot supply memory IDs or flags.
          let metadata;
          try { metadata = Api.normalizeResult(response, snapshot.messages); } catch { fail("DATA"); }
          entry.overview = { keywords: metadata.candidates.map(candidate => candidate.keywords),
            topic: metadata.topic, snapshot, analyzedAt: now() };
        }
        await readyEntry(entry);
        const token = cryptoApi.randomUUID();
        pending.set(token, entry);
        return { reason: "prepared", token, count: entry.patches.length };
      } finally { clearTimeout(timer); controller.abort(); activeRooms.delete(snapshot.roomKey); }
    }
    async function commit(token, sender) {
      const binding = senderIdentity(sender);
      cleanup();
      const entry = pending.get(token);
      if (!entry || entry.committing) fail("EXPIRED");
      if (!sameSender(binding, entry.binding)) fail("SENDER");
      entry.committing = true;
      try {
        await readyEntry(entry);
        try {
          return await memoryStore.applyExtraction(entry.snapshot.roomKey,
            { fingerprint: entry.fingerprint, patches: entry.patches,
              ...(entry.overview ? { overview: entry.overview } : {}) }, () => readyEntry(entry));
        } catch (error) {
          if (error instanceof ExtractionError) throw error;
          if (/100|12,000|12000|한도/.test(String(error?.message))) fail("CAPACITY");
          fail("STORAGE");
        }
      } finally { pending.delete(token); }
    }
    function cancel(token, sender) {
      const binding = senderIdentity(sender), entry = pending.get(token);
      if (entry && !sameSender(binding, entry.binding)) fail("SENDER");
      if (entry?.committing) fail("BUSY");
      pending.delete(token);
      return { cancelled: true };
    }
    async function handle(message, sender) {
      senderIdentity(sender);
      if (message.type === "ZETA_MEMORY_EXTRACTION_STATUS") return { settings: await settings() };
      if (message.type === "ZETA_MEMORY_EXTRACT") return prepare(message.snapshot, sender);
      if (message.type === "ZETA_MEMORY_EXTRACT_COMMIT") return commit(message.token, sender);
      if (message.type === "ZETA_MEMORY_EXTRACT_CANCEL") return cancel(message.token, sender);
      fail("DATA");
    }
    return Object.freeze({ handle });
  }
  return Object.freeze({ TYPES, TTL_MS, normalizeSnapshot, fingerprint, candidatePatches, createService, safeError });
});
