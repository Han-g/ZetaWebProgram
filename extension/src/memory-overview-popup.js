/* Read-only popup projection. Opening this UI never starts AI extraction. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.ZetaMemoryOverviewPopup = api;
    if (root.document?.getElementById("memory-overview") && root.chrome?.runtime) {
      api.createController({ document: root.document, chromeApi: root.chrome });
    }
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const CATEGORIES = { character: "인물 설정", relationship: "관계", event: "사건", promise: "약속", situation: "현재 상황", uncategorized: "분류 필요" };
  const REVIEWS = { accepted: "채택", pending: "검토 대기", needs_review: "재검토 필요", rejected: "거절" };
  const text = value => typeof value === "string" ? value : "";
  function project(response) {
    if (response?.ok !== true || !response.room || !Array.isArray(response.room.items)
      || !response.context || response.context.roomKey !== response.room.roomKey) throw new Error("저장된 기억의 방 정보를 확인하지 못했습니다.");
    const room = response.room, overview = response.overview;
    const items = room.items.slice(0, 100), byId = new Map(items.map(item => [item.id, item]));
    const keywordEntries = overview?.roomKey === room.roomKey && Array.isArray(overview.memoryKeywords) ? overview.memoryKeywords : [];
    const keywords = new Map();
    for (const entry of keywordEntries) {
      const item = byId.get(entry.memoryId);
      if (!item || item.reviewStatus === "rejected" || item.revision !== entry.memoryRevision || !Array.isArray(entry.keywords)) continue;
      for (const word of entry.keywords) {
        if (typeof word !== "string" || !word.trim() || [...word].length > 30) continue;
        if (!keywords.has(word)) keywords.set(word, new Set());
        keywords.get(word).add(item.id);
      }
    }
    const counts = { total: items.length, pinned: 0, accepted: 0, pending: 0, needs_review: 0, rejected: 0 };
    for (const item of items) { if (item.pinned) counts.pinned++; if (Object.hasOwn(REVIEWS, item.reviewStatus)) counts[item.reviewStatus]++; }
    return { roomKey: room.roomKey, items, keywords, counts, context: response.context,
      topic: overview?.roomKey === room.roomKey ? overview.lastAnalyzedTopic : null,
      topicStatus: response.topicStatus || "unverified" };
  }
  function createController({ document: doc, chromeApi, delay = setTimeout, cancelDelay = clearTimeout } = {}) {
    const byId = id => doc.getElementById(id), content = byId("memory-overview"), status = byId("memory-overview-status");
    const refresh = byId("memory-overview-refresh"), reviewFilter = byId("memory-review-filter");
    let model = null, sequence = 0, selectedKeyword = "", timer = null, disposed = false;
    const listeners = [];
    const element = (tag, value, className) => {
      const node = doc.createElement(tag); if (value !== undefined) node.textContent = value; if (className) node.className = className; return node;
    };
    function clear() { model = null; selectedKeyword = ""; content.hidden = true; }
    function renderItems() {
      const list = byId("memory-overview-items"); list.replaceChildren();
      const filter = reviewFilter.value || "visible", ids = selectedKeyword ? model.keywords.get(selectedKeyword) : null;
      const items = model.items.filter(item => (filter === "visible" ? item.reviewStatus !== "rejected" : item.reviewStatus === filter)
        && (!selectedKeyword || ids?.has(item.id))).slice().sort((a, b) => b.createdAt - a.createdAt);
      byId("memory-filter-status").textContent = `${selectedKeyword ? `‘${selectedKeyword}’ · ` : ""}${items.length}개 표시${filter === "visible" && model.counts.rejected ? " · 거절한 기억 제외" : ""}`;
      if (!items.length) list.append(element("p", model.items.length ? "선택한 조건에 맞는 기억이 없습니다." : "이 방에 저장된 기억이 없습니다.", "note"));
      for (const item of items) {
        const card = element("article", undefined, "memory-card");
        card.append(element("p", `${item.pinned ? "고정 · " : ""}${CATEGORIES[item.category] || "분류 필요"} · ${REVIEWS[item.reviewStatus] || "상태 확인 필요"}`, "memory-meta"), element("p", text(item.text)));
        const details = element("details"); details.append(element("summary", "출처 확인"));
        details.append(element("p", item.source
          ? `메시지 ID: ${text(item.source.messageId)}\n관찰 버전: ${item.source.version}\n${item.origin === "automatic" ? "자동 추출" : "사용자 저장"}`
          : "연결된 출처 메시지가 없는 기억입니다."));
        card.append(details); list.append(card);
      }
    }
    function renderKeywords() {
      const target = byId("memory-overview-keywords"); target.replaceChildren();
      if (selectedKeyword && !model.keywords.has(selectedKeyword)) selectedKeyword = "";
      function chip(label, value) {
        const node = element("button", label, "chip"); node.type = "button";
        node.setAttribute("aria-pressed", String(selectedKeyword === value));
        node.addEventListener("click", () => { selectedKeyword = value; renderKeywords(); renderItems(); }); target.append(node);
      }
      if (model.keywords.size) {
        chip("전체", "");
        for (const [word, ids] of model.keywords) chip(`${word} (${ids.size})`, word);
      }
      byId("memory-keywords-note").textContent = model.keywords.size
        ? "키워드를 누르면 연결된 기억을 볼 수 있습니다. 검토 상태를 함께 확인하세요."
        : "아직 저장된 키워드가 없습니다. 기존 기억은 아래에서 그대로 확인할 수 있습니다.";
    }
    function renderTopic() {
      const topic = model.topic, chips = byId("memory-topic-keywords"); chips.replaceChildren();
      byId("memory-topic-text").textContent = topic ? text(topic.text) : "아직 저장된 분석 주제가 없습니다.";
      byId("memory-topic-meta").textContent = topic
        ? `${new Date(topic.analyzedAt).toLocaleString("ko-KR")} · 분석한 메시지 ${topic.messageCount}개 기준` : "핵심 기억을 추출하면 분석 주제가 함께 저장됩니다.";
      if (topic && Array.isArray(topic.keywords)) for (const keyword of topic.keywords.slice(0, 5)) chips.append(element("span", text(keyword), "chip"));
      const labels = {
        current: "현재 읽힌 마지막 답변과 분석 대상이 일치합니다.",
        changed: "분석 뒤 대화 내용이 변경되었습니다. 이전 분석 주제입니다.",
        different_target: "현재 읽힌 마지막 답변과 분석 대상이 다릅니다. 이전 분석 주제입니다.",
        unverified: "현재 대화와의 일치 여부는 확인하지 못했습니다. 마지막으로 저장한 분석 결과입니다."
      };
      byId("memory-topic-status").textContent = topic ? labels[model.topicStatus] || labels.unverified : "";
    }
    function render() {
      byId("memory-overview-room").textContent = `방 ID: ${text(model.roomKey).split(":").at(-1)}`;
      const c = model.counts;
      byId("memory-overview-counts").textContent = `저장 ${c.total}개 · 채택 ${c.accepted}개 · 검토 대기 ${c.pending}개\n재검토 필요 ${c.needs_review}개 · 거절 ${c.rejected}개 · 고정 ${c.pinned}개`;
      renderTopic(); renderKeywords(); renderItems(); content.hidden = false;
    }
    async function load({ reset = false } = {}) {
      if (disposed) return;
      const current = ++sequence; if (reset) clear();
      refresh.disabled = true; status.textContent = "저장된 기억을 확인하고 있습니다.";
      try {
        const response = await chromeApi.runtime.sendMessage({ type: "ZETA_MEMORY_OVERVIEW_ACTIVE" });
        if (disposed || current !== sequence) return;
        if (response?.ok !== true) {
          clear(); status.textContent = typeof response?.error === "string" && response.error.length <= 500
            ? response.error : "기억 요약을 불러오지 못했습니다. 새로 확인을 눌러 주세요.";
          return;
        }
        model = project(response); render(); status.textContent = "이 방의 로컬 저장 내용을 표시합니다.";
      } catch (error) {
        if (disposed || current !== sequence) return;
        clear(); status.textContent = error?.message === "저장된 기억의 방 정보를 확인하지 못했습니다." ? error.message
          : "확장 프로그램과 연결하지 못했습니다. 팝업을 닫았다가 다시 열어 주세요.";
      } finally { if (!disposed && current === sequence) refresh.disabled = false; }
    }
    function schedule(reset) {
      if (disposed) return;
      if (reset) { sequence++; clear(); status.textContent = "현재 방을 다시 확인하고 있습니다."; }
      if (timer !== null) cancelDelay(timer);
      timer = delay(() => { timer = null; void load(); }, 120);
    }
    function listen(event, callback) { if (event?.addListener) { event.addListener(callback); listeners.push([event, callback]); } }
    refresh.addEventListener("click", () => { void load({ reset: true }); });
    reviewFilter.addEventListener("change", () => { if (model) renderItems(); });
    listen(chromeApi.storage?.onChanged, (changes, area) => {
      if (area !== "local" || !model) return;
      const key = encodeURIComponent(model.roomKey);
      if (changes[`zetaProbe.memory.v3.${key}`] || changes[`zetaProbe.memoryOverview.v1.${key}`]) schedule(false);
    });
    listen(chromeApi.tabs?.onActivated, () => schedule(true));
    listen(chromeApi.tabs?.onUpdated, (tabId, change) => {
      if (tabId === model?.context?.tabId && (change.url || change.status === "loading")) schedule(true);
    });
    void load({ reset: true });
    return Object.freeze({ load, destroy() { disposed = true; sequence++; if (timer !== null) cancelDelay(timer); for (const [event, callback] of listeners) event.removeListener?.(callback); } });
  }
  return Object.freeze({ project, createController });
});
