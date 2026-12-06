"use strict";
(function () {
  const status = document.getElementById("status");
  const buttons = ["import-character", "image-settings", "open"].map(id => document.getElementById(id));
  let busy = false;
  async function run(work, fallback) {
    if (busy) return;
    busy = true;
    for (const button of buttons) button.disabled = true;
    try { await work(); }
    catch { status.textContent = fallback; }
    finally { busy = false; for (const button of buttons) button.disabled = false; }
  }
  document.getElementById("import-character").addEventListener("click", () => run(async () => {
    status.textContent = "현재 프로필의 설정을 읽고 새 생성 화면을 준비하고 있습니다.";
    const response = await chrome.runtime.sendMessage({ type: "ZETA_CHARACTER_IMPORT_ACTIVE" });
    if (response?.ok !== true || response.opened !== true) {
      status.textContent = typeof response?.error === "string" && response.error.length <= 500
        ? response.error : "설정 정보를 불러오지 못했습니다. 제타 공개 프로필을 열고 새로고침한 뒤 다시 시도하세요.";
      return;
    }
    status.textContent = "읽은 설정을 생성 화면에 전달했습니다. 만들 캐릭터의 원하는 특성을 입력해 주세요.";
  }, "설정 정보를 불러오지 못했습니다. 제타 공개 프로필을 열고 새로고침한 뒤 다시 시도하세요."));

  document.getElementById("image-settings").addEventListener("click", () => run(async () => {
    await chrome.runtime.openOptionsPage();
    status.textContent = "프롬프트·이미지 생성 화면을 열었습니다.";
  }, "생성 화면을 열지 못했습니다. 확장을 다시 로드해 주세요."));

  document.getElementById("open").addEventListener("click", () => run(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.tabs.sendMessage(tab.id, { type: "ZETA_PROBE_OPEN" });
    status.textContent = "진단 패널을 열었습니다.";
  }, "지원되는 제타 페이지를 열고 새로고침해 주세요."));
})();
