"use strict";
(() => {
  history.replaceState({}, "", "#/rooms/memory-fixture");
  const roomKey = "https://zeta-ai.io:memory-fixture";
  const legacy = "예전 기억 첫 줄\n예전 기억 둘째 줄";
  const previousRoom = { schemaVersion: 2, roomKey, revision: 3, items: [{
    id: "existing-memory", text: legacy, pinned: true, source: null, revision: 2,
    createdAt: 1000, updatedAt: 2000, origin: "manual"
  }] };
  const values = new Map([[ZetaMemoryCore.previousStorageKey(roomKey), previousRoom],
    [ZetaMemoryCore.legacyStorageKey(roomKey), "이미 v2로 옮긴 과거 텍스트"]]);
  const listeners = new Set();
  const copy = value => structuredClone(value);
  const storage = {
    async get(keys) {
      return Object.fromEntries((Array.isArray(keys) ? keys : [keys])
        .filter(key => values.has(key)).map(key => [key, copy(values.get(key))]));
    },
    async set(entries) {
      const changes = {};
      for (const [key, value] of Object.entries(entries)) {
        changes[key] = { oldValue: copy(values.get(key)), newValue: copy(value) };
        values.set(key, copy(value));
      }
      for (const listener of listeners) listener(changes, "local");
    }
  };
  const store = ZetaMemoryStore.createStore({ storage });
  let downloadRequest = null;
  globalThis.chrome = { storage: { local: storage, onChanged: { addListener: fn => listeners.add(fn) } },
    runtime: { id: "memory-fixture", onMessage: { addListener() {} }, async sendMessage(message) {
      try {
        if (message.type === "ZETA_PROBE_CONTEXT") return { topRoom: ZetaProbeCore.parseRoom(location.href), topOrigin: "https://zeta-ai.io", frameId: 0 };
        if (message.type === "ZETA_MEMORY_GET") return { ok: true, room: await store.get(message.roomKey) };
        if (message.type === "ZETA_MEMORY_MUTATE") return { ok: true, ...await store.mutate(message.roomKey, message.operation) };
        if (message.type === "ZETA_PROBE_EXPORT_SETTINGS_GET") return { ok: true, settings: ZetaExportCore.DEFAULT_SETTINGS };
        if (message.type === "ZETA_PROBE_EXPORT") { downloadRequest = message.report; return { ok: true, download: { id: 1, state: "in_progress" } }; }
        if (message.type === "ZETA_PROBE_EXPORT_STATUS") return { ok: true, download: { id: 1, state: "complete", filename: "fixture.json" } };
        throw new Error("Unsupported fixture message");
      } catch (error) { return { ok: false, error: error.message }; }
    } } };

  window.addEventListener("load", async () => {
    const results = [], output = document.getElementById("results");
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const assert = (condition, message) => { if (!condition) throw new Error(message); };
    const shadow = () => document.querySelector("#zeta-probe-root").shadowRoot;
    const input = name => shadow().querySelector(`[name="${name}"]`);
    const button = text => [...shadow().querySelectorAll("button")].find(node => node.textContent === text);
    const room = () => copy(values.get(ZetaMemoryCore.storageKey(roomKey)));
    const card = id => [...shadow().querySelectorAll("[data-memory-id]")].find(node => node.dataset.memoryId === id);
    const fill = (node, value) => { node.value = value; node.dispatchEvent(new Event("input", { bubbles: true })); };
    const select = (value, name = "memorySource") => { input(name).value = value; input(name).dispatchEvent(new Event("change", { bubbles: true })); };
    const itemById = id => room().items.find(item => item.id === id);
    async function until(predicate) {
      for (let i = 0; i < 100; i++) { if (predicate()) return; await wait(30); }
      throw new Error("UI 갱신 대기 시간 초과");
    }
    async function check(name, run) {
      try { await run(); results.push({ name, ok: true }); }
      catch (error) { results.push({ name, ok: false, error: error.message }); }
      const item = document.createElement("li"), result = results.at(-1);
      item.className = result.ok ? "pass" : "fail";
      item.textContent = `${result.ok ? "PASS" : "FAIL"} · ${name}${result.error ? ` — ${result.error}` : ""}`;
      output.append(item);
    }
    let added, candidates = [];
    try {
      await until(() => room()?.items.length === 1 && input("roomMemory") && !input("roomMemory").disabled);
      await check("v2 기억은 모든 기존 필드를 보존하며 분류 필요·채택으로 이관", () => {
        const item = room().items[0];
        assert(JSON.stringify(values.get(ZetaMemoryCore.previousStorageKey(roomKey))) === JSON.stringify(previousRoom), "v2 원본 변경");
        for (const [key, value] of Object.entries(previousRoom.items[0])) assert(JSON.stringify(item[key]) === JSON.stringify(value), `기존 ${key} 변경`);
        assert(item.category === "uncategorized" && item.reviewStatus === "accepted" && room().revision === 3, "이관 메타데이터 불일치");
        assert(card(item.id)?.textContent.includes(legacy), "이관 항목이 UI에 없음");
      });
      await check("기억 추가는 약속 분류·채택 상태와 출처를 저장", async () => {
        fill(input("roomMemory"), "약속은 도서관에서 오후 세 시.");
        assert(button("기억 추가").disabled, "분류 없이 새 기억 저장 가능");
        select("promise", "memoryCategory");
        select("id:message-ai");
        assert(input("memoryPinned").checked, "새 수동 기억이 기본 고정되지 않음");
        button("기억 추가").click();
        await until(() => room()?.items.length === 2 && !input("roomMemory").disabled);
        added = room().items[1];
        assert(added.pinned && added.source?.messageId === "message-ai" && added.source.version === 1, "출처 ID·버전 누락");
        assert(added.category === "promise" && added.reviewStatus === "accepted", "분류·검토 상태 누락");
        assert(/^[a-f0-9]{8}$/.test(added.source.hash) && added.source.observationId, "출처 지문·세션 누락");
      });
      await check("자동 갱신은 고정된 기억의 모든 저장 필드를 그대로 보존", async () => {
        const before = JSON.stringify(room());
        const result = await store.applyAutomatic(roomKey, { id: added.id, text: "자동 변경 시도", pinned: false,
          category: "event", reviewStatus: "rejected",
          source: { ...added.source, version: 99 }, expectedRevision: added.revision });
        assert(result.reason === "pinned" && !result.changed, "고정 보호 누락");
        assert(JSON.stringify(room()) === before, "고정 항목 또는 방 버전 변경됨");
      });
      await check("고정 해제만으로 채택 내용을 자동 변경할 수 없음", async () => {
        card(added.id).querySelector('[data-memory-action="pin"]').click();
        await until(() => room().items[1].pinned === false && !input("roomMemory").disabled);
        const current = room().items[1];
        const before = JSON.stringify(room());
        const result = await store.applyAutomatic(roomKey, { id: current.id, text: "약속은 도서관에서 오후 네 시.",
          source: { ...current.source, version: 2 }, expectedRevision: current.revision });
        assert(result.reason === "review_required" && JSON.stringify(room()) === before, "채택 내용이 자동으로 덮어써짐");
      });
      await check("재검토 항목의 자동 갱신은 검토 대기로만 저장", async () => {
        card(added.id).querySelector('[data-memory-action="review-needs_review"]').click();
        await until(() => itemById(added.id).reviewStatus === "needs_review" && !input("roomMemory").disabled);
        const current = itemById(added.id);
        const result = await store.applyAutomatic(roomKey, { id: current.id, text: "약속은 도서관에서 오후 네 시.",
          category: "promise", reviewStatus: "accepted", source: { ...current.source, version: 2 }, expectedRevision: current.revision });
        assert(result.changed && itemById(added.id).reviewStatus === "pending", "자동 결과가 검토 없이 채택됨");
        await until(() => card(added.id)?.textContent.includes("오후 네 시"));
        added = itemById(added.id);
      });
      await check("고정 항목도 사용자가 직접 수정하면 출처를 유지하며 저장", async () => {
        card(added.id).querySelector('[data-memory-action="pin"]').click();
        await until(() => room().items[1].pinned && !card(added.id)?.querySelector('[data-memory-action="edit"]')?.disabled);
        assert(itemById(added.id).reviewStatus === "pending", "고정이 채택 상태까지 바꿈");
        const source = JSON.stringify(room().items[1].source);
        card(added.id).querySelector('[data-memory-action="edit"]').click();
        // Panel actions run in a microtask. Wait for edit mode before typing so
        // the test does not dirty the new-item form ahead of beginMemoryEdit.
        await until(() => button("기억 수정 저장") && !button("기억 수정 저장").disabled);
        fill(input("roomMemory"), "사용자가 확정한 약속 시간은 네 시.");
        select("accepted", "memoryReviewStatus");
        button("기억 수정 저장").click();
        await until(() => room().items[1].text.startsWith("사용자가 확정한") && !input("roomMemory").disabled);
        assert(room().items[1].pinned && JSON.stringify(room().items[1].source) === source, "직접 수정 중 고정·출처 손실");
      });
      await check("선택한 출처가 바뀌면 저장을 막고 초안 보존", async () => {
        fill(input("roomMemory"), "출처 변경 확인용 초안"); select("event", "memoryCategory"); select("id:message-ai");
        assert(!button("기억 추가").disabled, "출처 변경 전 저장이 이미 막혀 있음");
        document.getElementById("answer-text").textContent = "교체된 답변입니다.";
        __zetaProbe.refresh();
        assert(button("기억 추가").disabled, "바뀐 출처로 저장 가능");
        assert(input("roomMemory").value === "출처 변경 확인용 초안", "초안 손실");
        button("입력 취소").click();
        await until(() => input("roomMemory").value === "");
      });
      await check("자동 추출의 나머지 네 분류는 고정·채택 플래그를 강제하지 못함", async () => {
        for (const [category, text] of [["character", "서윤은 기록관이다."], ["relationship", "서윤과 민재는 동료다."],
          ["event", "광장에서 열쇠를 찾았다."], ["situation", "민재는 역에 있다."]]) {
          const result = await store.applyAutomatic(roomKey, { category, text, source: added.source,
            pinned: true, reviewStatus: "accepted" });
          const item = result.room.items.at(-1); candidates.push(item);
          assert(item.category === category && item.reviewStatus === "pending" && !item.pinned, "자동 채택·고정 우회");
        }
        await until(() => candidates.every(item => card(item.id)));
      });
      await check("분류·검토 필터는 초안과 저장 내용 유지", async () => {
        const before = JSON.stringify(room());
        fill(input("roomMemory"), "필터를 바꿔도 유지할 초안"); select("situation", "memoryCategory");
        select("promise", "memoryCategoryFilter");
        assert(shadow().querySelectorAll("[data-memory-id]").length === 1 && card(added.id), "분류 필터 실패");
        select("pending", "memoryReviewFilter");
        assert(shadow().querySelectorAll("[data-memory-id]").length === 0, "검토 상태 교차 필터 실패");
        select("all", "memoryCategoryFilter");
        assert(shadow().querySelectorAll("[data-memory-id]").length === 4, "검토 대기 필터 실패");
        assert(input("roomMemory").value === "필터를 바꿔도 유지할 초안" && JSON.stringify(room()) === before, "필터가 내용 변경");
        select("all", "memoryReviewFilter"); button("입력 취소").click();
        await until(() => input("roomMemory").value === "");
      });
      await check("사용자 채택과 고정은 독립적으로 저장", async () => {
        card(candidates[0].id).querySelector('[data-memory-action="review-accepted"]').click();
        await until(() => itemById(candidates[0].id).reviewStatus === "accepted" && !input("roomMemory").disabled);
        assert(!itemById(candidates[0].id).pinned && itemById(candidates[0].id).origin === "automatic", "채택이 고정·생성 경로를 변경");
        card(candidates[1].id).querySelector('[data-memory-action="pin"]').click();
        await until(() => itemById(candidates[1].id).pinned && !input("roomMemory").disabled);
        assert(itemById(candidates[1].id).reviewStatus === "pending", "고정이 검토 대기 항목을 채택");
        card(candidates[2].id).querySelector('[data-memory-action="review-rejected"]').click();
        await until(() => itemById(candidates[2].id).reviewStatus === "rejected" && !input("roomMemory").disabled);
        card(candidates[3].id).querySelector('[data-memory-action="review-needs_review"]').click();
        await until(() => itemById(candidates[3].id).reviewStatus === "needs_review" && !input("roomMemory").disabled);
      });
      await check("수정 요청문은 채택 기억만 사용하고 검토 변경 시 무효화", async () => {
        await wait(2200); __zetaProbe.refresh();
        fill(input("reviewIssue"), "약속 시간을 저장한 기억에 맞춰 주세요.");
        button("수정 제안 만들기").click();
        await until(() => !button("제안 선택").hidden);
        const proposal = shadow().querySelector(".review-proposal").value;
        assert(proposal.includes(legacy) && proposal.includes(itemById(added.id).text) && proposal.includes(candidates[0].text), "채택 기억 누락");
        assert(candidates.slice(1).every(item => !proposal.includes(item.text)), "미채택 기억이 확정 사실로 사용됨");
        card(added.id).querySelector('[data-memory-action="review-rejected"]').click();
        await until(() => itemById(added.id).reviewStatus === "rejected");
        assert(button("제안 선택").disabled, "검토 변경 후 이전 제안이 활성 상태");
      });
      await check("진단 JSON에 저장된 기억·문제·요청문 원문이 포함되지 않음", async () => {
        button("JSON 보고서 내보내기").click();
        await until(() => downloadRequest);
        const exported = JSON.stringify(downloadRequest);
        assert(!exported.includes(legacy) && !exported.includes(room().items[1].text)
          && !exported.includes("약속 시간을 저장한 기억에 맞춰"), "진단 보고서에 기억 원문 노출");
      });
      await check("명시적 삭제 확인 후 항목 삭제", async () => {
        const count = room().items.length;
        card(added.id).querySelector('[data-memory-action="delete"]').click();
        assert(room().items.length === count, "확인 전에 삭제됨");
        await until(() => !card(added.id).querySelector('[data-memory-action="confirm-delete"]').hidden);
        card(added.id).querySelector('[data-memory-action="confirm-delete"]').click();
        await until(() => room().items.length === count - 1);
        assert(room().items[0].text === legacy, "다른 기억까지 삭제됨");
      });
    } catch (error) { results.push({ name: "초기화", ok: false, error: error.message }); output.append(error.message); }
    const passed = results.filter(result => result.ok).length;
    const summary = document.getElementById("summary");
    summary.textContent = `${passed === results.length ? "PASS" : "FAIL"} ${passed}/${results.length}`;
    summary.className = passed === results.length ? "pass" : "fail";
    document.title = `기억 통합 테스트 · ${summary.textContent}`;
    shadow()?.querySelector(".collapse")?.click();
  });
})();
