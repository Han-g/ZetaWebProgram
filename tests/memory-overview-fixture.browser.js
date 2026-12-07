"use strict";
(() => {
  const roomKey = "https://zeta-ai.io:popup-fixture", tabId = 1, extensionId = "offline-popup-fixture";
  const copy = value => structuredClone(value), values = {}, changes = new Set();
  let serial = 0, fetchCalls = 0, requestCount = 0;
  const event = () => ({ addListener() {}, removeListener() {} });
  const storage = {
    async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, copy(values[key])])); },
    async set(next) {
      const update = {};
      for (const [key, value] of Object.entries(next)) {
        update[key] = { oldValue: copy(values[key]), newValue: copy(value) }; values[key] = copy(value);
      }
      for (const listener of changes) listener(update, "local");
    }
  };
  const store = ZetaMemoryStore.createStore({ storage, idFactory: () => `fixture-memory-${++serial}` });
  const messages = [
    { messageId: "user-fixture", role: "user", text: "다현과 다음 만남을 정한다.", version: 1, variantKey: null },
    { messageId: "assistant-fixture", role: "assistant", text: "다현은 불을 무서워한다. 내일 오후 세 시에 도서관에서 만나자.", version: 1, variantKey: null }
  ].map(message => ({ ...message, hash: ZetaProbeCore.hashText(message.text) }));
  const last = messages.at(-1), target = { messageId: last.messageId, version: last.version, hash: last.hash, variantKey: null };
  const snapshot = { roomKey, observationId: "popup-fixture-observation", messages, target };
  const source = { roomKey, ...target, observationId: snapshot.observationId };
  let pinnedBefore, ready, service;
  const chromeMock = {
    storage: { local: storage, onChanged: { addListener: listener => changes.add(listener), removeListener: listener => changes.delete(listener) } },
    runtime: { id: extensionId, getURL: page => `chrome-extension://${extensionId}/${page}`,
      async sendMessage(message) {
        if (message.type !== "ZETA_MEMORY_OVERVIEW_ACTIVE") return { ok: false, error: "오프라인 테스트에서는 기억 조회만 실행합니다." };
        requestCount++;
        try { await ready; return { ok: true, ...await service.read({ id: extensionId, url: this.getURL("popup.html") }) }; }
        catch (error) { return { ok: false, error: error.message }; }
      }, async openOptionsPage() { throw new Error("Options are unavailable in the fixture"); } },
    tabs: { onActivated: event(), onUpdated: event(), async query() { return [{ id: tabId }]; },
      async sendMessage(_tab, message) {
        if (message.type === "ZETA_CHARACTER_SCREEN_CONTEXT") return { sourceUrl: "https://zeta-ai.io/ko/rooms/popup-fixture" };
        if (message.type === "ZETA_MEMORY_OVERVIEW_SOURCE") return { roomKey, messages: messages.map(message => ({ ...message, stableId: true })) };
        return { ok: false, error: "실제 제타 패널은 이 테스트에서 열지 않습니다." };
      } }
  };
  globalThis.chrome = chromeMock;
  globalThis.fetch = async () => { fetchCalls++; throw new Error("External network is forbidden in this fixture"); };
  service = ZetaMemoryOverviewService.createService({ chromeApi: chromeMock, memoryStore: store });
  ready = (async () => {
    const pinned = await store.mutate(roomKey, { type: "add", text: "다현은 불을 무서워한다.", category: "character", source: null, pinned: true, reviewStatus: "accepted" });
    pinnedBefore = copy(pinned.room.items[0]);
    await store.mutate(roomKey, { type: "add", text: "다현과 나는 오래된 친구다.", category: "relationship", source: null, pinned: false, reviewStatus: "accepted" });
    const patches = [
      { text: "다현은 불을 무서워한다.", category: "character", source },
      { text: "내일 오후 세 시에 도서관에서 만나자.", category: "promise", source }
    ];
    await store.applyExtraction(roomKey, { fingerprint: "a".repeat(64), patches, overview: {
      keywords: [["다현", "불"], ["도서관", "내일", "오후 세 시"]],
      topic: { text: "다현의 두려움과 다음 도서관 만남에 대한 대화", keywords: ["다현", "도서관", "만남"], evidence: [{ messageId: last.messageId, quote: last.text }] },
      snapshot, analyzedAt: Date.now()
    } });
  })();
  window.addEventListener("load", async () => {
    const results = [], status = document.getElementById("fixture-status");
    const text = id => document.getElementById(id).textContent;
    const assert = (condition, message) => { if (!condition) throw new Error(message); };
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function until(predicate) {
      const started = Date.now();
      while (Date.now() - started < 6000) { if (predicate()) return; await wait(30); }
      throw new Error("팝업 표시 대기 시간 초과");
    }
    async function check(name, run) {
      try { await run(); results.push({ name, ok: true }); }
      catch (error) { results.push({ name, ok: false, error: error.message }); }
      status.textContent = `${results.filter(item => item.ok).length}/${results.length} 통과 · 오프라인 팝업 테스트`;
    }
    await check("실제 저장소 → 조회 서비스 → 팝업 주제·개수 표시", async () => {
      await ready; await until(() => !document.getElementById("memory-overview").hidden);
      assert(text("memory-topic-text").includes("도서관 만남"), "분석 주제 누락");
      assert(text("memory-overview-counts").includes("저장 3개 · 채택 2개 · 검토 대기 1개"), "기억 상태 개수 오류");
      assert(text("memory-overview-counts").includes("고정 1개"), "고정 개수 오류");
      assert(text("memory-topic-status").includes("일치합니다"), "출처 일치 확인 누락");
    });
    await check("키워드 클릭으로 연결된 실제 기억만 표시", async () => {
      const keyword = [...document.querySelectorAll("#memory-overview-keywords button")].find(button => button.textContent.startsWith("도서관"));
      assert(keyword, "도서관 키워드 없음"); keyword.click();
      assert(document.querySelectorAll("#memory-overview-items article").length === 1, "키워드 필터 오류");
      assert(text("memory-overview-items").includes("도서관에서 만나자"), "연결된 기억 오류");
    });
    await check("출처 메시지 ID·관찰 버전 확인", async () => {
      const detail = document.querySelector("#memory-overview-items details"); detail.open = true;
      assert(detail.textContent.includes("assistant-fixture") && detail.textContent.includes("관찰 버전: 1"), "출처 정보 누락");
      detail.open = false;
    });
    await check("키워드 없는 기존 기억도 그대로 표시", async () => {
      [...document.querySelectorAll("#memory-overview-keywords button")].find(button => button.textContent === "전체").click();
      assert(document.querySelectorAll("#memory-overview-items article").length === 3, "전체 기억 개수 오류");
      assert(text("memory-overview-items").includes("오래된 친구다"), "기존 기억 숨겨짐");
    });
    await check("저장 변경 후 팝업 자동 갱신", async () => {
      const before = requestCount;
      const result = await store.mutate(roomKey, { type: "add", text: "지금은 도서관 앞에 있다.", category: "situation", source: null, pinned: false });
      await until(() => text("memory-overview-counts").includes("저장 4개"));
      assert(requestCount > before && text("memory-overview-items").includes("도서관 앞"), "저장 변경 미반영");
      const added = result.room.items.at(-1);
      await store.mutate(roomKey, { type: "delete", id: added.id, expectedRevision: added.revision });
      await until(() => text("memory-overview-counts").includes("저장 3개"));
    });
    await check("기존 고정 기억 전체 필드 유지·외부 API 호출 없음", async () => {
      const stored = await store.get(roomKey), pinned = stored.items.find(item => item.id === pinnedBefore.id);
      assert(pinned && Object.keys(pinned).length === Object.keys(pinnedBefore).length
        && Object.keys(pinnedBefore).every(key => JSON.stringify(pinned[key]) === JSON.stringify(pinnedBefore[key])), "고정 기억의 필드 변경됨");
      assert(fetchCalls === 0, "외부 API 호출 발생");
    });
    const passed = results.filter(item => item.ok).length;
    status.textContent = `${passed}/${results.length} 통과 · 외부 API 0회 · 테스트 데이터`;
    if (passed !== results.length) status.textContent += " · " + results.filter(item => !item.ok).map(item => item.error).join(" / ");
    document.title = passed === results.length ? "기억 팝업 통합 테스트 · 모두 통과" : "기억 팝업 통합 테스트 · 실패";
    globalThis.__memoryOverviewFixtureResults = results;
  });
})();
