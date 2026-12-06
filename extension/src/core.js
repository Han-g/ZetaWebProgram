(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ZetaProbeCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // A change fingerprint, not encryption or an anonymisation guarantee.
  function hashText(value) {
    const text = String(value ?? '');
    let hash = 0x811c9dc5;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function parseRoom(value) {
    let url;
    try { url = new URL(String(value), 'https://zeta.invalid'); }
    catch { return { id: null, source: 'invalid-url', confidence: 'unknown' }; }
    if (!['https:', 'http:', 'file:'].includes(url.protocol)) {
      return { id: null, source: 'unsupported-url', confidence: 'unknown' };
    }
    const candidates = [];
    const add = (id, source) => {
      if (typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id)) {
        candidates.push({ id, source });
      }
    };
    const inspect = (part, prefix) => {
      const match = part.pathname.match(/(?:^|\/)rooms\/([^/]+)(?:\/|$)/);
      if (match) {
        try { add(decodeURIComponent(match[1]), `${prefix}pathname`); } catch { /* malformed URL segment */ }
      }
      for (const name of ['roomId', 'room_id']) {
        for (const id of part.searchParams.getAll(name)) add(id, `${prefix}query.${name}`);
      }
    };
    inspect(url, '');
    if (url.hash.startsWith('#/')) {
      try { inspect(new URL(url.hash.slice(1), 'https://zeta.invalid'), 'hash.'); }
      catch { /* A fragment is only supporting evidence. */ }
    }
    if (new Set(candidates.map(candidate => candidate.id)).size > 1) {
      return { id: null, source: 'conflicting-candidates', confidence: 'unknown' };
    }
    return candidates.length
      ? { ...candidates[0], confidence: 'candidate' }
      : { id: null, source: 'not-found', confidence: 'unknown' };
  }

  const roleOf = value => ['user', 'assistant'].includes(value) ? value : 'unknown';
  const statusOf = value => ['streaming', 'complete'].includes(value) ? value : 'unknown';

  class MessageTracker {
    constructor({ quietMs = 2000, maxRecords = 500 } = {}) {
      this.quietMs = Number.isFinite(quietMs) ? Math.max(100, quietMs) : 2000;
      this.maxRecords = Number.isFinite(maxRecords) ? Math.max(1, Math.floor(maxRecords)) : 500;
      this.reset(null);
    }

    reset(roomKey) {
      this.roomKey = roomKey;
      this.records = new Map();
      this.hasBaseline = false;
      this.lastGenerating = null;
      this.generationCycle = 0;
      this.generationActionId = null;
      this.cancelledCycle = null;
      this.seenActions = new Set();
      this.replacementActions = new Set();
    }

    ingest(input, { now = Date.now(), generating = null, action = null } = {}) {
      now = Number.isFinite(now) ? now : Date.now();
      generating = typeof generating === 'boolean' ? generating : null;
      const baseline = !this.hasBaseline;
      const events = [];
      const visible = [];
      const counts = new Map();
      const source = (Array.isArray(input) ? input : []).filter(item => item && typeof item.key === 'string' && item.key.length > 0).slice(-this.maxRecords);
      source.forEach(item => counts.set(item.key, (counts.get(item.key) || 0) + 1));
      const processed = new Set();
      const validAction = action && ['regenerate', 'edit', 'stop', 'send'].includes(action.kind)
        && Number.isFinite(action.at) && now >= action.at && now - action.at <= 120000 ? action : null;
      const actionKind = validAction && ['regenerate', 'edit'].includes(validAction.kind) ? validAction.kind : null;
      const actionId = validAction ? String(validAction.id || `${validAction.kind}:${validAction.at}:${validAction.targetKey || ''}`) : null;
      const actualAction = validAction?.source === 'click';
      const newAction = validAction && !this.seenActions.has(actionId);
      const latestAssistantKey = source.at(-1)?.role === 'assistant' ? source.at(-1).key : null;
      // A new clicked request can start before the preceding cycle's idle signal
      // was observed (for example, a quick retry after stopping). Its ID is only
      // consumed when a positive generation signal is actually present.
      const generationRequest = actualAction && ['regenerate', 'send'].includes(validAction.kind);
      const generationStarted = generating === true && (this.lastGenerating !== true
        || (generationRequest && actionId !== this.generationActionId));
      const generationEnded = generating === false && this.lastGenerating === true;
      if (generationStarted) {
        this.generationCycle += 1;
        this.generationActionId = generationRequest ? actionId : null;
      }
      if (newAction) {
        this.seenActions.add(actionId);
        if (actualAction && validAction.kind === 'stop') this.cancelledCycle = this.generationCycle;
      }

      // A different ID is only a possible replacement when a specific clicked target
      // disappeared and exactly one new assistant occupies the same user-message turn.
      // DOM removal, a manual marker or a newly scrolled-in row cannot establish this link.
      let replacement = null;
      const target = validAction?.targetKey ? this.records.get(validAction.targetKey) : null;
      if (newAction && actualAction && validAction.kind === 'stop') {
        // The active slide can temporarily be absent while a stop click is handled.
        // Remember interruption on the retained record, not only on visible rows.
        for (const record of this.records.values()) {
          if (record.role === 'assistant' && (validAction.targetKey === record.key
            || (!validAction.targetKey && record.pendingCycle === this.generationCycle))) {
            record.interrupted = true;
            record.interruptedCycle = this.generationCycle;
            record.pendingCycle = null;
          }
        }
      }
      if (actualAction && actionKind && !this.replacementActions.has(actionId)
        && target?.stableId && target.role === 'assistant' && target.previousUserKey
        && !counts.has(target.key)) {
        const candidates = source.filter(item => !this.records.has(item.key) && item.stableId === true
          && item.role === 'assistant' && counts.get(item.key) === 1 && item.previousUserKey === target.previousUserKey);
        if (candidates.length === 1) replacement = { previous: target, key: candidates[0].key };
      }

      for (const item of source) {
        if (processed.has(item.key)) continue;
        processed.add(item.key);
        const text = String(item.text ?? '');
        const hash = hashText(text);
        const chars = [...text].length;
        const role = roleOf(item.role);
        const status = statusOf(item.status);
        const duplicate = counts.get(item.key) > 1;
        const stableId = item.stableId === true && !duplicate;
        let record = this.records.get(item.key);
        const existed = !!record;
        const variantKey = typeof item.variantKey === 'string' && item.variantKey ? item.variantKey : null;
        const previousUserKey = typeof item.previousUserKey === 'string' && item.previousUserKey ? item.previousUserKey : null;
        const targetMatches = validAction && (!validAction.targetKey || validAction.targetKey === item.key);
        const clickedRevision = actualAction && actionKind && validAction.targetKey === item.key && role === 'assistant';
        const newRequestedRevision = clickedRevision && record?.lastActionId !== actionId;
        const variantChanged = existed && record.variantKey && variantKey && record.variantKey !== variantKey;
        const activeRequestedBurst = clickedRevision && record?.lastActionId === actionId && record.activeBurst;
        const passiveVariant = variantChanged && !newRequestedRevision && !activeRequestedBurst
          && status !== 'streaming' && generating !== true && record.lastStatus !== 'streaming' && this.lastGenerating !== true;
        let changed = false;
        const emit = (type, detail, extra = {}) => events.push({ type, key: item.key, at: now, detail, ...extra });

        if (!record) {
          record = {
            key: item.key, stableId, role, version: 1, chars, hash,
            state: 'unknown', lastChangedAt: now,
            stateReason: '최초 관측 또는 기존 대화: 생성 완료 여부 미확인',
            activeBurst: false, lastStatus: 'unknown', pendingCycle: null,
            lastSeenAt: now, actionKind: null, actionSource: null, lastActionId: null,
            activityObserved: false, interrupted: false, interruptedCycle: null,
            variantKey, previousUserKey, previousKey: null
          };
          if (!baseline) {
            changed = true;
            record.activeBurst = true;
            if (replacement?.key === item.key) {
              // Some pages change the ID only after streaming has already begun.
              // Keep those chunks in the same clicked regeneration/edit operation.
              record.version = replacement.previous.lastActionId === actionId
                ? replacement.previous.version : replacement.previous.version + 1;
              record.previousKey = replacement.previous.key;
              record.actionKind = actionKind;
              record.actionSource = 'click';
              record.lastActionId = actionId;
              record.activityObserved = true;
              this.replacementActions.add(actionId);
              emit('replacement_candidate', '작업 버튼 클릭 후 같은 사용자 발화에 연결된 새 ID를 관측했습니다. 답변 교체 후보입니다.',
                { previousKey: record.previousKey, actionId, actionKind, version: record.version });
            } else {
              emit('message_observed', '새로 관측된 메시지입니다. 과거 대화가 다시 표시된 것일 수도 있습니다.');
            }
          }
        } else if (passiveVariant) {
          record.version += 1;
          record.activeBurst = false;
          record.pendingCycle = null;
          record.activityObserved = false;
          record.actionKind = null;
          record.actionSource = null;
          record.interrupted = false;
          record.state = 'variant_selected';
          record.stateReason = '다른 활성 답변이 선택되었습니다. 새 생성·재생성 완료로 판단하지 않습니다.';
          emit('variant_selected', record.stateReason, { previousVariantKey: record.variantKey, variantKey, version: record.version });
          record.hash = hash;
          record.chars = chars;
          record.lastChangedAt = now;
        } else if (record.hash !== hash || record.chars !== chars || variantChanged) {
          changed = true;
          record.activityObserved = true;
          const priorBurstQuiet = now - record.lastChangedAt >= this.quietMs
            && record.lastStatus !== 'streaming' && this.lastGenerating !== true;
          if (newRequestedRevision || !record.activeBurst || priorBurstQuiet) {
            record.version += 1;
            record.actionKind = targetMatches ? actionKind : null;
            record.actionSource = record.actionKind ? (actualAction ? 'click' : 'manual') : null;
            if (record.stableId && stableId) {
              emit('revision_candidate', record.actionSource === 'click'
                ? '해당 답변의 작업 버튼 클릭 후 같은 ID의 본문이 바뀌었습니다. 수정·재생성 교체 후보입니다.'
                : record.actionKind ? '동일 식별자의 내용 변경. 사용자 작업 표식이 있지만 서버 교체 여부는 별도 확인이 필요합니다.'
                  : '동일 식별자의 내용 변경. 수정·재생성·늦은 출력 중 어떤 경우인지는 확정할 수 없습니다.',
                { version: record.version, actionId: record.actionKind ? actionId : null, actionKind: record.actionKind });
            } else {
              emit('text_changed_unverified', '안정적인 메시지 식별자가 없어 수정·교체 여부를 확정할 수 없습니다.');
            }
          } else {
            emit('text_updated', '진행 중인 출력 구간에서 내용이 변경되었습니다.');
          }
          record.hash = hash;
          record.chars = chars;
          record.lastChangedAt = now;
          record.activeBurst = true;
          if (clickedRevision) record.lastActionId = actionId;
        }

        record.stableId = stableId;
        record.role = role;
        record.lastSeenAt = now;
        record.variantKey = variantKey;
        // Keep an already observed turn link when virtual scrolling hides its user row.
        if (previousUserKey) record.previousUserKey = previousUserKey;
        // Late tokens or a flickering busy signal after Stop are not a retry.
        if (record.interrupted && changed && newRequestedRevision) record.interrupted = false;
        if (actualAction && validAction.kind === 'stop' && newAction && role === 'assistant'
          && (validAction.targetKey === item.key || (!validAction.targetKey && record.pendingCycle === this.generationCycle))) {
          record.interrupted = true;
          record.interruptedCycle = this.generationCycle;
          record.pendingCycle = null;
        }
        if (!record.interrupted && !passiveVariant && changed && (generating === true || generationEnded)
          && role === 'assistant' && item.key === latestAssistantKey) {
          record.pendingCycle = this.generationCycle;
          record.activityObserved = true;
        }

        const setState = (state, reason, eventType) => {
          const previous = record.state;
          record.state = state;
          record.stateReason = reason;
          if (!baseline && previous !== state && eventType) emit(eventType, reason);
        };

        if (record.interrupted) {
          record.activeBurst = false;
          setState('interrupted', '생성 중지 버튼 클릭을 관측했습니다. 정상 생성 완료로 처리하지 않습니다.', 'generation_interrupted');
        } else if (status === 'streaming') {
          record.activeBurst = true;
          record.activityObserved = true;
          if (generating === true && role === 'assistant' && item.key === latestAssistantKey) record.pendingCycle = this.generationCycle;
          setState('updating', 'DOM의 생성 중 표시를 관측했습니다.');
        } else if (!passiveVariant && status === 'complete' && record.lastStatus !== 'complete' && record.activityObserved) {
          record.activeBurst = false;
          record.pendingCycle = null;
          setState('complete_signal', 'DOM 완료 표시 관측: 서버의 생성 완료를 보장하지 않습니다.', 'completion_signal');
        } else if (!passiveVariant && generationEnded && record.pendingCycle === this.generationCycle
          && this.cancelledCycle !== this.generationCycle && role === 'assistant' && item.key === latestAssistantKey) {
          record.activeBurst = false;
          record.pendingCycle = null;
          setState('completion_candidate', '변경된 메시지에서 전역 생성 표시가 켜짐→꺼짐으로 바뀌었습니다. 완료 후보입니다.', 'completion_candidate');
        } else if (changed) {
          setState('updating', '본문 변화 관측: 생성·수정·재생성 여부를 확인 중입니다.');
        } else if (record.activeBurst && generating !== true && this.lastGenerating !== true
          && now - record.lastChangedAt >= this.quietMs) {
          record.activeBurst = false;
          setState('settled_candidate', `${this.quietMs}ms 이상 본문 변화가 없습니다. 생성 완료를 의미하지 않습니다.`, 'settled_candidate');
        }
        record.lastStatus = status;

        this.records.delete(item.key);
        this.records.set(item.key, record);
        const evidence = [record.stateReason];
        if (!stableId) evidence.push('불안정한 DOM 식별자: 메시지 교체 여부 확정 불가');
        if (duplicate) evidence.push('같은 식별자가 여러 요소에서 관측됨: 메시지 선택 범위를 확인하세요.');
        if (record.actionKind) evidence.push(record.actionSource === 'click'
          ? `작업 버튼 클릭 관측: ${record.actionKind === 'edit' ? '수정' : '재생성'} (서버 반영 확정 아님)`
          : `사용자 작업 표식: ${record.actionKind === 'edit' ? '수정' : '재생성'} (실제 실행 확인 아님)`);
        if (record.previousKey) evidence.push(`이전 답변 ID: ${record.previousKey} (교체 후보)`);
        visible.push({
          key: record.key, stableId, role, version: record.version,
          chars: record.chars, hash: record.hash, state: record.state,
          lastChangedAt: record.lastChangedAt, variantKey: record.variantKey, previousUserKey: record.previousUserKey,
          previousKey: record.previousKey, evidence
        });
      }
      if (!baseline && generationStarted) events.push({ type: 'generation_started', at: now, detail: '화면의 생성 중 신호가 켜졌습니다.' });
      if (!baseline && generationEnded) events.push({ type: 'generation_ended', at: now,
        detail: this.cancelledCycle === this.generationCycle ? '중지 요청 뒤 생성 중 신호가 꺼졌습니다. 정상 완료로 처리하지 않습니다.'
          : '화면의 생성 중 신호가 꺼졌습니다. 변경된 답변에만 완료 후보를 연결합니다.' });
      if (newAction && actualAction && !baseline) events.push({ type: 'action_observed', at: now,
        key: validAction.targetKey || null, actionId, actionKind: validAction.kind,
        detail: '제타 작업 버튼 클릭을 관측했습니다. 실제 내용 변경 여부는 후속 관측으로 확인합니다.' });
      while (this.records.size > this.maxRecords) this.records.delete(this.records.keys().next().value);
      while (this.seenActions.size > this.maxRecords) this.seenActions.delete(this.seenActions.values().next().value);
      while (this.replacementActions.size > this.maxRecords) this.replacementActions.delete(this.replacementActions.values().next().value);
      this.hasBaseline = true;
      // Missing or temporarily ambiguous DOM controls do not end a generation.
      if (generating !== null) this.lastGenerating = generating;
      return { messages: visible, events };
    }
  }

  return { parseRoom, hashText, MessageTracker };
});
