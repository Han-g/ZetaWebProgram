(() => {
  "use strict";
  const names = ["source", "character", "image", "profile"];
  const tabs = new Map(names.map(name => [name, document.getElementById(`workspace-tab-${name}`)]));
  const panels = Array.from(document.querySelectorAll("[data-workspace-panel]"));
  if ([...tabs.values()].some(tab => !tab) || !panels.length) return;
  const workflow = document.getElementById("workflow-mode");
  const workflowStatus = document.getElementById("workflow-status");
  const settings = document.getElementById("character-api-setup");
  const settingsButton = document.getElementById("workspace-settings");
  const summary = document.getElementById("workspace-source-summary");
  const sources = document.getElementById("character-import-sources");
  const images = document.getElementById("profile-image-choice");
  const busyMessage = "추천을 처리 중입니다. 완료하거나 취소한 뒤 이동해 주세요.";
  const designBusy = () => ["recommend-design-api", "apply-design-candidate"].some(id =>
    document.getElementById(id)?.getAttribute("aria-busy") === "true");
  let active = "source";

  function refreshSummary() {
    if (!summary) return;
    const chars = ["concept", "character"].reduce((total, key) =>
      total + (document.getElementById(`prompt-${key}`)?.value || "").length, 0);
    const lorebooks = new Set();
    for (const link of sources?.querySelectorAll("a") || []) {
      try {
        const url = new URL(link.href);
        if (/\/lorebooks\/[^/]+\/?$/.test(url.pathname)) lorebooks.add(url.origin + url.pathname.replace(/\/$/, ""));
      } catch { /* Ignore incomplete links while imported controls are updating. */ }
    }
    const episodeChars = (document.getElementById("prompt-episode")?.value || "").length;
    summary.textContent = `에피소드 ${episodeChars.toLocaleString("ko-KR")}자 · 소개·등장인물 ${chars.toLocaleString("ko-KR")}자 · 설정집 링크 ${lorebooks.size}개 · 이미지 ${images?.options?.length || 0}장`;
  }

  function render(name, focus = false) {
    active = name;
    for (const [key, tab] of tabs) {
      tab.setAttribute("aria-selected", String(key === name));
      tab.tabIndex = key === name ? 0 : -1;
    }
    for (const panel of panels) panel.hidden = panel.dataset.workspacePanel !== name;
    refreshSummary();
    if (focus) tabs.get(name).focus({ preventScroll: true });
  }

  function open(name, options = {}) {
    if (!tabs.has(name)) return false;
    // The recommendation cancel control lives in the character tab. Keep it
    // reachable while a recommendation or a revision request is running.
    if (name !== "character" && designBusy()) {
      if (workflowStatus) {
        workflowStatus.textContent = busyMessage;
        workflowStatus.classList.toggle("error", true);
      }
      render("character", options.focus === true);
      return false;
    }
    if (workflowStatus?.textContent === busyMessage) {
      workflowStatus.textContent = "";
      workflowStatus.classList.toggle("error", false);
    }
    // The existing controller can reject a mode change while generating.
    // Wait for that decision before changing panels; never recreate inputs.
    if (name !== "image" && workflow?.value === "image") {
      workflow.value = "prompt";
      workflow.dispatchEvent(new Event("change", { bubbles: true }));
      if (workflow.value === "image") {
        render("image", options.focus === true);
        return false;
      }
    }
    render(name, options.focus === true);
    return true;
  }

  function syncWorkflow(mode) {
    // Prompt mode is also used inside the image tab. Changing the execution
    // method must not send the user back to the source tab.
    render(mode === "image" ? "image" : designBusy() ? "character" : active);
  }

  for (const [name, tab] of tabs) {
    tab.addEventListener("click", () => open(name));
    tab.addEventListener("keydown", event => {
      const index = names.indexOf(name);
      const destination = event.key === "Home" ? names[0]
        : event.key === "End" ? names[names.length - 1]
        : ["ArrowRight", "ArrowDown"].includes(event.key) ? names[(index + 1) % names.length]
        : ["ArrowLeft", "ArrowUp"].includes(event.key) ? names[(index + names.length - 1) % names.length]
        : null;
      if (destination) { event.preventDefault(); open(destination, { focus: true }); }
    });
  }
  for (const button of document.querySelectorAll("[data-workspace-open]")) {
    button.addEventListener("click", () => open(button.dataset.workspaceOpen, { focus: true }));
  }

  if (settings) {
    const syncSettings = () => settingsButton?.setAttribute("aria-expanded", String(settings.open));
    settingsButton?.addEventListener("click", () => {
      settings.open = !settings.open;
      syncSettings();
      if (settings.open) settings.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    for (const link of document.querySelectorAll('a[href="#character-api-setup"]')) {
      link.addEventListener("click", event => {
        event.preventDefault();
        settings.open = true;
        syncSettings();
        settings.querySelector("summary")?.focus({ preventScroll: true });
        settings.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }
    settings.addEventListener("toggle", syncSettings);
    syncSettings();
  }

  // Native validation must not try to focus a field in an invisible panel.
  document.addEventListener("invalid", event => {
    const panel = event.target.closest?.("[data-workspace-panel]");
    if (panel && !open(panel.dataset.workspacePanel)) return;
    for (let node = event.target.parentElement; node; node = node.parentElement) {
      if (node.tagName === "DETAILS") node.open = true;
    }
  }, true);
  for (const key of ["episode", "concept", "character"]) {
    document.getElementById(`prompt-${key}`)?.addEventListener("input", refreshSummary);
  }
  if (summary && typeof MutationObserver === "function") {
    const observer = new MutationObserver(refreshSummary);
    for (const node of [sources, images].filter(Boolean)) {
      observer.observe(node, { childList: true, subtree: true });
    }
  }
  globalThis.ZetaCharacterWorkspaceUI = Object.freeze({ open, syncWorkflow, refreshSummary });
  render(workflow?.value === "image" ? "image" : "source");
})();
