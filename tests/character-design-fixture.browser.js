"use strict";
(() => {
  const copied = [], imageImports = [], targetEvents = [];
  let paidSubmissions = 0, networkCalls = 0;
  const api = { calls: 0, mode: "success", release: null, reuseModes: [], requests: [] }, remoteSources = new Set();
  // Exercise the real source-only store with an isolated in-memory storage area.
  // This fixture never reads or writes Chrome's user storage.
  const SourceStore = globalThis.ZetaCharacterContextStore, stored = {};
  const sourceStorage = {
    async get(key) { return { [key]: structuredClone(stored[key]) }; },
    async set(values) { Object.assign(stored, structuredClone(values)); },
    async remove(key) { delete stored[key]; }
  };
  globalThis.ZetaCharacterContextStore = { ...SourceStore,
    createStore: () => SourceStore.createStore({ storage: sourceStorage, now: () => 1800000000000 }) };
  globalThis.ZetaCharacterDesignService = {
    safeError(error) { return { code: error?.code || "NETWORK", message: error?.code === "RATE_LIMIT"
      ? "Google 요청 한도에 도달했습니다. 추천 요청문을 복사해 이어가세요." : "테스트 요청 실패" }; },
    createService() { return { async recommend({ fields, sources, count, reuseContext }) {
      api.calls++;
      api.reuseModes.push(reuseContext);
      const request = ZetaCharacterDesignCore.buildRequest(fields, { sources, count });
      api.requests.push(request);
      if (api.mode === "limit") throw Object.assign(new Error("fake 429"), { code: "RATE_LIMIT" });
      if (api.mode === "deferred") await new Promise(resolve => { api.release = resolve; });
      const response = responseFor(request);
      const key = request.contextText, reused = remoteSources.has(key);
      if (reuseContext) remoteSources.add(key);
      return { requestId: request.requestId, text: JSON.stringify(response), response,
        ...(reuseContext ? { context: { mode: "file", reused, expiresAt: 1800172800000 } } : {}) };
    }, async revise(value) {
      const request = ZetaCharacterDesignCore.buildRevisionRequest(value.fields, { sources: value.sources, count: value.count }, value.response, value.id, value.edits);
      const candidate = ZetaCharacterDesignCore.candidateForEditing(value.response, value.id, value.edits);
      const response = { ...value.response, requestId: request.requestId, candidates: [{ ...candidate,
        target: `이름: ${request.revision.name}\n역할·직업: 신중한 협상가\n성격·말투: ${candidate.personality}\n능력·특기: ${candidate.ability}\n목표·배경: 새 성격에 맞춰 상대의 사정을 듣고 협상한다.`,
        rationale: "수정한 성격에 맞춰 역할과 배경을 재작성했다."
      }] };
      return { requestId: request.requestId, text: JSON.stringify(response), response };
    } }; }
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { async writeText(text) { copied.push(String(text)); } } });
  globalThis.fetch = async () => { networkCalls++; throw new Error("External network is forbidden in this fixture"); };
  globalThis.ZetaImageReferenceUI = { importProfileImages(images, selectedUrl) { imageImports.push({ images, selectedUrl }); } };
  const byId = id => document.getElementById(id);
  byId("image-prompt").disabled = false;
  byId("cancel-request").disabled = true;
  byId("generation-form").setAttribute("aria-busy", "false");
  byId("generation-form").addEventListener("submit", event => { event.preventDefault(); paidSubmissions++; });
  const sourceFields = ["episode", "concept", "worldbook", "character"], targetFields = ["target", "appearance", "scene", "constraints"];
  for (const key of targetFields) byId(`prompt-${key}`).addEventListener("input", () => targetEvents.push(key));
  const fields = () => Object.fromEntries([...sourceFields, ...targetFields].map(key => [key, byId(`prompt-${key}`).value]));
  // Follow the same visible tab/disclosure path as a user before editing.
  function reveal(element) {
    const panel = element.closest("[data-workspace-panel]");
    if (panel && !ZetaCharacterWorkspaceUI.open(panel.dataset.workspacePanel)) throw new Error("요청 중 숨겨진 탭의 조작 시도");
    for (let node = element.parentElement; node; node = node.parentElement) {
      if (node.tagName === "DETAILS") node.open = true;
    }
  }
  const set = (id, value) => { reveal(byId(id)); byId(id).value = value; byId(id).dispatchEvent(new Event("input", { bubbles: true })); };
  const click = id => { reveal(byId(id)); byId(id).click(); };
  const sourceUrls = [
    { label: "캐릭터 설정", url: "https://zeta-ai.io/ko/plots/design-fixture/profile" },
    ...Array.from({ length: 5 }, (_, n) => ({ label: "설정집", url: `https://zeta-ai.io/ko/lorebooks/design-${n + 1}` }))
  ];
  const imported = {
    fields: {
      episode: "항구의 밤, 길을 잃은 방문자가 기록관과 만난다.",
      concept: "은빛 항구의 기록관과 탐험가가 공존하는 도시. 마법은 존재하지 않는다.",
      worldbook: ["설정집 링크만 수집했습니다. 본문은 읽지 않았습니다.",
        ...sourceUrls.slice(1).map((source, index) => `설정집 ${index + 1}: ${source.url}`)].join("\n"),
      character: "보존해야할긴등장인물원문. ".repeat(500)
    }, sources: sourceUrls, profileImages: [], profileImage: null, warnings: [], createdAt: 1800000000000
  };
  function responseFor(request) {
    return { schemaVersion: 1, requestId: request.requestId,
      worldSummary: "마법 없이 항해 기술과 기록으로 움직이는 은빛 항구. 복장은 실용적인 항구 작업복이다.",
      castSummary: "기존 인물은 항구의 기록관이며 새 인물과는 별개의 사람이다.",
      unknowns: ["설정집 링크는 이 오프라인 테스트에서 실제로 열지 않았음"],
      candidates: Array.from({ length: request.count }, (_, n) => ({ id: `fixture-${n + 1}`, title: ["지도 복원사", "항구 조정관", "연안 관측사"][n] || `항구 인물 ${n + 1}`,
        target: `이름: 새인물${n + 1}\n역할·직업: 항구의 기록 협력자\n대화 상대와의 관계: 새로 제안한 업무 동료\n능력·특기: 기록 대조, 직접 관측한 범위에 한함`,
        appearance: `선택 외형 ${n + 1}: 짧은 검은 머리와 남색 작업복, 작은 황동 나침반.`,
        personality: `선택 성격 ${n + 1}: 상대의 말을 끝까지 듣고 근거를 확인한 뒤 차분히 답한다.`,
        ability: `선택 능력 ${n + 1}: 손상된 항해 기록을 대조한다. 기록이 없으면 복원할 수 없다.`,
        scene: "작업대 앞에서 지도를 펼치는 상반신, 부드러운 아침빛.", constraints: "마법 효과 제외. 기존 등장인물을 주인공으로 대신 그리지 않기.",
        rationale: "기록관의 역할을 복제하지 않고 현장 정보와 협상으로 돕는 새 관계를 제안한다.",
        sourceIds: ["concept", "cast"], uncertainties: ["이름과 업무 관계는 창작 제안임"] })) };
  }
  function requestFromCurrent() {
    return ZetaCharacterDesignCore.buildRequest(ZetaCharacterPromptUI.getFields(), { sources: sourceUrls, count: Number(byId("design-count").value) });
  }
  function selectSecond() {
    const button = byId("design-candidates").querySelector('[data-design-candidate-id="fixture-2"]');
    if (!button) throw new Error("두 번째 유형 선택 버튼이 없음");
    reveal(button); button.click();
  }
  function submitImagePrompt() { reveal(byId("build-local-prompt")); byId("local-prompt-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); }
  window.addEventListener("load", async () => {
    const results = [];
    const assert = (condition, message) => { if (!condition) throw new Error(message); };
    const turn = () => new Promise(resolve => setTimeout(resolve, 0));
    async function check(name, run) {
      try { await run(); results.push({ name, ok: true }); }
      catch (error) { results.push({ name, ok: false, error: error.message }); }
      const last = results.at(-1), item = document.createElement("li");
      item.textContent = `${last.ok ? "PASS" : "FAIL"} · ${name}${last.error ? ` — ${last.error}` : ""}`;
      item.style.color = last.ok ? "#bbf7d0" : "#fda4af";
      byId("design-fixture-results").append(item);
    }
    let request, response, selected;
    await check("실제 가져오기 양식에서 빈 캐릭터로 추천 요청문 생성·가상 복사", async () => {
      assert(ZetaCharacterPromptUI.importContext(imported) === true, "가져온 설정 적용 실패");
      assert(ZetaCharacterPromptCore.cleanCharacterField("target", fields().target) === "", "빈 양식이 인물 특성으로 취급됨");
      assert(imageImports.length === 1, "기존 이미지 참조 전달 경로 누락");
      request = requestFromCurrent(); click("build-design-request");
      assert(byId("design-request-output").value === request.text, "실제 UI 요청문과 코어 결과가 다름");
      for (const source of sourceUrls) assert(request.text.includes(source.url), "출처 링크 누락");
      assert(!request.text.includes(imported.fields.worldbook), "수집 안내가 설정집 본문처럼 요청에 포함됨");
      assert(request.text.includes(imported.fields.character.trim()), "기존 인물 원문이 임의로 잘림");
      click("copy-design-request"); await turn();
      assert(copied.length === 1 && copied[0] === request.text, "가상 클립보드에 다른 요청문 복사");
      assert(networkCalls === 0 && paidSubmissions === 0, "추천 요청문 준비가 API 호출함");
    });
    await check("추천 결과 파싱·유형 선택만으로 기존 캐릭터 초안을 바꾸지 않음", async () => {
      response = responseFor(request); selected = response.candidates[1];
      const before = JSON.stringify(fields()), eventsBefore = targetEvents.length;
      set("design-response-input", JSON.stringify(response)); click("parse-design-response");
      assert(byId("design-candidates").querySelectorAll("button").length === 3, "추천 유형 3개 미표시");
      assert(byId("design-world-summary").textContent.includes(response.worldSummary), "세계관 요약 미표시");
      selectSecond();
      assert(byId("design-edit-personality").value === selected.personality, "선택한 성격 편집칸 누락");
      assert(JSON.stringify(fields()) === before && targetEvents.length === eventsBefore, "파싱·선택만으로 초안 변경");
    });
    await check("명시적 추천 적용은 캐릭터·외형·성격·능력과 프로필 입력 변경 이벤트에 연결", async () => {
      const eventsBefore = targetEvents.length;
      click("apply-design-candidate");
      for (const key of ["appearance", "scene", "constraints"]) assert(fields()[key] === selected[key], `${key} 필드 적용 불일치`);
      assert(fields().target.includes("이름: 새인물2") && fields().target.includes("역할·직업: 항구의 기록 협력자"), "이름·역할 누락");
      assert(fields().target.includes(`성격·말투: ${selected.personality}`) && fields().target.includes(`능력·특기: ${selected.ability}`), "성격·능력 본문 동기화 누락");
      for (const key of ["appearance", "personality", "ability"]) assert(byId(`recommendation-${key}`).value === selected[key], `${key} 추천 덮어쓰기`);
      assert(targetEvents.length - eventsBefore === 4, "프로필 미리보기 무효화에 필요한 input 이벤트 누락");
      for (const key of sourceFields) assert(fields()[key] === imported.fields[key], "가져온 원문 변경");
      assert(imageImports.length === 1, "추천 적용이 이미지 참조를 교체함");
    });
    await check("긴 원문은 보존하고 선택한 추천·요약·5개 링크로 요약 이미지 요청문 생성 및 15,000자 권장 표시", async () => {
      const before = JSON.stringify(fields()), budget = byId("prompt-budget-total").textContent;
      assert(/^총 [\d,]+ \/ 15,000자/.test(budget), "생성 전 총 글자 수 표시 누락");
      assert(!byId("prompt-budget-details").hidden && byId("prompt-budget-parts").children.length > 0, "항목별 분량 표시 누락");
      assert(byId("prompt-budget-note").textContent.includes("같은 외형은 한 번"), "정확히 중복된 외형 안내 누락");
      submitImagePrompt();
      const prompt = byId("local-prompt-output").value;
      assert(prompt.length > 0 && prompt.length <= 6000, "이미지 요청문 생성 또는 길이 오류");
      assert(budget.startsWith(`총 ${prompt.length.toLocaleString("ko-KR")} /`), "사전 합계와 실제 결과 길이 불일치");
      assert(JSON.stringify(fields()) === before, "길이 계산이나 생성이 사용자 입력 변경");
      for (const text of [selected.appearance, selected.personality, selected.ability, response.worldSummary, response.castSummary]) {
        assert(prompt.includes(text), "선택한 추천·설정 요약이 최종 이미지 요청문에 미반영");
      }
      assert(!prompt.includes("보존해야할긴등장인물원문"), "짧은 요약 대신 긴 원문 포함");
      for (const source of sourceUrls) assert(prompt.includes(source.url), "최종 이미지 출처 링크 누락");
      click("apply-local-prompt");
      assert(byId("image-prompt").value === prompt && byId("workflow-mode").value === "image", "기존 이미지 요청문 적용 경로 실패");
      assert(networkCalls === 0 && paidSubmissions === 0, "요청문 적용이 유료 생성까지 실행함");
    });
    await check("선택 유형을 직접 편집하고 표식을 정리한 수정본만 명시적으로 적용", async () => {
      const original = fields().appearance;
      set("design-edit-appearance", "[창작 제안] 은빛 단발과 여행용 코트");
      set("design-edit-personality", "(창작제안) 상대의 말을 차분하게 듣는다.");
      const first = [...byId("design-candidates").querySelectorAll("button")].find(button => button.dataset.designCandidateId === "fixture-1");
      first.click(); selectSecond();
      assert(byId("design-edit-appearance").value.includes("은빛 단발"), "후보를 바꿨을 때 편집 초안 소실");
      assert(fields().appearance === original, "편집만으로 본 캐릭터 변경");
      click("apply-design-candidate"); await turn(); submitImagePrompt();
      assert(fields().appearance === "은빛 단발과 여행용 코트", "정리한 외형 미적용");
      assert(byId("local-prompt-output").value.includes("상대의 말을 차분하게 듣는다."), "편집한 성격이 프롬프트에서 누락");
      assert(!byId("local-prompt-output").value.includes("창작제안"), "최종 프롬프트에 표식 잔존");
      click("reset-design-edits"); click("apply-design-candidate"); submitImagePrompt();
      assert(fields().appearance === selected.appearance, "원래 후보 복원 실패");
      assert(networkCalls === 0 && paidSubmissions === 0, "직접 편집 중 외부 요청");
    });
    await check("잘못된 JSON을 붙여 넣으면 이전 후보 적용을 차단하고 기존 초안을 보존", async () => {
      byId("workflow-mode").value = "prompt"; byId("workflow-mode").dispatchEvent(new Event("change"));
      click("build-design-request");
      const nextRequest = requestFromCurrent();
      set("design-response-input", JSON.stringify(responseFor(nextRequest))); click("parse-design-response"); selectSecond();
      const before = JSON.stringify(fields());
      set("design-response-input", "{ broken json"); click("parse-design-response");
      assert(byId("apply-design-candidate").disabled, "오류 응답 뒤 이전 후보 적용 가능");
      assert(JSON.stringify(fields()) === before, "파싱 실패가 기존 캐릭터 변경");
      assert(byId("design-status").textContent.length > 0, "JSON 오류 안내 없음");
    });
    await check("참고 설정 변경은 이전 요청문 복사와 선택 요약의 이미지 재사용을 차단", async () => {
      const beforeCopies = copied.length, original = fields().concept;
      set("prompt-concept", `${original}\n새 제약: 항구 밖 이동 금지.`);
      assert(byId("copy-design-request").disabled && !byId("parse-design-response").disabled,
        "변경된 출처의 요청문 복사 차단 또는 명시적 공통 JSON 불러오기 실패");
      assert(byId("copy-local-prompt").disabled && byId("apply-local-prompt").disabled, "변경된 출처의 이미지 요청문 계속 사용 가능");
      submitImagePrompt();
      assert(byId("copy-local-prompt").disabled, "이전 요약을 조용히 재사용함");
      assert(copied.length === beforeCopies, "출처 변경이 자동 복사함");
      set("prompt-concept", original);
    });
    await check("현재 설정으로 다시 추천을 적용해 전체 흐름 복구·외부 통신 0회 유지", async () => {
      click("build-design-request");
      const freshRequest = requestFromCurrent();
      set("design-response-input", JSON.stringify(responseFor(freshRequest))); click("parse-design-response"); selectSecond();
      click("apply-design-candidate"); submitImagePrompt();
      assert(!byId("copy-local-prompt").disabled && byId("local-prompt-output").value.includes(selected.ability), "새 추천 적용 후 이미지 요청문 복구 실패");
      assert(networkCalls === 0 && paidSubmissions === 0 && imageImports.length === 1, "로컬 흐름에서 외부 호출이나 참조 변경");
    });
    await check("Gemini 추천 버튼의 가상 응답을 후보로 표시하고 명시적으로 적용", async () => {
      api.mode = "success";
      const before = JSON.stringify(fields());
      click("recommend-design-api"); await turn(); await turn();
      assert(api.calls === 1, "Gemini 추천 서비스가 호출되지 않음");
      assert(!byId("design-results").hidden && byId("design-candidates").querySelectorAll("button").length === 3, "API 후보 미표시");
      assert(JSON.stringify(fields()) === before, "API 응답만으로 초안 덮어쓰기");
      selectSecond(); click("apply-design-candidate"); submitImagePrompt();
      assert(byId("local-prompt-output").value.includes("선택 능력 2"), "API 추천이 이미지 프롬프트로 이어지지 않음");
    });
    await check("429 한도 도달 시 요청문을 보존하고 복사·수동 JSON으로 계속 사용", async () => {
      api.mode = "limit";
      click("recommend-design-api"); await turn(); await turn();
      assert(api.calls === 2 && !byId("design-api-fallback").hidden, "한도 안내 누락 또는 자동 재시도");
      assert(!byId("copy-design-request").disabled, "한도 이후 프롬프트 복사 차단");
      click("copy-design-request"); await turn();
      assert(copied.at(-1) === byId("design-request-output").value, "한도 이후 잘못된 프롬프트 복사");
      set("design-response-input", JSON.stringify(responseFor(requestFromCurrent()))); click("parse-design-response"); selectSecond();
      click("apply-design-candidate"); submitImagePrompt();
      assert(!byId("copy-local-prompt").disabled && api.calls === 2, "수동 복구 실패 또는 자동 API 호출");
    });
    await check("요청 중 캐릭터 편집 후 늦게 온 응답은 적용하지 않음", async () => {
      api.mode = "deferred";
      click("recommend-design-api"); await turn();
      set("prompt-target", "이름: 내가 직접 수정한 항구의 지도 제작자");
      const responseBefore = byId("design-response-input").value;
      api.release(); await turn(); await turn();
      assert(fields().target.includes("내가 직접 수정한"), "오래된 API 응답이 초안 변경");
      assert(byId("design-response-input").value === responseBefore, "오래된 응답을 화면에 로드함");
      assert(api.calls === 3 && networkCalls === 0 && paidSubmissions === 0, "예상 밖 외부 호출");
    });
    await check("Gemini 설정 파일 재사용 선택·참고 정보만 저장·재사용 상태 표시", async () => {
      api.mode = "success";
      assert(byId("design-reuse-context").checked, "참고 파일 재사용 기본 선택 누락");
      assert(api.reuseModes.every(Boolean), "이전 Gemini 요청에 재사용 선택이 전달되지 않음");
      const beforeCalls = api.calls, beforeImages = imageImports.length;
      click("recommend-design-api"); await turn(); await turn();
      assert(api.calls === beforeCalls + 1 && api.reuseModes.at(-1) === true, "재사용 선택이 서비스에 전달되지 않음");
      assert(byId("design-context-status").textContent.includes("이전에 업로드한 설정 파일을 재사용"), "원격 파일 재사용 상태 미표시");
      assert(byId("design-context-status").textContent.includes("만료:"), "원격 파일 만료 시각 미표시");
      const reopened = await SourceStore.createStore({ storage: sourceStorage }).load();
      assert(reopened && Object.keys(reopened.context.fields).join(",") === sourceFields.join(","), "새 캐릭터 초안까지 저장됨");
      for (const key of sourceFields) assert(reopened.context.fields[key] === fields()[key], "보관한 참고 설정이 원문과 다름");
      assert(reopened.context.sources.length === 6, "저장된 출처 링크 누락");
      assert(imageImports.length === beforeImages && networkCalls === 0 && paidSubmissions === 0, "참고 설정 재사용 중 실제 외부 요청 발생");
      byId("design-reuse-context").checked = false;
      byId("design-reuse-context").dispatchEvent(new Event("change"));
      click("recommend-design-api"); await turn(); await turn();
      assert(api.reuseModes.at(-1) === false, "재사용 해제가 서비스에 미전달");
      assert(byId("design-context-status").textContent.includes("설정 본문을 요청문에 포함"), "본문 전송 상태 미표시");
      const before = JSON.stringify(fields()); click("forget-design-context"); await turn(); await turn();
      assert(await SourceStore.createStore({ storage: sourceStorage }).load() === null, "참고 정보 지우기 실패");
      assert(JSON.stringify(fields()) === before, "보관 정보 삭제가 현재 입력 변경");
    });
    await check("기본 조건 여섯 항목·기타 입력이 복사·Gemini·이미지 요청에 반영되고 직접 입력은 유지", async () => {
      const before = JSON.stringify(fields()), beforeContext = requestFromCurrent().contextText;
      click("trait-gender-female"); click("trait-age-twenties"); click("trait-hairColor-other");
      assert(!byId("trait-hairColor-custom").disabled && document.activeElement === byId("trait-hairColor-custom"), "기타 입력칸 활성화·초점 이동 누락");
      set("trait-hairColor-custom", "청록색과 은색의 그라데이션");
      click("trait-eyeColor-gold"); click("trait-height-170s"); click("trait-build-athletic");
      assert(byId("trait-gender-female").getAttribute("aria-pressed") === "true", "성별 선택 상태 미표시");
      assert(byId("trait-gender-unset").getAttribute("aria-pressed") === "false", "미정 버튼 선택 상태 잔존");
      assert(JSON.stringify(fields()) === before, "선택 버튼이 직접 입력을 변경함");
      click("build-design-request");
      const selectedRequest = requestFromCurrent(), selectedTexts = ["성별: 여성", "나이대: 20대", "머리색: 청록색과 은색의 그라데이션",
        "눈동자색: 금색", "키: 170cm 이상 180cm 미만", "체격: 탄탄한 체형"];
      assert(selectedRequest.contextText === beforeContext, "기본 조건 변경으로 공통 참고 파일 내용이 바뀜");
      assert(byId("design-request-output").value === selectedRequest.text, "선택 조건을 포함한 미리보기 불일치");
      for (const text of selectedTexts) assert(selectedRequest.text.includes(text), `요청문에서 ${text} 누락`);
      click("copy-design-request"); await turn();
      assert(copied.at(-1) === selectedRequest.text, "선택 조건을 포함한 요청문 복사 실패");
      byId("design-reuse-context").checked = true; byId("design-reuse-context").dispatchEvent(new Event("change"));
      api.mode = "success";
      click("recommend-design-api"); await turn(); await turn();
      assert(api.requests.at(-1).text === selectedRequest.text, "API와 미리보기의 선택 조건 불일치");
      assert(api.requests.at(-1).contextText === beforeContext, "기본 조건을 공통 참고 파일에 저장함");
      assert(JSON.stringify(fields()) === before, "추천 결과 수신만으로 직접 입력을 변경함");
      selectSecond(); click("apply-design-candidate"); submitImagePrompt();
      assert(!byId("copy-local-prompt").disabled, "기본 조건이 있는 추천의 이미지 프롬프트 생성 실패");
      for (const text of selectedTexts) assert(byId("local-prompt-output").value.includes(text), `이미지 요청문에서 ${text} 누락`);
      assert(networkCalls === 0 && paidSubmissions === 0, "기본 조건 선택 중 실제 외부 요청 발생");
    });
    await check("기본 조건 변경은 늦은 응답·빈 기타 입력을 차단하고 초기화는 직접 작성 내용을 보존", async () => {
      api.mode = "deferred";
      click("recommend-design-api"); await turn(); await turn();
      const beforeResponse = byId("design-response-input").value;
      click("trait-gender-male");
      api.release(); await turn(); await turn();
      assert(byId("design-response-input").value === beforeResponse, "기본 조건 변경 후 늦은 응답 적용");
      assert(byId("copy-design-request").disabled && byId("copy-local-prompt").disabled, "조건 변경 뒤 이전 요청문 사용 가능");
      api.mode = "success";
      const calls = api.calls, before = JSON.stringify(fields());
      click("trait-height-other");
      assert(!byId("character-traits-error").hidden, "빈 기타 입력 오류 안내 없음");
      assert(byId("build-design-request").disabled && byId("recommend-design-api").disabled, "빈 기타 입력의 요청 버튼 활성화");
      click("recommend-design-api"); assert(api.calls === calls, "빈 기타 입력으로 API 요청 실행");
      set("trait-height-custom", "키".repeat(81));
      assert(byId("trait-height-custom").getAttribute("aria-invalid") === "true", "기타 입력 80자 초과 누락");
      assert(byId("trait-height-custom").value.length === 81, "기타 입력을 자동으로 잘라냄");
      set("trait-height-custom", "165~172cm");
      click("build-design-request");
      assert(byId("design-request-output").value.includes("키: 165~172cm"), "기타 키 범위 미반영");
      click("reset-character-traits");
      assert(JSON.stringify(fields()) === before, "선택 초기화가 직접 입력을 변경함");
      for (const group of ZetaCharacterTraitsCore.GROUPS) assert(byId(`trait-${group.key}-unset`).getAttribute("aria-pressed") === "true", "초기화 후 미정 선택 누락");
      assert(byId("trait-height-custom").disabled && byId("trait-height-custom").value === "", "기타 입력 초기화 누락");
      assert(byId("character-traits-error").hidden && byId("character-traits-summary").textContent.includes("선택한 조건 없음"), "초기화 상태 안내 오류");
      click("build-design-request");
      assert(!byId("design-request-output").value.includes("165~172cm"), "초기화 뒤 기타 조건 잔존");
      assert(networkCalls === 0 && paidSubmissions === 0, "조건 변경 중 실제 외부 요청 발생");
    });
    await check("네 항목의 추천·직접 입력 전환과 양방향 입력 동기화·고정 조건 요청문", async () => {
      const entered = {
        target: "이름: 하린\n역할·직업: 항구의 기록 정리사\n성격·말투: 차분하게 묻고 확인한다.",
        appearance: "짧은 검은 머리, 회색 눈, 짙은 남색 작업복과 황동 나침반.",
        scene: "항구의 작업대에서 지도를 펼치는 상반신, 부드러운 아침빛.",
        constraints: "마법 효과와 무기는 제외하고 실용적인 항구 작업복을 유지한다."
      };
      const originalAIText = byId("design-response-input").value, callsBefore = api.calls;
      for (const key of targetFields) {
        const manualId = `design-manual-${key}`, wrapper = byId(`${manualId}-wrap`);
        assert(byId(`design-mode-${key}-recommend`).getAttribute("aria-pressed") === "true", `${key} 기본 추천 선택 누락`);
        assert(wrapper.hidden && byId(manualId).disabled, `${key} 추천 상태에서 직접 입력 활성화`);
        click(`design-mode-${key}-manual`);
        assert(!wrapper.hidden && !byId(manualId).disabled, `${key} 직접 입력칸 활성화 실패`);
        assert(byId(`design-mode-${key}-manual`).getAttribute("aria-pressed") === "true"
          && byId(`design-mode-${key}-recommend`).getAttribute("aria-pressed") === "false", `${key} 선택 버튼 상태 불일치`);
        assert(document.activeElement === byId(manualId), `${key} 직접 입력 초점 이동 누락`);
        set(manualId, entered[key]);
        assert(fields()[key] === entered[key], `${key} 직접 입력이 내 캐릭터 칸에 동기화되지 않음`);
        click(`design-mode-${key}-recommend`);
        assert(wrapper.hidden && byId(manualId).disabled, `${key} 추천 복귀 시 입력칸이 계속 활성화됨`);
        assert(fields()[key] === entered[key] && byId(manualId).value === entered[key], `${key} 추천 전환 중 작성 내용 소실`);
        click(`design-mode-${key}-manual`);
        assert(byId(manualId).value === entered[key], `${key} 직접 입력 재진입 시 내용 복원 실패`);
        if (key !== "appearance") click(`design-mode-${key}-recommend`);
      }
      const mirroredAppearance = "은빛 단발, 회색 눈, 남색 작업복.\n작은 황동 나침반을 허리에 단다.";
      set("prompt-appearance", mirroredAppearance);
      assert(byId("design-manual-appearance").value === mirroredAppearance, "내 캐릭터 편집이 직접 입력칸에 역동기화되지 않음");
      click("design-mode-appearance-recommend"); click("design-mode-appearance-manual");
      assert(byId("design-manual-appearance").value === mirroredAppearance, "외형 선택 재전환 중 내용 소실");
      assert(byId("design-field-modes-summary").textContent.includes("AI 추천 3개 · 직접 입력 1개"), "항목별 선택 요약 오류");
      const fieldModes = { target: "recommend", appearance: "manual", scene: "recommend", constraints: "recommend" };
      const mixedRequest = ZetaCharacterDesignCore.buildRequest(ZetaCharacterPromptUI.getFields(), {
        sources: sourceUrls, count: Number(byId("design-count").value), creativity: byId("design-creativity").value, fieldModes
      });
      click("build-design-request");
      assert(byId("design-request-output").value === mixedRequest.text, "UI 선택과 생성된 요청문의 항목 모드 불일치");
      assert(mixedRequest.manualFields.appearance === mirroredAppearance, "직접 입력 외형이 고정 조건에서 누락됨");
      assert(mixedRequest.text.includes('"appearance": "manual"'), "요청문에 직접 입력 모드 누락");
      click("copy-design-request"); await turn();
      assert(copied.at(-1) === mixedRequest.text, "항목별 선택 요청문 복사 실패");
      assert(byId("design-response-input").value === originalAIText, "작성 방식 선택이 기존 AI 결과를 변경함");
      assert(api.calls === callsBefore && networkCalls === 0 && paidSubmissions === 0, "항목 선택·요청문 생성 중 API 호출 발생");
      reveal(byId("design-mode-appearance-manual"));
      byId("design-field-modes-heading").scrollIntoView({ block: "start" });
    });
    byId("design-fixture-summary").textContent = `${results.filter(item => item.ok).length}/${results.length} 통과 · 외부 API 호출 ${networkCalls}회 · 유료 생성 ${paidSubmissions}회 · 사용자 저장소 사용 없음`;
    document.title = results.every(item => item.ok) ? "캐릭터 설계 통합 테스트 · 모두 통과" : "캐릭터 설계 통합 테스트 · 실패";
    globalThis.__characterDesignFixtureResults = results;
  });
})();
