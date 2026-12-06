/* One-use extension-page handoff; source data is never included in the URL. */
"use strict";
(function () {
  const hash = globalThis.location?.hash || "";
  if (!hash.startsWith("#character-context=")) return;
  const status = document.getElementById("character-import-status");
  function show(text, error = false) {
    if (!status) return;
    status.textContent = text;
    status.classList.toggle("error", error);
    status.hidden = false;
  }
  const match = /^#character-context=([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.exec(hash);
  if (!match) { show("설정 전달 링크가 올바르지 않습니다. 제타 프로필에서 다시 불러와 주세요.", true); return; }
  if (!globalThis.chrome?.runtime?.sendMessage || !globalThis.ZetaCharacterPromptUI?.importContext) {
    show("설정 불러오기 화면을 초기화하지 못했습니다. 확장과 제타 페이지를 새로고침해 주세요.", true);
    return;
  }
  show("제타에서 읽은 설정을 불러오고 있습니다.");
  Promise.resolve().then(() => chrome.runtime.sendMessage({ type: "ZETA_CHARACTER_CONTEXT_TAKE", token: match[1] }))
    .then(response => {
      if (!response?.ok || !response.context) {
        show("전달할 설정이 만료되었거나 이미 사용되었습니다. 제타 프로필에서 ‘설정 정보 불러오기’를 다시 눌러 주세요.", true);
        return;
      }
      // Import UI preserves any edits started while the worker response was pending.
      globalThis.ZetaCharacterPromptUI.importContext(response.context);
      try { globalThis.history?.replaceState(null, "", globalThis.location.pathname); } catch { /* Optional URL cleanup only. */ }
    }).catch(() => show("읽은 설정을 불러오지 못했습니다. 제타 프로필에서 다시 불러와 주세요.", true));
})();
