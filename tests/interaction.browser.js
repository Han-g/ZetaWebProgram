"use strict";
(async () => {
  const results = [];
  const output = document.getElementById("results");
  const summary = document.getElementById("summary");
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const refresh = () => { __zetaProbe.refresh(); return __zetaProbe.snapshot(); };
  const latest = snapshot => snapshot.messages.at(-1);
  const assert = (value, message) => { if (!value) throw new Error(message); };
  async function check(name, run) {
    try { await run(); results.push({ name, ok: true }); }
    catch (error) { results.push({ name, ok: false, error: error.message }); }
    const item = document.createElement("li"), result = results.at(-1);
    item.className = result.ok ? "pass" : "fail";
    item.textContent = `${result.ok ? "PASS" : "FAIL"} · ${name}${result.error ? ` — ${result.error}` : ""}`;
    output.append(item);
  }
  history.replaceState({}, "", "#/rooms/interaction-fixture");
  const edit = document.getElementById("edit"), send = document.getElementById("send");
  const text = document.getElementById("answer-text");
  refresh();
  await check("기존 답변과 활성화된 과거 재생성 버튼은 새 완료를 만들지 않음", async () => {
    await wait(2200);
    const snapshot = refresh();
    assert(snapshot.interaction.generating === false, "현재 버튼의 대기 상태 누락");
    assert(latest(snapshot).state === "unknown", "기존 답변을 새 완료로 오인");
  });
  await check("첫 글자 전 생성 신호가 모호해져도 수정 제안을 활성화하지 않음", () => {
    edit.disabled = send.disabled = true; refresh();
    edit.disabled = false;
    const snapshot = refresh();
    assert(snapshot.interaction.generating === null, "모호한 상태가 아님");
    const create = [...document.querySelector("#zeta-probe-root").shadowRoot.querySelectorAll("button")]
      .find(button => button.textContent === "수정 제안 만들기");
    assert(create?.disabled, "생성 중인 기존 답변으로 수정 제안이 활성화됨");
  });
  await check("현재 두 버튼 비활성화와 본문 변화로 생성 시작", () => {
    edit.disabled = send.disabled = true; text.textContent = "새 답변 첫 부분";
    const snapshot = refresh();
    assert(snapshot.interaction.generating === true, "과거 활성 버튼이 생성 판정을 방해함");
    assert(latest(snapshot).state === "updating", "본문 갱신 상태 누락");
    assert(snapshot.candidates.generationSignals.length === 2, "두 버튼 근거 누락");
  });
  await check("aria-disabled 버튼도 생성 중 신호로 인식", () => {
    edit.disabled = send.disabled = false;
    edit.setAttribute("aria-disabled", "true"); send.setAttribute("aria-disabled", "true");
    assert(refresh().interaction.generating === true, "aria-disabled 미인식");
    edit.removeAttribute("aria-disabled"); send.removeAttribute("aria-disabled");
    send.disabled = true;
  });
  await check("2초 넘는 불명확한 구간에서도 생성 상태와 버전 유지", async () => {
    refresh(); await wait(2200);
    const snapshot = refresh();
    assert(snapshot.interaction.generating === null, "엇갈린 버튼 상태를 단정함");
    assert(latest(snapshot).state === "updating", "불명확한 구간을 완료로 오인");
    edit.disabled = true; text.textContent += " 이어지는 부분";
    const resumed = refresh();
    assert(latest(resumed).version === 2, "동일 생성에서 버전이 증가함");
    assert(resumed.events.filter(event => event.type === "generation_started").length === 1, "동일 생성 주기 중복");
  });
  await check("버튼이 복귀해도 방금 바뀐 본문은 완료 처리하지 않음", () => {
    edit.disabled = send.disabled = false; text.textContent += " 마지막 부분";
    const snapshot = refresh();
    assert(snapshot.interaction.generating === null, "본문 안정화 전에 종료됨");
    assert(!snapshot.events.some(event => event.type === "completion_candidate"), "성급한 완료 후보");
  });
  await check("버튼 복귀와 본문 2초 안정화 뒤 현재 답변만 한 번 완료", async () => {
    await wait(2200);
    const snapshot = refresh();
    assert(snapshot.interaction.generating === false, "종료 신호 누락");
    assert(latest(snapshot).state === "completion_candidate", "완료 후보 누락");
    assert(snapshot.messages[0].state === "unknown", "과거 답변까지 완료 처리됨");
    assert(refresh().events.filter(event => event.type === "completion_candidate").length === 1, "완료 후보 중복");
  });
  await check("현재 편집 버튼이 없으면 과거 버튼으로 대신 판단하지 않음", () => {
    edit.hidden = true;
    assert(refresh().interaction.generating === null, "과거 버튼을 현재 버튼으로 사용함");
    edit.hidden = false;
  });
  await check("전송 버튼이 둘이면 판단 보류", () => {
    const duplicate = send.cloneNode(true); duplicate.removeAttribute("id"); send.after(duplicate);
    assert(refresh().interaction.generating === null, "중복 전송 버튼을 임의 선택함");
    duplicate.remove();
  });
  await check("페이지 로딩과 비활성 답변의 busy 표시는 무시", () => {
    const pageBusy = document.createElement("div"); pageBusy.setAttribute("aria-busy", "true"); pageBusy.textContent = "로딩";
    document.getElementById("fixture").append(pageBusy);
    const inactive = document.getElementById("slide-two"); inactive.setAttribute("data-streaming", "true");
    assert(refresh().interaction.generating === false, "무관한 로딩을 생성으로 오인함");
    pageBusy.remove(); inactive.removeAttribute("data-streaming");
  });
  await check("인라인 편집은 생성 상태와 구분", () => {
    const save = document.createElement("button"); save.setAttribute("aria-label", "Save edit"); save.textContent = "저장";
    send.after(save);
    const snapshot = refresh();
    assert(snapshot.interaction.editing && snapshot.interaction.generating === null, "편집 모드 구분 실패");
    assert(snapshot.candidates.composers.length === 0 && snapshot.candidates.corrections.length === 1, "수정 입력창 구분 실패");
    save.remove();
  });
  await check("기존 슬라이드 선택은 새 생성 완료와 구분", () => {
    document.getElementById("slide-one").classList.remove("swiper-slide-active");
    document.getElementById("slide-two").classList.add("swiper-slide-active");
    const snapshot = refresh();
    assert(latest(snapshot).state === "variant_selected", "슬라이드 선택을 생성으로 오인");
    assert(snapshot.events.filter(event => event.type === "completion_candidate").length === 1, "선택 전환이 새 완료를 만듦");
  });
  const passed = results.filter(result => result.ok).length;
  summary.textContent = `${passed === results.length ? "PASS" : "FAIL"} ${passed}/${results.length}`;
  summary.className = passed === results.length ? "pass" : "fail";
  document.title = `제타 생성 감지 테스트 · ${summary.textContent}`;
  document.querySelector("#zeta-probe-root")?.shadowRoot.querySelector(".collapse")?.click();
})().catch(error => {
  document.getElementById("summary").textContent = `FAIL · ${error.message}`;
  document.title = "제타 생성 감지 테스트 · FAIL";
});
