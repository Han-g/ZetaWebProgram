"use strict";
(async () => {
  const results = [], errors = [], calls = [];
  const summary = document.getElementById("summary");
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const clone = value => structuredClone(value);
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const settle = async () => { await frame(); await frame(); await frame(); };
  let state, panel, serial = 0, saveHook = null, reviewHook = null, suggestionHook = null;
  function source(roomKey = state.roomKey, version = 1) {
    return { roomKey, messageId: "message-fixture", version, hash: version === 1 ? "1234abcd" : "5678abcd",
      variantKey: "slide:0", observationId: "fixture-session" };
  }
  function emit() { panel.updateReview({ ...clone(state), memory: state.memories.filter(item => item.reviewStatus === "accepted").map(item => item.text).join("\n\n") }); }
  function reset(name) {
    saveHook = reviewHook = suggestionHook = null;
    state = { roomKey: name, memories: [], memoryRevision: 0, memoryLoading: false,
      target: { roomKey: name, key: "id:message-fixture", version: 1, hash: "1234abcd", variantKey: "slide:0", ready: true },
      proposal: null, stale: false, status: "" };
    state.sources = [{ value: "id:message-fixture", label: "AI · 관찰 v1 · message-fixture", source: source(name) }];
    emit();
  }
  function addStored(text = "약속은 도서관", pinned = true, fields = {}) {
    const item = { id: `memory-${++serial}`, text, pinned, source: source(), revision: 1,
      createdAt: 1, updatedAt: 1, origin: "manual", category: "promise", reviewStatus: "accepted", ...fields };
    state.memories.push(item); state.memoryRevision++; emit(); return item.id;
  }
  function finishMutation() { state.memoryRevision++; state.proposal = null; state.stale = true; emit(); return true; }
  function findCurrent(payload) {
    const item = state.memories.find(entry => entry.id === payload.id);
    if (!item || item.revision !== payload.expectedRevision) throw new Error("최신 항목을 다시 열어 주세요.");
    return item;
  }
  panel = ZetaProbePanel.mount({
    onSaveMemoryItem: async payload => {
      calls.push({ name: "save", payload: clone(payload) });
      if (saveHook) return saveHook(payload);
      const item = payload.id ? findCurrent(payload) : null;
      const selected = payload.sourceChoice === "keep" ? item?.source
        : payload.sourceChoice === "none" ? null : state.sources.find(entry => entry.value === payload.sourceChoice)?.source;
      if (!["none", "keep"].includes(payload.sourceChoice)
        && JSON.stringify(selected) !== JSON.stringify(payload.sourceExpected)) throw new Error("출처가 바뀌었습니다.");
      if (item) Object.assign(item, { text: payload.text.trim(), pinned: payload.pinned, source: clone(selected),
        category: payload.category, reviewStatus: payload.reviewStatus, revision: item.revision + 1 });
      else state.memories.push({ id: `memory-${++serial}`, text: payload.text.trim(), pinned: payload.pinned,
        source: clone(selected), category: payload.category, reviewStatus: payload.reviewStatus,
        revision: 1, createdAt: 1, updatedAt: 1, origin: "manual" });
      return finishMutation();
    },
    onPinMemoryItem: async payload => {
      calls.push({ name: "pin", payload: clone(payload) });
      const item = findCurrent(payload); item.pinned = payload.pinned; item.revision++; return finishMutation();
    },
    onReviewMemoryItem: async payload => {
      calls.push({ name: "review", payload: clone(payload) });
      if (reviewHook) return reviewHook(payload);
      const item = findCurrent(payload); item.reviewStatus = payload.reviewStatus; item.revision++; return finishMutation();
    },
    onDeleteMemoryItem: async payload => {
      calls.push({ name: "delete", payload: clone(payload) }); findCurrent(payload);
      state.memories = state.memories.filter(item => item.id !== payload.id); return finishMutation();
    },
    onCreateSuggestion: async () => suggestionHook ? suggestionHook() : { text: "수정 요청문", target: clone(state.target) }
  });
  const shadow = document.getElementById("zeta-probe-root").shadowRoot;
  const input = name => shadow.querySelector(`[name="${name}"]`);
  const button = text => [...shadow.querySelectorAll("button")].find(node => node.textContent === text);
  const card = id => [...shadow.querySelectorAll("[data-memory-id]")].find(node => node.dataset.memoryId === id);
  const action = (id, name) => card(id).querySelector(`[data-memory-action="${name}"]`);
  function type(name, value) { const node = input(name); node.value = value; node.dispatchEvent(new Event("input", { bubbles: true })); }
  function choose(name, value) { input(name).value = value; input(name).dispatchEvent(new Event("change", { bubbles: true })); }
  function select(value) { input("memorySource").value = value; input("memorySource").dispatchEvent(new Event("change", { bubbles: true })); }
  async function click(node) { assert(node && !node.disabled, "사용 가능한 버튼을 찾지 못했습니다."); node.click(); await settle(); }
  async function test(name, run) {
    try { await run(); results.push({ name, passed: true }); }
    catch (error) { results.push({ name, passed: false }); errors.push(`${name}: ${error.message}`); }
    const result = results.at(-1), li = document.createElement("li");
    li.className = result.passed ? "pass" : "fail"; li.textContent = `${result.passed ? "PASS" : "FAIL"} · ${name}`;
    document.getElementById("results").append(li);
  }
  await test("기억 로딩 중에는 입력·수정을 막음", () => {
    reset("loading"); state.memoryLoading = true; emit();
    assert(input("roomMemory").disabled && button("기억 추가").disabled, "로딩 중 저장 가능");
  });
  await test("새 항목은 고정 기본값과 출처 없음으로 시작", () => {
    reset("defaults");
    assert(input("memoryPinned").checked, "고정 기본값 누락");
    assert(input("memorySource").value === "none", "임의의 메시지가 출처로 지정됨");
    assert(input("memoryCategory").value === "" && button("기억 추가").disabled, "분류를 임의로 지정함");
    assert(input("memoryReviewStatus").value === "accepted", "수동 기억 검토 상태 기본값 누락");
  });
  await test("출처를 선택해 추가하면 선택 당시 출처와 고정 여부 전달", async () => {
    reset("add"); type("roomMemory", "약속은 오후 세 시, 도서관이다."); select("id:message-fixture");
    choose("memoryCategory", "promise");
    await click(button("기억 추가"));
    const item = state.memories[0], saved = calls.at(-1).payload;
    assert(item?.pinned && item.source.version === 1, "고정 또는 출처 저장 누락");
    assert(saved.sourceExpected.observationId === "fixture-session", "선택한 관찰 세션 누락");
    assert(saved.category === "promise" && saved.reviewStatus === "accepted", "분류·검토 상태 전달 누락");
    assert(card(item.id).textContent.includes("관찰 v1"), "출처 버전 표시 누락");
    assert(input("roomMemory").value === "", "성공 후 초안이 남음");
  });
  await test("고정 해제·고정은 현재 항목 revision을 사용", async () => {
    reset("pin"); const id = addStored(); await click(action(id, "pin"));
    assert(!state.memories[0].pinned && calls.at(-1).payload.expectedRevision === 1, "해제 실패");
    await click(action(id, "pin"));
    assert(state.memories[0].pinned && calls.at(-1).payload.expectedRevision === 2, "다시 고정 실패");
  });
  await test("고정 항목도 사용자가 직접 수정 가능", async () => {
    reset("edit"); const id = addStored(); await click(action(id, "edit"));
    assert(input("memorySource").value === "keep", "기존 출처 유지 기본값 누락");
    type("roomMemory", "수정한 고정 기억"); await click(button("기억 수정 저장"));
    assert(state.memories[0].text === "수정한 고정 기억" && state.memories[0].pinned, "직접 수정 실패");
    assert(calls.at(-1).payload.expectedRevision === 1, "편집 시작 revision 누락");
  });
  await test("화면에서 사라진 출처도 기존 출처 유지로 보존", async () => {
    reset("keep"); const id = addStored(), original = clone(state.memories[0].source);
    state.sources = []; emit(); await click(action(id, "edit"));
    type("roomMemory", "출처를 유지한 수정"); await click(button("기억 수정 저장"));
    assert(JSON.stringify(state.memories[0].source) === JSON.stringify(original), "출처가 지워짐");
  });
  await test("주기적 관찰 갱신은 입력 초안과 목록 노드를 유지", async () => {
    reset("draft"); const id = addStored(), original = card(id); type("roomMemory", "작성 중인 초안");
    input("roomMemory").focus(); emit(); await settle();
    assert(input("roomMemory").value === "작성 중인 초안", "초안 덮어쓰기");
    assert(card(id) === original, "같은 revision 목록을 다시 만듦");
    assert(button("수정 제안 만들기").disabled, "미저장 초안을 둔 채 제안 생성 가능");
  });
  await test("선택 후 출처 버전 변경은 저장을 막고 초안 유지", async () => {
    reset("source-change"); type("roomMemory", "출처 변경 중 초안"); select("id:message-fixture");
    choose("memoryCategory", "situation");
    state.sources[0].source = source(state.roomKey, 2); emit();
    assert(button("기억 추가").disabled, "변경된 출처를 자동으로 붙임");
    assert(input("roomMemory").value === "출처 변경 중 초안", "출처 변경으로 초안 삭제");
    select("none"); select("id:message-fixture"); await click(button("기억 추가"));
    assert(state.memories[0].source.version === 2, "명시적 재선택 반영 실패");
  });
  await test("다른 화면의 항목 변경은 이전 편집본으로 덮어쓰지 않음", async () => {
    reset("conflict"); const id = addStored(); await click(action(id, "edit")); type("roomMemory", "오래된 초안");
    state.memories[0].text = "다른 화면의 최신 기억"; state.memories[0].revision++; state.memoryRevision++; emit();
    await click(button("기억 수정 저장"));
    assert(state.memories[0].text === "다른 화면의 최신 기억", "오래된 초안 덮어쓰기");
    assert(input("roomMemory").value === "오래된 초안", "충돌 후 초안 유실");
  });
  await test("저장 오류가 나도 초안과 재시도 가능 상태 유지", async () => {
    reset("failure"); type("roomMemory", "보존할 초안"); saveHook = async () => { throw new Error("저장 실패 시험"); };
    choose("memoryCategory", "event");
    await click(button("기억 추가"));
    assert(input("roomMemory").value === "보존할 초안" && !button("기억 추가").disabled, "실패 후 복구 불가");
    assert(shadow.textContent.includes("저장 실패 시험"), "저장 오류 안내 누락");
  });
  await test("방 이동 후 이전 방 저장 응답이 새 초안을 지우지 않음", async () => {
    reset("old-room"); let resolve;
    saveHook = () => new Promise(done => { resolve = done; }); type("roomMemory", "이전 방 초안");
    choose("memoryCategory", "character");
    button("기억 추가").click(); await settle();
    reset("new-room"); type("roomMemory", "새 방 초안"); resolve(true); await settle();
    assert(input("roomMemory").value === "새 방 초안", "늦은 응답이 새 방 초안 덮어쓰기");
    assert(state.memories.length === 0, "이전 방 항목 혼입");
  });
  await test("삭제는 확인을 거쳐 해당 항목 revision으로 요청", async () => {
    reset("delete"); const id = addStored(), count = calls.length;
    await click(action(id, "delete")); assert(calls.length === count && state.memories.length === 1, "확인 전에 삭제됨");
    await click(action(id, "confirm-delete"));
    assert(state.memories.length === 0 && calls.at(-1).payload.expectedRevision === 1, "삭제 요청 누락");
  });
  await test("기억의 HTML 모양 문자열을 코드로 실행하지 않음", () => {
    reset("literal"); const text = '<img src=x onerror="globalThis.memoryPanelExecuted=true">';
    const id = addStored(text);
    assert(card(id).textContent.includes(text) && !card(id).querySelector("img"), "기억을 HTML로 해석함");
    assert(!globalThis.memoryPanelExecuted, "기억 문자열 실행됨");
  });
  await test("요청문 생성 중 기억 revision이 바뀌면 늦은 결과 폐기", async () => {
    reset("proposal"); addStored(); let resolve;
    suggestionHook = () => new Promise(done => { resolve = done; }); type("reviewIssue", "문제 수정");
    button("수정 제안 만들기").click(); await settle();
    state.memoryRevision++; state.stale = true; emit(); resolve({ text: "오래된 요청문", target: clone(state.target) }); await settle();
    assert(!shadow.querySelector(".review-proposal").value.includes("오래된 요청문"), "오래된 요청문 수용");
    assert(shadow.textContent.includes("저장된 기억이 바뀌었습니다"), "기억 변경 안내 누락");
  });
  await test("새 기억은 다섯 분류 중 하나를 선택해야 저장 가능", () => {
    reset("classification"); type("roomMemory", "분류할 기억");
    assert(button("기억 추가").disabled, "분류 없이 저장 가능");
    for (const value of ["character", "relationship", "event", "promise", "situation"]) {
      choose("memoryCategory", value); assert(!button("기억 추가").disabled, `${value} 분류 선택 불가`);
    }
    choose("memoryCategory", "uncategorized"); assert(button("기억 추가").disabled, "새 항목에 이전 분류 허용");
  });
  await test("이관된 분류 필요 항목은 기존 분류를 유지하거나 지정 가능", async () => {
    reset("legacy-category"); const id = addStored("이관 기억", true, { category: "uncategorized", origin: "legacy" });
    await click(action(id, "edit")); assert(input("memoryCategory").value === "uncategorized", "이관 분류를 잃음");
    type("roomMemory", "이관 기억 수정"); await click(button("기억 수정 저장"));
    assert(state.memories[0].category === "uncategorized", "기존 분류 보존 실패");
    await click(action(id, "edit")); choose("memoryCategory", "relationship"); await click(button("기억 수정 저장"));
    assert(state.memories[0].category === "relationship", "이관 기억 분류 지정 실패");
  });
  await test("고정과 채택은 독립적이며 고정 항목도 검토 가능", async () => {
    reset("review-independent"); const id = addStored("검토 후보", false, { reviewStatus: "pending", origin: "automatic" });
    await click(action(id, "pin"));
    assert(state.memories[0].pinned && state.memories[0].reviewStatus === "pending", "고정이 채택 상태를 바꿈");
    assert(card(id).textContent.includes("검토 대기") && card(id).textContent.includes("자동 추출"), "상태·입력 경로 표시 누락");
    await click(action(id, "review-accepted"));
    assert(state.memories[0].pinned && state.memories[0].reviewStatus === "accepted", "고정 항목 채택 실패");
    assert(action(id, "review-accepted").disabled, "현재 상태로 중복 검토 가능");
    await click(action(id, "review-needs_review")); await click(action(id, "review-rejected"));
    assert(state.memories[0].pinned && state.memories[0].reviewStatus === "rejected", "재검토·거절 전환 실패");
    await click(action(id, "edit")); choose("memoryReviewStatus", "pending"); await click(button("기억 수정 저장"));
    assert(state.memories[0].reviewStatus === "pending" && state.memories[0].pinned, "폼에서 검토 대기로 전환 실패");
  });
  await test("필터는 목록만 변경하고 편집 초안·저장 데이터 유지", async () => {
    reset("filters"); const id = addStored("사건 후보", false, { category: "event", reviewStatus: "pending" });
    addStored("채택한 약속"); addStored("거절한 사건", false, { category: "event", reviewStatus: "rejected" });
    const saved = JSON.stringify(state.memories), callCount = calls.length;
    await click(action(id, "edit")); type("roomMemory", "편집 중인 사건"); choose("memoryReviewStatus", "needs_review");
    choose("memoryCategoryFilter", "event"); choose("memoryReviewFilter", "pending");
    assert(shadow.querySelectorAll("[data-memory-id]").length === 1 && card(id), "동일 revision 필터 반영 실패");
    const original = card(id); emit(); assert(card(id) === original, "같은 필터 관찰 갱신 시 노드 교체");
    choose("memoryReviewFilter", "accepted");
    assert(!card(id) && shadow.textContent.includes("이 필터에 해당하는 기억이 없습니다"), "빈 필터 결과 안내 누락");
    assert(input("roomMemory").value === "편집 중인 사건" && input("memoryReviewStatus").value === "needs_review", "필터로 초안 손실");
    assert(JSON.stringify(state.memories) === saved && calls.length === callCount, "필터가 저장 데이터를 변경함");
    assert(button("수정 제안 만들기").disabled, "필터로 숨겨진 초안 보호 누락");
    reset("filter-reset");
    assert(input("memoryCategoryFilter").value === "all" && input("memoryReviewFilter").value === "all", "방 이동 시 필터 잔존");
  });
  await test("오래된 카드의 검토 요청은 저장소 revision 검사로 차단", async () => {
    reset("stale-review"); const id = addStored("최신 검토 유지", true, { reviewStatus: "pending" });
    state.memories[0].reviewStatus = "needs_review"; state.memories[0].revision++; state.memoryRevision++;
    await click(action(id, "review-accepted"));
    assert(calls.at(-1).payload.expectedRevision === 1, "카드가 관찰하지 않은 revision 사용");
    assert(state.memories[0].reviewStatus === "needs_review", "오래된 카드가 최신 검토 상태 덮어쓰기");
    assert(shadow.textContent.includes("최신 항목을 다시 열어 주세요"), "검토 충돌 안내 누락"); emit();
  });
  await test("검토 저장 중 필터 변경과 늦은 응답은 초안을 지우지 않음", async () => {
    reset("review-async"); const id = addStored("기억 후보", true, { reviewStatus: "pending" }); let resolve;
    type("roomMemory", "별도 새 기억 초안"); choose("memoryCategory", "character");
    reviewHook = () => new Promise(done => { resolve = done; }); action(id, "review-accepted").click(); await settle();
    choose("memoryReviewFilter", "rejected");
    state.memories[0].reviewStatus = "accepted"; state.memories[0].revision++; finishMutation(); resolve(true); await settle();
    assert(input("roomMemory").value === "별도 새 기억 초안" && input("memoryCategory").value === "character", "검토 완료 시 초안 손실");
    assert(!button("기억 추가").disabled && input("memoryReviewFilter").value === "rejected", "비동기 완료 후 필터·입력 상태 손실");
  });
  const passed = results.filter(result => result.passed).length;
  summary.textContent = `${passed === results.length ? "PASS" : "FAIL"} ${passed}/${results.length}`;
  summary.className = passed === results.length ? "pass" : "fail";
  document.getElementById("errors").textContent = errors.join("\n");
  document.title = `제타 기억 화면 테스트 · ${summary.textContent}`;
  panel.setOpen(false);
})().catch(error => {
  document.getElementById("summary").textContent = `FAIL · ${error.message}`;
  document.title = "제타 기억 화면 테스트 · FAIL";
});
