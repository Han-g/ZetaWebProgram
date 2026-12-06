/* Real-layout regression fixture. Open panel-layout.html in Chrome. */
(async function () {
  "use strict";
  const fixture = document.getElementById("fixtures");
  const resultList = document.getElementById("results");
  const summary = document.getElementById("summary");
  const results = [];
  const failures = [];
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  async function settle() { await frame(); await frame(); await frame(); }
  let panel, host, shadow, editor;
  const activeBox = () => shadow.querySelector(panel.isOpen() ? ".shell" : ".launcher");
  const rectangle = node => node.getBoundingClientRect();
  const label = node => node.getAttribute("aria-label") || node.tagName;
  function clearFixtures() { fixture.replaceChildren(); }
  function makeEditor(height = 80, tag = "textarea") {
    const node = document.createElement(tag);
    if (tag !== "textarea") { node.contentEditable = "true"; node.setAttribute("role", "textbox"); }
    node.setAttribute("aria-label", "검증용 제타 입력창");
    node.style.cssText = `position:fixed;left:24px;right:24px;bottom:72px;height:${height}px;resize:none;background:white;border:1px solid #64748b;`;
    fixture.append(node);
    return node;
  }
  function makeButton(name = "Save edit", bottom = 16) {
    const node = document.createElement("button");
    node.setAttribute("aria-label", name);
    node.textContent = name;
    node.style.cssText = `position:fixed;right:24px;bottom:${bottom}px;width:130px;height:40px;`;
    fixture.append(node);
    return node;
  }
  function assertAbove(node) {
    assert(getComputedStyle(host).visibility === "visible", "공간이 있는데 진단 UI가 숨겨졌습니다.");
    assert(rectangle(activeBox()).bottom <= rectangle(node).top - 11,
      `${label(node)} 위 여백이 부족합니다: panel.bottom=${rectangle(activeBox()).bottom}, input.top=${rectangle(node).top}`);
  }
  async function test(name, body) {
    try { await body(); results.push({ name, passed: true }); }
    catch (error) { results.push({ name, passed: false }); failures.push(`${name}: ${error.message}`); }
    const entry = results.at(-1);
    const li = document.createElement("li");
    li.className = entry.passed ? "pass" : "fail";
    li.textContent = `${entry.passed ? "PASS" : "FAIL"} · ${name}`;
    resultList.append(li);
  }

  try {
    editor = makeEditor();
    makeButton("Send");
    panel = globalThis.ZetaProbePanel.mount();
    host = document.getElementById("zeta-probe-root");
    shadow = host.shadowRoot;

    await test("첫 마운트부터 입력창·전송 버튼을 가리지 않음", async () => {
      assertAbove(editor);
      assert(rectangle(activeBox()).top >= 11, "처음 열린 패널이 화면 위로 잘렸습니다.");
    });
    await test("접힌 진단 버튼도 입력 영역 위에 배치", async () => {
      panel.setOpen(false); await settle(); assertAbove(editor);
    });
    await test("입력창 바로 위 답변 조작 버튼도 보호하며 과거 버튼은 제외", async () => {
      const names = ["Edit message", "Regenerate answers", "Regenerate with a request", "Previous answer", "Next answer", "Report message"];
      const buttons = names.map((name, index) => {
        const button = makeButton(name, 160);
        button.style.right = `${24 + index * 46}px`;
        button.style.width = "40px";
        return button;
      });
      const historical = makeButton("Edit message", 400);
      panel.setOpen(false); await settle();
      buttons.forEach(assertAbove);
      assert(rectangle(activeBox()).bottom > rectangle(historical).bottom + 20,
        "과거 답변 버튼 때문에 진단 UI가 지나치게 올라갔습니다.");
      panel.setOpen(true); await settle(); buttons.forEach(assertAbove);
      assert(rectangle(activeBox()).top >= 11, "답변 조작 버튼 보호 후 패널이 상단을 벗어났습니다.");
      buttons.forEach(button => button.remove()); historical.remove();
      panel.setOpen(false); await settle();
    });
    await test("관찰 중지 상태에서도 입력창 크기 변경에 반응", async () => {
      panel.update({ paused: true }); await settle();
      const previousBottom = rectangle(activeBox()).bottom;
      editor.style.height = `${Math.min(300, window.innerHeight * 0.45)}px`;
      await settle();
      assertAbove(editor);
      assert(rectangle(activeBox()).bottom < previousBottom - 40, "ResizeObserver가 높이 변경을 반영하지 않았습니다.");
    });
    await test("새 수정창을 여는 클릭 후 별도 관찰 갱신 없이 재배치", async () => {
      clearFixtures(); editor = makeEditor(Math.min(350, window.innerHeight * 0.5)); makeButton();
      document.dispatchEvent(new Event("pointerup", { bubbles: true }));
      await settle(); assertAbove(editor);
    });
    await test("수정창이 화면을 채우면 진단 UI를 잠시 숨김", async () => {
      editor.style.height = `${window.innerHeight - 100}px`;
      await settle();
      assert(getComputedStyle(host).visibility === "hidden", "공간이 부족한데 진단 UI가 편집기를 덮습니다.");
    });
    await test("편집기가 작아지면 진단 UI가 다시 나타남", async () => {
      editor.style.height = "90px"; await settle(); assertAbove(editor);
    });
    await test("열린 패널의 높이 제한으로 화면 상단 잘림 방지", async () => {
      editor.style.height = `${window.innerHeight * 0.5}px`;
      panel.setOpen(true); await settle(); assertAbove(editor);
      assert(rectangle(activeBox()).top >= 11, "확장 패널이 화면 상단을 벗어났습니다.");
      assert(rectangle(activeBox()).height <= window.innerHeight * 0.8 + 1, "패널 최대 높이를 초과했습니다.");
    });
    await test("진단 패널 내부 textarea는 보호 영역에서 제외", async () => {
      clearFixtures(); panel.update({ paused: true }); await settle();
      assert(shadow.querySelectorAll("textarea").length > 0, "검사할 진단 입력창이 없습니다.");
      assert(Math.abs(parseFloat(host.style.bottom) - 16) <= 1, "진단 입력창을 제타 입력창으로 오인했습니다.");
    });
    await test("숨겨진 입력창·화면 밖 입력창은 배치에 영향 없음", async () => {
      const hidden = makeEditor(120); hidden.style.display = "none";
      const outside = makeEditor(120); outside.style.left = "-20000px"; outside.style.right = "auto"; outside.style.width = "200px";
      panel.update({ paused: true }); await settle();
      assert(Math.abs(parseFloat(host.style.bottom) - 16) <= 1, "보이지 않는 입력창에 맞춰 패널이 이동했습니다.");
    });
    await test("contenteditable 수정창도 보호", async () => {
      clearFixtures(); editor = makeEditor(140, "div");
      editor.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      await settle(); assertAbove(editor);
    });
    await test("textarea가 없어도 수정 저장 버튼을 보호", async () => {
      clearFixtures(); editor = makeButton("Save edit", 160);
      document.dispatchEvent(new Event("keyup", { bubbles: true }));
      await settle(); assertAbove(editor);
    });
    await test("창 resize 이벤트로 위치 변화 반영", async () => {
      editor.style.bottom = "230px"; window.dispatchEvent(new Event("resize"));
      await settle(); assertAbove(editor);
    });
    await test("스크롤로 입력 요소가 이동해도 겹치지 않음", async () => {
      clearFixtures(); editor = makeEditor(80);
      editor.style.position = "absolute";
      editor.style.bottom = "auto";
      editor.style.top = `${window.innerHeight - 150}px`;
      panel.setOpen(false); await settle();
      const before = rectangle(activeBox()).bottom;
      window.scrollTo(0, 120); await settle(); assertAbove(editor);
      assert(rectangle(activeBox()).bottom < before - 80, "스크롤 후 고정 패널이 입력창을 따라 이동하지 않았습니다.");
      window.scrollTo(0, 0); await settle();
    });
    await test("destroy 후 예약 작업·이벤트가 이전 패널을 갱신하지 않음", async () => {
      const removedHost = host;
      panel.setOpen(true);
      panel.destroy();
      const before = removedHost.style.cssText;
      editor.style.height = "200px";
      window.dispatchEvent(new Event("resize"));
      document.dispatchEvent(new Event("pointerup", { bubbles: true }));
      await settle();
      assert(!document.getElementById("zeta-probe-root"), "destroy 후 패널이 남아 있습니다.");
      assert(removedHost.style.cssText === before, "destroy 후 이전 패널을 갱신했습니다.");
      panel = globalThis.ZetaProbePanel.mount();
      assert(document.getElementById("zeta-probe-root"), "패널을 다시 마운트하지 못했습니다.");
    });
  } catch (error) {
    failures.push(`테스트 준비 오류: ${error.message}`);
  } finally {
    panel?.destroy(); clearFixtures(); window.scrollTo(0, 0);
    const passed = results.filter(result => result.passed).length;
    const success = failures.length === 0;
    const text = `${success ? "PASS" : "FAIL"} ${passed}/${results.length}`;
    summary.textContent = text;
    summary.className = success ? "pass" : "fail";
    document.title = `제타 패널 배치 테스트 · ${text}`;
    if (failures.length) {
      const detail = document.createElement("pre"); detail.textContent = failures.join("\n\n"); resultList.after(detail);
    }
  }
})();
