"use strict";
(() => {
  history.replaceState({}, "", "#/rooms/extraction-fixture");
  const roomKey = "https://zeta-ai.io:extraction-fixture", extensionId = "extraction-fixture-extension";
  const listeners = new Set(), storageListeners = new Set(), values = {};
  let apiCalls = 0, commits = 0, delayResponse = null, delayCommit = null;
  const clipboardWrites = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { async writeText(text) { clipboardWrites.push(String(text)); } } });
  const copy = value => structuredClone(value);
  const settings = { ...ZetaMemoryExtractionCore.DEFAULT_SETTINGS, enabled: true, revision: 1 };
  values[ZetaMemoryExtractionCore.SETTINGS_KEY] = settings;
  const pinned = { id: "pinned-fixture", text: "다현은 불을 무서워한다.", category: "character",
    pinned: true, source: null, origin: "manual", reviewStatus: "accepted", revision: 1, createdAt: 1, updatedAt: 1 };
  values[ZetaMemoryCore.storageKey(roomKey)] = { ...ZetaMemoryCore.emptyRoom(roomKey), revision: 1, items: [pinned] };
  const storage = {
    async get(keys) { return Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, copy(values[key])])); },
    async set(next) {
      const changes = {};
      for (const [key, value] of Object.entries(next)) { changes[key] = { oldValue: copy(values[key]), newValue: copy(value) }; values[key] = copy(value); }
      for (const listener of storageListeners) listener(changes, "local");
    }
  };
  const sender = { id: extensionId, url: "https://zeta-ai.io/ko/rooms/extraction-fixture", tab: { id: 1 }, frameId: 0, documentId: "fixture-document" };
  let service;
  const chromeMock = {
    permissions: { async contains() { return true; } },
    storage: { local: storage, session: { async get(key) { return { [key]: "fixture-key-never-sent-over-network" }; } },
      onChanged: { addListener: listener => storageListeners.add(listener) } },
    tabs: { async sendMessage(_tabId, message) {
      if (message.type === "ZETA_CHARACTER_SCREEN_CONTEXT") return { sourceUrl: sender.url };
      let response;
      for (const listener of listeners) listener(message, { id: extensionId }, value => { response = value; });
      return response;
    } },
    runtime: { id: extensionId, getManifest: () => ({ version: "0.17.1" }), onMessage: { addListener: listener => listeners.add(listener) },
      async sendMessage(message) {
        try {
          if (message.type === "ZETA_PROBE_CONTEXT") return { topRoom: ZetaProbeCore.parseRoom(sender.url), topOrigin: "https://zeta-ai.io", frameId: 0 };
          if (message.type === "ZETA_MEMORY_PROMPT_CONTEXT") return { ok: true, roomKey };
          if (message.type === "ZETA_MEMORY_GET") return { ok: true, room: await store.get(message.roomKey) };
          if (message.type === "ZETA_MEMORY_MUTATE") return { ok: true, ...await store.mutate(message.roomKey, message.operation) };
          if (message.type === "ZETA_PROBE_EXPORT_SETTINGS_GET") return { ok: true, settings: ZetaExportCore.DEFAULT_SETTINGS };
          if (message.type === "ZETA_MEMORY_EXTRACT_COMMIT") {
            commits++;
            if (delayCommit) await delayCommit.promise;
          }
          return { ok: true, ...await service.handle(message, sender) };
        } catch (error) { const safe = ZetaMemoryExtractionService.safeError(error); return { ok: false, error: safe.message, code: safe.code }; }
      } }
  };
  globalThis.chrome = chromeMock;
  // Fixture must fail instead of accidentally calling a real external service.
  globalThis.fetch = async () => { throw new Error("External network is forbidden in this fixture"); };
  const store = ZetaMemoryStore.createStore({ storage });
  service = ZetaMemoryExtractionService.createService({ chromeApi: chromeMock, memoryStore: store,
    settingsStore: ZetaMemoryExtractionSettings.createStore({ storage }), client: { async extract(request) {
      apiCalls++;
      const last = request.messages.at(-1);
      if (delayResponse) await delayResponse.promise;
      const quote = [...last.text].slice(0, 1000).join("");
      return {
        candidates: [{ text: last.text, category: "promise", messageId: last.messageId, quote,
          keywords: [[...last.text].slice(0, 5).join("").trim()] }],
        topic: { text: [...last.text].slice(0, 240).join("").trim(), keywords: [],
          evidence: [{ messageId: last.messageId, quote }] }
      };
    } } });
  window.addEventListener("load", async () => {
    const output = document.getElementById("results"), results = [];
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const assert = (condition, message) => { if (!condition) throw new Error(message); };
    const samePinned = item => Object.keys(item).length === Object.keys(pinned).length
      && Object.keys(pinned).every(key => JSON.stringify(item[key]) === JSON.stringify(pinned[key]));
    const room = () => values[ZetaMemoryCore.storageKey(roomKey)];
    const overview = () => values[ZetaMemoryOverviewCore.storageKey(roomKey)];
    const shadow = () => document.querySelector("#zeta-probe-root")?.shadowRoot;
    const refresh = () => globalThis.__zetaProbe.refresh();
    async function until(predicate, timeout = 8000) {
      const start = Date.now();
      while (Date.now() - start < timeout) { if (predicate()) return; await wait(50); }
      throw new Error("통합 흐름 대기 시간 초과");
    }
    async function check(name, run) {
      try { await run(); results.push({ name, ok: true }); }
      catch (error) { results.push({ name, ok: false, error: error.message }); }
      const row = document.createElement("li"), last = results.at(-1);
      row.className = last.ok ? "pass" : "fail";
      row.textContent = `${last.ok ? "PASS" : "FAIL"} · ${name}${last.error ? ` — ${last.error}` : ""}`;
      output.append(row);
    }
    async function begin(text) {
      document.getElementById("answer").setAttribute("data-streaming", "true");
      document.getElementById("edit").disabled = true; document.getElementById("send").disabled = true;
      refresh(); await wait(150);
      document.getElementById("answer-text").textContent = text; refresh();
    }
    async function finish() {
      document.getElementById("answer").removeAttribute("data-streaming");
      document.getElementById("edit").disabled = false; document.getElementById("send").disabled = false;
      refresh(); await wait(2200); refresh();
    }
    await check("기존 대화는 완료로 오인하지 않아 API를 자동 호출하지 않음", async () => {
      await until(() => shadow() && globalThis.__zetaProbe?.snapshot()?.room?.id);
      await wait(2300); refresh();
      assert(apiCalls === 0, "기존 답변을 자동 추출함");
    });
    await check("연결 상태·캐릭터·기억 순서와 접힌 메시지 관찰 유지", async () => {
      const body = shadow().querySelector(".body");
      const sections = [...body.children].filter(node => node.dataset.panelSection);
      assert(sections[0]?.dataset.panelSection === "connection", "연결 요약이 맨 위가 아님");
      assert(sections[1]?.dataset.panelSection === "character", "캐릭터 설정이 첫 작업 영역이 아님");
      assert(sections[2]?.dataset.panelSection === "memory", "기억 작업 영역 순서 오류");
      const messages = shadow().querySelector('[data-panel-section="messages"]');
      assert(messages?.tagName === "DETAILS" && messages.open === false, "메시지 관찰이 기본 접힘이 아님");
      assert(shadow().querySelector('[data-panel-section="connection"] details')?.open === false, "연결 상세가 기본 접힘이 아님");
      messages.open = true;
      assert(messages.querySelector('[data-message-range-action="toggle"]'), "읽힌 메시지 범위 확장 기능 없음");
      messages.open = false;
    });
    await check("API 꺼짐에서도 대화 프롬프트 준비·가상 복사, 변경된 출처 복사 차단", async () => {
      const settingsKey = ZetaMemoryExtractionCore.SETTINGS_KEY;
      const previousSettings = copy(values[settingsKey]);
      const answer = document.getElementById("answer-text"), previousText = answer.textContent;
      const fullText = "기존 답변의 첫 번째 문단.\n\n두 번째 대사도 빠짐없이 읽어 줘.";
      try {
        await storage.set({ [settingsKey]: { ...previousSettings, enabled: false, revision: previousSettings.revision + 1 } });
        await until(() => shadow().querySelector('[data-memory-extraction-status="true"]')?.textContent.includes("꺼짐"));
        answer.textContent = fullText; refresh(); await wait(2300); refresh();
        const action = name => shadow().querySelector(`[data-memory-extraction-action="${name}"]`);
        const preview = () => shadow().querySelector('[name="memoryExtractionPrompt"]');
        await until(() => action("prompt") && !action("prompt").disabled);
        assert(action("extract").disabled, "API 비활성 상태에서 추출 버튼 활성화됨");
        const before = JSON.stringify(values);
        action("prompt").click();
        await until(() => !!preview()?.value);
        const prepared = preview().value;
        const start = "--- 분석할 자료 JSON 시작 ---\n", end = "\n--- 분석할 자료 JSON 끝 ---";
        const payload = JSON.parse(prepared.slice(prepared.indexOf(start) + start.length, prepared.lastIndexOf(end)));
        assert(payload.messages.at(-1).text === fullText, "여러 문단 본문 누락");
        assert(payload.memories.some(item => item.id === pinned.id && item.text === pinned.text && item.pinned === true), "고정 기억 누락");
        assert(apiCalls === 0 && commits === 0, "프롬프트 준비가 API나 저장을 실행함");
        assert(JSON.stringify(values) === before, "프롬프트 준비가 저장소를 변경함");
        action("copy-prompt").click();
        await until(() => clipboardWrites.length === 1);
        assert(clipboardWrites[0] === prepared, "가상 클립보드에 다른 자료가 복사됨");
        answer.textContent = "프롬프트 준비 뒤 변경된 대화";
        action("copy-prompt").click();
        await until(() => shadow().querySelector('[data-memory-prompt-status="true"]')?.textContent.includes("다시 만들어"));
        assert(clipboardWrites.length === 1, "변경된 출처의 이전 프롬프트를 복사함");
        assert(JSON.stringify(values) === before && samePinned(room().items[0]), "로컬 프롬프트가 기억을 변경함");
      } finally {
        answer.textContent = previousText; refresh(); await wait(2300); refresh();
        await storage.set({ [settingsKey]: { ...previousSettings, revision: previousSettings.revision + 2 } });
        await until(() => !shadow().querySelector('[data-memory-extraction-status="true"]')?.textContent.includes("꺼짐"));
      }
    });
    await check("생성 완료 관측 후 실제 adapter → 서비스 → 저장소로 검토 대기 1개 저장", async () => {
      let release;
      delayCommit = { promise: new Promise(resolve => { release = resolve; }) };
      try {
        await begin("내일 오후 세 시에 도서관에서 만나자."); await finish();
        await until(() => commits === 1);
        assert(overview() === undefined, "저장 확정 전에 주제나 키워드가 노출됨");
        assert(room().items.length === 1, "저장 확정 전에 기억이 변경됨");
      } finally { release(); delayCommit = null; }
      await until(() => room().items.length === 2);
      assert(apiCalls === 1 && commits === 1, "호출/저장 횟수가 다름");
      const added = room().items[1];
      assert(added.reviewStatus === "pending" && added.origin === "automatic" && !added.pinned, "자동 기억 상태 오류");
      const observed = globalThis.__zetaProbe.snapshot().messages.find(message => message.key === "id:message-ai");
      assert(observed && added.source.messageId === observed.key.slice(3)
        && added.source.version === observed.version && added.source.hash === observed.hash, "출처 ID/관찰 버전/본문 지문 오류");
      assert(shadow().textContent.includes("검토 대기 1개"), "패널에 저장 상태 미반영");
    });
    await check("저장 확정 후 키워드를 실제 기억 ID에 연결하고 분석 주제·출처를 별도 저장", async () => {
      const added = room().items[1], metadata = overview();
      assert(metadata?.roomKey === roomKey, "분석 정보의 방 불일치");
      const words = metadata.memoryKeywords.find(item => item.memoryId === added.id);
      assert(words && words.memoryRevision === added.revision && words.keywords.length === 1
        && added.text.includes(words.keywords[0]), "키워드와 저장된 기억 연결 오류");
      assert(metadata.lastAnalyzedTopic?.text === added.text, "마지막 분석 주제 미저장");
      assert(metadata.lastAnalyzedTopic.sourceTarget.messageId === added.source.messageId
        && metadata.lastAnalyzedTopic.sourceTarget.hash === added.source.hash, "주제 출처 불일치");
      assert(metadata.lastAnalyzedTopic.messageCount === 2, "분석 범위 미보존");
      assert(samePinned(room().items[0]), "주제 저장으로 고정 기억 변경됨");
      const reopened = await ZetaMemoryStore.createStore({ storage }).getOverview(roomKey);
      assert(JSON.stringify(reopened.overview) === JSON.stringify(metadata), "분석 정보 재조회 실패");
    });
    await check("고정 기억의 전체 필드 보존·채택 전 자동 기억은 수정 요청문에서 제외", async () => {
      assert(samePinned(room().items[0]), "고정 기억 변경됨");
      assert(ZetaMemoryCore.memoryText(room()) === pinned.text, "검토 대기 기억이 확정 기억에 포함됨");
      const reopened = await ZetaMemoryStore.createStore({ storage }).get(roomKey);
      assert(reopened.items.length === 2, "새 저장소 인스턴스 재조회 실패");
    });
    await check("동일 답변을 직접 다시 추출해도 추가 API 호출·중복 저장 없음", async () => {
      const button = [...shadow().querySelectorAll("button")].find(button => button.textContent === "현재 읽힌 대화에서 추출");
      await until(() => !button.disabled); button.click();
      await until(() => shadow().textContent.includes("이미 처리한 대화입니다"));
      assert(apiCalls === 1 && room().items.length === 2, "동일 답변이 다시 추출됨");
    });
    await check("추출 API 대기 중 편집·생성 재개 시 이전 결과 저장 차단", async () => {
      const originalOverview = JSON.stringify(overview());
      let release;
      delayResponse = { promise: new Promise(resolve => { release = resolve; }) };
      await begin("금요일 오후 네 시에 공원에서 만나자."); await finish();
      await until(() => apiCalls === 2);
      await begin("재생성 중인 새로운 내용");
      release(); delayResponse = null;
      await until(() => shadow().textContent.includes("이전 추출 결과") || shadow().textContent.includes("추출·저장 실패"));
      assert(room().items.length === 2, "이전 결과가 잘못 저장됨");
      assert(samePinned(room().items[0]), "고정 기억 변경됨");
      assert(JSON.stringify(overview()) === originalOverview, "취소된 추출이 기존 키워드·주제를 덮어씀");
    });
    document.getElementById("summary").textContent = `${results.filter(item => item.ok).length}/${results.length} 통과 · 외부 API 호출 0회 · 사용자 저장소 변경 없음`;
    document.title = results.every(item => item.ok) ? "자동 기억 통합 테스트 · 모두 통과" : "자동 기억 통합 테스트 · 실패";
    globalThis.__memoryExtractionFixtureResults = results;
  });
})();
