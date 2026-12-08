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
        ? response.error : "설정 가져오기 결과를 확인하지 못했습니다. 현재 제타 프로필의 캐릭터 설정 패널에서 ‘설정 정보 불러오기’를 눌러 오류 내용을 확인해 주세요.";
      return;
    }
    status.textContent = "읽은 설정을 생성 화면에 전달했습니다. 만들 캐릭터의 원하는 특성을 입력해 주세요.";
  }, "확장 프로그램과 연결되지 않았습니다. 확장 팝업을 닫았다가 다시 열어 주세요."));

  document.getElementById("image-settings").addEventListener("click", () => run(async () => {
    const response = await chrome.runtime.sendMessage({ type: "ZETA_IMAGE_SETTINGS_OPEN" });
    if (response?.ok !== true || response.opened !== true) throw new Error("Open failed");
    status.textContent = "프롬프트·이미지 생성 화면을 열었습니다. 보관한 참고 설정이 있으면 불러오고, 없으면 빈 화면으로 시작합니다.";
  }, "생성 화면을 열지 못했습니다. 확장을 다시 로드해 주세요."));

  document.getElementById("open").addEventListener("click", () => run(async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!Number.isSafeInteger(tab?.id)) throw new Error("No active tab");
    const response = await chrome.tabs.sendMessage(tab.id, { type: "ZETA_CHARACTER_PANEL_OPEN" }, { frameId: 0 });
    if (response?.ok !== true) {
      status.textContent = response?.error || "캐릭터 설정 패널을 열지 못했습니다. 현재 제타 화면의 ‘캐릭터 설정’ 버튼을 확인해 주세요.";
      return;
    }
    status.textContent = "캐릭터 설정 패널을 열었습니다.";
  }, "지원되는 제타 페이지를 열고 새로고침해 주세요."));
})();
