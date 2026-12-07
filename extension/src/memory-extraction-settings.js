/* Service-worker settings store; serializes changes without touching image settings or keys. */
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports
    ? require("./memory-extraction-core.js") : root.ZetaMemoryExtractionCore);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaMemoryExtractionSettings = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core) {
  "use strict";
  function createStore({ storage } = {}) {
    if (!storage?.get || !storage?.set) throw new Error("기억 추출 설정 저장소를 사용할 수 없습니다.");
    let tail = Promise.resolve();
    function enqueue(work) {
      const task = tail.then(work); tail = task.catch(() => {}); return task;
    }
    async function read() {
      let stored;
      try { stored = await storage.get(Core.SETTINGS_KEY); }
      catch { throw new Error("기억 추출 설정을 읽지 못했습니다."); }
      return Core.normalizeSettings(stored[Core.SETTINGS_KEY] === undefined ? Core.DEFAULT_SETTINGS : stored[Core.SETTINGS_KEY]);
    }
    function save(value, expectedRevision) {
      const draft = Core.normalizeSettings(value);
      if (draft.revision !== expectedRevision || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new Error("기억 추출 설정의 변경 차수를 확인해 주세요.");
      }
      return enqueue(async () => {
        const current = await read();
        if (current.revision !== expectedRevision) throw new Error("다른 화면에서 기억 추출 설정을 바꿨습니다. 저장된 설정을 다시 불러와 주세요.");
        if (current.revision === Number.MAX_SAFE_INTEGER) throw new Error("설정 변경 차수 한도에 도달했습니다.");
        const next = { ...draft, revision: current.revision + 1 };
        try { await storage.set({ [Core.SETTINGS_KEY]: next }); }
        catch { throw new Error("기억 추출 설정을 저장하지 못했습니다."); }
        return next;
      });
    }
    return Object.freeze({ get: () => enqueue(read), save });
  }
  return Object.freeze({ createStore });
});
