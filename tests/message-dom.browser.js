/* Browser-only tests: open message-dom.html in Chrome. All dialogue is synthetic. */
(function () {
  "use strict";

  const api = globalThis.ZetaMessageDOM;
  const fixture = document.getElementById("fixtures");
  const results = [];
  const normalized = value => String(value).replace(/\s+/g, " ").trim();

  function assert(condition, message) {
    if (!condition) throw new Error(message);
  }
  function equal(actual, expected, message) {
    assert(actual === expected, `${message}\nexpected: ${JSON.stringify(expected)}\nactual: ${JSON.stringify(actual)}`);
  }
  function content(actual, expected) {
    equal(normalized(actual), normalized(expected), "본문의 순서 또는 내용이 다릅니다.");
  }
  function test(name, body) {
    fixture.replaceChildren();
    try { body(); results.push({ name, passed: true }); }
    catch (error) { results.push({ name, passed: false, error: String(error.message || error) }); }
  }
  function message(html, attributes = {}) {
    const log = document.createElement("div");
    log.setAttribute("role", "log");
    log.setAttribute("aria-label", "Chat messages");
    const row = document.createElement("div");
    row.setAttribute("data-key", "message-MESSAGE-fixture");
    row.setAttribute("data-index", "7");
    for (const [name, value] of Object.entries(attributes)) {
      if (value === null) row.removeAttribute(name);
      else row.setAttribute(name, value);
    }
    row.innerHTML = html;
    log.append(row);
    fixture.append(log);
    return row;
  }
  const userBody = text => `<div id="message-MESSAGE-user"><span class="caption1">테스트 사용자</span><div class="bg-bubble-user message-context-menu-trigger self-end"><div class="chat">${text}</div></div><button>복사</button></div>`;
  const aiBody = text => `<div class="message-context-menu-trigger self-start bg-gray-sub1"><div class="chat">${text}</div></div>`;
  const narrative = text => `<div class="flex flex-row items-start px-2 py-3"><div class="message-context-menu-trigger bg-gray-main"><div class="flex flex-col"><div class="chat text-gray-200"><p><em>${text}</em></p></div></div></div></div>`;
  const slide = (html, active = false) => `<div class="swiper-slide${active ? " swiper-slide-active" : ""}"><div class="relative flex flex-col">${html}</div></div>`;

  test("본문 추출 모듈을 불러옵니다", () => {
    assert(api && typeof api.readMessage === "function", "ZetaMessageDOM.readMessage가 없습니다. script 경로와 파일을 확인하세요.");
  });

  if (api && typeof api.readMessage === "function") {
    test("공통 행 선택자는 사용자·AI 메시지만 찾습니다", () => {
      message(userBody("사용자 대사"));
      message(aiBody("AI 대사"), { "data-key": "message-MESSAGE-second" });
      const unrelated = document.createElement("div");
      unrelated.dataset.key = "message-outside-chat";
      fixture.append(unrelated);
      equal(fixture.querySelectorAll(api.ZETA_ROW_SELECTOR).length, 2, "행 선택 범위가 잘못되었습니다.");
    });

    test("사용자 본문을 읽고 이름과 조작 버튼은 제외합니다", () => {
      const value = api.readMessage(message(userBody("오늘 도서관에서 만나자.")));
      equal(value.role, "user", "사용자 말풍선 구분 실패");
      content(value.text, "오늘 도서관에서 만나자.");
      equal(value.id, "message-MESSAGE-fixture", "data-key 값 보존 실패");
      equal(value.idAttribute, "data-key", "ID 속성 선택 실패");
    });

    test("이전 AI 답변의 모든 문단을 순서대로 보존합니다", () => {
      const row = message(`<div id="message-MESSAGE-fixture"><span class="caption1">테스트 캐릭터</span>${aiBody("<p>첫 문단.</p><p><em>둘째 문단.</em></p>")}<button>수정</button></div>`);
      const value = api.readMessage(row);
      equal(value.role, "assistant", "AI 말풍선 구분 실패");
      content(value.text, "첫 문단. 둘째 문단.");
    });

    test("현재 AI 답변의 대사와 뒤쪽 서술 블록을 모두 읽습니다", () => {
      const row = message(`<section><div class="swiper"><div class="swiper-wrapper">${slide(`<span class="caption1">첫 캐릭터</span>${aiBody("첫 대사.")}${narrative("중간 서술.")}<span class="caption1">둘째 캐릭터</span>${aiBody("두 번째 대사.")}${narrative("마지막 서술.")}`, true)}</div></div></section><button>재생성</button>`);
      const value = api.readMessage(row);
      equal(value.role, "assistant", "활성 AI 답변 구분 실패");
      content(value.text, "첫 대사. 중간 서술. 두 번째 대사. 마지막 서술.");
      equal(value.blockCount, 4, "본문 블록 수가 다릅니다.");
    });

    test("실제 서술 전용 구조도 AI 메시지로 판별합니다", () => {
      const value = api.readMessage(message(`<div id="message-MESSAGE-fixture">${narrative("바람이 불었다.")}</div>`));
      equal(value.role, "assistant", "서술 전용 AI 메시지 판별 실패");
      content(value.text, "바람이 불었다.");
    });

    test("DOM에서 먼저 나온 비활성 슬라이드를 섞지 않습니다", () => {
      const row = message(`<div class="swiper-wrapper">${slide(aiBody("이전 답변."))}${slide(aiBody("선택한 답변."), true)}${slide(aiBody("다른 후보."))}</div>`);
      content(api.readMessage(row).text, "선택한 답변.");
    });

    test("활성 슬라이드가 바뀌면 새 선택의 본문만 읽습니다", () => {
      const row = message(`<div class="swiper-wrapper">${slide(aiBody("첫 선택."), true)}${slide(aiBody("다음 선택."))}</div>`);
      content(api.readMessage(row).text, "첫 선택.");
      const slides = row.querySelectorAll(".swiper-slide");
      slides[0].classList.remove("swiper-slide-active");
      slides[1].classList.add("swiper-slide-active");
      content(api.readMessage(row).text, "다음 선택.");
    });

    test("활성 슬라이드가 없으면 임의의 답변을 수집하지 않습니다", () => {
      const value = api.readMessage(message(`<div class="swiper-wrapper">${slide(aiBody("답변 A."))}${slide(aiBody("답변 B."))}</div>`));
      equal(value.text, "", "선택되지 않은 답변이 섞였습니다.");
      equal(value.role, "unknown", "활성 답변 부재를 확정 역할로 처리했습니다.");
      assert(value.warnings.length > 0, "활성 슬라이드 부재 경고가 없습니다.");
    });

    test("활성 슬라이드가 여러 개이면 모호성을 보고합니다", () => {
      const value = api.readMessage(message(`<div class="swiper-wrapper">${slide(aiBody("답변 A."), true)}${slide(aiBody("답변 B."), true)}</div>`));
      equal(value.text, "", "모호한 활성 답변을 합쳤습니다.");
      equal(value.role, "unknown", "모호한 활성 답변을 확정했습니다.");
      assert(value.warnings.length > 0, "복수 활성 슬라이드 경고가 없습니다.");
    });

    test("사용자 표시가 없다는 이유만으로 AI로 추정하지 않습니다", () => {
      const value = api.readMessage(message('<div class="chat">발화자 정보가 없는 본문.</div>'));
      equal(value.role, "unknown", "근거 없이 AI로 분류했습니다.");
      content(value.text, "발화자 정보가 없는 본문.");
    });

    test("사용자·AI 말풍선 근거가 충돌하면 미확인으로 남깁니다", () => {
      const value = api.readMessage(message(`${userBody("사용자 형태.")}${aiBody("AI 형태.")}`));
      equal(value.role, "unknown", "충돌한 발화자 근거를 확정했습니다.");
      assert(value.warnings.length > 0, "발화자 충돌 경고가 없습니다.");
    });

    test("이전에 안내한 컨테이너 선택자도 본문 블록 추출로 처리합니다", () => {
      const value = api.readMessage(message(`<div class="swiper-wrapper">${slide(`<span class="caption1">테스트 이름</span>${aiBody("대사 전체.")}${narrative("마지막 서술.")}<button>신고</button>`, true)}</div>`), { textSelector: ':scope > [id^="message-"], .swiper-slide-active' });
      content(value.text, "대사 전체. 마지막 서술.");
    });

    test("같은 문장이 다른 블록에서 반복되면 두 번 모두 보존합니다", () => {
      const value = api.readMessage(message(`${aiBody("반복하는 대사.")}${narrative("반복하는 대사.")}`));
      content(value.text, "반복하는 대사. 반복하는 대사.");
    });

    test("숨겨진 본문과 본문 내부 조작 문구를 제외합니다", () => {
      const value = api.readMessage(message(`${aiBody('보이는 대사.<button>복사</button><span hidden>숨긴 글.</span>')}<div hidden class="chat">숨겨진 블록.</div>`));
      content(value.text, "보이는 대사.");
    });

    test("3만 자를 넘는 답변도 뒤쪽 내용이 잘리지 않습니다", () => {
      const longText = "가".repeat(31000) + "마지막 문장.";
      const row = message(aiBody(""));
      row.querySelector(".chat").textContent = longText;
      equal(api.readMessage(row).text, longText, "긴 본문이 잘렸습니다.");
    });

    test("일반 사이트용 명시적 발화자·ID 설정도 유지합니다", () => {
      const row = message('<div class="body">일반 첫 문단.</div><div class="body">일반 둘째 문단.</div>', { "data-key": null, "data-message-role": "assistant", "data-message-id": "generic-1" });
      const value = api.readMessage(row, { textSelector: ".body", idAttribute: "data-message-id" });
      equal(value.role, "assistant", "명시적 역할 호환 실패");
      equal(value.id, "generic-1", "명시적 ID 호환 실패");
      content(value.text, "일반 첫 문단. 일반 둘째 문단.");
    });

    test("중첩된 본문 선택자가 같은 글을 중복 수집하지 않습니다", () => {
      const row = message('<div class="body">첫 문단.<div class="body">둘째 문단.</div></div>', { "data-key": null, "data-message-role": "user" });
      const value = api.readMessage(row, { textSelector: ".body" });
      content(value.text, "첫 문단. 둘째 문단.");
    });

    test("바깥쪽의 가짜 data-key에는 제타 전용 규칙을 적용하지 않습니다", () => {
      const row = document.createElement("div");
      row.dataset.key = "message-outside-log";
      row.innerHTML = userBody("범위 밖 메시지.");
      fixture.append(row);
      const value = api.readMessage(row, { textSelector: ".chat" });
      equal(value.role, "unknown", "제타 로그 밖에 말풍선 규칙이 적용되었습니다.");
    });
  }

  fixture.replaceChildren();
  const list = document.getElementById("results");
  for (const result of results) {
    const item = document.createElement("li");
    item.className = result.passed ? "pass" : "fail";
    item.textContent = `${result.passed ? "PASS" : "FAIL"} · ${result.name}`;
    if (!result.passed) {
      const error = document.createElement("pre");
      error.textContent = result.error;
      item.append(error);
    }
    list.append(item);
  }
  const passed = results.filter(result => result.passed).length;
  const failed = results.length - passed;
  const summary = document.getElementById("summary");
  summary.className = failed ? "fail" : "pass";
  summary.textContent = `총 ${results.length}개 · 통과 ${passed}개 · 실패 ${failed}개`;
  document.title = `제타 DOM 테스트 · ${failed ? "FAIL" : "PASS"} ${passed}/${results.length}`;
  globalThis.zetaDOMTestResults = Object.freeze({ passed, failed, results });
})();
