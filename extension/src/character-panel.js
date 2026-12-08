/* Small, top-level character setup launcher. No message scraping or persistence. */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterPanel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  "use strict";
  function mount(callbacks = {}, { doc = root.document } = {}) {
    if (doc.getElementById("zeta-character-setup-root")) throw new Error("캐릭터 설정 패널이 이미 열려 있습니다.");
    const el = (tag, text = "") => { const node = doc.createElement(tag); node.textContent = text; return node; };
    const host = el("div"); host.id = "zeta-character-setup-root"; host.setAttribute("data-zeta-probe-owned", "true");
    host.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483646;pointer-events:none;";
    const shadow = host.attachShadow({ mode: "open" }), style = el("style");
    style.textContent = `
      :host { all: initial; color-scheme: light; }
      *, *::before, *::after { box-sizing: border-box; }
      [hidden] { display: none !important; }
      .layout { display:flex; flex-direction:column; align-items:flex-end; gap:8px; font:13px/1.5 system-ui,'Malgun Gothic',sans-serif; }
      button { font:inherit; cursor:pointer; border:1px solid #cbd5e1; border-radius:9px; padding:9px 12px; color:#172554; background:white; }
      button:disabled { cursor:wait; opacity:.55; }
      button:focus-visible { outline:3px solid #a5b4fc; outline-offset:2px; }
      .launcher { pointer-events:auto; border-radius:99px; background:#4338ca; border-color:#4338ca; color:white; }
      .card { pointer-events:auto; width:min(340px,calc(100vw - 32px)); max-height:calc(100vh - 100px); max-height:calc(100dvh - 100px); overflow:auto; background:#f8fafc; color:#172554; border:1px solid #cbd5e1; border-radius:12px; padding:16px; box-shadow:0 8px 32px #0003; }
      header { display:flex; align-items:center; justify-content:space-between; gap:12px; }
      h2 { font-size:16px; margin:0; } p { white-space:pre-wrap; overflow-wrap:anywhere; }
      .hint { font-size:12px; color:#475569; }
      .actions { display:grid; gap:8px; } .primary { background:#4338ca; color:white; border-color:#4338ca; }
      .status { font-size:12px; margin:12px 0 0; }
    `;
    const layout = el("div"); layout.className = "layout";
    const card = el("section"); card.className = "card"; card.id = "zeta-character-setup-card";
    card.setAttribute("aria-label", "캐릭터 초기 설정");
    const header = el("header"), close = el("button", "접기"); close.type = "button";
    header.append(el("h2", "캐릭터 초기 설정"), close);
    const hint = el("p", "공개 프로필의 설정과 설정집 링크를 읽어 캐릭터를 준비합니다. 먼저 불러오지 않아도 생성 화면을 열 수 있으며, 보관한 참고 설정이 있으면 복원하고 없으면 빈 화면으로 시작합니다."); hint.className = "hint";
    const actions = el("div"); actions.className = "actions";
    const importButton = el("button", "설정 정보 불러오기"), optionsButton = el("button", "프롬프트·이미지 생성 열기");
    importButton.type = optionsButton.type = "button"; importButton.className = "primary";
    importButton.dataset.characterAction = "import"; optionsButton.dataset.characterAction = "options";
    actions.append(importButton, optionsButton);
    const status = el("p"); status.className = "status"; status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    card.append(header, hint, actions, status);
    const launcher = el("button", "캐릭터 설정"); launcher.type = "button"; launcher.className = "launcher";
    launcher.setAttribute("aria-controls", card.id); launcher.title = "누를 때마다 캐릭터 설정 패널을 열거나 접습니다.";
    layout.append(card, launcher); shadow.append(style, layout);
    let open = false, destroyed = false, busy = false;
    function setOpen(value) { if (destroyed) return; open = Boolean(value); card.hidden = !open; launcher.setAttribute("aria-expanded", String(open)); }
    function controls() {
      importButton.disabled = destroyed || busy || typeof callbacks.onImport !== "function";
      optionsButton.disabled = destroyed || busy || typeof callbacks.onOpenOptions !== "function";
      card.setAttribute("aria-busy", String(busy));
    }
    async function run(name, message) {
      if (destroyed || busy || typeof callbacks[name] !== "function") return;
      busy = true; controls(); status.textContent = message;
      try {
        const result = await callbacks[name]();
        if (!destroyed) status.textContent = typeof result === "string" ? result : "요청을 완료했습니다.";
      } catch (error) {
        if (!destroyed) status.textContent = typeof error?.message === "string" && error.message.length <= 500
          ? error.message : "요청을 완료하지 못했습니다. 현재 제타 화면을 확인한 뒤 다시 시도해 주세요.";
      } finally { busy = false; if (!destroyed) controls(); }
    }
    launcher.addEventListener("click", () => setOpen(!open)); close.addEventListener("click", () => setOpen(false));
    importButton.addEventListener("click", () => run("onImport", "공개 설정과 연결된 설정집을 읽는 중입니다…"));
    optionsButton.addEventListener("click", () => run("onOpenOptions", "프롬프트·이미지 생성 화면을 여는 중입니다…"));
    setOpen(false); controls(); (doc.body || doc.documentElement).append(host);
    return Object.freeze({ setOpen, isOpen: () => open,
      destroy() { destroyed = true; controls(); host.remove(); } });
  }
  return Object.freeze({ mount });
});
