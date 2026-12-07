/* User-started DOM history traversal. No token interception or server requests. */
(function (root, factory) {
  const common = typeof module === "object" && module.exports;
  const api = factory(common ? require("./history-core.js") : root.ZetaHistoryCore,
    common ? require("./message-dom.js") : root.ZetaMessageDOM,
    common ? require("./core.js") : root.ZetaProbeCore);
  if (common) module.exports = api;
  else root.ZetaHistoryCollector = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (History, MessageDOM, Probe) {
  "use strict";
  const LOG_SELECTOR = '[role="log"][aria-label="Chat messages"]';
  const MAX_STEPS = 2500, MAX_DURATION_MS = 10 * 60 * 1000;
  function scrollerFor(document) {
    const log = document.querySelector(LOG_SELECTOR);
    if (!log) return null;
    for (let node = log; node; node = node.parentElement) {
      const style = document.defaultView?.getComputedStyle?.(node);
      if (node.clientHeight > 0 && /auto|scroll|overlay/.test(style?.overflowY || "")) return node;
    }
    const page = document.scrollingElement;
    return page?.clientHeight > 0 && page.scrollHeight > page.clientHeight ? page : log;
  }
  function readHistoryBatch(document, profile = {}) {
    const log = document.querySelector(LOG_SELECTOR), scroller = scrollerFor(document);
    if (!log || !scroller) throw new History.HistoryError("DOM", "제타 채팅 목록을 찾지 못했습니다. 채팅방 안에서 수집을 시작해 주세요.");
    let rows, verifiedRows = false;
    try {
      // Diagnostic selectors may deliberately show only one role or one .chat
      // block. Full-history collection must not inherit that narrower view.
      const known = [...document.querySelectorAll(MessageDOM.ZETA_ROW_SELECTOR)];
      verifiedRows = known.length > 0;
      rows = verifiedRows ? known : [...document.querySelectorAll(profile.messageSelector || MessageDOM.ZETA_ROW_SELECTOR)];
    }
    catch { throw new History.HistoryError("DOM", "메시지 선택자를 확인해 주세요. 원문 수집을 시작하지 않았습니다."); }
    const selected = new Set(rows);
    rows = rows.filter(row => {
      if (row.closest?.("[data-zeta-probe-owned]")) return false;
      for (let node = row.parentElement; node; node = node.parentElement) if (selected.has(node)) return false;
      return true;
    });
    const messages = []; let unreadableRows = 0;
    for (const row of rows) {
      const read = MessageDOM.readMessage(row, verifiedRows ? {}
        : { textSelector: profile.messageTextSelector, idAttribute: profile.messageIdAttribute });
      if (!read.canRead || !read.id) { unreadableRows++; continue; }
      // Keep readable text in the partial archive, but never certify an archive
      // whose fallback/custom reader explicitly reports omitted body blocks.
      if (read.warnings?.some(warning => /일부 본문|본문.*포함하지|읽기.*보류|선택자.*잘못/.test(warning))) unreadableRows++;
      messages.push({ messageId: read.id, role: read.role, text: read.text,
        version: 1, hash: Probe.hashText(read.text), variantKey: read.variantKey });
    }
    const generating = node => node.getAttribute("aria-busy") === "true" || node.getAttribute("data-streaming") === "true"
      || ["streaming", "generating"].includes((node.getAttribute("data-status") || node.getAttribute("data-state") || "").toLowerCase());
    return { messages, unreadableRows, busy: generating(log)
      || !!log.querySelector('[aria-busy="true"], [data-streaming="true"], [data-status="streaming"], [data-status="generating"], [data-state="streaming"], [data-state="generating"], [role="progressbar"]'),
      topReached: scroller.scrollTop <= 1,
      bottomReached: scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 2,
      startEvidence: null };
  }
  function createCollector({ document, getContext, profile = {}, onProgress = () => {}, readBatch, scroll,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now,
    settleMs = 250, quietMs = 2000, maxSteps = MAX_STEPS, maxDurationMs = MAX_DURATION_MS } = {}) {
    if (typeof getContext !== "function") throw new Error("History collector needs current context");
    let running = false;
    async function collect({ signal } = {}) {
      if (running) throw new History.HistoryError("BUSY", "대화 수집이 이미 진행 중입니다.");
      const initial = { ...getContext() };
      if (!initial?.ready) throw new History.HistoryError("NOT_READY", "답변 생성·편집이 끝난 채팅방에서 원문 수집을 시작해 주세요.");
      const startedAt = now(), capture = History.createCapture({ ...initial, startedAt });
      const originalScroller = document ? scrollerFor(document) : null, originalTop = originalScroller?.scrollTop;
      const sameRoom = () => {
        const current = getContext();
        return current?.roomKey === initial.roomKey && current?.observationId === initial.observationId
          && current?.collectionId === initial.collectionId;
      };
      function assertCurrent() {
        if (signal?.aborted) throw new History.HistoryError("CANCELLED", "사용자가 대화 수집을 중지했습니다.");
        if (!sameRoom() || !getContext()?.ready) throw new History.HistoryError("CHANGED", "방 또는 답변 생성·편집 상태가 바뀌어 수집을 중지했습니다.");
        if (now() - startedAt > maxDurationMs) throw new History.HistoryError("LIMIT", "수집 시간 한도에 도달했습니다. 확인한 원문만 부분 수집으로 보존합니다.");
      }
      const progress = (phase, reason = "") => onProgress({ phase, ...capture.stats(), reason });
      const getBatch = readBatch || (() => readHistoryBatch(document, typeof profile === "function" ? profile() : profile));
      const doScroll = scroll || (direction => {
        const target = scrollerFor(document);
        if (!target || target !== originalScroller) throw new History.HistoryError("CHANGED", "채팅 스크롤 영역이 바뀌어 수집을 중지했습니다.");
        const top = direction === "bottom" ? target.scrollHeight : Math.max(0, target.scrollTop - Math.max(1, target.clientHeight * 0.6));
        if (typeof target.scrollTo === "function") target.scrollTo({ top, behavior: "instant" });
        else target.scrollTop = top;
      });
      async function stableBatch() {
        let previous = null, stableSince = now();
        for (let attempt = 0; attempt < 24; attempt++) {
          assertCurrent(); await sleep(settleMs); assertCurrent();
          const batch = await getBatch(); assertCurrent();
          if (!batch || !Array.isArray(batch.messages)) throw new History.HistoryError("DOM", "대화 목록을 읽지 못했습니다.");
          const signature = JSON.stringify({ messages: batch.messages, unreadableRows: batch.unreadableRows || 0,
            topReached: !!batch.topReached, bottomReached: !!batch.bottomReached });
          if (signature !== previous || batch.busy) stableSince = now();
          if (!batch.busy && batch.messages.length && signature === previous && now() - stableSince >= quietMs) return batch;
          previous = batch.busy ? null : signature;
        }
        throw new History.HistoryError("LOADING", "대화가 계속 로딩 중이거나 읽을 수 없어 수집을 멈췄습니다. 이미 읽은 원문은 보존합니다.");
      }
      let endEvidence = null, startEvidence = null, topReached = false, archive, restorePosition = true;
      running = true;
      try {
        progress("collecting", "최신 대화 위치를 확인하고 있습니다.");
        assertCurrent(); let batch;
        for (let attempt = 0; attempt < 12; attempt++) {
          await doScroll("bottom"); batch = await stableBatch();
          if (batch.bottomReached) break;
        }
        capture.addBatch(batch.messages, { direction: "older", unreadableRows: batch.unreadableRows || 0 });
        const initialUnique = [...new Map(batch.messages.map(item => [item.messageId, item])).values()];
        if (batch.bottomReached) endEvidence = { kind: "observed-latest-position", messageId: initialUnique.at(-1).messageId };
        let idleAtTop = 0, unchanged = 0;
        for (let step = 0; step < maxSteps; step++) {
          assertCurrent(); topReached = !!batch.topReached;
          if (batch.startEvidence?.kind === "explicit-start-marker" && topReached) {
            startEvidence = { kind: "explicit-start-marker", messageId: batch.messages[0].messageId }; break;
          }
          const before = capture.stats().messages;
          progress("collecting", "이전 대화를 불러오고 중복 메시지를 제외하고 있습니다.");
          await doScroll("older"); batch = await stableBatch();
          const state = capture.addBatch(batch.messages, { direction: "older", unreadableRows: batch.unreadableRows || 0 });
          topReached = !!batch.topReached;
          unchanged = state.messages === before ? unchanged + 1 : 0;
          idleAtTop = topReached && state.messages === before ? idleAtTop + 1 : 0;
          if (idleAtTop >= 6 || unchanged >= 24) break;
          if (step === maxSteps - 1) throw new History.HistoryError("LIMIT", "수집 횟수 한도에 도달했습니다. 확인한 원문만 보존합니다.");
        }
        const counts = capture.stats(), complete = !!startEvidence && !!endEvidence && topReached
          && counts.gaps === 0 && counts.unreadableRows === 0 && counts.changedMessages === 0;
        archive = capture.finish({ status: complete ? "complete" : "partial",
          reason: complete ? "처음 대화 표시와 최신 위치 사이를 연속해서 읽었습니다."
            : counts.gaps ? "수집 구간 사이의 연결을 확인하지 못했습니다. 전체 대화로 표시하지 않습니다."
              : counts.unreadableRows ? "읽지 못한 메시지 행이 있습니다. 전체 대화로 표시하지 않습니다."
                : "더 이전 대화가 나타나지 않았지만 처음 메시지인지는 확인이 필요합니다.",
          startEvidence, endEvidence, topReached });
        // Keep the displayed oldest message available for the user's explicit
        // beginning confirmation. A successful traversal must not jump back down.
        restorePosition = false;
      } catch (error) {
        if (!capture.stats().messages) throw error;
        archive = capture.finish({ status: error?.code === "CANCELLED" ? "cancelled" : "partial",
          reason: History.safeError(error).message, startEvidence: null, endEvidence, topReached: false });
      } finally {
        running = false;
        // Restore only the same document/scroller. Never move a newly opened room.
        if (restorePosition && sameRoom() && originalScroller?.isConnected !== false && originalTop !== undefined) {
          try { if (typeof originalScroller.scrollTo === "function") originalScroller.scrollTo({ top: originalTop, behavior: "instant" });
            else originalScroller.scrollTop = originalTop; } catch { /* Collection remains available. */ }
        }
      }
      progress(archive.completeness.status, archive.completeness.reason);
      return archive;
    }
    return Object.freeze({ collect, get running() { return running; } });
  }
  return Object.freeze({ createCollector, readHistoryBatch, MAX_STEPS, MAX_DURATION_MS });
});
