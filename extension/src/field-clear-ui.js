"use strict";
(() => {
  const selector = 'textarea, input[type="text"], input[type="password"], input:not([type])';
  const outputIds = new Set(["design-request-output", "design-revision-request", "local-prompt-output"]);
  const controls = new Map();
  let scheduled = false;

  function canClear(field) {
    if (!field.value || field.matches(":disabled") || field.closest('[aria-busy="true"]')) return false;
    if (["recommend-design-api", "apply-design-candidate", "generation-form"].some(id =>
      document.getElementById(id)?.getAttribute("aria-busy") === "true")) return false;
    return !field.readOnly || globalThis.ZetaCharacterPromptUI?.canClearOutput?.(field.id) === true;
  }

  function attach(field) {
    if (!field.id || controls.has(field) || (field.readOnly && !outputIds.has(field.id))) return;
    const wrapper = document.createElement("div");
    wrapper.className = `field-clear${field.tagName === "INPUT" ? " field-clear--single" : ""}`;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "field-clear-button";
    button.dataset.fieldClearFor = field.id;
    button.textContent = "비우기";
    button.title = "이 칸의 내용만 비우기";
    const label = field.getAttribute("aria-label") || field.labels?.[0]?.textContent || "입력칸";
    button.setAttribute("aria-label", `${label.replace(/\s+/g, " ").trim()} 내용만 비우기`);
    button.setAttribute("aria-controls", field.id);
    field.before(wrapper);
    wrapper.append(field, button);
    controls.set(field, button);
    button.addEventListener("click", () => {
      // Recheck synchronously: an API request may have started since the last refresh.
      if (!canClear(field)) return;
      if (field.readOnly) {
        if (!globalThis.ZetaCharacterPromptUI?.clearOutput?.(field.id)) return;
      } else {
        field.value = "";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        field.dispatchEvent(new Event("change", { bubbles: true }));
      }
      field.focus({ preventScroll: true });
      refresh();
    });
  }

  function refresh() {
    scheduled = false;
    document.querySelectorAll(selector).forEach(attach);
    for (const [field, button] of controls) {
      if (!field.isConnected) { controls.delete(field); continue; }
      const disabled = !canClear(field);
      if (button.disabled !== disabled) button.disabled = disabled;
    }
  }
  function scheduleRefresh() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(refresh);
  }

  refresh();
  // Controllers also fill fields programmatically when importing or restoring drafts.
  new MutationObserver(scheduleRefresh).observe(document.body, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ["disabled", "readonly", "aria-busy"]
  });
  for (const type of ["input", "change", "click", "focusin"]) document.addEventListener(type, scheduleRefresh);
})();
