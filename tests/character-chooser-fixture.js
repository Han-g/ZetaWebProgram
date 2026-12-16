// Browser-only fixture. No extension permissions, network requests or account state.
"use strict";
(() => {
  const cards = Math.min(2, Math.max(0, Number(new URLSearchParams(location.search).get("cards") ?? "1")));
  const room = document.querySelector("#room"), portal = document.querySelector("#portal-container");
  const frame = room.querySelector("iframe").contentDocument;
  const draft = "가".repeat(857);
  document.querySelector("#profile-draft-description").value = draft;
  frame.body.innerHTML = '<div role="log" aria-label="Chat messages" style="height:0">' +
    '<section style="position:fixed;inset:0"><h4>프로필을 선택하세요</h4>' +
    '<div><button aria-label="Show profile details">상세</button> <button aria-label="Edit chat profile">연필</button><button>선택</button></div>'.repeat(cards) +
    '<div role="group" aria-label="My chat profiles"><button>대화 프로필 추가</button>' +
    '<button aria-label="Edit chat profile">개인 프로필</button>'.repeat(3) + '</div></section></div>';
  let pencils = 0, adds = 0, forbidden = 0, fills = 0;
  const status = document.querySelector("#profile-apply-status");
  function report() {
    const valid = portal.querySelector("input")?.value === "테스트" && portal.querySelector("textarea")?.value === draft;
    const passed = !forbidden && (cards === 2
      ? !fills && !pencils && !adds && !portal.childElementCount && status.textContent.includes("여러 개")
      : valid && fills === 1 && pencils === cards && adds === 1 - cards && status.textContent.includes("채웠습니다"));
    document.querySelector("#result").textContent = (passed ? "통과" : "대기") +
      " · 추천 " + cards + "개 · 연필 " + pencils + "회 · 새 창 " + adds + "회 · 입력 " + fills +
      "회 · 설명 " + (portal.querySelector("textarea")?.value.length || 0) + "자 · 개인 프로필 편집 및 저장·선택 " + forbidden + "회";
  }
  new MutationObserver(report).observe(status, { childList: true });
  portal.addEventListener("click", e => { if (e.target.tagName === "BUTTON") { forbidden++; report(); } });
  frame.addEventListener("click", e => {
    const button = e.target;
    if (button.tagName !== "BUTTON") return;
    const blank = button.textContent === "대화 프로필 추가";
    if (blank) adds++;
    else if (button.textContent === "연필") pencils++;
    else { forbidden++; report(); return; }
    setTimeout(() => {
      portal.innerHTML = '<div role="dialog"><h3>' + (blank ? '새 대화 프로필' : '대화 프로필 편집') +
        '</h3><h4>이름</h4><input placeholder="이름을 입력해주세요"><h4>설명(선택)</h4><textarea></textarea><button>' +
        (blank ? '추가하기' : '이 프로필 선택하기') + '</button></div>';
      portal.querySelector("textarea").addEventListener("input", () => { fills++; report(); });
    }, 75);
  });
  // Route service messages through both real content listeners. Only tab
  // transport and document URLs are substituted for this isolated page.
  const id = "fixture", listeners = new Set();
  const api = { runtime: { id, onMessage: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) } },
    tabs: {
      async query() { return [{ id: 1, windowId: 1, index: 0 }, { id: 2, windowId: 1, index: 1 }]; },
      async get(tabId) { return { id: tabId, windowId: 1, index: tabId - 1 }; },
      async sendMessage(tabId, message) {
        if (tabId !== 2) throw new Error("Unexpected target");
        return new Promise(resolve => {
          let pending = false;
          for (const receive of listeners) if (receive(message, { id }, resolve) === true) pending = true;
          if (!pending) resolve();
        });
      }
    }
  };
  for (const [node, view, href] of [[room, window, "https://zeta-ai.io/ko/rooms/fixture"],
    [frame, frame.defaultView, "https://frame.pingpong.ai/v2/index.html#host=https%3A%2F%2Fzeta-ai.io"]]) {
    ZetaCharacterProfileEditor.install({ chromeApi: api, doc: { location: { href }, defaultView: view,
      querySelectorAll: selector => node.querySelectorAll(selector) } });
  }
  const service = ZetaCharacterProfileService.createService({ chromeApi: api, navigationPollMs: 30, navigationTimeoutMs: 2500 });
  if (window.chrome?.runtime?.id) throw new Error("Only run as a standalone test page");
  window.chrome ??= {};
  window.chrome.runtime = { async sendMessage(message) {
    try {
      const result = await service.handle(message, { id, url: "chrome-extension://fixture/options.html", frameId: 0, tab: { id: 1, windowId: 1 } });
      return { ok: true, ...result };
    } catch (error) {
      const safe = ZetaCharacterProfileService.safeError(error);
      return { ok: false, code: safe.code, error: safe.message };
    }
  } };
  report();
})();
