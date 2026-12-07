/* Explicit, tab-local history workflow. Raw dialogue lives only in this document until exported. */
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("./history-core.js") : root.ZetaHistoryCore);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaHistoryController = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Core) {
  "use strict";
  function createController({ getContext, createCollector, readMounted, request, exportArchive,
    onView = () => {}, onSaved = () => {}, onStart = () => {}, newId = () => crypto.randomUUID() }) {
    let archive = null, chunks = [], job = null, epoch = 0, apiReady = false, chunkError = "";
    let view = { phase: "idle", messageCount: 0, duplicateCount: 0, chunkCount: 0, complete: false,
      completedChunks: 0, skippedChunks: 0, addedMemories: 0, reason: "", status: "", extractionReason: "" };
    const current = task => job === task && task.epoch === epoch && task.roomKey === getContext().roomKey;
    function emit() {
      const context = getContext();
      onView({ ...view, roomKey: context.roomKey, canCollect: context.ready === true && !job,
        canExport: !!archive?.messages.length && !job,
        canExtract: !!archive && view.complete && !!chunks.length && apiReady && !job,
        canConfirmBeginning: !!archive && !job && archive.completeness.status === "partial"
          && archive.completeness.topReached && archive.completeness.contiguous && !!archive.completeness.endEvidence
          && !archive.counts.changedMessages && !archive.counts.unreadableRows });
    }
    function syncArchive() {
      view.messageCount = archive.messages.length; view.duplicateCount = archive.counts.duplicates;
      view.complete = archive.completeness.status === "complete"; view.reason = archive.completeness.reason;
      chunkError = "";
      try { chunks = Core.buildChunks(archive); }
      catch (error) { chunks = []; chunkError = error.message; view.extractionReason = chunkError; }
      view.chunkCount = chunks.length;
    }
    async function refreshStatus() {
      const at = epoch;
      try {
        const result = await request("ZETA_HISTORY_EXTRACT_STATUS", {});
        if (at !== epoch) return;
        apiReady = result.ready === true;
        view.extractionReason = chunkError || (apiReady
          ? `선택한 ${result.settings.providerId} / ${result.settings.modelId}로 구간 원문과 저장 기억을 전송합니다. 요청 한도·요금이 적용될 수 있습니다.`
          : result.reason || "기억 추출 설정에서 제공자·모델·API 키를 확인하세요.");
      } catch { if (at === epoch) { apiReady = false; view.extractionReason = chunkError || "기억 추출 설정 연결을 확인하세요. 원문 수집·저장은 API 없이 가능합니다."; } }
      if (at === epoch) emit();
    }
    function begin(type, allowSnapshotExport = false) {
      if (job || (!getContext().ready && !allowSnapshotExport)) throw new Error("현재 방의 연결과 생성·편집 상태를 확인한 뒤 실행하세요.");
      const task = { type, epoch, roomKey: getContext().roomKey, collectionId: type === "collect" ? newId() : archive?.collectionId || newId(),
        controller: new AbortController(), index: -1 };
      job = task; onStart(); return task;
    }
    async function collect() {
      const task = begin("collect");
      archive = null; chunks = []; apiReady = false; chunkError = "";
      view = { phase: "collecting", messageCount: 0, duplicateCount: 0, chunkCount: 0, complete: false,
        completedChunks: 0, skippedChunks: 0, addedMemories: 0, reason: "", extractionReason: "", status: "과거 대화를 불러오고 있습니다." };
      emit();
      try {
        const collector = createCollector({ getContext: () => ({ ...getContext(), collectionId: task.collectionId }),
          onProgress: value => {
            if (!current(task)) return;
            view.messageCount = value.messages || 0; view.duplicateCount = value.duplicates || 0;
            view.status = value.reason || "과거 방향으로 대화를 불러오고 있습니다. 생성·수정·방 이동은 작업을 중단합니다."; emit();
          } });
        const result = await collector.collect({ signal: task.controller.signal });
        if (!current(task)) return;
        archive = Core.normalizeArchive(result); syncArchive();
        view.phase = task.controller.signal.aborted ? "cancelled" : "ready";
        view.status = view.complete ? "처음부터 수집 시점까지의 원문을 준비했습니다. JSON 저장과 기억 추출을 선택하세요."
          : "수집한 범위를 원문 JSON으로 저장할 수 있습니다. 시작 지점과 수집 상태를 확인하세요.";
      } catch (error) {
        if (current(task)) { view.phase = "error"; view.status = error.message || "원문 수집을 완료하지 못했습니다."; }
      } finally {
        if (current(task)) { job = null; emit(); await refreshStatus(); }
      }
    }
    function validateArchive(identity, requireComplete = false, forExport = false) {
      const context = getContext();
      if (!archive || archive.roomKey !== context.roomKey || archive.observationId !== context.observationId
        || identity.collectionId !== archive.collectionId || identity.roomKey !== archive.roomKey
        || identity.observationId !== archive.observationId || (requireComplete && !view.complete)) return false;
      // An incomplete capture is explicitly a dated snapshot, including any captured
      // failure. Preserve its readable text even when the live failing rows changed.
      // This exception is only for export; confirmation and extraction stay live-bound.
      if (forExport && archive.completeness.status !== "complete") return true;
      if (!context.ready) return false;
      // Verify mounted rows without changing the frozen archive. Off-screen rows
      // cannot be revalidated until the user collects again; the archive is a dated snapshot.
      const mounted = readMounted();
      if (mounted.busy || mounted.unreadableRows || !mounted.messages.length) return false;
      const byId = new Map(archive.messages.map(value => [value.messageId, value]));
      for (const message of mounted.messages) {
        const old = byId.get(message.messageId);
        if ((!old && view.complete) || (old && ["role", "text", "hash", "variantKey"].some(key => old[key] !== message[key]))) return false;
      }
      return true;
    }
    function identity() { return archive && { roomKey: archive.roomKey, observationId: archive.observationId, collectionId: archive.collectionId }; }
    async function confirmBeginning() {
      if (job || !validateArchive(identity() || {})) throw new Error("방이나 대화가 바뀌었습니다. 원문을 다시 수집하세요.");
      const mounted = readMounted();
      if (mounted.busy || mounted.unreadableRows || mounted.topReached !== true
        || mounted.messages?.[0]?.messageId !== archive.messages[0]?.messageId) {
        throw new Error("현재 화면의 맨 위에 수집한 첫 메시지가 보이는지 확인한 뒤 처음 대화 확인을 눌러 주세요.");
      }
      archive = Core.confirmBeginning(archive); syncArchive();
      view.phase = "ready"; view.status = "사용자가 시작 지점을 확인했습니다. 이 확인 근거를 원문 JSON에도 표시합니다.";
      emit(); await refreshStatus();
    }
    async function save() {
      if (!validateArchive(identity() || {}, false, true)) throw new Error("방이나 수집한 대화가 바뀌었습니다. 원문을 다시 수집하세요.");
      const task = begin("export", archive.completeness.status !== "complete"); emit();
      try { return await exportArchive(identity(), archive); }
      finally { if (current(task)) { job = null; emit(); } }
    }
    async function extract() {
      if (!view.complete || !chunks.length || !validateArchive(identity() || {}, true)) throw new Error("시작 지점과 대화 상태를 확인한 원문을 먼저 준비하세요.");
      const task = begin("extract");
      view.phase = "extracting"; view.status = "구간별 기억 추출을 시작합니다. 이미 완료한 같은 구간은 건너뜁니다."; emit();
      try {
        for (let index = view.completedChunks; index < chunks.length; index++) {
          if (!current(task) || task.controller.signal.aborted) break;
          task.index = index; view.status = `${index + 1}/${chunks.length} 구간의 핵심 기억을 추출하고 있습니다.`; emit();
          const result = await request("ZETA_HISTORY_EXTRACT", { ...identity(), chunkIndex: index });
          if (!current(task)) return;
          if (result.room) onSaved(result.room);
          view.completedChunks = index + 1; view.addedMemories += result.added || 0;
          if (result.reason === "duplicate") view.skippedChunks++;
          emit();
        }
        if (current(task)) {
          view.phase = task.controller.signal.aborted ? "cancelled" : "ready";
          view.status = task.controller.signal.aborted ? "추출을 중단했습니다. 완료한 구간과 저장 기억은 유지합니다."
            : `구간 추출 완료 · 검토 대기 기억 ${view.addedMemories}개 추가. 기존 고정 기억은 유지했습니다.`;
        }
      } catch (error) {
        if (current(task)) { view.phase = task.controller.signal.aborted ? "cancelled" : "error";
          view.status = `${error.message || "구간 추출 실패"} 완료 ${view.completedChunks}/${chunks.length}구간. 자동 재시도하지 않습니다.`; }
      } finally { if (current(task)) { job = null; emit(); } }
    }
    async function cancel() {
      const task = job;
      if (!task) return;
      task.controller.abort();
      if (task.type === "extract") await request("ZETA_HISTORY_EXTRACT_CANCEL", { collectionId: task.collectionId }).catch(() => {});
    }
    function invalidate(reason = "방 또는 대화가 바뀌어 원문 작업을 초기화했습니다.") {
      void cancel(); epoch++; job = null; archive = null; chunks = []; apiReady = false; chunkError = "";
      view = { phase: "idle", messageCount: 0, duplicateCount: 0, chunkCount: 0, complete: false,
        completedChunks: 0, skippedChunks: 0, addedMemories: 0, reason: "", extractionReason: "", status: reason }; emit();
    }
    function receive(message) {
      const forExport = message.type === "ZETA_HISTORY_ARCHIVE_GET" || message.type === "ZETA_HISTORY_ARCHIVE_VALIDATE";
      if (!validateArchive(message, message.type.startsWith("ZETA_HISTORY_CHUNK"), forExport)) return { ok: false, valid: false };
      if (message.type === "ZETA_HISTORY_ARCHIVE_GET") return { ok: true, archive };
      if (message.type === "ZETA_HISTORY_ARCHIVE_VALIDATE") return { valid: true };
      const chunk = chunks[message.chunkIndex];
      if (!chunk || job?.type !== "extract" || job.index !== message.chunkIndex || job.controller.signal.aborted) return { ok: false, valid: false };
      if (message.type === "ZETA_HISTORY_CHUNK_GET") return { ok: true, ...identity(), chunkIndex: message.chunkIndex, chunk };
      return { valid: JSON.stringify(message.chunk) === JSON.stringify(chunk) };
    }
    return Object.freeze({ collect, cancel, save, extract, confirmBeginning, receive, invalidate, refreshStatus,
      refresh: emit, suspendsAutomatic: () => !!archive || !!job, getState: () => ({ ...view }) });
  }
  return Object.freeze({ createController });
});
