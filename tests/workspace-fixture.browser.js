"use strict";
(() => {
  const phase = document.currentScript?.dataset.phase;
  if (phase) { globalThis.WorkspaceFixture[phase](); return; }
  const child = new URL(location.href).searchParams.has("restore");
  const clearedChild = new URL(location.href).searchParams.has("cleared");
  const byId = id => document.getElementById(id);
  const copy = value => structuredClone(value);
  const local = {}, session = {}, requests = [], reports = [];
  let settings, imageReply, childFrame, seedReady, checkingCleared = false;
  const seeded = child ? new Promise(resolve => { seedReady = resolve; }) : Promise.resolve();
  const api = { requests, local, session, images: [] };
  globalThis.WorkspaceFixture = api;
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const report = text => { reports.push(text); const row = document.createElement("li"); row.textContent = `PASS · ${text}`; byId("workspace-fixture-results").append(row); };
  const fire = (id, type, value) => { if (value !== undefined) byId(id).value = value; byId(id).dispatchEvent(new Event(type, { bubbles: true, cancelable: true })); };
  const click = id => { assert(byId(id) && !byId(id).disabled, `${id} 버튼 비활성`); byId(id).click(); };
  const until = async (condition, reason) => {
    for (let i = 0; i < 300; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 20)); }
    throw new Error(`대기 시간 초과: ${reason}`);
  };
  const active = name => byId(`workspace-tab-${name}`).getAttribute("aria-selected") === "true";
  const fail = error => {
    document.title = `FAIL · 작업 탭 통합 테스트`;
    byId("workspace-fixture-summary").textContent = `FAIL: ${error.message}`;
    if (child) parent.postMessage({ type: "zeta-workspace-fixture-result", ok: false, message: error.message }, "*");
  };
  globalThis.fetch = async () => { throw new Error("External network forbidden in workspace fixture"); };
  const copiedPrompts = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    async writeText(text) { copiedPrompts.push(text); }
  } });
  const area = data => ({
    async get(key) { await seeded; return key === null ? copy(data) : { [key]: copy(data[key]) }; },
    async set(value) { await seeded; Object.assign(data, copy(value)); },
    async remove(key) { await seeded; delete data[key]; }
  });
  const credentials = { google: { hasKey: true }, openai: { hasKey: true } };
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: {
    storage: { local: area(local), session: area(session), onChanged: { addListener() {} } },
    runtime: { getManifest: () => ({ version: "0.24.7-fixture" }), async sendMessage(message) {
      const Core = globalThis.ZetaImageSettingsCore;
      settings ||= copy(Core.DEFAULT_SETTINGS);
      if (message.type === "ZETA_IMAGE_SETTINGS_GET") return { ok: true, settings: copy(settings), credentials: copy(credentials) };
      if (message.type === "ZETA_IMAGE_SETTINGS_SAVE") {
        assert(message.expectedRevision === settings.revision, "테스트 설정 revision 충돌");
        settings = { ...Core.normalizeSettings(message.settings), revision: settings.revision + 1 };
        return { ok: true, settings: copy(settings), credentials: copy(credentials) };
      }
      if (message.type === "ZETA_PROFILE_EDITOR_INSPECT") return { ok: true, target: { token: "fixture-target", tabId: 7,
        label: "가짜 제타 프로필", name: "기존 이름", descriptionChars: 12, nameMaxLength: 100, descriptionMaxLength: 1000 } };
      throw new Error(`Unexpected fixture message: ${message.type}`);
    } },
    permissions: { contains: async () => true, request: async () => true, onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
    downloads: { download: async () => 1 }
  } });
  addEventListener("message", event => {
    if (child && event.source === parent && event.data?.type === "zeta-workspace-fixture-seed") {
      Object.assign(local, copy(event.data.local)); settings = copy(event.data.settings); seedReady();
    } else if (!child && event.source === childFrame?.contentWindow && event.data?.type === "zeta-workspace-fixture-ready") {
      event.source.postMessage({ type: "zeta-workspace-fixture-seed", local: copy(local), settings: copy(settings) }, "*");
    } else if (!child && event.source === childFrame?.contentWindow && event.data?.type === "zeta-workspace-fixture-result") {
      if (!event.data.ok) fail(new Error(`새 화면 복원: ${event.data.message}`));
      else {
        if (!checkingCleared) {
          report("새 화면에서 AI 결과·캐릭터·프롬프트·이미지 주소 복원, API 자동 실행 없음");
          checkingCleared = true;
          checkFieldClear().catch(fail);
          return;
        }
        report("초기화한 요청문·JSON·출력은 빈 상태로 복원, 캐릭터·API 요청문·이미지 주소 보존");
        document.title = `PASS ${reports.length} · 작업 탭 통합 테스트`;
        byId("workspace-fixture-summary").textContent = `PASS ${reports.length}개 · 실제 UI 컨트롤러 통합 · 외부 API 요청 0회 · 아래 화면 직접 탐색 가능`;
      }
    }
  });
  if (child) parent.postMessage({ type: "zeta-workspace-fixture-ready" }, "*");

  function restoreFrame(cleared = false) {
    childFrame?.remove();
    childFrame = document.createElement("iframe"); childFrame.hidden = true;
    const childUrl = new URL(location.href); childUrl.searchParams.set("restore", "1");
    if (cleared) childUrl.searchParams.set("cleared", "1");
    childFrame.src = childUrl.href; document.body.append(childFrame);
  }
  const clearButton = id => document.querySelector(`[data-field-clear-for="${id}"]`);
  async function clearField(id) {
    for (let parent = byId(id).parentElement; parent; parent = parent.parentElement) {
      if (parent.tagName === "DETAILS") parent.open = true;
    }
    await until(() => clearButton(id) && !clearButton(id).disabled, `${id} 비우기 활성화`);
    clearButton(id).click();
    assert(byId(id).value === "" && clearButton(id).disabled, `${id} 내용 또는 버튼 상태 초기화 실패`);
    assert(document.activeElement === byId(id), `${id} 초기화 후 입력 포커스 누락`);
  }
  async function checkFieldClear() {
    const target = byId("prompt-target").value, response = byId("design-response-input").value;
    const imagePrompt = byId("image-prompt").value;
    const selectedImages = [...document.querySelectorAll('#profile-contact-choices input:checked')].map(input => input.value).join("|");
    click("workspace-tab-character");
    for (let parent = byId("design-request-output").parentElement; parent; parent = parent.parentElement) {
      if (parent.tagName === "DETAILS") parent.open = true;
    }
    const output = byId("design-request-output");
    const parseWasDisabled = byId("parse-design-response").disabled;
    await until(() => clearButton(output.id) && !clearButton(output.id).disabled, "요청문 비우기");
    const fieldRect = output.getBoundingClientRect(), buttonRect = clearButton(output.id).getBoundingClientRect();
    assert(buttonRect.width > 0 && buttonRect.width < 80 && buttonRect.right < fieldRect.right && buttonRect.bottom < fieldRect.bottom,
      "비우기 버튼이 입력칸 오른쪽 아래 안에 배치되지 않음");
    assert(clearButton(output.id).getAttribute("aria-controls") === output.id && clearButton(output.id).getAttribute("aria-label").includes("내용만 비우기"),
      "비우기 버튼 접근성 라벨 누락");
    await clearField("design-request-output");
    assert(byId("design-response-input").value === response && byId("prompt-target").value === target, "요청문 초기화가 다른 칸 변경");
    assert(byId("copy-design-request").disabled && byId("parse-design-response").disabled === parseWasDisabled,
      "요청문 초기화가 복사 또는 JSON 바인딩 처리 실패");
    report("작은 비우기 버튼 위치·라벨 확인, 요청문만 삭제하고 JSON·캐릭터 유지");
    click("workspace-tab-image");
    fire("workflow-mode", "change", "prompt");
    await clearField("local-prompt-output");
    assert(byId("copy-local-prompt").disabled && byId("apply-local-prompt").disabled, "빈 프롬프트 복사·적용 가능");
    assert(byId("image-prompt").value === imagePrompt, "생성 출력 초기화가 API 요청문 삭제");
    click("workspace-tab-character");
    await clearField("design-response-input");
    assert(byId("parse-design-response").disabled && byId("prompt-target").value === target, "JSON 초기화가 캐릭터 변경 또는 분석 버튼 유지");
    click("workspace-tab-profile");
    click("profile-prepare");
    await until(() => !byId("profile-preview").hidden && !byId("profile-draft-name").disabled, "프로필 입력 미리보기");
    const profile = byId("profile-draft-description").value;
    fire("profile-draft-name", "input", "이 칸만 지울 이름");
    await clearField("profile-draft-name");
    assert(byId("profile-draft-description").value === profile, "이름 초기화가 설명 변경");
    click("workspace-tab-image");
    fire("workflow-mode", "change", "image");
    const apiSettings = byId("api-key").closest("details"); if (apiSettings) apiSettings.open = true;
    fire("api-key", "input", "fixture-unsaved-key");
    await clearField("api-key");
    assert(credentials.openai.hasKey && byId("save-key").disabled, "키 입력칸 초기화가 등록 키 상태 변경");
    assert(!clearButton("reference-file") && !clearButton("design-reuse-context"), "파일·체크박스에 초기화 버튼 생성됨");
    assert([...document.querySelectorAll('#profile-contact-choices input:checked')].map(input => input.value).join("|") === selectedImages,
      "초기화 중 선택 이미지 손실");
    report("JSON·이름·키 입력 각각만 삭제, 등록 키·이미지 선택·다른 입력 보존");
    assert(await ZetaCharacterPromptUI.flushDraft(), "초기화 초안 저장 실패");
    const snapshot = local[ZetaCharacterDraftStore.STORAGE_KEY].snapshot;
    assert(snapshot.design.requestOutputCleared && !snapshot.design.responseText && !snapshot.generated.text, "빈 출력·JSON 저장 실패");
    assert(snapshot.fields.target === target && snapshot.imagePrompt === imagePrompt, "초기화 초안의 다른 입력 손실");
    restoreFrame(true);
  }

  api.loader = () => {
    const original = globalThis.ZetaProfileImageLoader;
    const sourceUrl = "https://zeta-ai.io/ko/plots/workspace-fixture/profile";
    api.images = [[160, 320], [320, 160], [240, 240]].map(([width, height], n) => {
      const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext("2d"); ctx.fillStyle = ["#604bc2", "#27785c", "#ab5a33"][n]; ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 8; ctx.strokeRect(4, 4, width - 8, height - 8);
      ctx.font = "bold 32px sans-serif"; ctx.fillStyle = "#fff"; ctx.fillText(String(n + 1), 18, 50);
      return { mimeType: "image/png", dataBase64: canvas.toDataURL().split(",")[1], name: `테스트 사진 ${n + 1}`,
        meta: { url: `https://image.zeta-ai.io/profile-image/workspace/fixture-${n + 1}.png`, sourceUrl, label: `테스트 사진 ${n + 1}` } };
    });
    globalThis.ZetaProfileImageLoader = { ...original, async load(meta, options = {}) {
      assert(!options.signal?.aborted, "테스트 이미지 로딩 취소");
      const result = api.images.find(image => image.meta.url === meta.url);
      assert(result, "Unknown fixture image"); return copy(result);
    } };
  };
  const responseFor = request => ({ schemaVersion: 1, requestId: request.requestId, worldSummary: "마법 없이 항해 기술로 움직이는 은빛 항구.",
    castSummary: "기존 인물은 항구의 기록관이다.", unknowns: ["설정집 본문은 이 테스트에서 열지 않았음"],
    candidates: Array.from({ length: request.count }, (_, n) => ({ id: `workspace-${n + 1}`, title: `항구 지도 복원사 ${n + 1}`,
      target: `이름: 하린${n + 1}\n역할·직업: 항구 지도 복원사\n대화 상대와의 관계: 기록관의 업무 동료`,
      appearance: "검은 머리, 남색 작업복, 작은 나침반", personality: "차분하게 근거를 확인한다.",
      ability: "손상된 지도를 대조한다. 기록이 없으면 복원할 수 없다.", scene: "항구 작업실의 상반신", constraints: "마법 효과 제외",
      rationale: "기록관을 도와 항로 정보를 보완한다.", sourceIds: ["concept", "cast"], uncertainties: ["이름은 새로 제안함"] })) });
  api.services = () => {
    const old = globalThis.ZetaImageRequestService;
    globalThis.ZetaImageRequestService = { ...old, createService: () => ({
      async verify(payload) { requests.push({ kind: "verify", providerId: payload.providerId, modelId: payload.modelId });
        return { providerId: payload.providerId, modelId: payload.modelId, verifiedAt: Date.now(), scope: "model_metadata" }; },
      generate(payload) {
        requests.push({ kind: "generate", ...payload });
        return new Promise(resolve => { imageReply = () => resolve({ providerId: payload.providerId, modelId: payload.modelId,
          operation: payload.operation, mimeType: "image/png", dataBase64: api.images[0].dataBase64 }); });
      }
    }) };
    const design = globalThis.ZetaCharacterDesignService;
    globalThis.ZetaCharacterDesignService = { ...design, createService: () => ({ async recommend(payload) {
      requests.push({ kind: "recommend" });
      const request = ZetaCharacterDesignCore.buildRequest(payload.fields, { sources: payload.sources, count: payload.count });
      return { requestId: request.requestId, text: JSON.stringify(responseFor(request)) };
    } }) };
  };

  addEventListener("DOMContentLoaded", async () => {
    try {
      await seeded;
      await until(() => !byId("provider").disabled && !/확인 중/.test(byId("character-draft-status").textContent), "초기 설정 및 초안");
      if (child) {
        await until(() => byId("character-draft-status").textContent.startsWith("복원됨"), "초안 복원");
        const snapshot = local[ZetaCharacterDraftStore.STORAGE_KEY].snapshot;
        assert(byId("prompt-target").value === snapshot.fields.target, "캐릭터 본문 복원 불일치");
        if (clearedChild) {
          assert(snapshot.design.requestOutputCleared && byId("design-request-output").value === "", "지운 요청문 재등장");
          assert(byId("design-response-input").value === "" && byId("local-prompt-output").value === "", "지운 JSON 또는 프롬프트 재등장");
          assert(byId("copy-design-request").disabled && byId("copy-local-prompt").disabled, "빈 출력 복사 가능");
          assert(byId("image-prompt").value === snapshot.imagePrompt && snapshot.imagePrompt.length > 50, "API 요청문 보존 실패");
        } else {
          assert(byId("design-response-input").value === snapshot.design.responseText && snapshot.design.responseText.length > 50, "AI JSON 복원 불일치");
          assert(byId("local-prompt-output").value === snapshot.generated.text && snapshot.generated.text.length > 50, "프롬프트 복원 불일치");
        }
        assert(byId("profile-image-choice").options.length === 3, "사진 주소 복원 불일치");
        assert(active("image"), "API 작업 화면 복원 실패");
        assert(requests.length === 0, "복원 중 API 자동 요청");
        parent.postMessage({ type: "zeta-workspace-fixture-result", ok: true }, "*");
        byId("workspace-fixture-summary").textContent = "PASS · 저장 초안 복원"; return;
      }
      assert(active("source"), "첫 화면 source 탭 아님");
      const seedFields = { concept: "가", worldbook: "", character: "", target: "성인 기록관", appearance: "", scene: "", constraints: "" };
      const localRecommendation = ZetaCharacterRecommendationCore.recommend(seedFields, { sources: [], variant: 0 });
      const recommendedFields = Object.fromEntries(["appearance", "personality", "ability"].map(key => [key, localRecommendation[key]]));
      const seedLength = ZetaCharacterPromptCore.analyzeCharacterPrompt(seedFields, { recommendation: recommendedFields }).totalChars;
      const longConcept = "가".repeat(15001 - seedLength + 1);
      fire("prompt-concept", "input", longConcept); fire("prompt-target", "input", seedFields.target);
      fire("local-prompt-form", "submit");
      const longPrompt = byId("local-prompt-output").value;
      assert(longPrompt.length === 15001 && longPrompt.includes(longConcept), "15,001자 원문 생성 실패");
      assert(byId("local-prompt-count").classList.contains("error") && /1자 초과/.test(byId("local-prompt-count").textContent), "완성 프롬프트 경고 누락");
      const warningColor = getComputedStyle(byId("local-prompt-count")).color;
      assert(warningColor === "rgb(252, 165, 165)", "경고 글자색이 붉지 않음");
      click("copy-local-prompt"); await until(() => copiedPrompts.at(-1) === longPrompt, "긴 프롬프트 복사");
      click("apply-local-prompt");
      assert(byId("image-prompt").value === longPrompt && byId("prompt-count").classList.contains("error"), "API 입력 전달 또는 경고 누락");
      assert(!byId("image-prompt").hasAttribute("maxlength"), "API 입력창이 긴 붙여넣기를 잘라냄");
      await ZetaCharacterPromptUI.flushDraft();
      assert(local[ZetaCharacterDraftStore.STORAGE_KEY].snapshot.generated.text === longPrompt, "긴 프롬프트 저장 손실");
      assert(requests.length === 0, "경고 확인 또는 적용 중 API 자동 요청");
      report("15,001자 원문 생성·복사·저장·API 입력 전달, 붉은 초과 경고, 자동 전송 없음");
      ZetaCharacterPromptUI.clearOutput("local-prompt-output");
      fire("prompt-concept", "input", ""); fire("prompt-target", "input", ""); fire("image-prompt", "input", "");
      fire("workflow-mode", "change", "prompt");
      // The visible example is itself a valid import, with no request or source.
      const commonText = byId("design-format-example").textContent;
      const common = ZetaCharacterDesignCore.parseImportedResponse(commonText);
      click("workspace-tab-character");
      fire("design-response-input", "input", commonText); click("parse-design-response");
      assert(byId("design-candidates").querySelectorAll("button").length === 1 && !byId("design-import-status").hidden,
        "요청문 없는 공통 JSON 불러오기 실패");
      assert(byId("design-request-output").value === "", "불러오기가 요청문을 임의 생성함");
      byId("design-candidates").querySelector("button").click();
      fire("design-edit-appearance", "input", "테스트용 붉은 코트");
      const importedCard = byId("design-candidates").firstElementChild;
      const badJson = commonText.replace('"차분하며 사실을 확인하고 말한다."', '"대사는 "안녕"이다."');
      fire("design-response-input", "input", badJson); click("parse-design-response");
      assert(byId("design-candidates").firstElementChild === importedCard && byId("design-edit-appearance").value === "테스트용 붉은 코트",
        "문법 오류가 이전 후보나 편집 내용을 삭제함");
      assert(/줄.*열/.test(byId("design-status").textContent) && /따옴표/.test(byId("design-status").textContent), "문법 오류 위치 안내 누락");
      fire("design-response-input", "input", commonText); click("apply-design-candidate");
      assert(byId("prompt-target").value.includes(common.candidates[0].target) && byId("prompt-appearance").value === "테스트용 붉은 코트",
        "공통 후보 명시적 적용 실패");
      click("build-design-request");
      assert(/에피소드 내용/.test(byId("design-status").textContent) && active("source"), "에피소드 누락 안내 또는 참고 자료 이동 실패");
      assert(requests.length === 0, "수동 불러오기 또는 에피소드 누락 상태에서 API 호출");
      report("요청문 없이 공통 JSON 1개 불러오기·편집·적용, 문법 오류 시 기존 내용 보존, 에피소드 없으면 새 요청 차단");
      const sourceUrl = api.images[0].meta.sourceUrl;
      const source = { fields: { episode: "항구에서 길을 잃은 방문자가 기록관을 만난다.", concept: "마법이 없는 은빛 항구. 탐험가와 기록관이 공존한다.", worldbook: "", character: "기존 인물은 항구의 기록관이다." },
        sources: [{ url: sourceUrl, label: "테스트 프로필" }], profileImages: api.images.map(value => value.meta), warnings: [], createdAt: Date.now() };
      ZetaCharacterPromptUI.importContext(source);
      await until(() => byId("profile-image-choice").options.length === 3, "사진 목록 전달");
      click("workspace-tab-character"); click("recommend-design-api");
      await until(() => byId("design-candidates").querySelectorAll("button").length === 3, "가짜 Gemini 추천");
      byId("design-candidates").querySelector("button").click(); click("apply-design-candidate");
      const character = byId("prompt-target").value, originalInput = byId("prompt-target");
      assert(character.includes("하린1"), "추천 적용 실패");
      click("workspace-tab-image"); fire("local-prompt-form", "submit");
      assert(byId("local-prompt-output").value.includes("하린1"), "프롬프트에 캐릭터 누락");
      report("실제 추천·프롬프트 컨트롤러 연동, AI JSON과 캐릭터 반영");
      const choices = [...byId("profile-contact-choices").querySelectorAll('input[type="checkbox"]')];
      assert(choices.length === 3, "썸네일 선택 항목 누락"); choices[0].click(); choices[2].click();
      click("prepare-profile-contact");
      await until(() => !byId("profile-contact-preview-wrap").hidden, "실제 캔버스 이미지 합성");
      const preview = byId("profile-contact-preview").src;
      for (const name of ["source", "character", "profile", "image"]) click(`workspace-tab-${name}`);
      assert(byId("prompt-target") === originalInput && originalInput.value === character, "탭 전환이 입력 DOM 또는 내용을 변경함");
      assert(choices[0].checked && !choices[1].checked && choices[2].checked, "탭 전환 중 이미지 선택 손실");
      assert(byId("profile-contact-preview").src === preview && !byId("profile-contact-preview-wrap").hidden, "탭 전환 중 합성 결과 손실");
      report("네 탭 왕복 후 입력·이미지 2장 선택·실제 합성 미리보기 유지");
      click("apply-local-prompt"); assert(active("image") && !byId("image-workflow").hidden, "API 이미지 화면 전환 실패");
      fire("provider", "change", "openai");
      await until(() => !byId("provider").disabled && byId("model").options.length > 0, "OpenAI 선택");
      const model = byId("model").options[byId("model").options.length - 1].value;
      fire("model", "change", model); fire("operation", "change", "reference");
      fire("settings-form", "submit");
      await until(() => byId("save-settings").disabled && !byId("provider").disabled, "이미지 설정 저장");
      click("use-profile-image");
      await until(() => !byId("generate-image").disabled, "참조 이미지 준비");
      click("verify-key"); await until(() => !byId("cancel-request").disabled === false && !byId("verify-key").disabled, "가짜 인증 확인");
      fire("generation-form", "submit");
      await until(() => !!imageReply, "가짜 생성 요청");
      await until(() => clearButton("image-prompt")?.disabled && clearButton("prompt-target")?.disabled, "API 실행 중 비우기 차단");
      click("workspace-tab-character"); assert(active("image"), "이미지 처리 중 취소 버튼이 숨겨짐");
      const request = requests.find(item => item.kind === "generate");
      assert(request.providerId === "openai" && request.modelId === model && request.operation === "reference", "선택한 제공자·모델·작업 누락");
      assert(request.referenceImage?.dataBase64 === api.images[0].dataBase64, "참조 이미지 바이트 누락");
      imageReply(); await until(() => !byId("image-result").hidden && !byId("provider").disabled, "가짜 생성 결과 표시");
      assert(choices[0].checked && choices[2].checked, "API 요청 후 이미지 다중 선택 손실");
      report("선택 제공자·모델·작업·참조 바이트를 가짜 API에 전달, 요청 중 취소 경로 유지");
      assert(await ZetaCharacterPromptUI.flushDraft(), "초안 저장 실패");
      assert(local[ZetaCharacterDraftStore.STORAGE_KEY].snapshot.fields.target === character, "저장된 캐릭터 불일치");
      report("실제 초안 저장소 모듈로 AI 결과·캐릭터·프롬프트 저장");
      restoreFrame();
      byId("workspace-fixture-summary").textContent = "새 화면 초안 복원 검사 중…";
    } catch (error) { fail(error); }
  });
})();
