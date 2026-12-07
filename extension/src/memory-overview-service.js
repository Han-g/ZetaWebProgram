/* Read-only popup route. Resolves the live room; never reads credentials or calls AI. */
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("./core.js") : root.ZetaProbeCore);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaMemoryOverviewService = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Probe) {
  "use strict";
  const TYPE = "ZETA_MEMORY_OVERVIEW_ACTIVE";
  function roomFromUrl(value) {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port
      || !(url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io"))) throw new Error("제타 채팅방을 열어 주세요.");
    const room = Probe.parseRoom(url.href);
    if (!room.id) throw new Error("기억을 확인할 제타 채팅방을 열어 주세요.");
    return `${url.origin}:${room.id}`;
  }
  function topicStatus(topic, live) {
    if (!topic || !live || !Array.isArray(live.messages)) return "unverified";
    const byId = new Map(live.messages.map(item => [item.messageId, item]));
    let missing = false;
    for (const source of topic.sourceMessages) {
      const item = byId.get(source.messageId);
      if (!item) { missing = true; continue; }
      if (item.hash !== source.hash || item.variantKey !== source.variantKey) return "changed";
      if (item.stableId !== true) missing = true;
    }
    const last = live.messages.at(-1), target = topic.sourceTarget;
    if (last && (last.messageId !== target.messageId || last.role !== "assistant")) return "different_target";
    if (missing || !last) return "unverified";
    return "current";
  }
  function createService({ chromeApi = globalThis.chrome, memoryStore, timeoutMs = 3000 } = {}) {
    async function bounded(promise) {
      let timer;
      try { return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("채팅방 연결을 확인하지 못했습니다. 잠시 후 새로 확인해 주세요.")), timeoutMs);
      })]); } finally { clearTimeout(timer); }
    }
    async function active() {
      const [tab] = await bounded(chromeApi.tabs.query({ active: true, currentWindow: true }));
      if (!Number.isSafeInteger(tab?.id) || tab.id < 0) throw new Error("현재 제타 채팅방 탭을 확인하지 못했습니다.");
      return tab.id;
    }
    async function room(tabId) {
      let result;
      try { result = await bounded(chromeApi.tabs.sendMessage(tabId, { type: "ZETA_CHARACTER_SCREEN_CONTEXT" }, { frameId: 0 })); }
      catch { throw new Error("현재 탭과 연결되지 않았습니다. 제타 채팅방을 열고 새로 확인해 주세요."); }
      return roomFromUrl(result?.sourceUrl);
    }
    async function read(sender) {
      if (sender?.id !== chromeApi.runtime.id || sender.url !== chromeApi.runtime.getURL("popup.html") || sender.tab) {
        throw new Error("확장 프로그램 팝업에서만 기억 요약을 조회할 수 있습니다.");
      }
      const tabId = await active(), roomKey = await room(tabId);
      const saved = await memoryStore.getOverview(roomKey);
      let live = null;
      if (saved.overview.lastAnalyzedTopic) {
        try { live = await bounded(chromeApi.tabs.sendMessage(tabId, { type: "ZETA_MEMORY_OVERVIEW_SOURCE", roomKey })); }
        catch { /* A stored summary remains readable when source rows are not available. */ }
      }
      if (await active() !== tabId || await room(tabId) !== roomKey) {
        throw new Error("확인 중 채팅방이 바뀌었습니다. 새로 확인해 주세요.");
      }
      return { ...saved, context: { tabId, roomKey },
        topicStatus: topicStatus(saved.overview.lastAnalyzedTopic, live?.roomKey === roomKey ? live : null) };
    }
    return Object.freeze({ read });
  }
  return Object.freeze({ TYPE, createService, roomFromUrl, topicStatus });
});
