/* A single writer per service worker; every operation reloads the current room. */
(function (root, factory) {
  const core = typeof module === "object" && module.exports
    ? require("./memory-core.js") : root.ZetaMemoryCore;
  const api = factory(core);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaMemoryStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core) {
  "use strict";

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
        if (result.changed) await storage.set({ [Core.storageKey(roomKey)]: result.room });
        return result;
      });
    }

    return Object.freeze({
      get: async roomKey => enqueue(roomKey, () => loadRoom(roomKey)),
      mutate: (roomKey, operation) => change(roomKey, operation, false),
      applyAutomatic: (roomKey, patch) => change(roomKey, patch, true)
    });
  }

  return Object.freeze({ createStore });
});
