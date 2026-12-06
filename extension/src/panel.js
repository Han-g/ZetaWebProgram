/* Step-one diagnostics only. No page input is changed by this panel. */
(function (global) {
  "use strict";

  const PROFILE_FIELDS = [
    ["messageSelector", "메시지 한 개의 선택자", ".message-row"],
    ["messageTextSelector", "본문 블록 선택자 (비우면 자동)", ".chat"],
    ["messageIdAttribute", "메시지 ID 속성 (비우면 자동)", "data-key"],
    ["composerSelector", "대화 입력창 선택자", "textarea"],
    ["correctionSelector", "수정창 입력 요소 선택자", "textarea"],
    ["generatingSelector", "생성 중일 때 보이는 요소 선택자", "button[aria-label='생성 중지']"],
  ];
  const STATES = {
    unknown: "미확인",
    baseline: "최초 관찰",
    observed: "관찰됨",
    updating: "내용 변경 중",
    streaming: "생성 중 신호",
    settled_candidate: "변경 멈춤 · 완료 미확정",
    completion_candidate: "완료 후보",
    complete_signal: "DOM 완료 신호",
    revision_candidate: "교체 후보",
    interrupted: "중지됨 · 완료 미확정",
    variant_selected: "활성 답변 선택 변경",
    identity_uncertain: "식별 불확실",
  };
  const EVENTS = {
    baseline: "최초 관찰",
    added: "새 요소 관찰",
    new: "새 요소 관찰",
    message_added: "새 요소 관찰",
    updating: "내용 변경",
    text_changed: "내용 변경",
    revision_candidate: "교체 후보",
    settled_candidate: "변경 멈춤",
    complete_signal: "DOM 완료 신호",
    completion_candidate: "완료 후보",
    room_changed: "방 변경",
    action_marked: "관찰 표시",
    identity_uncertain: "식별 불확실",
    message_observed: "새 요소 관찰",
    text_changed_unverified: "식별 불확실한 변경",
    text_updated: "내용 변경",
    completion_signal: "DOM 완료 신호",
    action_marker: "관찰 표시",
    interrupted: "생성 중지 관측",
    replacement_candidate: "다른 ID 답변 교체 후보",
    variant_selected: "활성 답변 선택 변경",
    action_observed: "제타 작업 클릭 관측",
    generation_started: "생성 시작 신호",
    generation_ended: "생성 종료 신호",
    generation_interrupted: "생성 중지 관측",
  };
  const ROLES = { user: "사용자", assistant: "AI", unknown: "발화자 미확인" };
  const CATEGORY_LABELS = global.ZetaMemoryCore?.CATEGORY_LABELS || {
    character: "인물 설정", relationship: "관계", event: "사건", promise: "약속", situation: "현재 상황", uncategorized: "분류 필요"
  };
  const REVIEW_STATUS_LABELS = global.ZetaMemoryCore?.REVIEW_STATUS_LABELS || {
    pending: "검토 대기", accepted: "채택", needs_review: "재검토 필요", rejected: "거절"
  };
  const MEMORY_CATEGORIES = ["character", "relationship", "event", "promise", "situation"];
  const MEMORY_REVIEW_STATUSES = ["pending", "accepted", "needs_review", "rejected"];
  const MEMORY_ORIGINS = { manual: "사용자 입력", automatic: "자동 추출", legacy: "이전 버전에서 이관" };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function short(value, limit = 180) {
    if (value === null || value === undefined) return "—";
    const text = typeof value === "object" ? JSON.stringify(value) : String(value);
    return text.length > limit ? text.slice(0, limit) + "…" : text;
  }

  function clock(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString("ko-KR");
  }

  function profileValues(value) {
    return Object.fromEntries(PROFILE_FIELDS.map(([name]) => [name, String(value?.[name] ?? "")]));
  }

  function mount(callbacks = {}) {
    const previous = document.getElementById("zeta-probe-root");
    if (previous) throw new Error("Zeta 진단 패널이 이미 표시되어 있습니다.");

    const host = el("div");
    host.id = "zeta-probe-root";
    host.dataset.zetaProbeOwned = "true";
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483646;pointer-events:none;visibility:hidden;";
    const shadow = host.attachShadow({ mode: "open" });
    const style = el("style");
    style.textContent = `
      :host { all: initial; color-scheme: light; }
      *, *::before, *::after { box-sizing: border-box; }
      [hidden] { display: none !important; }
      button, input, textarea, select { font: inherit; }
      button { cursor: pointer; }
      button:disabled { cursor: not-allowed; opacity: .6; }
      button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, summary:focus-visible {
        outline: 3px solid #a5b4fc; outline-offset: 2px;
      }
      .launcher, .shell { pointer-events: auto; font: 12px/1.5 system-ui, 'Malgun Gothic', sans-serif; }
      .launcher { border: 1px solid #4f46e5; border-radius: 999px; background: #4338ca; color: white;
        padding: 10px 16px; box-shadow: 0 4px 20px #0003; }
      .shell { width: min(380px, calc(100vw - 32px)); max-width: min(380px, calc(100vw - 32px));
        min-width: min(270px, calc(100vw - 32px)); max-height: 80vh; min-height: 150px;
        overflow: auto; resize: vertical; border: 1px solid #cbd5e1; border-radius: 14px;
        background: #f8fafc; color: #0f172a; box-shadow: 0 8px 36px #0004; text-align: left; }
      .header { display:flex; align-items:center; justify-content:space-between; gap:8px;
        padding:12px 14px; background:#172554; color:white; position:sticky; top:0; z-index:2; }
      .title { margin:0; font-size:14px; font-weight:750; }
      .subtitle { font-size:10px; color:#c7d2fe; }
      .collapse { border:1px solid #64748b; background:transparent; color:white; border-radius:7px;
        padding:4px 8px; white-space:nowrap; }
      .body { padding:12px; display:grid; gap:12px; }
      .section { background:white; border:1px solid #e2e8f0; border-radius:9px; padding:10px; min-width:0; }
      .heading { font-size:12px; font-weight:750; margin:0 0 7px; }
      .muted { color:#64748b; font-size:11px; margin:5px 0 0; }
      .meta { margin:0; display:grid; grid-template-columns:65px minmax(0,1fr); gap:4px 7px; }
      .meta dt { color:#64748b; }
      .meta dd { margin:0; overflow-wrap:anywhere; }
      .row { display:flex; gap:6px; flex-wrap:wrap; align-items:center; }
      .button { border:1px solid #cbd5e1; color:#334155; background:white; border-radius:6px;
        padding:6px 8px; font-size:11px; }
      .primary { background:#4338ca; border-color:#4338ca; color:white; }
      .notice { border-radius:7px; padding:8px; margin:0; overflow-wrap:anywhere; font-size:11px;
        background:#eff6ff; color:#1e40af; border:1px solid #bfdbfe; }
      .warning { background:#fffbeb; color:#92400e; border-color:#fde68a; }
      .count { color:#4338ca; font-weight:700; }
      .candidate { padding-top:6px; margin-top:6px; border-top:1px solid #f1f5f9; overflow-wrap:anywhere; }
      .code { font-family:ui-monospace, Consolas, monospace; font-size:10px; overflow-wrap:anywhere; }
      .list { display:grid; gap:6px; }
      .message { border-left:3px solid #c7d2fe; background:#f8fafc; padding:6px 8px; min-width:0; }
      .message-title { font-size:11px; font-weight:650; }
      .message-meta { font-size:10px; color:#64748b; overflow-wrap:anywhere; }
      .state { color:#4338ca; }
      .events { max-height:180px; overflow:auto; }
      .event { padding:5px 0; border-bottom:1px solid #f1f5f9; font-size:10px; overflow-wrap:anywhere; }
      .event-time { color:#64748b; margin-right:5px; }
      details > summary { cursor:pointer; font-weight:700; }
      .profile { display:grid; gap:8px; margin-top:9px; }
      .field { display:grid; gap:3px; font-size:11px; color:#475569; }
      .field input, .field textarea, .field select { border:1px solid #cbd5e1; border-radius:5px; width:100%; min-width:0;
        padding:6px; background:white; color:#0f172a; font-family:ui-monospace,Consolas,monospace; font-size:11px; }
      .field textarea { resize:vertical; min-height:70px; line-height:1.6; }
      .review-fields { display:grid; gap:8px; margin-top:10px; }
      .review-proposal { min-height:150px !important; }
      .memory-list { display:grid; gap:8px; max-height:340px; overflow:auto; }
      .memory-item { border:1px solid #cbd5e1; border-radius:7px; padding:8px; background:#f8fafc; }
      .memory-text { white-space:pre-wrap; overflow-wrap:anywhere; margin:5px 0; }
      .memory-actions { margin-top:7px; }
      .check { display:flex; align-items:flex-start; gap:6px; font-size:11px; }
      .check input { margin:3px 0 0; }
      .footer { font-size:10px; color:#64748b; }
    `;
    shadow.append(style);

    let open = true;
    let paused = false;
    let destroyed = false;
    let profileDirty = false;
    let lastLoadedProfile = null;
    let latestSnapshot = null;
    let exportSettingsDirty = false;
    let exportBusy = false;
    let latestExportSettings = { folder: "ZetaWebProgram/reports", saveAs: false };
    let latestReview = { roomKey: "", memory: "", memories: [], memoryRevision: 0,
      memoryLoading: false, sources: [], target: null, proposal: null, stale: false, status: "" };
    let memoryDirty = false;
    let reviewBusy = false;
    let reviewEpoch = 0;
    let lastReviewStatus = "";
    let issueDirty = false;
    let editingMemory = null;
    let selectedSource = null;
    let memoryListKey = "";
    let sourceOptionsKey = "";

    const launcher = el("button", "launcher", "제타 진단 열기");
    launcher.type = "button";
    const shell = el("section", "shell");
    shell.setAttribute("aria-label", "제타 웹 1단계 진단");
    const header = el("header", "header");
    const titleBox = el("div");
    titleBox.append(el("h2", "title", "Zeta Web · 연결 진단"), el("div", "subtitle", "1단계 · 관찰 결과는 후보로 구분합니다"));
    const collapse = el("button", "collapse", "접기");
    collapse.type = "button";
    header.append(titleBox, collapse);
    const body = el("div", "body");
    shell.append(header, body);
    shadow.append(launcher, shell);

    // Keep both the launcher and the expanded panel above the site's editor and answer controls.
    // This runs independently of message observation, including while paused.
    let placementFrame = 0;
    const watchedInputs = new Set();
    const inputResize = new ResizeObserver(schedulePlacement);

    function schedulePlacement() {
      if (destroyed || placementFrame) return;
      placementFrame = requestAnimationFrame(() => {
        placementFrame = 0;
        positionPanel();
      });
    }

    function positionPanel() {
      if (destroyed || !host.isConnected) return;
      const viewport = window.visualViewport;
      const viewTop = viewport?.offsetTop ?? 0;
      const viewHeight = viewport?.height ?? window.innerHeight;
      const viewBottom = viewTop + viewHeight;
      const inputSelector = 'textarea, [contenteditable="true"], [role="textbox"]';
      const visibleInputs = new Map();
      const answerControls = [];
      const answerLabel = /^(Edit message|Regenerate answers|Regenerate with a request|Previous answer|Next answer|Report message)$/;
      const candidates = document.querySelectorAll(`${inputSelector}, button, [role="button"]`);
      for (const node of candidates) {
        if (node.closest("[data-zeta-probe-owned]")) continue;
        const label = (node.getAttribute("aria-label") || node.getAttribute("title") || node.textContent || "").trim();
        const answerControl = answerLabel.test(label);
        if (!node.matches(inputSelector) && !/^(Send|Save edit|Cancel editing)$/.test(label) && !answerControl) continue;
        const rect = node.getBoundingClientRect();
        const css = getComputedStyle(node);
        if (rect.width <= 0 || rect.height <= 0 || css.visibility === "hidden" || css.display === "none"
          || rect.bottom <= viewTop || rect.top >= viewBottom || rect.right <= 0 || rect.left >= window.innerWidth) continue;
        if (answerControl) {
          const slide = node.closest(".swiper-slide");
          if (!slide || slide.classList.contains("swiper-slide-active")) answerControls.push([node, rect]);
        } else visibleInputs.set(node, rect);
      }
      // Protect the last visible answer's action bar, not every historical row.
      const rows = [...document.querySelectorAll('[role="log"][aria-label="Chat messages"] [data-key^="message-"]')];
      const answerRow = rows.filter(row => answerControls.some(([node]) => row.contains(node))).at(-1);
      const lowestBar = Math.max(0, ...answerControls.map(([, rect]) => rect.bottom));
      const barHeight = Math.max(0, ...answerControls.map(([, rect]) => rect.height));
      for (const [node, rect] of answerControls) {
        if (answerRow ? answerRow.contains(node) : rect.bottom >= lowestBar - barHeight - 8) {
          visibleInputs.set(node, rect);
        }
      }
      for (const node of watchedInputs) {
        if (!visibleInputs.has(node)) { inputResize.unobserve(node); watchedInputs.delete(node); }
      }
      for (const node of visibleInputs.keys()) {
        if (!watchedInputs.has(node)) { watchedInputs.add(node); inputResize.observe(node); }
      }
      const boundary = Math.min(viewBottom, ...[...visibleInputs.values()].map(rect => rect.top));
      const bottom = Math.max(16, window.innerHeight - boundary + 12);
      const available = Math.max(0, window.innerHeight - bottom - viewTop - 12);
      const maxHeight = Math.min(viewHeight * 0.8, available);
      host.style.bottom = `${bottom}px`;
      host.style.visibility = available >= 80 ? "visible" : "hidden";
      shell.style.maxHeight = `${maxHeight}px`;
      shell.style.minHeight = `${Math.min(150, maxHeight)}px`;
    }

    const notice = el("p", "notice");
    notice.setAttribute("role", "status");
    notice.hidden = true;
    const warning = el("p", "notice warning");
    warning.hidden = true;
    const pickNotice = el("p", "notice");
    pickNotice.hidden = true;
    body.append(notice, warning, pickNotice);

    function section(title) {
      const node = el("section", "section");
      node.append(el("h3", "heading", title));
      body.append(node);
      return node;
    }

    function notify(message) {
      if (destroyed) return;
      notice.textContent = short(message, 500);
      notice.hidden = !message;
    }

    async function invoke(name, ...args) {
      if (destroyed) return;
      try {
        if (typeof callbacks[name] !== "function") return;
        return await callbacks[name](...args);
      } catch (error) {
        notify(error?.message || "처리 중 오류가 발생했습니다.");
        throw error;
      }
    }

    function button(label, action, primary = false) {
      const node = el("button", "button" + (primary ? " primary" : ""), label);
      node.type = "button";
      node.addEventListener("click", () => {
        Promise.resolve().then(action).catch(() => {});
      });
      return node;
    }

    const context = section("방과 프레임");
    const meta = el("dl", "meta");
    const metaNodes = {};
    for (const [key, label] of [["room", "방 ID"], ["source", "ID 근거"], ["frame", "프레임"], ["origin", "호스트"], ["path", "경로"], ["updated", "최근 갱신"]]) {
      const value = el("dd");
      metaNodes[key] = value;
      meta.append(el("dt", "", label), value);
    }
    context.append(meta);
    const controlRow = el("div", "row");
    controlRow.style.marginTop = "9px";
    const pauseButton = button("관찰 일시정지", async () => {
      await invoke("onPause", !paused);
    });
    controlRow.append(button("다시 확인", () => invoke("onRefresh")), pauseButton);
    context.append(controlRow);

    const candidateSection = section("찾은 요소 후보");
    const candidateSummary = el("div", "muted");
    const candidateList = el("div");
    candidateSection.append(candidateSummary, candidateList);
    const pickRow = el("div", "row");
    pickRow.style.marginTop = "9px";
    for (const [kind, label] of [["message", "메시지 선택"], ["composer", "입력창 선택"], ["correction", "수정창 선택"], ["generating", "생성 신호 선택"]]) {
      pickRow.append(button(label, () => invoke("onPick", kind)));
    }
    candidateSection.append(pickRow, el("p", "muted", "버튼을 누른 뒤 페이지의 요소를 선택합니다. 제타 수정창은 말풍선 안에도 나타납니다. 직접 연 뒤 대화 입력창과 구분해 선택하세요."));

    const messageSection = section("메시지 관찰 · 최근 8개");
    const messageList = el("div", "list");
    messageSection.append(messageList, el("p", "muted", "본문 대신 ID·길이·버전을 표시합니다. ‘변경 멈춤’은 생성 완료를 보장하지 않습니다."));

    const actionSection = section("교체 동작 관찰");
    const actionRow = el("div", "row");
    actionRow.append(
      button("재생성 관찰 표시", () => invoke("onMarkAction", "regenerate")),
      button("수정 관찰 표시", () => invoke("onMarkAction", "edit"))
    );
    actionSection.append(actionRow, el("p", "muted", "관찰 시점만 남깁니다. 실제 재생성·수정 버튼을 누르거나 대화를 전송하지 않습니다."));

    const imageSettingsSection = section("캐릭터 이미지 설정");
    imageSettingsSection.append(button("프롬프트·이미지 생성", () => invoke("onOpenImageSettings")),
      el("p", "muted", "공개 프로필의 소개·캐릭터와 연결된 설정집을 읽어 새 생성 화면으로 전달합니다. 그 아래에 만들 캐릭터의 원하는 특성을 입력하세요."));
    let characterPromptEpoch = 0, characterImportBusy = false;
    const importCharacterButton = button("설정 정보 불러오기", () => importCharacterSettings(), true);
    importCharacterButton.dataset.characterPromptAction = "import";
    const characterPromptStatus = el("p", "notice");
    characterPromptStatus.setAttribute("role", "status");
    characterPromptStatus.dataset.characterPromptStatus = "true";
    characterPromptStatus.hidden = true;
    imageSettingsSection.append(importCharacterButton, characterPromptStatus);

    function setCharacterPromptStatus(message) {
      characterPromptStatus.textContent = String(message || "");
      characterPromptStatus.hidden = !message;
    }
    function updateCharacterPromptControls() {
      importCharacterButton.disabled = characterImportBusy || typeof callbacks.onImportCharacterSettings !== "function";
      imageSettingsSection.setAttribute("aria-busy", String(characterImportBusy));
    }
    // Keep the adapter's invalidation hook while changing the action from copy to import.
    function clearCharacterPrompt(message = "") {
      characterPromptEpoch++;
      setCharacterPromptStatus(message);
      updateCharacterPromptControls();
      schedulePlacement();
    }
    async function importCharacterSettings() {
      if (destroyed || characterImportBusy || typeof callbacks.onImportCharacterSettings !== "function") return;
      clearCharacterPrompt();
      const epoch = characterPromptEpoch;
      characterImportBusy = true;
      updateCharacterPromptControls();
      setCharacterPromptStatus("공개 프로필과 연결된 설정집을 읽고 있습니다. 읽은 정보를 새 프롬프트·이미지 생성 화면으로 전달합니다.");
      try {
        const result = await callbacks.onImportCharacterSettings();
        if (destroyed || epoch !== characterPromptEpoch) return;
        if (result?.opened !== true) throw new Error("생성 화면을 열지 못했습니다. 현재 프로필에서 다시 눌러 주세요.");
        setCharacterPromptStatus("읽은 설정을 새 프롬프트·이미지 생성 화면으로 전달했습니다. 아래의 ‘만들 캐릭터’ 항목을 입력해 주세요.");
      } catch (error) {
        if (!destroyed && epoch === characterPromptEpoch) {
          setCharacterPromptStatus(typeof error?.message === "string" && error.message.length <= 500
            ? error.message : "설정 정보를 불러오지 못했습니다. 현재 프로필에서 다시 시도해 주세요.");
        }
      } finally {
        characterImportBusy = false;
        if (!destroyed) updateCharacterPromptControls();
      }
    }
    updateCharacterPromptControls();

    const reviewSection = section("기억과 수정 제안");
    reviewSection.append(el("p", "muted", "자동 모순 검사는 아직 연결하지 않았습니다. 어긋난 부분을 직접 적으면 저장한 기억을 포함한 수정 요청문을 만듭니다."));
    const reviewTarget = el("p", "message-meta", "수정 제안을 만들 AI 답변을 확인 중입니다.");
    const reviewFields = el("div", "review-fields");
    const memoryCount = el("p", "muted");
    const memoryList = el("div", "memory-list");
    memoryList.setAttribute("aria-label", "이 방의 기억 항목");
    function selectField(name, label, choices) {
      const field = el("label", "field", label), input = el("select");
      input.name = name;
      for (const [value, title] of choices) { const option = el("option", "", title); option.value = value; input.append(option); }
      field.append(input); return { field, input };
    }
    const categoryFilter = selectField("memoryCategoryFilter", "목록 분류 필터",
      [["all", "모든 분류"], ...[...MEMORY_CATEGORIES, "uncategorized"].map(value => [value, CATEGORY_LABELS[value]])]);
    const reviewFilter = selectField("memoryReviewFilter", "목록 검토 상태 필터",
      [["all", "모든 검토 상태"], ...MEMORY_REVIEW_STATUSES.map(value => [value, REVIEW_STATUS_LABELS[value]])]);
    for (const filter of [categoryFilter.input, reviewFilter.input]) filter.addEventListener("change", () => {
      renderMemoryList(); renderReviewProposal(); schedulePlacement();
    });
    const memoryLabel = el("label", "field");
    const memoryFormTitle = el("span", "", "새 기억 내용");
    const memoryInput = el("textarea");
    memoryInput.name = "roomMemory";
    memoryInput.maxLength = 12000;
    memoryInput.rows = 4;
    memoryInput.placeholder = "한 항목으로 기억할 설정이나 약속을 적어 주세요.";
    memoryLabel.append(memoryFormTitle, memoryInput);
    const categoryField = selectField("memoryCategory", "기억 분류", []);
    const categoryInput = categoryField.input;
    const statusField = selectField("memoryReviewStatus", "검토 상태",
      MEMORY_REVIEW_STATUSES.map(value => [value, REVIEW_STATUS_LABELS[value]]));
    const statusInput = statusField.input;
    const pinLabel = el("label", "check");
    const pinInput = el("input");
    pinInput.type = "checkbox";
    pinInput.name = "memoryPinned";
    pinInput.checked = true;
    pinLabel.append(pinInput, el("span", "", "고정 · 자동 갱신에서 보호"));
    const sourceLabel = el("label", "field", "출처 메시지");
    const sourceInput = el("select");
    sourceInput.name = "memorySource";
    sourceLabel.append(sourceInput);
    const memoryHint = el("p", "muted", "기억은 이 크롬 프로필에 방별로 저장됩니다. 고정 항목도 직접 수정할 수 있습니다.");
    const saveMemoryButton = button("기억 추가", () => saveMemoryValues());
    const cancelMemoryButton = button("입력 취소", () => { clearMemoryDraft(); renderReviewProposal(); });
    const memoryFormActions = el("div", "row");
    memoryFormActions.append(saveMemoryButton, cancelMemoryButton);
    const markMemoryDirty = () => {
      memoryDirty = true;
      memoryHint.textContent = "편집 중 · 저장하거나 입력 취소를 눌러주세요.";
      renderReviewProposal();
    };
    memoryInput.addEventListener("input", markMemoryDirty);
    pinInput.addEventListener("change", markMemoryDirty);
    categoryInput.addEventListener("change", markMemoryDirty);
    statusInput.addEventListener("change", markMemoryDirty);
    sourceInput.addEventListener("change", () => {
      const entry = latestReview.sources.find(item => item.value === sourceInput.value);
      selectedSource = entry ? structuredClone(entry.source) : null;
      markMemoryDirty();
    });
    const issueLabel = el("label", "field", "답변에서 어긋난 부분");
    const issueInput = el("textarea");
    issueInput.name = "reviewIssue";
    issueInput.maxLength = 4000;
    issueInput.rows = 3;
    issueInput.placeholder = "예: 약속은 오후 세 시인데 답변에는 다섯 시라고 나옵니다.";
    issueInput.addEventListener("input", () => {
      issueDirty = Boolean(latestReview.proposal);
      renderReviewProposal();
    });
    issueLabel.append(issueInput);
    const createSuggestionButton = button("수정 제안 만들기", () => createSuggestion(), true);
    const reviewStatus = el("p", "notice");
    reviewStatus.setAttribute("role", "status");
    reviewStatus.hidden = true;
    const proposalLabel = el("label", "field", "수정 요청문");
    const proposalInput = el("textarea", "review-proposal");
    proposalInput.readOnly = true;
    proposalInput.rows = 7;
    proposalLabel.append(proposalInput);
    const proposalHint = el("p", "muted");
    const selectProposalButton = button("제안 선택", () => {
      if (!latestReview.proposal || latestReview.stale || memoryDirty || issueDirty || !latestReview.target?.ready) return;
      proposalInput.focus();
      proposalInput.select();
      setReviewStatus("수정 요청문을 선택했습니다. Ctrl+C로 복사한 뒤 제타에서 내용을 확인하고 사용하세요.");
    });
    reviewFields.append(memoryCount, categoryFilter.field, reviewFilter.field,
      el("p", "muted", "채택된 기억만 수정 요청문에 포함됩니다. 고정은 자동 변경 보호이며 채택 여부와 별개입니다. 필터는 목록 표시만 바꿉니다."),
      memoryList, memoryLabel, categoryField.field, statusField.field, pinLabel, sourceLabel, memoryHint,
      memoryFormActions, issueLabel, createSuggestionButton,
      reviewStatus, proposalHint, proposalLabel, selectProposalButton);
    reviewSection.append(reviewTarget, reviewFields,
      el("p", "muted", "요청문은 자동 전송하지 않습니다. 대상 답변이 바뀌면 새 답변을 기준으로 다시 만드세요."));

    function reviewIdentity(value = latestReview) {
      const target = value.target;
      return JSON.stringify([value.roomKey, value.memoryRevision, target?.key, target?.version, target?.hash, target?.variantKey ?? null]);
    }

    function setReviewStatus(message) {
      reviewStatus.textContent = String(message || "");
      reviewStatus.hidden = !message;
    }

    function renderReviewProposal() {
      const proposal = latestReview.proposal;
      const blocked = reviewBusy || !latestReview.roomKey || latestReview.memoryLoading;
      const unavailable = latestReview.stale || memoryDirty || issueDirty || !latestReview.target?.ready || blocked;
      const text = typeof proposal?.text === "string" ? proposal.text : "";
      if (proposalInput.value !== text) proposalInput.value = text;
      proposalLabel.hidden = !text;
      proposalHint.hidden = !text;
      selectProposalButton.hidden = !text;
      selectProposalButton.disabled = reviewBusy || unavailable;
      proposalHint.textContent = unavailable
        ? "이전 상태의 제안입니다. 현재 답변과 저장한 기억을 확인하고 다시 만드세요."
        : `현재 답변 v${proposal?.target?.version ?? latestReview.target?.version ?? "?"}을 위한 요청문입니다.`;
      proposalHint.className = unavailable ? "notice warning" : "muted";
      createSuggestionButton.disabled = blocked || memoryDirty || !latestReview.target?.ready;
      saveMemoryButton.disabled = blocked || !selectedSourceIsCurrent() || !validMemoryClassification();
      saveMemoryButton.textContent = editingMemory ? "기억 수정 저장" : "기억 추가";
      memoryFormTitle.textContent = editingMemory ? "기억 항목 수정" : "새 기억 내용";
      cancelMemoryButton.disabled = reviewBusy;
      cancelMemoryButton.hidden = !memoryDirty && !editingMemory;
      memoryInput.disabled = pinInput.disabled = sourceInput.disabled = categoryInput.disabled = statusInput.disabled = blocked;
      issueInput.disabled = blocked;
      for (const control of memoryList.querySelectorAll("button")) control.disabled = blocked || control.dataset.currentReview === "true";
      reviewSection.setAttribute("aria-busy", String(reviewBusy));
    }

    function selectedSourceIsCurrent() {
      if (["none", "keep"].includes(sourceInput.value)) return true;
      const current = latestReview.sources.find(item => item.value === sourceInput.value);
      return !!current && JSON.stringify(current.source) === JSON.stringify(selectedSource);
    }

    function validMemoryClassification() {
      return (MEMORY_CATEGORIES.includes(categoryInput.value)
        || (editingMemory?.category === "uncategorized" && categoryInput.value === "uncategorized"))
        && MEMORY_REVIEW_STATUSES.includes(statusInput.value);
    }

    function renderCategoryOptions() {
      const values = [["", "분류를 선택해 주세요"], ...MEMORY_CATEGORIES.map(value => [value, CATEGORY_LABELS[value]])];
      if (editingMemory?.category === "uncategorized") values.push(["uncategorized", "분류 필요 · 기존 값 유지"]);
      categoryInput.replaceChildren(...values.map(([value, title]) => {
        const option = el("option", "", title); option.value = value; return option;
      }));
    }

    function renderSourceOptions() {
      const desired = sourceInput.value || (editingMemory ? "keep" : "none");
      const key = JSON.stringify([editingMemory?.id, latestReview.sources.map(item => [item.value, item.label])]);
      if (key === sourceOptionsKey) return;
      sourceOptionsKey = key;
      const choices = [el("option", "", "출처 없음 · 직접 입력")];
      choices[0].value = "none";
      if (editingMemory) {
        const keep = el("option", "", "기존 출처 유지"); keep.value = "keep"; choices.push(keep);
      }
      for (const entry of latestReview.sources) {
        if (["none", "keep"].includes(entry.value)) continue;
        const choice = el("option", "", entry.label); choice.value = entry.value; choices.push(choice);
      }
      if (!choices.some(choice => choice.value === desired)) {
        const missing = el("option", "", "선택한 출처를 더 이상 읽을 수 없습니다 · 재선택 필요");
        missing.value = desired; missing.disabled = true; choices.push(missing);
      }
      sourceInput.replaceChildren(...choices);
      sourceInput.value = desired;
    }

    function clearMemoryDraft() {
      editingMemory = null; selectedSource = null; memoryDirty = false;
      memoryInput.value = ""; pinInput.checked = true;
      renderCategoryOptions(); categoryInput.value = ""; statusInput.value = "accepted";
      sourceOptionsKey = ""; sourceInput.replaceChildren(); renderSourceOptions();
      sourceInput.value = "none";
      memoryHint.textContent = "기억은 이 크롬 프로필에 방별로 저장됩니다. 고정 항목도 직접 수정할 수 있습니다.";
    }

    function beginMemoryEdit(item) {
      if (reviewBusy || latestReview.memoryLoading) return;
      if (memoryDirty) { setReviewStatus("작성 중인 기억을 먼저 저장하거나 입력 취소해 주세요."); return; }
      editingMemory = structuredClone(item); memoryDirty = true;
      memoryInput.value = item.text; pinInput.checked = item.pinned;
      renderCategoryOptions(); categoryInput.value = item.category; statusInput.value = item.reviewStatus;
      selectedSource = null; sourceOptionsKey = "";
      sourceInput.replaceChildren(); renderSourceOptions(); sourceInput.value = "keep";
      memoryHint.textContent = "고정된 항목도 직접 수정할 수 있습니다. 기존 출처는 선택을 바꾸지 않으면 유지됩니다.";
      renderReviewProposal(); memoryInput.focus();
    }

    function renderMemoryList() {
      const visible = latestReview.memories.filter(item =>
        (categoryFilter.input.value === "all" || item.category === categoryFilter.input.value)
        && (reviewFilter.input.value === "all" || item.reviewStatus === reviewFilter.input.value));
      const counts = MEMORY_REVIEW_STATUSES.map(value =>
        `${REVIEW_STATUS_LABELS[value]} ${latestReview.memories.filter(item => item.reviewStatus === value).length}개`).join(" · ");
      memoryCount.textContent = latestReview.memoryLoading ? "기억을 불러오는 중입니다."
        : `저장된 기억 ${latestReview.memories.length}개 · 표시 ${visible.length}개 · 고정 ${latestReview.memories.filter(item => item.pinned).length}개\n${counts}`;
      const key = JSON.stringify([latestReview.roomKey, latestReview.memoryRevision, categoryFilter.input.value, reviewFilter.input.value]);
      if (key === memoryListKey) return;
      memoryListKey = key;
      const rows = visible.map(item => {
        const row = el("article", "memory-item"); row.dataset.memoryId = item.id;
        row.append(el("strong", "", `${CATEGORY_LABELS[item.category] || "분류 필요"} · ${REVIEW_STATUS_LABELS[item.reviewStatus] || "검토 상태 미확인"}`));
        row.append(el("div", "message-meta", `${item.pinned ? "고정됨 · 자동 갱신 보호" : "고정 안 됨"} · ${MEMORY_ORIGINS[item.origin] || "입력 경로 미확인"}`));
        row.append(el("p", "memory-text", item.text));
        const source = item.source;
        row.append(el("div", "message-meta", source
          ? `출처: ${source.messageId} · 관찰 v${source.version}`
          : item.origin === "legacy" ? "출처 없음 · 이전 버전에서 가져온 기억" : "출처 없음 · 직접 입력"));
        if (source) row.append(el("div", "code", `내용 지문 ${source.hash} · 관찰 세션 ${short(source.observationId, 80)}`));
        const actions = el("div", "row memory-actions");
        const reviewActions = el("div", "row memory-actions");
        for (const [reviewStatus, label] of [["accepted", "채택"], ["needs_review", "재검토"], ["rejected", "거절"]]) {
          const review = button(label, () => performMemoryAction("onReviewMemoryItem",
            { id: item.id, reviewStatus, expectedRevision: item.revision }, `기억의 검토 상태를 ‘${REVIEW_STATUS_LABELS[reviewStatus]}’으로 변경했습니다.`));
          review.dataset.memoryAction = `review-${reviewStatus}`;
          review.dataset.currentReview = String(item.reviewStatus === reviewStatus);
          reviewActions.append(review);
        }
        const pin = button(item.pinned ? "고정 해제" : "고정", () => performMemoryAction("onPinMemoryItem",
          { id: item.id, pinned: !item.pinned, expectedRevision: item.revision }, "기억의 고정 상태를 변경했습니다."));
        pin.dataset.memoryAction = "pin";
        const edit = button("수정", () => beginMemoryEdit(item)); edit.dataset.memoryAction = "edit";
        const remove = button("삭제", () => {
          remove.hidden = true; confirm.hidden = cancel.hidden = false;
        }); remove.dataset.memoryAction = "delete";
        const confirm = button("삭제 확인", async () => {
          const done = await performMemoryAction("onDeleteMemoryItem",
            { id: item.id, expectedRevision: item.revision }, "기억 항목을 삭제했습니다.");
          if (done && editingMemory?.id === item.id) { clearMemoryDraft(); renderReviewProposal(); }
        }); confirm.dataset.memoryAction = "confirm-delete"; confirm.hidden = true;
        const cancel = button("삭제 취소", () => { remove.hidden = false; confirm.hidden = cancel.hidden = true; });
        cancel.dataset.memoryAction = "cancel-delete"; cancel.hidden = true;
        actions.append(pin, edit, remove, confirm, cancel); row.append(reviewActions, actions);
        return row;
      });
      if (!rows.length) rows.push(el("p", "muted", latestReview.memories.length
        ? "이 필터에 해당하는 기억이 없습니다. 다른 분류나 검토 상태를 선택해 주세요."
        : "저장된 기억이 없습니다. 아래에서 첫 항목을 추가하세요."));
      memoryList.replaceChildren(...rows);
    }

    function updateReview(value = {}) {
      if (destroyed) return;
      const roomKey = String(value.roomKey || "");
      const changedRoom = roomKey !== latestReview.roomKey;
      latestReview = { roomKey, memory: String(value.memory || ""),
        memories: Array.isArray(value.memories) ? value.memories : [],
        memoryRevision: Number.isSafeInteger(value.memoryRevision) ? value.memoryRevision : 0,
        memoryLoading: Boolean(value.memoryLoading), sources: Array.isArray(value.sources) ? value.sources : [], target: value.target || null,
        proposal: value.proposal || null, stale: Boolean(value.stale), status: String(value.status || "") };
      if (changedRoom) {
        reviewEpoch += 1;
        reviewBusy = false;
        clearMemoryDraft();
        categoryFilter.input.value = reviewFilter.input.value = "all";
        memoryListKey = "";
        issueDirty = false;
        issueInput.value = "";
        proposalInput.value = "";
        lastReviewStatus = "";
        setReviewStatus("");
      }
      renderMemoryList(); renderSourceOptions();
      if (!selectedSourceIsCurrent()) memoryHint.textContent = "선택한 출처 메시지가 바뀌거나 사라졌습니다. ‘출처 없음’을 선택한 뒤 원하는 메시지를 다시 선택해 주세요. 작성 내용은 유지됩니다.";
      else if (editingMemory && latestReview.memories.find(item => item.id === editingMemory.id)?.revision !== editingMemory.revision)
        memoryHint.textContent = "이 항목이 다른 화면에서 변경됐습니다. 작성 내용은 유지되지만, 취소 후 최신 항목을 다시 열어야 저장할 수 있습니다.";
      else if (!memoryDirty) memoryHint.textContent = roomKey ? "기억은 이 크롬 프로필에 방별로 저장됩니다. 고정 항목도 직접 수정할 수 있습니다." : "방 정보를 확인한 뒤 기억을 저장할 수 있습니다.";
      const target = latestReview.target;
      reviewTarget.textContent = target
        ? `대상 AI 답변 · v${target.version ?? "?"} · ${short(target.key, 100)}${target.ready ? "" : ` · ${target.reason || "아직 제안을 만들 수 없습니다."}`}`
        : "수정 제안을 만들 AI 답변을 찾지 못했습니다.";
      if (latestReview.status !== lastReviewStatus) {
        lastReviewStatus = latestReview.status;
        setReviewStatus(latestReview.status);
      }
      renderReviewProposal();
      schedulePlacement();
    }

    async function performMemoryAction(name, payload, success) {
      if (reviewBusy || !latestReview.roomKey || latestReview.memoryLoading) return false;
      const epoch = reviewEpoch;
      const priorStatus = latestReview.status;
      reviewBusy = true;
      renderReviewProposal();
      setReviewStatus("기억을 저장하는 중입니다.");
      try {
        const saved = await invoke(name, payload);
        if (epoch !== reviewEpoch || destroyed) return false;
        if (saved !== true) { setReviewStatus(latestReview.status !== priorStatus && latestReview.status ? latestReview.status : "기억을 저장하지 못했습니다. 작성 내용은 유지됩니다."); return false; }
        setReviewStatus(success);
        return true;
      } catch (error) {
        if (epoch === reviewEpoch) setReviewStatus(error?.message || "기억을 저장하지 못했습니다.");
        return false;
      } finally {
        if (epoch === reviewEpoch && !destroyed) { reviewBusy = false; renderReviewProposal(); }
      }
    }

    async function saveMemoryValues() {
      if (reviewBusy || !latestReview.roomKey || latestReview.memoryLoading) return;
      if (!memoryInput.value.trim()) { setReviewStatus("기억 내용을 입력해 주세요. 항목 삭제는 목록의 삭제 버튼을 사용하세요."); return; }
      if (!selectedSourceIsCurrent()) { setReviewStatus("출처 메시지가 바뀌었습니다. 출처를 다시 선택해 주세요."); return; }
      if (!validMemoryClassification()) { setReviewStatus("기억 분류와 검토 상태를 선택해 주세요."); return; }
      const payload = { text: memoryInput.value, pinned: pinInput.checked,
        category: categoryInput.value, reviewStatus: statusInput.value,
        sourceChoice: sourceInput.value, sourceExpected: selectedSource ? structuredClone(selectedSource) : null };
      if (editingMemory) Object.assign(payload, { id: editingMemory.id, expectedRevision: editingMemory.revision });
      const epoch = reviewEpoch;
      const saved = await performMemoryAction("onSaveMemoryItem", payload, editingMemory ? "기억 항목을 수정했습니다." : "기억 항목을 추가했습니다.");
      if (saved && epoch === reviewEpoch && !destroyed) { clearMemoryDraft(); renderReviewProposal(); }
    }

    async function createSuggestion() {
      if (reviewBusy || !latestReview.roomKey || latestReview.memoryLoading || !latestReview.target?.ready) return;
      if (memoryDirty) { setReviewStatus("편집한 기억을 먼저 저장해 주세요."); return; }
      const epoch = reviewEpoch;
      const identity = reviewIdentity();
      const priorStatus = latestReview.status;
      reviewBusy = true;
      renderReviewProposal();
      setReviewStatus("저장한 기억으로 수정 요청문을 만드는 중입니다.");
      try {
        const proposal = await invoke("onCreateSuggestion", issueInput.value);
        if (epoch !== reviewEpoch || destroyed) return;
        if (identity !== reviewIdentity()) { setReviewStatus("대상 답변이나 저장된 기억이 바뀌었습니다. 현재 내용을 확인하고 다시 만드세요."); return; }
        if (!proposal || typeof proposal.text !== "string") { setReviewStatus(latestReview.status !== priorStatus && latestReview.status ? latestReview.status : "수정 제안을 만들지 못했습니다."); return; }
        latestReview.proposal = proposal;
        latestReview.stale = false;
        issueDirty = false;
        setReviewStatus("수정 요청문을 만들었습니다. 자동 모순 판단이나 새 답변 생성 결과는 아닙니다.");
      } catch (error) {
        if (epoch === reviewEpoch) setReviewStatus(error?.message || "수정 제안을 만들지 못했습니다.");
      } finally {
        if (epoch === reviewEpoch && !destroyed) { reviewBusy = false; renderReviewProposal(); }
      }
    }
    updateReview({});

    const eventDetails = el("details", "section");
    const eventSummary = el("summary", "", "이벤트 기록");
    const eventList = el("div", "events");
    eventDetails.append(eventSummary, eventList);
    body.append(eventDetails);

    const profileDetails = el("details", "section");
    profileDetails.append(el("summary", "", "선택자 설정"));
    const profileHint = el("p", "muted", "제타에서는 활성 답변의 본문 블록들을 자동으로 합칩니다. 다른 선택자는 일치하는 모든 본문 블록을 읽습니다.");
    const profileForm = el("form", "profile");
    const profileInputs = {};
    for (const [name, label, placeholder] of PROFILE_FIELDS) {
      const field = el("label", "field", label);
      const input = el("input");
      input.type = "text";
      input.name = name;
      input.placeholder = placeholder;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.addEventListener("input", () => {
        profileDirty = true;
        profileHint.textContent = "편집 중 · 저장 버튼을 눌러 적용하세요.";
      });
      profileInputs[name] = input;
      field.append(input);
      profileForm.append(field);
    }
    const profileActions = el("div", "row");
    const saveProfile = button("설정 저장", () => saveProfileValues(), true);
    const resetProfile = button("자동 탐지로 초기화", async () => {
      await invoke("onResetProfile");
      profileDirty = false;
      lastLoadedProfile = null;
      if (latestSnapshot) loadProfile(latestSnapshot.profile);
    });
    profileActions.append(saveProfile, resetProfile);
    profileForm.append(profileActions);
    profileForm.addEventListener("submit", (event) => {
      event.preventDefault();
      saveProfileValues().catch(() => {});
    });
    profileDetails.append(profileHint, profileForm);
    body.append(profileDetails);

    const exportSection = section("진단 보고서");
    const exportSettingsForm = el("form", "profile");
    const folderLabel = el("label", "field", "다운로드 폴더 안의 하위 폴더");
    const exportFolder = el("input");
    exportFolder.type = "text";
    exportFolder.name = "exportFolder";
    exportFolder.value = latestExportSettings.folder;
    exportFolder.placeholder = "ZetaWebProgram/reports";
    exportFolder.autocomplete = "off";
    exportFolder.spellcheck = false;
    exportFolder.maxLength = 180;
    folderLabel.append(exportFolder);
    const saveAsLabel = el("label", "check");
    const saveAs = el("input");
    saveAs.type = "checkbox";
    saveAs.checked = false;
    saveAsLabel.append(saveAs, el("span", "", "저장할 때 위치 직접 선택"));
    const exportSettingsHint = el("p", "muted", "저장 위치: 다운로드 폴더 / ZetaWebProgram/reports");
    const saveExportSettingsButton = button("저장 위치 적용", () => saveExportSettingsValues());
    exportSettingsForm.append(folderLabel, saveAsLabel, saveExportSettingsButton);
    exportSettingsForm.addEventListener("submit", event => {
      event.preventDefault();
      saveExportSettingsValues().catch(() => {});
    });
    const markExportSettingsDirty = () => {
      exportSettingsDirty = true;
      exportSettingsHint.textContent = "편집 중 · 저장 위치 적용을 눌러주세요.";
    };
    exportFolder.addEventListener("input", markExportSettingsDirty);
    saveAs.addEventListener("change", markExportSettingsDirty);
    for (const input of [exportFolder, saveAs]) {
      input.addEventListener("blur", () => setExportSettings(latestExportSettings));
    }
    exportSection.append(exportSettingsForm, exportSettingsHint,
      el("p", "muted", "하위 폴더는 크롬 다운로드 폴더를 기준으로 합니다. 다른 드라이브는 크롬의 기본 다운로드 위치를 변경하거나 위의 위치 선택 옵션을 사용하세요."));
    const includeLabel = el("label", "check");
    includeLabel.style.marginTop = "10px";
    const includeText = el("input");
    includeText.type = "checkbox";
    includeText.checked = false;
    includeLabel.append(includeText, el("span", "", "보고서에 읽힌 메시지 본문 포함 (기본 꺼짐)"));
    exportSection.append(includeLabel, el("p", "muted", "내보내기를 누르면 로컬 JSON 파일로 저장됩니다. 본문을 포함한 파일은 공유 전에 확인하세요."));
    const exportButton = button("JSON 보고서 내보내기", async () => {
      if (exportBusy) return;
      if (exportSettingsDirty) {
        setExportStatus("저장 위치 적용을 먼저 눌러주세요.");
        return;
      }
      try { await invoke("onExport", includeText.checked); }
      catch (error) { setExportStatus(error?.message || "내보내기를 처리하지 못했습니다."); }
    }, true);
    exportButton.style.marginTop = "8px";
    const exportStatus = el("p", "notice");
    exportStatus.setAttribute("role", "status");
    exportStatus.style.marginTop = "8px";
    exportStatus.style.whiteSpace = "pre-wrap";
    exportStatus.hidden = true;
    exportSection.append(exportButton, exportStatus);
    body.append(el("div", "footer", "이 패널은 대화를 전송하거나 답변을 수정하지 않습니다. 이미지 API는 별도 설정 화면에서 직접 실행합니다."));

    function setExportStatus(message, busy = false) {
      if (destroyed) return;
      exportStatus.textContent = String(message || "");
      exportStatus.hidden = !message;
      exportBusy = Boolean(busy);
      exportButton.disabled = exportBusy;
      saveExportSettingsButton.disabled = exportBusy;
      exportFolder.disabled = exportBusy;
      saveAs.disabled = exportBusy;
      includeText.disabled = exportBusy;
      exportSection.setAttribute("aria-busy", String(exportBusy));
    }

    function setExportSettings(settings) {
      if (destroyed || !settings) return;
      latestExportSettings = { folder: String(settings.folder ?? "ZetaWebProgram/reports"), saveAs: Boolean(settings.saveAs) };
      if (exportSettingsDirty || [exportFolder, saveAs].includes(shadow.activeElement)) return;
      loadExportSettings();
    }

    function loadExportSettings() {
      exportFolder.value = latestExportSettings.folder;
      saveAs.checked = latestExportSettings.saveAs;
      exportSettingsHint.textContent = latestExportSettings.saveAs
        ? `저장할 때 위치 선택 · 제안 폴더: ${latestExportSettings.folder}`
        : `저장 위치: 다운로드 폴더 / ${latestExportSettings.folder}`;
    }

    async function saveExportSettingsValues() {
      if (exportBusy) return;
      const settings = { folder: exportFolder.value.trim(), saveAs: saveAs.checked };
      const pendingMessage = "저장 위치를 적용하는 중입니다.";
      setExportStatus(pendingMessage, true);
      try {
        const saved = await invoke("onSaveExportSettings", settings);
        if (!saved || typeof saved !== "object") {
          setExportStatus(exportStatus.textContent === pendingMessage ? "저장 위치를 적용하지 못했습니다." : exportStatus.textContent);
          return;
        }
        exportSettingsDirty = false;
        latestExportSettings = { folder: String(saved.folder), saveAs: Boolean(saved.saveAs) };
        loadExportSettings();
        setExportStatus("저장 위치를 적용했습니다.");
      } catch (error) {
        setExportStatus(error?.message || "저장 위치를 적용하지 못했습니다.");
      }
    }

    async function saveProfileValues() {
      const profile = Object.fromEntries(PROFILE_FIELDS.map(([name]) => [name, profileInputs[name].value.trim()]));
      const saved = await invoke("onSaveProfile", profile);
      if (saved === false) return;
      profileDirty = false;
      lastLoadedProfile = JSON.stringify(profile);
      profileHint.textContent = "저장 요청을 처리했습니다. 탐지 결과와 선택자를 함께 확인하세요.";
    }

    function loadProfile(value) {
      const normalized = profileValues(value);
      const signature = JSON.stringify(normalized);
      if (signature === lastLoadedProfile) return;
      if (profileDirty || Object.values(profileInputs).includes(shadow.activeElement)) return;
      for (const [name] of PROFILE_FIELDS) profileInputs[name].value = normalized[name];
      lastLoadedProfile = signature;
      profileHint.textContent = "현재 프레임에 적용된 설정입니다. 편집 후 저장하세요.";
    }

    function renderCandidates(candidates = {}) {
      candidateSummary.textContent = `메시지 ${candidates.messages ?? 0}개 · 입력창 ${(candidates.composers || []).length}개 · 수정창 ${(candidates.corrections || []).length}개 · 생성 신호 ${(candidates.generationSignals || []).length}개`;
      const fragment = document.createDocumentFragment();
      for (const [key, label] of [["composers", "입력창"], ["corrections", "수정창"], ["generationSignals", "생성 신호"]]) {
        for (const item of (candidates[key] || []).slice(0, 3)) {
          const row = el("div", "candidate");
          row.append(el("div", "", `${label}: ${short(item.tag, 30)}${item.role ? ` / ${short(item.role, 30)}` : ""} · ${item.visible ? "표시됨" : "숨겨짐"}`));
          row.append(el("div", "code", short(item.selector, 250)));
          fragment.append(row);
        }
      }
      candidateList.replaceChildren(fragment);
    }

    function renderMessages(messages = []) {
      const fragment = document.createDocumentFragment();
      for (const message of messages.slice(-8)) {
        const row = el("div", "message");
        const role = ROLES[message.role] || "발화자 미확인";
        row.append(el("div", "message-title", `${role} · ${message.chars ?? 0}자 · v${message.version ?? "?"}`));
        row.append(el("div", "state", STATES[message.state] || short(message.state, 80)));
        row.append(el("div", "message-meta", `${message.stableId ? "ID 근거 있음" : "임시 식별 · 교체 확정 불가"} / ${short(message.key, 100)}`));
        if (message.extraction) {
          row.append(el("div", "message-meta", `본문 ${message.extraction.blockCount}개 블록 · ${short(message.extraction.roleEvidence, 180)}`));
        }
        if (message.evidence) row.append(el("div", "message-meta", short(message.evidence, 200)));
        fragment.append(row);
      }
      if (!messages.length) fragment.append(el("p", "muted", "메시지를 찾지 못했습니다. 화면에서 메시지 요소를 선택하거나 선택자를 지정하세요."));
      messageList.replaceChildren(fragment);
    }

    function renderEvents(events = []) {
      const scrollTop = eventList.scrollTop;
      const atBottom = eventList.scrollHeight - eventList.clientHeight - scrollTop < 10;
      const fragment = document.createDocumentFragment();
      const recent = events.slice(-100).reverse();
      for (const event of recent) {
        const row = el("div", "event");
        row.append(el("span", "event-time", clock(event.at)), el("strong", "", EVENTS[event.type] || short(event.type, 70)));
        if (event.key) row.append(el("div", "code", short(event.key, 100)));
        if (event.detail) row.append(el("div", "", short(event.detail, 300)));
        fragment.append(row);
      }
      if (!recent.length) fragment.append(el("p", "muted", "아직 변화가 관찰되지 않았습니다."));
      eventList.replaceChildren(fragment);
      eventSummary.textContent = `이벤트 기록 · ${Math.min(events.length, 100)}개 (최신순)`;
      eventList.scrollTop = atBottom ? 0 : scrollTop;
    }

    function update(snapshot = {}) {
      if (destroyed) return;
      latestSnapshot = snapshot;
      paused = Boolean(snapshot.paused);
      pauseButton.textContent = paused ? "관찰 다시 시작" : "관찰 일시정지";
      const frame = snapshot.frame || {};
      const room = snapshot.room || {};
      metaNodes.room.textContent = room.id ? `${short(room.id, 140)} · ${room.confidence === "unknown" ? "미확인" : "후보"}` : "찾지 못함";
      metaNodes.source.textContent = short(room.source, 180);
      metaNodes.frame.textContent = frame.isTop ? "최상위 문서" : "하위 프레임 (iframe)";
      metaNodes.origin.textContent = short(frame.origin, 180);
      metaNodes.path.textContent = short(frame.path, 200);
      metaNodes.updated.textContent = `${clock(snapshot.updatedAt)}${paused ? " · 일시정지" : ""}`;
      warning.textContent = short(snapshot.warning, 600);
      warning.hidden = !snapshot.warning;
      pickNotice.textContent = short(snapshot.selectionNotice, 400);
      pickNotice.hidden = !snapshot.selectionNotice;
      loadProfile(snapshot.profile);
      renderCandidates(snapshot.candidates);
      renderMessages(snapshot.messages);
      renderEvents(snapshot.events);
      schedulePlacement();
    }

    function setOpen(value) {
      open = Boolean(value);
      launcher.hidden = open;
      shell.hidden = !open;
      launcher.setAttribute("aria-expanded", String(open));
      schedulePlacement();
    }

    launcher.addEventListener("click", () => setOpen(true));
    collapse.addEventListener("click", () => setOpen(false));
    (document.body || document.documentElement).append(host);
    window.addEventListener("resize", schedulePlacement);
    window.addEventListener("scroll", schedulePlacement, true);
    document.addEventListener("focusin", schedulePlacement, true);
    document.addEventListener("pointerup", schedulePlacement, true);
    document.addEventListener("keyup", schedulePlacement, true);
    window.visualViewport?.addEventListener("resize", schedulePlacement);
    window.visualViewport?.addEventListener("scroll", schedulePlacement);
    setOpen(true);
    update({});
    positionPanel();

    return {
      update,
      setOpen,
      isOpen: () => open,
      notify,
      setExportSettings,
      setExportStatus,
      updateReview,
      clearCharacterPrompt,
      destroy() {
        destroyed = true;
        cancelAnimationFrame(placementFrame);
        inputResize.disconnect();
        watchedInputs.clear();
        window.removeEventListener("resize", schedulePlacement);
        window.removeEventListener("scroll", schedulePlacement, true);
        document.removeEventListener("focusin", schedulePlacement, true);
        document.removeEventListener("pointerup", schedulePlacement, true);
        document.removeEventListener("keyup", schedulePlacement, true);
        window.visualViewport?.removeEventListener("resize", schedulePlacement);
        window.visualViewport?.removeEventListener("scroll", schedulePlacement);
        host.remove();
      },
    };
  }

  global.ZetaProbePanel = Object.freeze({ mount });
})(globalThis);
