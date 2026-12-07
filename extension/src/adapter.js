(function () {
  "use strict";
  if (globalThis.__zetaProbeInstalled) return;
  globalThis.__zetaProbeInstalled = true;
  const Core = globalThis.ZetaProbeCore;
  const MessageDOM = globalThis.ZetaMessageDOM;
  const ExportCore = globalThis.ZetaExportCore;
  const ReviewCore = globalThis.ZetaReviewCore;
  const MemoryCore = globalThis.ZetaMemoryCore;
  const MemoryTransfer = globalThis.ZetaMemoryTransferCore;
  const ScreenReader = globalThis.ZetaCharacterScreenReader;
  const screenPromptService = globalThis.ZetaCharacterScreenPrompt?.createService({
    readCurrent: () => ScreenReader.readDocument(document, location.href),
    getIdentity: () => location.href,
    readLorebook: async url => {
      if (!globalThis.chrome?.runtime?.id) throw new Error("확장 연결을 확인한 뒤 제타 페이지를 새로고침해 주세요.");
      const result = await chrome.runtime.sendMessage({ type: "ZETA_CHARACTER_LOREBOOK_READ", url });
      if (!result?.ok) throw new Error(result?.error || "연결된 설정집을 읽지 못했습니다.");
      return result;
    }
  });
  const observationId = crypto.randomUUID();
  const defaults = Object.freeze({
    messageSelector: "", messageTextSelector: "", messageIdAttribute: "",
    composerSelector: "", correctionSelector: "", generatingSelector: ""
  });
  const profileKey = `zetaProbe.profile.v1.${location.hostname}`;
  const genericMessageSelector = '[data-message-id], [data-messageid], [data-message-role], [data-testid="chat-message"], [data-testid="message"]';
  const editorSelector = 'textarea, [contenteditable="true"], [role="textbox"]';
  const ownSelector = '[data-zeta-probe-owned]';
  const tracker = new Core.MessageTracker({ quietMs: 2000, maxRecords: 500 });
  const ephemeralKeys = new WeakMap();
  let serial = 0, profile = { ...defaults }, paused = false, timer = null;
  let context = null, activeRoom = "", lastSnapshot = null, rawMessages = [];
  let events = [], action = null, pickingCleanup = null, notice = null;
  let contextPending = false;
  let exportBusy = false;
  let lastGenerating = null, editingTargetKey = null, observedActionSerial = 0;
  let reviewRoomKey = "", memoryRoom = null, memoryLoading = false, memoryError = "", memoryEpoch = 0;
  let proposal = null, proposalStale = false, reviewStatus = "";
  let extractionController = null;
  let historyController = null;
  let preparedMemoryContext = null;
  const demoValues = new Map();
  const demoMemoryStore = globalThis.ZetaMemoryStore.createStore({ storage: {
    async get(keys) {
      return Object.fromEntries((Array.isArray(keys) ? keys : [keys])
        .filter(key => demoValues.has(key)).map(key => [key, structuredClone(demoValues.get(key))]));
    },
    async set(values) { for (const [key, value] of Object.entries(values)) demoValues.set(key, structuredClone(value)); }
  } });

  function memorySources() {
    if (!reviewRoomKey) return [];
    return (lastSnapshot?.messages || []).filter(message => message.stableId && message.key.startsWith("id:")
      && ["user", "assistant"].includes(message.role) && !["updating", "interrupted"].includes(message.state))
      .map(message => ({ value: message.key,
        label: `${message.role === "user" ? "사용자" : "AI"} · 관찰 v${message.version} · ${message.key.slice(3)}`,
        source: { roomKey: reviewRoomKey, messageId: message.key.slice(3), version: message.version,
          hash: message.hash, variantKey: message.variantKey ?? null, observationId } }));
  }

  async function memoryRequest(type, data) {
    if (globalThis.chrome?.runtime?.id) {
      const response = await chrome.runtime.sendMessage({ type, ...data });
      if (!response?.ok) throw new Error(response?.error || "기억 저장소의 응답을 받지 못했습니다.");
      return response;
    }
    if (type === "ZETA_MEMORY_GET") return { room: await demoMemoryStore.get(data.roomKey) };
    if (type === "ZETA_MEMORY_MUTATE") return demoMemoryStore.mutate(data.roomKey, data.operation);
    throw new Error("지원하지 않는 기억 저장 요청입니다.");
  }

  function adoptMemoryRoom(value) {
    const next = MemoryCore.normalizeRoom(value, reviewRoomKey);
    // A slower request must not overwrite a newer storage event in this tab.
    if (memoryRoom && next.revision < memoryRoom.revision) return;
    if (proposal && JSON.stringify(next) !== JSON.stringify(memoryRoom)) proposalStale = true;
    memoryRoom = next;
    memoryError = "";
  }

  function reviewState() {
    const message = lastSnapshot?.messages?.filter(item => item.role === "assistant").at(-1);
    const target = ReviewCore.targetIdentity({ roomKey: reviewRoomKey, message });
    const last = lastSnapshot?.messages?.at(-1);
    const ready = !!target && !memoryLoading && !memoryError && last?.role === "assistant"
      && !lastSnapshot?.interaction?.editing && lastGenerating !== true && tracker.lastGenerating !== true
      && !["updating", "interrupted"].includes(message.state);
    if (proposal && (!ReviewCore.sameTarget(proposal.target, target) || !ready)) proposalStale = true;
    return { roomKey: reviewRoomKey, memory: memoryRoom ? MemoryCore.memoryText(memoryRoom) : "",
      memories: memoryRoom?.items || [], memoryRevision: memoryRoom?.revision || 0,
      memoryLoading: memoryLoading || !!memoryError, sources: memorySources(),
      proposal, stale: proposalStale, status: reviewStatus,
      target: target ? { ...target, ready, reason: memoryLoading ? "기억을 불러오는 중" : "생성·편집 중이거나 답변 상태를 확인 중" } : null };
  }
  function updateReview() { panel.updateReview(reviewState()); historyController?.refresh(); }
  function extractionView() {
    // Re-read the DOM for API validation; a pending MutationObserver tick must not
    // make an old message body appear current at the commit boundary.
    const current = getMessages([]);
    const tracked = new Map((lastSnapshot?.messages || []).map(message => [message.key, message]));
    const messages = current.map(message => {
      const observed = tracked.get(message.key), hash = Core.hashText(message.text);
      return { ...observed, role: message.role, text: message.text, hash,
        messageId: message.key.startsWith("id:") ? message.key.slice(3) : "",
        stableId: message.stableId && !!observed && observed.hash === hash
          && observed.variantKey === message.variantKey && observed.role === message.role,
        variantKey: message.variantKey ?? null };
    });
    const detected = Core.parseRoom(location.href);
    // context comes from the current top frame on every poll; a URL change in the
    // top document must never validate its previous room's extraction.
    const roomMatches = !detected.id || reviewRoomKey.endsWith(`:${detected.id}`);
    return { roomKey: roomMatches ? reviewRoomKey : "", observationId, messages,
      paused: paused || !!historyController?.suspendsAutomatic(), memoryLoading: memoryLoading || !!memoryError || !memoryRoom,
      interaction: interactionState(current) };
  }
  function buildLocalMemoryPrompt() {
    if (!globalThis.ZetaMemoryPromptCore) throw new Error("대화 프롬프트 기능을 불러오지 못했습니다. 확장 연결을 확인해 주세요.");
    return globalThis.ZetaMemoryPromptCore.build({ view: extractionView(), room: memoryRoom });
  }
  function updateExtractionState(value = {}) {
    let canCreatePrompt = false, promptReason = "";
    try { buildLocalMemoryPrompt(); canCreatePrompt = true; }
    catch (error) { promptReason = error.message; }
    panel.updateExtraction?.({ ...value, canCreatePrompt, promptReason });
  }
  async function createLocalMemoryPrompt() {
    const key = reviewRoomKey, epoch = memoryEpoch;
    if (!key) throw new Error("대화 프롬프트를 만들 제타 채팅방을 열어 주세요.");
    if (globalThis.chrome?.runtime?.id) {
      const live = await memoryRequest("ZETA_MEMORY_PROMPT_CONTEXT");
      if (live.roomKey !== key) throw new Error("채팅방이 바뀌었습니다. 현재 방을 다시 확인한 뒤 프롬프트를 만들어 주세요.");
    }
    const saved = await memoryRequest("ZETA_MEMORY_GET", { roomKey: key });
    if (epoch !== memoryEpoch || key !== reviewRoomKey) throw new Error("채팅방이 바뀌어 이전 자료를 사용하지 않았습니다.");
    adoptMemoryRoom(saved.room); updateReview();
    return buildLocalMemoryPrompt();
  }
  async function enterReviewRoom(key) {
    extractionController?.invalidate();
    preparedMemoryContext = null;
    const epoch = ++memoryEpoch;
    reviewRoomKey = key; memoryRoom = null; proposal = null; proposalStale = false;
    historyController?.invalidate();
    reviewStatus = ""; memoryError = ""; memoryLoading = !!key;
    if (!key) return;
    try {
      const response = await memoryRequest("ZETA_MEMORY_GET", { roomKey: key });
      if (epoch !== memoryEpoch) return;
      adoptMemoryRoom(response.room);
    } catch (error) {
      if (epoch === memoryEpoch) {
        memoryError = error.message;
        reviewStatus = `기억을 불러오지 못했습니다. 다시 확인을 눌러 주세요. ${memoryError}`;
      }
    } finally { if (epoch === memoryEpoch) { memoryLoading = false; updateReview(); } }
  }

  async function mutateMemory(operation, successMessage) {
    const key = reviewRoomKey, epoch = memoryEpoch;
    try {
      if (!key || memoryLoading || memoryError || !memoryRoom) throw new Error("방의 기억을 정상적으로 불러온 뒤 다시 시도해 주세요.");
      const result = await memoryRequest("ZETA_MEMORY_MUTATE", { roomKey: key, operation });
      if (epoch !== memoryEpoch) return false;
      adoptMemoryRoom(result.room);
      reviewStatus = successMessage; updateReview(); return true;
    } catch (error) {
      if (epoch === memoryEpoch) { reviewStatus = error.message; updateReview(); }
      return false;
    }
  }

  async function saveMemoryItem(payload) {
    try {
      const existing = payload.id ? memoryRoom?.items.find(item => item.id === payload.id) : null;
      let source = null;
      if (payload.sourceChoice === "keep") {
        if (!existing) throw new Error("편집할 기억을 다시 선택해 주세요.");
        source = existing.source;
      } else if (payload.sourceChoice && payload.sourceChoice !== "none") {
        const selected = memorySources().find(item => item.value === payload.sourceChoice);
        const expected = payload.sourceExpected;
        if (!selected || !expected || !["roomKey", "messageId", "version", "hash", "variantKey", "observationId"]
          .every(key => selected.source[key] === expected[key])) {
          throw new Error("출처 메시지가 바뀌었습니다. 작성한 기억은 유지되므로 출처를 다시 선택해 주세요.");
        }
        source = selected.source;
      }
      return await mutateMemory({ type: payload.id ? "edit" : "add", id: payload.id,
        text: payload.text, pinned: payload.pinned, category: payload.category,
        reviewStatus: payload.reviewStatus, source, expectedRevision: payload.expectedRevision },
      payload.id ? "기억 항목을 수정했습니다." : "기억 항목을 추가했습니다.");
    } catch (error) { reviewStatus = error.message; updateReview(); return false; }
  }
  function createSuggestion(issue) {
    const state = reviewState();
    if (!state.target?.ready) throw new Error("생성·편집이 멈춘 현재 AI 답변을 확인한 뒤 다시 시도하세요.");
    const memory = MemoryCore.memoryText(memoryRoom);
    if (!memory) throw new Error("수정 요청문에 사용할 기억을 먼저 채택해 주세요. 검토 대기·재검토 필요·거절 항목은 포함하지 않습니다.");
    proposal = ReviewCore.createSuggestion({ memory, issue, target: state.target });
    proposalStale = false; reviewStatus = "사용자가 지정한 문제를 바탕으로 수정 요청문을 만들었습니다.";
    updateReview(); return proposal;
  }

  async function exportRequest(type, data = {}) {
    if (!globalThis.chrome?.runtime?.id) throw new Error("확장 연결을 확인해 주세요. 확장을 새로고침한 뒤 제타 페이지도 새로고침하세요.");
    const response = await chrome.runtime.sendMessage({ type, ...data });
    if (!response?.ok) throw new Error(response?.error || "확장 프로그램의 파일 저장 응답을 받지 못했습니다.");
    return response;
  }

  async function saveExportSettings(next) {
    try {
      const settings = ExportCore.normalizeSettings(next);
      const saved = await exportRequest("ZETA_PROBE_EXPORT_SETTINGS_SAVE", { settings });
      return saved.settings;
    } catch (error) { panel.setExportStatus(`저장 위치를 적용하지 못했습니다: ${error.message}`); return false; }
  }

  async function memoryTransferRequest(type, data = {}) {
    const roomKey = reviewRoomKey, epoch = memoryEpoch;
    if (!MemoryTransfer) throw new Error("기억 JSON 기능을 불러오지 못했습니다. 확장 프로그램을 업데이트한 뒤 제타 탭을 다시 열어 주세요.");
    if (!roomKey || memoryLoading || memoryError || !memoryRoom) {
      throw new Error("현재 방의 기억을 먼저 불러와 주세요. 대화 생성 완료를 기다릴 필요는 없습니다.");
    }
    const current = () => epoch === memoryEpoch && roomKey === reviewRoomKey;
    let result;
    if (globalThis.chrome?.runtime?.id) {
      result = await memoryRequest(type, { ...data, roomKey, observationId });
    } else {
      // Offline demo: same core/store rules, no provider requests or real extension storage.
      const saved = await demoMemoryStore.getOverview(roomKey);
      const assertSnapshot = expected => {
        if (!current() || expected !== MemoryTransfer.snapshot(saved)) throw new Error("방 또는 기억이 바뀌었습니다. 자료를 다시 준비하세요.");
      };
      if (type === "ZETA_MEMORY_IMPORT_PREVIEW") result = await demoMemoryStore.previewImport(roomKey, MemoryTransfer.parseBackup(data.text, roomKey));
      else if (type === "ZETA_MEMORY_IMPORT_APPLY") result = await demoMemoryStore.importBackup(roomKey,
        MemoryTransfer.parseBackup(data.text, roomKey), data.expectedSnapshot, async () => current());
      else if (type === "ZETA_MEMORY_CONTEXT_VALIDATE") { assertSnapshot(data.sourceSignature); result = { valid: true }; }
      else if (type === "ZETA_MEMORY_CONTEXT_BUILD") result = {
        ...MemoryTransfer.buildContext({ ...saved, ...data.options }), sourceSignature: MemoryTransfer.snapshot(saved)
      };
      else {
        if (type === "ZETA_MEMORY_CONTEXT_EXPORT") assertSnapshot(data.sourceSignature);
        const context = type === "ZETA_MEMORY_CONTEXT_EXPORT";
        const value = context ? MemoryTransfer.buildContext({ ...saved, ...data.options }, { now: Date.parse(data.exportedAt) }).document
          : MemoryTransfer.createBackup(saved);
        if (!current()) throw new Error("방이 바뀌어 파일을 저장하지 않았습니다.");
        const link = document.createElement("a"), filename = `zeta-memory-${context ? "context" : "backup"}-demo.json`;
        link.href = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(value, null, 2))}`;
        link.download = filename; link.click();
        result = { download: { filename, state: "in_progress" } };
      }
    }
    if (!current()) throw new Error("채팅방이 바뀌어 이전 방의 결과를 표시하지 않았습니다.");
    return result;
  }
  async function waitMemoryDownload(result) {
    let download = result.download;
    if (!download || !Number.isSafeInteger(download.id)) return download;
    const roomKey = reviewRoomKey, epoch = memoryEpoch;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (epoch !== memoryEpoch || roomKey !== reviewRoomKey) throw new Error("방이 바뀌었습니다. 시작한 파일의 저장 상태는 Chrome 다운로드 기록에서 확인하세요.");
      try { ({ download } = await exportRequest("ZETA_PROBE_EXPORT_STATUS", { downloadId: download.id })); }
      catch { return { ...download, state: "in_progress" }; }
      if (download.state === "complete" || download.state === "interrupted") return download;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    return download;
  }
  async function buildMemoryContext(options) {
    preparedMemoryContext = null;
    const snapshotOptions = { includePending: options.includePending, includeTopic: options.includeTopic, taskText: options.taskText };
    const result = await memoryTransferRequest("ZETA_MEMORY_CONTEXT_BUILD", { options: snapshotOptions });
    preparedMemoryContext = { json: result.json, sourceSignature: result.sourceSignature,
      exportedAt: result.document.exportedAt, options: snapshotOptions };
    return { json: result.json, prompt: result.prompt, sourceSignature: result.sourceSignature };
  }
  async function downloadMemoryContext(value) {
    const prepared = preparedMemoryContext;
    if (!prepared || value.json !== prepared.json || value.sourceSignature !== prepared.sourceSignature) {
      throw new Error("현재 기억으로 외부 AI 전달 자료를 다시 만들어 주세요.");
    }
    return waitMemoryDownload(await memoryTransferRequest("ZETA_MEMORY_CONTEXT_EXPORT", prepared));
  }

  function owned(element) { return !!element?.closest?.(ownSelector); }
  function visible(element) {
    if (!element?.isConnected || owned(element)) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" && element.getClientRects().length > 0;
  }
  function query(selector, root = document) {
    if (!selector) return [];
    return [...root.querySelectorAll(selector)].filter(el => !owned(el));
  }
  function escape(value) { return CSS.escape(String(value)); }
  function localKey(element) {
    if (!ephemeralKeys.has(element)) ephemeralKeys.set(element, `dom-${++serial}`);
    return ephemeralKeys.get(element);
  }
  function cssPath(element) {
    if (element.id && document.querySelectorAll(`#${escape(element.id)}`).length === 1) return `#${escape(element.id)}`;
    const parts = [];
    for (let current = element; current && current !== document.body && parts.length < 8; current = current.parentElement) {
      let part = current.tagName.toLowerCase();
      const siblings = current.parentElement ? [...current.parentElement.children].filter(el => el.tagName === current.tagName) : [];
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(current) + 1})`;
      parts.unshift(part);
      const joined = parts.join(" > ");
      if (document.querySelectorAll(joined).length === 1) return joined;
    }
    return parts.join(" > ");
  }
  function describe(element) {
    return {
      tag: element.tagName.toLowerCase(), selector: cssPath(element),
      role: element.getAttribute("role") || "", type: element.getAttribute("type") || "",
      label: (element.getAttribute("aria-label") || element.getAttribute("placeholder") || element.getAttribute("title") || "").slice(0, 100),
      visible: visible(element)
    };
  }
  function readStatus(element) {
    const state = (element.getAttribute("data-status") || element.getAttribute("data-state") || "").toLowerCase();
    if (element.getAttribute("aria-busy") === "true" || element.getAttribute("data-streaming") === "true" || ["streaming", "generating"].includes(state)) return "streaming";
    if (["complete", "completed", "finished"].includes(state)) return "complete";
    return "unknown";
  }
  function getMessages(warnings) {
    const zetaRows = profile.messageSelector ? [] : query(MessageDOM.ZETA_ROW_SELECTOR);
    const all = profile.messageSelector ? query(profile.messageSelector)
      : zetaRows.length ? zetaRows : query(genericMessageSelector);
    // A nested matching node is not a second message. User can narrow the selector when necessary.
    const selected = new Set(all);
    const nodes = all.filter(el => {
      for (let parent = el.parentElement; parent; parent = parent.parentElement) if (selected.has(parent)) return false;
      return true;
    }).slice(-250);
    if (all.length > 250) warnings.push("메시지 후보가 많아 마지막 250개만 관찰합니다.");
    const observed = nodes.map(element => ({ element, read: MessageDOM.readMessage(element, {
      textSelector: profile.messageTextSelector, idAttribute: profile.messageIdAttribute
    }) }));
    const idCounts = new Map();
    for (const { read } of observed) {
      warnings.push(...read.warnings);
      if (read.id) idCounts.set(read.id, (idCounts.get(read.id) || 0) + 1);
    }
    // A missing/ambiguous active slide must not look like a replacement with empty text.
    let previousUserKey = null;
    return observed.filter(({ read }) => read.canRead !== false).map(({ element, read }) => {
      const stableId = !!read.id && idCounts.get(read.id) === 1;
      if (read.id && !stableId) warnings.push("중복 메시지 ID 후보가 있어 해당 행들은 임시 ID로 관찰합니다.");
      const key = stableId ? `id:${read.id}` : localKey(element);
      const message = {
        key, stableId, variantKey: read.variantKey, previousUserKey,
        role: read.role, text: read.text, status: readStatus(element),
        extraction: { mode: read.mode, blockCount: read.blockCount, idAttribute: read.idAttribute, roleEvidence: read.roleEvidence }
      };
      if (read.role === "user" && stableId) previousUserKey = key;
      return message;
    });
  }
  const controlLabel = element => (element.getAttribute("aria-label") || element.getAttribute("title") || element.textContent || "").trim();
  const controlEnabled = element => !element.disabled && element.getAttribute("aria-disabled") !== "true";
  const stopLabel = /^(stop|stop generating|stop generation|cancel generation|생성 중지|생성 멈추기|답변 중지|응답 중지|생성 취소)$/i;
  function interactionState(messages) {
    const controls = query('button, [role="button"]').filter(visible);
    const editing = controls.some(el => /^(Cancel editing|Save edit)$/.test(controlLabel(el)));
    const log = query('[role="log"][aria-label="Chat messages"]')[0];
    const last = messages.at(-1);
    const target = last?.role === "assistant" && last.stableId ? last : null;
    const rows = target ? query(MessageDOM.ZETA_ROW_SELECTOR).filter(
      el => `id:${el.getAttribute("data-key")}` === target.key) : [];
    const row = rows.length === 1 ? rows[0] : null;
    const isActive = el => {
      const slide = el.closest(".swiper-slide");
      return !slide || slide.classList.contains("swiper-slide-active");
    };
    const edits = row ? controls.filter(el => row.contains(el) && isActive(el)
      && controlLabel(el) === "Edit message") : [];
    const sends = log ? controls.filter(el => !log.contains(el)
      && controlLabel(el) === "Send") : [];
    const edit = edits.length === 1 ? edits[0] : null;
    const send = sends.length === 1 ? sends[0] : null;
    const bothBlocked = edit && send && !controlEnabled(edit) && !controlEnabled(send);
    const bothReady = edit && send && controlEnabled(edit) && controlEnabled(send);
    const busySelector = '[aria-busy="true"], [data-streaming="true"]';
    const busy = row ? [row, ...query(busySelector, row)].filter(
      el => el.matches(busySelector) && visible(el) && isActive(el)) : [];
    let signals = profile.generatingSelector ? query(profile.generatingSelector).filter(visible)
      : controls.filter(el => stopLabel.test(controlLabel(el)) && isActive(el)
        && ((row && row.contains(el)) || (log && !log.contains(el)))).concat(busy);
    const previous = target ? lastSnapshot?.messages?.find(item => item.key === target.key) : null;
    // Do not turn a temporary button reappearance or an old slide into completion.
    const bodyQuiet = !!previous && previous.hash === Core.hashText(target.text)
      && previous.chars === [...target.text].length && previous.variantKey === target.variantKey
      && Date.now() - previous.lastChangedAt >= tracker.quietMs;
    let generating = null;
    let evidence = editing ? "수정창 편집 중" : "생성 상태 근거 부족";
    if (!editing) {
      if (signals.length || bothBlocked) {
        generating = true;
        if (bothBlocked) signals = [...new Set([...signals, edit, send])];
        evidence = bothBlocked ? "현재 답변 편집·전송 버튼 비활성화" : "생성 중 표시";
      } else if (bothReady || profile.generatingSelector) {
        generating = bodyQuiet ? false : null;
        evidence = bodyQuiet ? "종료 신호와 본문 2초 안정화 관측" : "본문 안정화 확인 중";
      }
    }
    return { editing, generating, signals: signals.slice(0, 20), evidence,
      controls: controls.map(el => ({ label: controlLabel(el).slice(0, 80), disabled: !controlEnabled(el) })).filter(item => item.label).slice(-30) };
  }
  function observeAction(kind, targetKey, source = "click") {
    historyController?.invalidate("대화 전송·수정·재생성을 감지했습니다. 현재 대화를 다시 수집해 주세요.");
    extractionController?.invalidate("수정·재생성 또는 전송을 관측해 이전 추출 결과를 저장하지 않습니다.");
    action = { id: `action-${++observedActionSerial}`, kind, at: Date.now(), targetKey: targetKey || null, source };
    if (proposal && ["regenerate", "edit", "send", "stop"].includes(kind)) proposalStale = true;
    refresh();
  }
  function buildSnapshot() {
    const warnings = [];
    const ownRoom = Core.parseRoom(location.href);
    const room = ownRoom.id ? ownRoom : context?.topRoom?.id
      ? { ...context.topRoom, source: `top-frame:${context.topRoom.source}` } : ownRoom;
    const roomKey = room.id ? `${context?.topOrigin || location.origin}:${room.id}`
      : `${location.origin}:${location.pathname}:${location.hash}:${context?.topPath || ""}`;
    if (roomKey !== activeRoom) {
      panel.clearCharacterPrompt?.();
      tracker.reset(roomKey); activeRoom = roomKey; action = null; events = [];
      editingTargetKey = null;
      enterReviewRoom(room.id ? roomKey : "");
      events.push({ type: "room_changed", at: Date.now(), detail: room.id ? "URL에서 방 ID 후보를 감지했습니다." : "방 ID 미확인. 현재 문서만 관찰합니다." });
    }
    if (!room.id) warnings.push("방 ID를 확인하지 못했습니다. URL 후보 규칙에 없는 경로일 수 있습니다.");
    rawMessages = getMessages(warnings);
    const interaction = interactionState(rawMessages), signals = interaction.signals, generating = interaction.generating;
    lastGenerating = generating;
    const editors = interaction.editing ? [] : query(profile.composerSelector || editorSelector).filter(visible).filter(el => !el.closest('[role="dialog"], dialog'));
    const corrections = profile.correctionSelector ? query(profile.correctionSelector).filter(visible)
      : interaction.editing ? query(editorSelector).filter(visible)
        : query('[role="dialog"] textarea, [role="dialog"] [contenteditable="true"], dialog textarea, dialog [contenteditable="true"]').filter(visible);
    if (!profile.composerSelector && editors.length > 1) warnings.push("입력 요소가 여러 개입니다. 실제 대화 입력창을 선택해 주세요.");
    if (!rawMessages.length) warnings.push("읽을 수 있는 메시지가 없습니다. 현재 프레임과 메시지 선택자, 활성 답변 표시를 확인하세요.");
    const result = tracker.ingest(rawMessages, { now: Date.now(), generating, action });
    const extractionByKey = new Map(rawMessages.map(message => [message.key, message.extraction]));
    if (action && Date.now() - action.at > 120000) action = null;
    events = [...events, ...result.events].slice(-100);
    return {
      frame: { origin: location.origin, path: location.pathname, isTop: window === window.top, frameId: context?.frameId ?? null },
      room, profile: { ...profile }, paused, warning: [...new Set(warnings)].join(" ") || null,
      selectionNotice: notice,
      interaction: { editing: interaction.editing, generating, evidence: interaction.evidence, controls: interaction.controls },
      observedAction: action ? { ...action } : null,
      candidates: { messages: rawMessages.length, composers: editors.slice(0, 8).map(describe), corrections: corrections.slice(0, 8).map(describe), generationSignals: signals.map(describe) },
      messages: result.messages.map(message => ({ ...message, extraction: extractionByKey.get(message.key) })), events, updatedAt: Date.now()
    };
  }
  function refresh() {
    launcherController?.sync();
    if (paused) return;
    try { lastSnapshot = buildSnapshot(); panel.update(lastSnapshot); updateReview();
      if (extractionController) extractionController.tick(); else updateExtractionState(); }
    catch (error) { panel.notify(`선택자를 확인해 주세요: ${error.message}`); }
  }
  function schedule() {
    if (timer || paused) return;
    timer = setTimeout(() => { timer = null; refresh(); }, 100);
  }
  async function refreshContext() {
    if (contextPending || paused || !globalThis.chrome?.runtime?.id) return;
    contextPending = true;
    try { context = await chrome.runtime.sendMessage({ type: "ZETA_PROBE_CONTEXT" }); }
    catch { /* Reloading the extension invalidates the old script: page refresh restores it. */ }
    finally { contextPending = false; }
  }
  async function saveProfile(next) {
    try {
      const validated = {};
      for (const key of Object.keys(defaults)) validated[key] = String(next[key] || "").trim();
      for (const [key, value] of Object.entries(validated)) {
        if (key.endsWith("Selector") && value) document.querySelector(value);
      }
      if (validated.messageIdAttribute && !/^[a-zA-Z][a-zA-Z0-9:_-]{0,63}$/.test(validated.messageIdAttribute)) throw new Error("메시지 ID 속성 이름이 잘못되었습니다.");
      profile = validated;
      if (globalThis.chrome?.storage?.local) await chrome.storage.local.set({ [profileKey]: validated });
      tracker.reset(activeRoom); events = []; notice = "선택자를 저장했습니다. 메시지 관찰 기준을 다시 잡습니다.";
      refresh();
      return true;
    } catch (error) { panel.notify(`저장하지 못했습니다: ${error.message}`); return false; }
  }
  function beginPick(kind) {
    pickingCleanup?.();
    const overlay = document.createElement("div");
    overlay.dataset.zetaProbeOwned = "picker";
    overlay.style.cssText = "position:fixed;pointer-events:none;border:3px solid #818cf8;background:#818cf822;z-index:2147483646;box-sizing:border-box;";
    document.documentElement.append(overlay);
    const findTarget = event => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || owned(target) || ["HTML", "BODY"].includes(target.tagName)) return null;
      if (kind === "message") return target.closest(MessageDOM.ZETA_ROW_SELECTOR)
        || target.closest('[data-message-id], [data-messageid], [data-message-role], article, [role="listitem"]') || target;
      if (["composer", "correction"].includes(kind)) return target.closest(editorSelector + ', input[type="text"]') || target;
      return target.closest('button, [role="button"], [aria-busy], [data-streaming]') || target;
    };
    const move = event => {
      const target = findTarget(event);
      if (!target) { overlay.style.display = "none"; return; }
      const rect = target.getBoundingClientRect();
      Object.assign(overlay.style, { display: "block", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
    };
    const click = event => {
      const target = findTarget(event);
      if (!target) return;
      event.preventDefault(); event.stopImmediatePropagation();
      let selector = cssPath(target);
      if (kind === "message") {
        const attr = ["data-message-id", "data-messageid", "data-message-role"].find(name => target.hasAttribute(name));
        if (MessageDOM.isZetaRow(target)) selector = MessageDOM.ZETA_ROW_SELECTOR;
        else if (attr) selector = `[${attr}]`;
        else if (target.hasAttribute("data-testid")) selector = `[data-testid="${escape(target.getAttribute("data-testid"))}"]`;
      }
      const field = { message: "messageSelector", composer: "composerSelector", correction: "correctionSelector", generating: "generatingSelector" }[kind];
      pickingCleanup();
      notice = `선택한 요소: ${selector}. 메시지는 반복되는 말풍선 전체가 선택되는지 확인하세요.`;
      saveProfile({ ...profile, [field]: selector });
    };
    const key = event => { if (event.key === "Escape") { event.preventDefault(); pickingCleanup(); panel.notify("요소 선택을 취소했습니다."); } };
    pickingCleanup = () => {
      document.removeEventListener("pointermove", move, true); document.removeEventListener("click", click, true);
      document.removeEventListener("keydown", key, true); overlay.remove(); pickingCleanup = null;
    };
    document.addEventListener("pointermove", move, true); document.addEventListener("click", click, true); document.addEventListener("keydown", key, true);
    panel.notify("확인할 화면 요소를 클릭하세요. 이 클릭은 제타에 전달되지 않습니다. 취소: Esc");
  }
  async function exportReport(includeText = false) {
    if (exportBusy) return;
    if (!lastSnapshot) { panel.setExportStatus("메시지 관찰 결과를 먼저 확인해 주세요."); return; }
    const report = {
      schemaVersion: 1, exportedAt: new Date().toISOString(),
      extensionVersion: globalThis.chrome?.runtime?.getManifest?.().version || "0.15.0",
      liveZetaSelectorsVerified: false,
      note: "DOM 관찰 보고서. 후보/안정화/속성 신호는 제타 서버 생성 완료를 보장하지 않습니다. 누락은 삭제를 의미하지 않습니다.",
      ...lastSnapshot,
      ...(includeText ? { messageTexts: rawMessages.map(({ key, text }) => ({ key, text })) } : {})
    };
    // Standalone local demo only. Never use the iframe link fallback on a live Zeta page.
    const localDemo = location.protocol === "file:" || ["127.0.0.1", "localhost"].includes(location.hostname);
    if (localDemo && !globalThis.chrome?.runtime?.id) {
      const options = ExportCore.makeDownload(report, ExportCore.DEFAULT_SETTINGS);
      const link = document.createElement("a");
      link.href = options.url; link.download = options.filename.split("/").pop(); link.click();
      panel.setExportStatus("데모 다운로드를 요청했습니다. 하위 폴더 지정과 저장 완료 확인은 설치된 확장에서 사용할 수 있습니다.");
      return;
    }
    exportBusy = true;
    let download = null;
    panel.setExportStatus("확장 프로그램에 파일 저장을 요청하고 있습니다…", true);
    try {
      ({ download } = await exportRequest("ZETA_PROBE_EXPORT", { report }));
      panel.setExportStatus(`다운로드 시작 · ${download.filename}`, true);
      for (let attempt = 0; attempt < 60; attempt++) {
        const response = await exportRequest("ZETA_PROBE_EXPORT_STATUS", { downloadId: download.id });
        download = response.download;
        if (download.state === "complete") {
          panel.setExportStatus(`저장 완료 · ${download.filename}${includeText ? " (메시지 본문 포함)" : " (메시지 본문 제외)"}`);
          return;
        }
        if (download.state === "interrupted") {
          panel.setExportStatus(download.error === "USER_CANCELED" ? "저장을 취소했습니다."
            : `다운로드가 중단되었습니다: ${download.error || "원인 미확인"}. 크롬 다운로드 기록을 확인해 주세요.`);
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 500));
      }
      panel.setExportStatus("다운로드가 아직 진행 중입니다. 최종 결과는 크롬 다운로드 기록(Ctrl+J)에서 확인하세요.");
    } catch (error) {
      panel.setExportStatus(download
        ? `다운로드는 시작했지만 완료 상태를 확인하지 못했습니다. 크롬 다운로드 기록(Ctrl+J)을 확인하세요. ${error.message}`
        : `파일 저장 요청 실패: ${error.message}`);
    } finally { exportBusy = false; }
  }
  const panel = globalThis.ZetaProbePanel.mount({
    onHistoryCollect: () => historyController?.collect(),
    onHistoryCancel: () => historyController?.cancel(),
    onHistoryExport: () => historyController?.save(),
    onHistoryExtract: () => historyController?.extract(),
    onHistoryConfirmBeginning: () => historyController?.confirmBeginning(),
    onRequestOpen: () => launcherController ? launcherController.toggle() : panel.setOpen(!panel.isOpen()),
    onImportCharacterSettings: async () => {
      if (!ScreenReader || !screenPromptService) throw new Error("화면 읽기 모듈을 불러오지 못했습니다. 확장과 제타 페이지를 새로고침해 주세요.");
      const context = await screenPromptService.collect();
      if (!screenPromptService.isCurrent(context)) throw new Error("읽은 뒤 프로필이 바뀌었습니다. 현재 화면에서 다시 불러와 주세요.");
      const response = await chrome.runtime.sendMessage({ type: "ZETA_CHARACTER_CONTEXT_OPEN", context });
      if (!response?.ok) throw new Error(response?.error || "읽은 설정을 생성 화면에 전달하지 못했습니다.");
      return response;
    },
    onOpenImageSettings: async () => {
      const response = await chrome.runtime.sendMessage({ type: "ZETA_IMAGE_SETTINGS_OPEN" });
      if (!response?.ok) throw new Error(response?.error || "이미지 API 설정 화면을 열지 못했습니다.");
    },
    onExtractMemory: () => extractionController?.extractNow(),
    onCreateMemoryPrompt: createLocalMemoryPrompt,
    onMemoryBackupExport: async () => waitMemoryDownload(await memoryTransferRequest("ZETA_MEMORY_BACKUP_EXPORT")),
    onMemoryImportPreview: text => memoryTransferRequest("ZETA_MEMORY_IMPORT_PREVIEW", { text }),
    onMemoryImportApply: async payload => {
      const result = await memoryTransferRequest("ZETA_MEMORY_IMPORT_APPLY", payload);
      adoptMemoryRoom(result.room); updateReview(); return result;
    },
    onMemoryContextBuild: buildMemoryContext,
    onMemoryContextDownload: downloadMemoryContext,
    onMemoryContextValidate: async value => {
      try { return (await memoryTransferRequest("ZETA_MEMORY_CONTEXT_VALIDATE", value)).valid === true; }
      catch { return false; }
    },
    onValidateMemoryPrompt: async result => {
      try { return typeof result?.sourceSignature === "string"
        && result.sourceSignature === (await createLocalMemoryPrompt()).sourceSignature; }
      catch { return false; }
    },
    onOpenMemoryExtractionSettings: async () => {
      const response = await chrome.runtime.sendMessage({ type: "ZETA_IMAGE_SETTINGS_OPEN" });
      if (!response?.ok) throw new Error(response?.error || "기억 추출 설정을 열지 못했습니다.");
    },
    onRefresh: () => { refreshContext().then(refresh); if (memoryError && reviewRoomKey) enterReviewRoom(reviewRoomKey); },
    onPause: value => {
      extractionController?.invalidate(); paused = value;
      if (lastSnapshot) panel.update({ ...lastSnapshot, paused });
      if (!paused) refresh(); else extractionController?.tick();
    },
    onPick: beginPick, onSaveProfile: saveProfile,
    onResetProfile: () => saveProfile({ ...defaults }),
    onMarkAction: kind => {
      const target = lastSnapshot?.messages?.filter(message => message.role === "assistant").at(-1);
      action = { id: `action-${++observedActionSerial}`, kind, at: Date.now(), targetKey: target?.key || null, source: "manual" };
      events.push({ type: "action_marker", at: Date.now(), detail: `${kind}: 사용자가 관찰 표시만 남겼습니다. 제타 동작은 실행하지 않았습니다.` });
      panel.notify("관찰 표시를 남겼습니다. 실제 제타 버튼은 사용자가 직접 조작하세요."); refresh();
    },
    onExport: exportReport, onSaveExportSettings: saveExportSettings, onSaveMemoryItem: saveMemoryItem,
    onPinMemoryItem: payload => mutateMemory({ id: payload.id, pinned: payload.pinned,
      expectedRevision: payload.expectedRevision, type: "pin" }, payload.pinned ? "기억을 고정했습니다. 검토 상태는 유지하며 자동 갱신으로 변경되지 않습니다." : "기억의 고정을 해제했습니다. 검토 상태는 유지됩니다."),
    onReviewMemoryItem: payload => mutateMemory({ id: payload.id, reviewStatus: payload.reviewStatus,
      expectedRevision: payload.expectedRevision, type: "review" }, "기억의 검토 상태를 변경했습니다. 채택한 기억만 수정 요청문에 사용합니다."),
    onDeleteMemoryItem: payload => mutateMemory({ id: payload.id, expectedRevision: payload.expectedRevision, type: "delete" }, "기억 항목을 삭제했습니다."),
    onCreateSuggestion: createSuggestion
  }, { initialOpen: false, launcherVisible: window === window.top });
  const launcherController = globalThis.ZetaPanelLauncher?.createController({
    doc: document, win: window, panel, extensionId: globalThis.chrome?.runtime?.id,
    sendMessage: message => chrome.runtime.sendMessage(message)
  });
  if (globalThis.ZetaHistoryController && globalThis.ZetaHistoryCollector) {
    const historyContext = () => {
      const detected = Core.parseRoom(location.href);
      const interaction = interactionState(getMessages([]));
      return { roomKey: reviewRoomKey, observationId,
        ready: !!reviewRoomKey && !!memoryRoom && !memoryLoading && !memoryError
          && (!detected.id || reviewRoomKey.endsWith(`:${detected.id}`))
          && !!document.querySelector('[role="log"][aria-label="Chat messages"]')
          && !interaction.editing && interaction.generating !== true };
    };
    historyController = globalThis.ZetaHistoryController.createController({
      getContext: historyContext,
      createCollector: callbacks => globalThis.ZetaHistoryCollector.createCollector({ document, profile: () => profile, ...callbacks }),
      readMounted: () => globalThis.ZetaHistoryCollector.readHistoryBatch(document, profile),
      request: (type, data) => memoryRequest(type, data),
      exportArchive: async (identity, archive) => {
        if (globalThis.chrome?.runtime?.id) return waitMemoryDownload(await memoryRequest("ZETA_HISTORY_EXPORT", identity));
        const link = document.createElement("a"); link.download = "zeta-chat-archive-demo.json";
        link.href = `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(archive, null, 2))}`; link.click();
        return { state: "in_progress", filename: link.download };
      },
      onStart: () => extractionController?.invalidate("대화 원문 작업 중에는 최근 대화 자동 추출을 잠시 보류합니다."),
      onView: view => panel.updateHistory?.(view),
      onSaved: room => { if (room?.roomKey === reviewRoomKey) { adoptMemoryRoom(room); updateReview(); } }
    });
    globalThis.addEventListener?.("pagehide", () => historyController.invalidate());
    // Returning from the settings tab must enable extraction after a key is
    // registered, without exposing session-storage credentials to content scripts.
    globalThis.addEventListener?.("focus", () => {
      if (historyController.suspendsAutomatic()) void historyController.refreshStatus();
    });
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && historyController.suspendsAutomatic()) void historyController.refreshStatus();
    });
  }
  if (globalThis.ZetaMemoryExtractionController && globalThis.chrome?.runtime?.id) {
    extractionController = globalThis.ZetaMemoryExtractionController.createController({
      request: (type, data = {}) => memoryRequest(type, data), getView: extractionView,
      onState: updateExtractionState,
      onSaved: room => { if (room?.roomKey === reviewRoomKey) { adoptMemoryRoom(room); updateReview(); } }
    });
    extractionController.refreshSettings();
    globalThis.addEventListener?.("pagehide", () => extractionController.destroy());
  }
  // Observe real site controls without preventing clicks, typing, or submitting anything.
  document.addEventListener("click", event => {
    if (!event.isTrusted || paused || pickingCleanup) return;
    const button = event.target instanceof Element ? event.target.closest('button, [role="button"]') : null;
    if (!button || owned(button) || !controlEnabled(button)) return;
    const label = controlLabel(button);
    const row = button.closest(MessageDOM.ZETA_ROW_SELECTOR);
    const key = row?.getAttribute("data-key");
    const targetKey = key ? `id:${key}` : lastSnapshot?.messages?.filter(message => message.role === "assistant").at(-1)?.key;
    if (label === "Edit message") { extractionController?.invalidate(); editingTargetKey = targetKey; schedule(); }
    else if (label === "Cancel editing") { editingTargetKey = null; schedule(); }
    else if (label === "Save edit") { observeAction("edit", editingTargetKey || targetKey); editingTargetKey = null; }
    else if (label === "Regenerate answers") observeAction("regenerate", targetKey);
    else if (stopLabel.test(label)) observeAction("stop", targetKey);
    else if (label === "Send") observeAction("send", targetKey);
  }, true);
  const observer = new MutationObserver(records => {
    if (records.some(record => !owned(record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement))) schedule();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["data-key", "id", "data-message-id", "data-messageid", "data-message-role", "data-role", "data-author", "data-sender-type", "data-status", "data-state", "data-streaming", "aria-busy", "aria-hidden", "aria-disabled", "disabled", "hidden", "class", "style"] });
  if (globalThis.chrome?.runtime?.onMessage) chrome.runtime.onMessage.addListener((message, _sender, respond) => {
    if (["ZETA_HISTORY_ARCHIVE_GET", "ZETA_HISTORY_ARCHIVE_VALIDATE", "ZETA_HISTORY_CHUNK_GET", "ZETA_HISTORY_CHUNK_VALIDATE"].includes(message?.type)) {
      if (_sender?.id !== chrome.runtime.id) return;
      try { respond(historyController?.receive(message) || { ok: false, valid: false }); }
      catch { respond({ ok: false, valid: false }); }
      return;
    }
    if (message?.type === "ZETA_MEMORY_TRANSFER_CURRENT") {
      if (_sender?.id !== chrome.runtime.id) return;
      const detected = Core.parseRoom(location.href);
      const matches = !detected.id || reviewRoomKey.endsWith(`:${detected.id}`);
      respond({ roomKey: matches && !memoryLoading && !memoryError ? reviewRoomKey : "", observationId });
      return;
    }
    if (message?.type === "ZETA_MEMORY_OVERVIEW_SOURCE") {
      if (_sender?.id !== chrome.runtime.id || message.roomKey !== reviewRoomKey) return;
      const view = extractionView();
      if (view.roomKey !== message.roomKey || !view.messages.length) return;
      respond({ roomKey: view.roomKey, messages: view.messages.map(({ messageId, hash, variantKey, role, stableId }) =>
        ({ messageId, hash, variantKey, role, stableId })) });
      return;
    }
    if (message?.type === "ZETA_MEMORY_EXTRACTION_SNAPSHOT_VALIDATE") {
      if (_sender?.id !== chrome.runtime.id) return;
      respond({ valid: extractionController?.isCurrent(message.snapshot) === true });
      return;
    }
    if (message?.type === "ZETA_CHARACTER_COLLECT") {
      if (_sender?.id !== chrome.runtime.id || window !== window.top || !screenPromptService) return;
      screenPromptService.collect().then(result => {
        if (!screenPromptService.isCurrent(result)) throw new Error("읽은 뒤 프로필이 바뀌었습니다. 다시 불러와 주세요.");
        respond({ ok: true, ...result });
      }).catch(error => respond({ ok: false, error: error?.message || "프로필 설정을 읽지 못했습니다." }));
      return true;
    }
    if (message?.type === "ZETA_CHARACTER_SCREEN_CONTEXT") {
      if (_sender?.id === chrome.runtime.id && window === window.top) respond({ ok: true, sourceUrl: location.href });
      return;
    }
    if (message?.type === "ZETA_CHARACTER_SCREEN_READ") {
      if (_sender?.id !== chrome.runtime.id || window !== window.top || message.kind !== "lorebook" || !ScreenReader) return;
      try {
        const result = ScreenReader.readDocument(document, location.href);
        respond({ ok: result.kind === "lorebook", ...result });
      } catch { respond({ ok: false, error: "공개 설정집 본문을 읽지 못했습니다." }); }
      return;
    }
    const opening = launcherController?.receive(message, _sender);
    if (opening) {
      opening.then(respond).catch(() => respond({ ok: false, error: "진단 패널을 열지 못했습니다." }));
      return true;
    }
  });
  if (globalThis.chrome?.storage?.onChanged) chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[globalThis.ZetaMemoryExtractionController?.SETTINGS_KEY]) extractionController?.refreshSettings();
    if (changes[globalThis.ZetaMemoryExtractionController?.SETTINGS_KEY]) {
      if (historyController?.getState().phase === "extracting") void historyController.cancel();
      void historyController?.refreshStatus();
    }
    if (reviewRoomKey && changes[MemoryCore.storageKey(reviewRoomKey)]) {
      try {
        const value = changes[MemoryCore.storageKey(reviewRoomKey)].newValue;
        if (value === undefined) throw new Error("기억 저장 데이터가 제거되었습니다. 다시 확인을 눌러 주세요.");
        adoptMemoryRoom(value); updateReview();
      } catch (error) { memoryError = error.message; reviewStatus = `다른 화면에서 변경한 기억을 읽지 못했습니다. ${memoryError}`; updateReview(); }
    }
    if (!changes[ExportCore.SETTINGS_KEY]) return;
    try { panel.setExportSettings(ExportCore.normalizeSettings(changes[ExportCore.SETTINGS_KEY].newValue ?? ExportCore.DEFAULT_SETTINGS)); }
    catch { panel.setExportStatus("저장 위치 설정을 읽지 못했습니다. 올바른 하위 폴더를 다시 적용하세요."); }
  });
  globalThis.__zetaProbe = Object.freeze({ refresh, snapshot: () => lastSnapshot });
  (async () => {
    try {
      if (globalThis.chrome?.storage?.local) {
        const saved = await chrome.storage.local.get(profileKey);
        profile = { ...defaults, ...saved[profileKey] };
      }
    } catch { notice = "설정 저장소를 읽지 못했습니다. 기본 후보로 시작합니다."; }
    panel.setExportSettings(ExportCore.DEFAULT_SETTINGS);
    if (globalThis.chrome?.runtime?.id) {
      try { panel.setExportSettings((await exportRequest("ZETA_PROBE_EXPORT_SETTINGS_GET")).settings); }
      catch (error) { panel.setExportStatus(`저장 위치를 읽지 못했습니다: ${error.message}`); }
    }
    await refreshContext(); refresh();
    setInterval(() => { refreshContext(); refresh(); }, 1000);
  })();
})();
