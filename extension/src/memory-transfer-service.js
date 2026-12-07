/* Current-room file transfer only. No credentials, network clients or automatic AI calls. */
(function (root, factory) {
  const common = typeof module === "object" && module.exports;
  const api = factory(common ? require("./memory-transfer-core.js") : root.ZetaMemoryTransferCore,
    common ? require("./export-core.js") : root.ZetaExportCore,
    common ? require("./core.js") : root.ZetaProbeCore,
    common ? require("./history-core.js") : root.ZetaHistoryCore);
  if (common) module.exports = api;
  else root.ZetaMemoryTransferService = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Transfer, Export, Probe, History) {
  "use strict";
  const TYPES = Object.freeze(["ZETA_MEMORY_BACKUP_EXPORT", "ZETA_MEMORY_IMPORT_PREVIEW", "ZETA_MEMORY_IMPORT_APPLY",
    "ZETA_MEMORY_CONTEXT_BUILD", "ZETA_MEMORY_CONTEXT_VALIDATE", "ZETA_MEMORY_CONTEXT_EXPORT", "ZETA_HISTORY_EXPORT"]);
  const MESSAGES = Object.freeze({
    SENDER: "현재 제타 채팅방의 기억 영역에서 실행해 주세요.",
    CHANGED: "방 또는 저장된 기억·주제가 바뀌었습니다. 현재 방에서 자료를 다시 준비해 주세요.",
    DATA: "기억 파일 또는 전달 자료의 형식이 올바르지 않습니다. 기존 기억은 유지했습니다.",
    DOWNLOAD: "파일 다운로드를 시작하지 못했습니다. Chrome 다운로드 권한과 저장 위치를 확인해 주세요.",
    STORAGE: "기억 자료를 처리하지 못했습니다. 기존 기억과 선택한 파일을 확인한 뒤 다시 시도해 주세요."
  });
  class TransferServiceError extends Error {
    constructor(code) { super(MESSAGES[code]); this.code = code; }
  }
  const fail = code => { throw new TransferServiceError(code); };
  function safeError(error) {
    if (error instanceof TransferServiceError) return { code: error.code, message: MESSAGES[error.code] };
    if (Transfer.TransferError && error instanceof Transfer.TransferError) return Transfer.safeError(error);
    return { code: "STORAGE", message: MESSAGES.STORAGE };
  }
  function contextOptions(value) {
    if (!value || Array.isArray(value) || typeof value !== "object"
      || Object.keys(value).some(key => !["includePending", "includeTopic", "taskText"].includes(key))
      || typeof value.includePending !== "boolean" || typeof value.includeTopic !== "boolean"
      || typeof value.taskText !== "string" || [...value.taskText].length > 6000) fail("DATA");
    return { includePending: value.includePending, includeTopic: value.includeTopic, taskText: value.taskText };
  }
  function createService({ chromeApi = globalThis.chrome, memoryStore, now = Date.now, validationTimeoutMs = 3000 } = {}) {
    async function bounded(promise) {
      let timer;
      try { return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new TransferServiceError("CHANGED")), validationTimeoutMs);
      })]); } finally { clearTimeout(timer); }
    }
    function bindingFor(message, sender) {
      if (!TYPES.includes(message?.type) || !Export.allowedSender(sender, chromeApi.runtime.id)
        || sender.tab.id < 0 || sender.frameId < 0) fail("SENDER");
      const url = new URL(sender.url);
      if (url.username || url.password || url.port || typeof message.roomKey !== "string" || message.roomKey.length > 2048
        || typeof message.observationId !== "string" || !message.observationId || message.observationId.length > 256) fail("SENDER");
      return { tabId: sender.tab.id, frameId: sender.frameId,
        documentId: typeof sender.documentId === "string" ? sender.documentId : undefined,
        roomKey: message.roomKey, observationId: message.observationId };
    }
    async function validateCurrent(binding) {
      try {
        const top = await bounded(chromeApi.tabs.sendMessage(binding.tabId,
          { type: "ZETA_CHARACTER_SCREEN_CONTEXT" }, { frameId: 0 }));
        const url = new URL(top?.sourceUrl), room = Probe.parseRoom(url.href);
        if (url.protocol !== "https:" || url.username || url.password || url.port
          || !(url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io"))
          || !room.id || `${url.origin}:${room.id}` !== binding.roomKey) fail("CHANGED");
        const live = await bounded(chromeApi.tabs.sendMessage(binding.tabId,
          { type: "ZETA_MEMORY_TRANSFER_CURRENT" }, { frameId: binding.frameId,
            ...(binding.documentId ? { documentId: binding.documentId } : {}) }));
        if (live?.roomKey !== binding.roomKey || live?.observationId !== binding.observationId) fail("CHANGED");
        return true;
      } catch { fail("CHANGED"); }
    }
    function assertSnapshot(saved, expected) {
      if (typeof expected !== "string" || expected.length > Transfer.MAX_FILE_BYTES
        || Transfer.snapshot(saved) !== expected) fail("CHANGED");
    }
    async function download(document, prefix, binding, guard, maxBytes = Transfer.MAX_FILE_BYTES) {
      const json = JSON.stringify(document, null, 2);
      if (new TextEncoder().encode(json).byteLength > maxBytes) fail("DATA");
      let settings;
      try {
        const stored = await chromeApi.storage.local.get(Export.SETTINGS_KEY);
        settings = Export.normalizeSettings(stored[Export.SETTINGS_KEY] ?? Export.DEFAULT_SETTINGS);
      } catch { fail("DOWNLOAD"); }
      await validateCurrent(binding);
      // Frame checks are asynchronous; confirm the saved state after those checks
      // so a topic-only update during validation cannot export an older preview.
      await guard();
      const date = new Date(now());
      if (!Number.isFinite(date.getTime())) fail("DATA");
      const filename = `${settings.folder}/${prefix}-${date.toISOString().replace(/[:.]/g, "-")}.json`;
      let id;
      try { id = await chromeApi.downloads.download({
        url: `data:application/json;charset=utf-8,${encodeURIComponent(json)}`, filename,
        saveAs: settings.saveAs, conflictAction: "uniquify"
      }); } catch { fail("DOWNLOAD"); }
      if (!Number.isSafeInteger(id) || id < 0) fail("DOWNLOAD");
      return { download: { id, state: "in_progress", filename, error: null } };
    }
    async function handle(value, sender) {
      const binding = bindingFor(value, sender);
      // Whitelist and snapshot caller-controlled inputs before any async boundary.
      const type = value.type, text = value.text, expectedSnapshot = value.expectedSnapshot;
      const expected = value.sourceSignature;
      const options = ["ZETA_MEMORY_CONTEXT_BUILD", "ZETA_MEMORY_CONTEXT_EXPORT"].includes(type)
        ? contextOptions(value.options) : null;
      const exportedAt = value.exportedAt;
      const collectionId = value.collectionId;
      await validateCurrent(binding);
      if (type === "ZETA_HISTORY_EXPORT") {
        if (typeof collectionId !== "string" || !collectionId || collectionId.length > 128) fail("DATA");
        const identity = { roomKey: binding.roomKey, observationId: binding.observationId, collectionId };
        const target = { frameId: binding.frameId, ...(binding.documentId ? { documentId: binding.documentId } : {}) };
        const response = await bounded(chromeApi.tabs.sendMessage(binding.tabId, { type: "ZETA_HISTORY_ARCHIVE_GET", ...identity }, target));
        let archive;
        try { archive = History.normalizeArchive(response?.archive); } catch { fail("DATA"); }
        if (response?.ok !== true || Object.entries(identity).some(([key, item]) => archive[key] !== item)) fail("CHANGED");
        return download(archive, archive.completeness.status === "complete" ? "zeta-chat-archive" : "zeta-chat-partial", binding,
          async () => {
            const result = await bounded(chromeApi.tabs.sendMessage(binding.tabId,
              { type: "ZETA_HISTORY_ARCHIVE_VALIDATE", ...identity }, target));
            if (result?.valid !== true) fail("CHANGED");
          }, History.MAX_ARCHIVE_BYTES);
      }
      if (type === "ZETA_MEMORY_IMPORT_PREVIEW" || type === "ZETA_MEMORY_IMPORT_APPLY") {
        const backup = Transfer.parseBackup(text, binding.roomKey);
        if (type === "ZETA_MEMORY_IMPORT_PREVIEW") {
          const result = await memoryStore.previewImport(binding.roomKey, backup);
          await validateCurrent(binding); return result;
        }
        return memoryStore.importBackup(binding.roomKey, backup, expectedSnapshot, () => validateCurrent(binding));
      }
      const saved = await memoryStore.getOverview(binding.roomKey);
      if (type === "ZETA_MEMORY_CONTEXT_VALIDATE") {
        assertSnapshot(saved, expected);
        await validateCurrent(binding);
        assertSnapshot(await memoryStore.getOverview(binding.roomKey), expected);
        return { valid: true };
      }
      if (type === "ZETA_MEMORY_CONTEXT_BUILD") {
        const result = Transfer.buildContext({ ...saved, ...options }, { now: now() });
        await validateCurrent(binding);
        assertSnapshot(await memoryStore.getOverview(binding.roomKey), Transfer.snapshot(saved));
        return { ...result, sourceSignature: Transfer.snapshot(saved) };
      }
      if (type === "ZETA_MEMORY_CONTEXT_EXPORT") {
        assertSnapshot(saved, expected);
        const at = typeof exportedAt === "string" ? Date.parse(exportedAt) : NaN;
        if (!Number.isFinite(at)) fail("DATA");
        const result = Transfer.buildContext({ ...saved, ...options }, { now: at });
        return download(result.document, "zeta-memory-context", binding,
          async () => assertSnapshot(await memoryStore.getOverview(binding.roomKey), expected));
      }
      const backup = Transfer.createBackup(saved, {
        now: now(), extensionVersion: chromeApi.runtime.getManifest().version
      });
      return download(backup, "zeta-memory-backup", binding, async () => {});
    }
    return Object.freeze({ handle });
  }
  return Object.freeze({ TYPES, createService, safeError, TransferServiceError });
});
