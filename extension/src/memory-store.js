/* A single writer per service worker; every operation reloads the current room. */
(function (root, factory) {
  const core = typeof module === "object" && module.exports
    ? require("./memory-core.js") : root.ZetaMemoryCore;
  const overview = typeof module === "object" && module.exports
    ? require("./memory-overview-core.js") : root.ZetaMemoryOverviewCore;
  const transfer = typeof module === "object" && module.exports
    ? require("./memory-transfer-core.js") : root.ZetaMemoryTransferCore;
  const api = factory(core, overview, transfer);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaMemoryStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core, Overview, Transfer) {
  "use strict";

  // Kept separately from v3 memories so existing manual edits and migrations
  // preserve every memory field. Both records are written in one storage.set.
  const EXTRACTION_PREFIX = "zetaProbe.memoryExtractionLedger.v1.";
  const MAX_EXTRACTIONS = 1000;
  const extractionKey = roomKey => {
    Core.storageKey(roomKey); // Reuse the core's room-key validation.
    return EXTRACTION_PREFIX + encodeURIComponent(roomKey);
  };
  function fingerprintOf(value) {
    if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) {
      throw new Error("추출 작업의 식별자가 올바르지 않습니다.");
    }
    return value;
  }

  function createStore({ storage, now = () => Date.now(), idFactory } = {}) {
    if (!storage || typeof storage.get !== "function" || typeof storage.set !== "function"
      || typeof now !== "function" || (idFactory !== undefined && typeof idFactory !== "function")) {
      throw new Error("기억 저장소 설정을 확인해 주세요.");
    }
    const queues = new Map();
    const options = () => ({ now: now(), ...(idFactory ? { idFactory } : {}) });

    function enqueue(roomKey, operation) {
      // Validate before allocating a queue, including malformed or oversized room keys.
      const key = Core.storageKey(roomKey);
      const previous = queues.get(key) || Promise.resolve();
      const pending = previous.catch(() => {}).then(operation);
      queues.set(key, pending);
      const cleanup = () => { if (queues.get(key) === pending) queues.delete(key); };
      pending.then(cleanup, cleanup);
      return pending;
    }

    async function loadRoom(roomKey) {
      const key = Core.storageKey(roomKey), previousKey = Core.previousStorageKey(roomKey);
      const legacyKey = Core.legacyStorageKey(roomKey);
      const values = await storage.get([key, previousKey, legacyKey]);
      if (values[key] !== undefined) return Core.normalizeRoom(values[key], roomKey);
      // An existing but malformed newer document must never fall back to older data.
      if (values[previousKey] === undefined && values[legacyKey] === undefined) return Core.emptyRoom(roomKey);
      const migrated = values[previousKey] !== undefined
        ? Core.migrateV2(values[previousKey], roomKey)
        : Core.migrateLegacy(values[legacyKey], roomKey, options());
      // Keep both older keys intact. A failed migration write must not report success.
      await storage.set({ [key]: migrated });
      return migrated;
    }

    async function change(roomKey, operation, automatic) {
      // Snapshot the request now, before another queued operation can run.
      const input = JSON.parse(JSON.stringify(operation));
      return enqueue(roomKey, async () => {
        const current = await loadRoom(roomKey);
        const result = automatic
          ? Core.applyAutomatic(current, input, options())
          : Core.applyManual(current, input, options());
        if (result.changed) {
          const metadataKey = Overview.storageKey(roomKey);
          const metadata = (await storage.get(metadataKey))[metadataKey];
          const values = { [Core.storageKey(roomKey)]: result.room };
          if (metadata !== undefined) values[metadataKey] = Overview.afterMutation(metadata, current, result.room);
          await storage.set(values);
        }
        return result;
      });
    }

    async function readExtractions(roomKey) {
      const saved = await storage.get(extractionKey(roomKey));
      const value = saved[extractionKey(roomKey)];
      if (value === undefined) return { schemaVersion: 1, roomKey, entries: [] };
      if (!value || value.schemaVersion !== 1 || value.roomKey !== roomKey
        || !Array.isArray(value.entries) || value.entries.length > MAX_EXTRACTIONS) {
        throw new Error("추출 처리 이력을 읽지 못했습니다. 기존 기억과 이력을 보존했습니다.");
      }
      const seen = new Set();
      for (const item of value.entries) {
        fingerprintOf(item?.fingerprint);
        if (!Number.isSafeInteger(item.at) || item.at < 0 || seen.has(item.fingerprint)) {
          throw new Error("추출 처리 이력이 올바르지 않습니다. 기존 기억과 이력을 보존했습니다.");
        }
        seen.add(item.fingerprint);
      }
      return { schemaVersion: 1, roomKey,
        entries: value.entries.map(item => ({ fingerprint: item.fingerprint, at: item.at })) };
    }

    async function hasExtraction(roomKey, fingerprint) {
      fingerprintOf(fingerprint);
      return enqueue(roomKey, async () => (await readExtractions(roomKey)).entries
        .some(item => item.fingerprint === fingerprint));
    }

    async function applyExtraction(roomKey, batch, guard = async () => true) {
      const fingerprint = fingerprintOf(batch?.fingerprint);
      if (!Array.isArray(batch?.patches) || batch.patches.length > 8 || typeof guard !== "function") {
        throw new Error("추출 결과는 한 번에 8개 이하의 기억 후보여야 합니다.");
      }
      const patches = JSON.parse(JSON.stringify(batch.patches));
      const overviewInput = batch.overview === undefined ? undefined : JSON.parse(JSON.stringify(batch.overview));
      for (const patch of patches) {
        if (!patch || Array.isArray(patch) || typeof patch !== "object"
          || Object.keys(patch).length !== 3
          || !["text", "category", "source"].every(key => Object.hasOwn(patch, key))) {
          throw new Error("자동 추출 결과로 기존 기억의 고정·검토 상태를 변경할 수 없습니다.");
        }
      }
      return enqueue(roomKey, async () => {
        const current = await loadRoom(roomKey);
        const ledger = await readExtractions(roomKey);
        if (ledger.entries.some(item => item.fingerprint === fingerprint)) {
          return { room: current, changed: false, added: 0, reason: "duplicate" };
        }
        let next = current, added = 0;
        // Validate the entire batch before writing any of it. In particular,
        // capacity failures cannot leave half a batch or a false success marker.
        for (const patch of patches) {
          const result = Core.applyAutomatic(next, patch, options());
          next = result.room;
          if (result.changed) added++;
        }
        const at = now();
        if (!Number.isSafeInteger(at) || at < 0) throw new Error("추출 저장 시각이 올바르지 않습니다.");
        const entries = [...ledger.entries, { fingerprint, at }].slice(-MAX_EXTRACTIONS);
        const values = { [Core.storageKey(roomKey)]: next,
          [extractionKey(roomKey)]: { schemaVersion: 1, roomKey, entries } };
        if (overviewInput !== undefined) {
          const metadataKey = Overview.storageKey(roomKey);
          const previous = (await storage.get(metadataKey))[metadataKey];
          values[metadataKey] = Overview.applyExtraction(previous, next, patches, overviewInput);
        }
        // This runs after the queue's latest-read/protection checks, immediately
        // before storage. A response from an edited or departed room is discarded.
        if (await guard() !== true) throw new Error("추출 중 대화나 설정이 바뀌었습니다. 이전 결과를 저장하지 않았습니다.");
        await storage.set(values);
        return { room: next, changed: added > 0, added, reason: added ? "saved" : "empty" };
      });
    }

    async function readTransferState(roomKey) {
      const room = await loadRoom(roomKey), key = Overview.storageKey(roomKey);
      const stored = await storage.get(key);
      return { room, overview: Overview.normalize(stored[key], room) };
    }
    async function previewImport(roomKey, value) {
      const backup = Transfer.normalizeBackup(value, roomKey);
      return enqueue(roomKey, async () => {
        const current = await readTransferState(roomKey), plan = Transfer.planImport(current, backup);
        return { summary: plan.summary, expectedSnapshot: Transfer.snapshot(current) };
      });
    }
    async function importBackup(roomKey, value, expectedSnapshot, guard = async () => true) {
      const backup = Transfer.normalizeBackup(value, roomKey);
      if (typeof expectedSnapshot !== "string" || expectedSnapshot.length > Transfer.MAX_FILE_BYTES || typeof guard !== "function") {
        throw new Transfer.TransferError("기억 파일의 미리보기를 다시 확인한 뒤 적용해 주세요.");
      }
      return enqueue(roomKey, async () => {
        const current = await readTransferState(roomKey);
        if (Transfer.snapshot(current) !== expectedSnapshot) {
          throw new Transfer.TransferError("미리보기 이후 기억이나 분석 주제가 변경되었습니다. 다시 미리보기한 뒤 적용해 주세요.");
        }
        const plan = Transfer.planImport(current, backup);
        if (await guard() !== true) throw new Transfer.TransferError("채팅방이나 파일이 바뀌어 기억을 불러오지 않았습니다.");
        if (plan.changed) {
          await storage.set({ [Core.storageKey(roomKey)]: plan.room, [Overview.storageKey(roomKey)]: plan.overview });
        }
        return plan;
      });
    }
    return Object.freeze({
      get: async roomKey => enqueue(roomKey, () => loadRoom(roomKey)),
      getOverview: async roomKey => enqueue(roomKey, async () => {
        const room = await loadRoom(roomKey), key = Overview.storageKey(roomKey);
        const saved = await storage.get(key);
        return { room, overview: Overview.normalize(saved[key], room) };
      }),
      mutate: (roomKey, operation) => change(roomKey, operation, false),
      applyAutomatic: (roomKey, patch) => change(roomKey, patch, true),
      hasExtraction, applyExtraction, previewImport, importBackup
    });
  }

  return Object.freeze({ createStore, extractionKey, MAX_EXTRACTIONS });
});
