/* Observes completed replies and coordinates prepare/revalidate/commit. No API keys or storage writes. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaMemoryExtractionController = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const SETTINGS_KEY = "zetaProbe.memoryExtractionSettings.v1";
  const MAX_MESSAGES = 12, TEXT_LIMIT = 12000, QUIET_MS = 2000;
  const clone = value => JSON.parse(JSON.stringify(value));
  const identity = snapshot => JSON.stringify([snapshot?.roomKey, snapshot?.observationId, snapshot?.target]);
  const signature = snapshot => JSON.stringify(snapshot);

  function capture(view, { manual = false, now = Date.now() } = {}) {
    if (!view?.roomKey || !view.observationId || view.paused || view.memoryLoading) {
      throw new Error("방의 기억을 정상적으로 불러온 뒤 추출할 수 있습니다.");
    }
    if (view.interaction?.editing || view.interaction?.generating === true) {
      throw new Error("대화 생성·수정이 끝난 뒤 추출할 수 있습니다.");
    }
    const all = Array.isArray(view.messages) ? view.messages : [];
    const last = all.at(-1);
    if (!last || last.role !== "assistant" || !last.stableId || !last.messageId
      || ["updating", "interrupted", "variant_selected"].includes(last.state)
      || !Number.isFinite(last.lastChangedAt) || now - last.lastChangedAt < QUIET_MS) {
      throw new Error("마지막 AI 답변의 내용과 식별자가 안정된 뒤 추출할 수 있습니다.");
    }
    if (!manual && !["complete_signal", "completion_candidate"].includes(last.state)) {
      throw new Error("새 답변의 완료 신호를 기다리는 중입니다. 기존 대화는 직접 추출할 수 있습니다.");
    }
    if ([...last.text].length > TEXT_LIMIT) throw new Error("마지막 답변이 12,000자를 넘습니다. 내용을 임의로 자르지 않았습니다.");
    const selected = [];
    let chars = 0;
    for (let index = all.length - 1; index >= 0 && selected.length < MAX_MESSAGES; index--) {
      const item = all[index];
      if (!item.stableId || !item.messageId || !["user", "assistant"].includes(item.role)
        || typeof item.text !== "string" || !item.text.trim()) break;
      const size = [...item.text].length;
      if (chars + size > TEXT_LIMIT) break;
      selected.unshift({ messageId: item.messageId, role: item.role, text: item.text,
        version: item.version, hash: item.hash, variantKey: item.variantKey ?? null });
      chars += size;
    }
    if (!selected.length) throw new Error("추출할 대화 본문을 확인하지 못했습니다.");
    const target = { messageId: last.messageId, version: last.version, hash: last.hash, variantKey: last.variantKey ?? null };
    return { roomKey: view.roomKey, observationId: view.observationId, messages: selected, target };
  }

  function createController({ request, getView, onState = () => {}, onSaved = () => {}, now = () => Date.now() }) {
    let settings = null, settingsEpoch = 0, epoch = 0, job = null, destroyed = false;
    let status = "자동 추출 설정을 확인 중입니다.", room = "", blockedIdentity = null;
    const attempted = new Set();
    function currentCapture(manual = true) { return capture(getView(), { manual, now: now() }); }
    function isCurrent(snapshot) {
      try {
        return !destroyed && blockedIdentity !== identity(snapshot)
          && signature(currentCapture(true)) === signature(snapshot);
      } catch { return false; }
    }
    function state() {
      let canExtract = false, reason = "";
      try { currentCapture(true); canExtract = true; } catch (error) { reason = error.message; }
      return { enabled: settings?.enabled === true, busy: !!job,
        canExtract: canExtract && settings?.enabled === true && !job,
        status: settings?.enabled === false
          ? "자동 추출 꺼짐 · 설정에서 제공자·텍스트 모델을 선택하고 추출을 켜 주세요."
          : status,
        reason, providerId: settings?.providerId || "", modelId: settings?.modelId || "" };
    }
    function emit() { if (!destroyed) onState(state()); }
    function invalidate(message = "대화가 바뀌어 이전 추출 결과를 저장하지 않습니다.") {
      epoch++;
      try { blockedIdentity = identity(job?.snapshot || currentCapture(true)); } catch { /* A changing target is already invalid. */ }
      if (job) {
        status = message;
        if (job.token) request("ZETA_MEMORY_EXTRACT_CANCEL", { token: job.token }).catch(() => {});
      }
      emit();
    }
    async function refreshSettings() {
      const sequence = ++settingsEpoch;
      try {
        const response = await request("ZETA_MEMORY_EXTRACTION_STATUS");
        if (destroyed || sequence !== settingsEpoch) return;
        if (settings && JSON.stringify(settings) !== JSON.stringify(response.settings)) invalidate("추출 설정이 바뀌어 이전 결과를 저장하지 않습니다.");
        settings = clone(response.settings);
        status = settings.enabled ? "새 답변의 완료 신호를 기다리는 중입니다. 기존 대화는 직접 추출할 수 있습니다." : "자동 추출 꺼짐";
      } catch {
        if (destroyed || sequence !== settingsEpoch) return;
        settings = null; status = "자동 추출 설정을 읽지 못했습니다. 설정 화면에서 연결 상태를 확인해 주세요.";
      }
      emit();
    }
    async function extract(manual = false) {
      if (destroyed || job || settings?.enabled !== true) return false;
      let snapshot;
      try { snapshot = currentCapture(manual); }
      catch (error) { if (manual) { status = error.message; emit(); } return false; }
      // A different virtual-scroll context must not retry a paid request for
      // the same answer. Full context is still checked before commit.
      const key = identity(snapshot);
      if (!manual && (attempted.has(key) || blockedIdentity === identity(snapshot))) return false;
      if (manual) blockedIdentity = null;
      attempted.add(key);
      while (attempted.size > 200) attempted.delete(attempted.values().next().value);
      const task = { snapshot, epoch, token: null };
      job = task;
      status = `핵심 내용 추출 중 · 최근 ${snapshot.messages.length}개 메시지를 선택한 제공자로 전송합니다.`;
      emit();
      try {
        const prepared = await request("ZETA_MEMORY_EXTRACT", { snapshot });
        task.token = prepared.token;
        if (task.epoch !== epoch || !isCurrent(snapshot)) {
          if (task.token) await request("ZETA_MEMORY_EXTRACT_CANCEL", { token: task.token }).catch(() => {});
          if (!destroyed) status = "대화 또는 설정이 바뀌어 이전 추출 결과를 저장하지 않았습니다.";
          return false;
        }
        if (prepared.reason === "duplicate") {
          if (prepared.room) onSaved(prepared.room);
          status = "이미 처리한 대화입니다. 같은 내용을 다시 저장하지 않았습니다.";
          return true;
        }
        if (typeof task.token !== "string" || !task.token) throw new Error("추출 결과를 확인하지 못했습니다. 다시 시도해 주세요.");
        const result = await request("ZETA_MEMORY_EXTRACT_COMMIT", { token: task.token });
        if (task.epoch !== epoch || !isCurrent(snapshot)) return false;
        if (result.room) onSaved(result.room);
        status = result.reason === "duplicate" ? "이미 처리한 대화입니다. 중복으로 저장하지 않았습니다."
          : `검토 대기 기억 ${result.added || 0}개 저장 완료 · 기존 고정 기억은 유지했습니다.${result.added ? " 채택한 기억만 수정 요청문에 사용됩니다." : " 새로 저장할 핵심 내용이 없었습니다."}`;
        return true;
      } catch (error) {
        if (!destroyed && task.epoch === epoch) {
          const detail = typeof error?.message === "string" && error.message.length <= 400 ? error.message : "요청을 완료하지 못했습니다.";
          status = `추출·저장 실패: ${detail} 자동 재시도하지 않습니다. 설정을 확인한 뒤 직접 다시 추출해 주세요.`;
        }
        return false;
      } finally {
        if (job === task) job = null;
        emit();
      }
    }
    function tick() {
      if (destroyed) return;
      const next = getView()?.roomKey || "";
      if (next !== room) {
        invalidate(); room = next; blockedIdentity = null;
        status = "새 답변의 완료 신호를 기다리는 중입니다. 기존 대화는 직접 추출할 수 있습니다.";
      } else if (job && job.epoch === epoch && !isCurrent(job.snapshot)) invalidate();
      emit();
      void extract(false);
    }
    return Object.freeze({ tick, refreshSettings, extractNow: () => extract(true), isCurrent,
      invalidate, getState: state, destroy() { invalidate(); destroyed = true; settingsEpoch++; } });
  }
  return Object.freeze({ SETTINGS_KEY, MAX_MESSAGES, TEXT_LIMIT, QUIET_MS, capture, createController });
});
