/* Guide captures only: original controllers, isolated empty memory, no API. */
"use strict";
(() => {
  const version = document.currentScript?.dataset.version || "0.24.6";
  const query = new URL(location.href).searchParams;
  const expanded = query.get("expanded") === "1";
  const copy = value => value === undefined ? undefined : structuredClone(value);
  const local = Object.create(null), session = Object.create(null);
  const credentials = { google: { hasKey: false }, openai: { hasKey: false } };
  let settings;
  const area = data => ({
    async get(keys) {
      if (keys == null) return copy(data);
      if (typeof keys === "string") return { [keys]: copy(data[keys]) };
      if (Array.isArray(keys)) return Object.fromEntries(keys.map(key => [key, copy(data[key])]));
      return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, copy(data[key] ?? fallback)]));
    },
    async set(values) { Object.assign(data, copy(values)); },
    async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key]; }
  });
  const blocked = async () => { throw new Error("Network and export actions are disabled in blank guide captures."); };
  globalThis.fetch = blocked;
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: {
    storage: { local: area(local), session: area(session), onChanged: { addListener() {}, removeListener() {} } },
    runtime: {
      getManifest: () => ({ version }),
      async sendMessage(message) {
        settings ||= copy(globalThis.ZetaImageSettingsCore.DEFAULT_SETTINGS);
        if (message.type === "ZETA_IMAGE_SETTINGS_GET") {
          return { ok: true, settings: copy(settings), credentials: copy(credentials) };
        }
        if (message.type === "ZETA_IMAGE_SETTINGS_SAVE") {
          settings = { ...globalThis.ZetaImageSettingsCore.normalizeSettings(message.settings), revision: settings.revision + 1 };
          return { ok: true, settings: copy(settings), credentials: copy(credentials) };
        }
        return { ok: false, error: "빈 안내 화면에서는 실제 연결·등록·적용을 실행하지 않습니다." };
      }
    },
    permissions: { contains: async () => false, request: async () => false,
      onAdded: { addListener() {} }, onRemoved: { addListener() {} } },
    downloads: { download: blocked }
  } });

  const showEmptyResults = () => {
    for (const control of document.querySelectorAll("[placeholder]")) control.removeAttribute("placeholder");
    if (!expanded) return;
    // Reveal existing, empty result markup only. Keep every original disabled
    // control disabled: no fabricated recommendation, picture or success state.
    for (const id of ["design-request-result", "design-results", "design-editor",
      "profile-image-card", "local-prompt-result", "profile-preview", "recommendation-result"]) {
      const element = document.getElementById(id);
      if (element?.hidden) element.hidden = false;
    }
  };
  addEventListener("DOMContentLoaded", () => {
    document.title = `빈 입력 안내 화면 · Zeta Web ${version}`;
    for (const control of document.querySelectorAll('textarea, input[type="text"], input[type="password"]')) {
      control.value = "";
      control.removeAttribute("value");
    }
    showEmptyResults();
    for (const detail of document.querySelectorAll("details")) {
      const title = detail.querySelector("summary")?.textContent.trim();
      if (expanded && ["외부 AI 결과 불러오기", "여러 이미지 선택·모아 복사", "설정 원문 확인·편집"].includes(title)) detail.open = true;
    }
    const observer = new MutationObserver(showEmptyResults);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "placeholder"] });
    const tab = query.get("tab");
    if (["source", "character", "image", "profile"].includes(tab)) globalThis.ZetaCharacterWorkspaceUI?.open(tab);
    if (query.get("mode") === "api") {
      const workflow = document.getElementById("workflow-mode");
      workflow.value = "image";
      workflow.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (query.get("api") === "1") document.getElementById("character-api-setup").open = true;
    if (location.hash) setTimeout(() => document.getElementById(location.hash.slice(1))?.scrollIntoView(), 100);
  });
})();
