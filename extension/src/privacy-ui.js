/* Shared by the popup and the workspace. No character data is read here. */
"use strict";
(() => {
  const vault = globalThis.ZetaPrivacyVault;
  const byId = name => document.getElementById("privacy-" + name);
  const gate = byId("gate"), workspace = byId("workspace"), controls = byId("controls");
  const form = byId("form"), pass = byId("pass"), repeat = byId("confirm");
  const tools = byId("tools"), credential = byId("credential");
  const proof = byId("proof"), next = byId("new"), again = byId("again");
  const recovery = byId("recovery"), confirmation = byId("reset-confirm");
  let mode = "", marker = "", notice = "", displayedReceipt = "";
  let device = false, ending = false;
  const optIn = byId("opt-in");
  const message = byId("status"), actionStatus = byId("action-status");
  let started = false, busy = false, setup = false, pending = "", generation = 0, updatePending = false;
  const showError = error => error?.name === "VaultError" ? error.message
    : "보호 상태를 확인하지 못했습니다. 창을 닫았다가 다시 열어 주세요.";

  function displayMode(auto) {
    device = auto;
    byId("enable").hidden = !auto;
    for (const id of ["disable", "lock", "issue", "change"]) byId(id).hidden = auto;
    byId("mode-hint").textContent = auto
      ? "자동 열기 사용 중입니다. 이 Chrome 프로필에서 누구나 저장 자료를 열 수 있습니다."
      : "암호 사용 중입니다. 잠그기 전에 다른 창의 변경 사항을 먼저 저장하세요.";
  }
  // The template is inert until access is granted. Its URLs are packaged files
  // fixed in popup.html / options.html. No page-supplied code or URLs are accepted.
  async function start(epoch) {
    if (started) return;
    started = true;
    const scripts = document.getElementById("private-scripts").content.querySelectorAll("script");
    for (const script of scripts) {
      if (generation !== epoch) return;
      const path = script.getAttribute("src");
      if (!/^(?:src\/)?[a-z0-9-]+\.js$/.test(path)) throw new Error("Asset");
      await new Promise((resolve, reject) => {
        const local = document.createElement("script");
        local.onload = resolve; local.onerror = reject;
        local.src = chrome.runtime.getURL(path);
        document.body.append(local);
      });
    }
    const state = await vault.state();
    if (!scripts.length || !state.unlocked || generation !== epoch) return;
    gate.hidden = true;
    controls.hidden = false;
    controls.open = false;
    byId("policy-link").hidden = false;
    displayMode(state.device === true);
    byId("withdraw").hidden = false;
    workspace.hidden = false;
    if (document.body.classList.contains("privacy-popup")) workspace.after(controls);
    else workspace.querySelector(".page-header").append(controls);
  }
  function cancel() {
    pending = "";
    delete byId("proceed").dataset.force;
    byId("warning").hidden = true;
    actionStatus.textContent = "";
  }
  function clearSecrets() {
    displayedReceipt = "";
    proof.value = next.value = again.value = confirmation.value = "";
    byId("code").textContent = "";
  }
  function closeTools() {
    mode = "";
    clearSecrets();
    credential.hidden = byId("code-box").hidden = byId("close-tools").hidden = true;
  }
  function clearPasswords() {
    pass.value = repeat.value = "";
    closeTools();
    marker = "";
  }
  function protect() {
    ++generation;
    clearPasswords();
    workspace.hidden = true;
    controls.hidden = true;
    gate.hidden = false;
    if (started) {
      // Cut off previews, clipboard preparation and open UI immediately. Do not
      // leave a previously unlocked workspace in the browser back/forward cache.
      workspace.replaceChildren();
      location.replace(chrome.runtime.getURL(location.pathname.slice(1)));
    }
  }
  async function refresh() {
    const stamp = ++generation;
    cancel();
    clearPasswords();
    recovery.hidden = byId("reset-box").hidden = byId("forgot").hidden = true;
    byId("skip-panel").hidden = true;
    byId("tool-slot").append(tools);
    const state = await vault.state();
    if (generation !== stamp) return;
    if (state.unlocked && state.consented) return start(stamp);
    if (started) return protect();
    gate.hidden = false; workspace.hidden = true;
    controls.hidden = !(state.consented || state.configured);
    controls.open = false;
    byId("policy-link").hidden = true;
    byId("withdraw").hidden = !state.consented;
    for (const id of ["lock", "change", "issue", "enable", "disable"]) byId(id).hidden = true;
    byId("mode-hint").textContent = "저장 자료 삭제는 되돌릴 수 없습니다.";
    byId("locked-actions").hidden = controls.hidden;
    byId("locked-actions").append(controls);
    byId("declined").hidden = true;
    byId("notice").hidden = state.consented;
    form.hidden = !state.consented;
    setup = !state.configured;
    device = state.device === true;
    byId("choice").hidden = !setup;
    byId("existing").hidden = setup;
    byId("existing").textContent = device
      ? "동의하면 이 Chrome 프로필에서 암호 없이 기존 자료가 열립니다."
      : "기존 보관함은 동의한 뒤에도 암호로 잠금을 해제해야 합니다.";
    byId("accept").textContent = setup && optIn.checked ? "동의하고 암호 설정" : "동의하고 시작";
    byId("heading").textContent = !state.consented ? "개인정보 이용 안내" : setup ? "보관함 암호 설정" : "보관함 잠금 해제";
    message.textContent = notice;
    if (!state.consented) return;
    if (state.deviceError) {
      form.hidden = true;
      byId("heading").textContent = "보관함을 열 수 없습니다";
      message.textContent = state.deviceError;
      return;
    }
    byId("skip-panel").hidden = !setup;
    byId("forgot").hidden = setup;
    byId("legacy").hidden = !state.legacy;
    byId("intro").textContent = setup
      ? `${vault.minLength}자 이상의 고유한 암호를 만드세요. 분실에 대비해 설정 후 ‘개인정보 관리’에서 복구 코드를 발급하세요. 복사·내보낸 자료는 별도로 보호하세요.`
      : "기존 암호로 잠금을 풀어 주세요. 다음부터 자동으로 열려면 ‘개인정보 관리 → 암호 사용 해제’를 선택하세요.";
    byId("confirm-wrap").hidden = !setup;
    repeat.disabled = !setup; repeat.required = setup;
    byId("submit").textContent = setup ? "암호 설정하고 시작" : "잠금 해제";
    pass.focus();
  }
  async function run(task, feedback = message) {
    if (busy) return;
    busy = true;
    feedback.textContent = "";
    const buttons = [...document.querySelectorAll(".privacy button")];
    for (const button of buttons) button.disabled = true;
    try { await task(); }
    catch (error) {
      feedback.textContent = showError(error);
      if (feedback === message) { gate.hidden = false; byId("heading").textContent = "개인정보 보호"; }
    } finally {
      busy = false;
      for (const button of buttons) button.disabled = false;
      if (updatePending && !started) {
        updatePending = false;
        void run(refresh);
      }
    }
  }
  optIn.addEventListener("change", () => {
    byId("accept").textContent = optIn.checked ? "동의하고 암호 설정" : "동의하고 시작";
  });
  async function startDevice() {
    notice = "";
    try { await vault.setupDevice(); }
    catch (error) {
      notice = showError(error) + " 암호를 사용해 시작할 수도 있습니다.";
    }
    await refresh();
  }
  byId("skip").addEventListener("click", () => run(async () => {
    if (!setup || byId("skip-panel").hidden || started) return;
    clearPasswords();
    await startDevice();
  }));
  byId("accept").addEventListener("click", () => run(async () => {
    notice = "";
    const auto = setup && !optIn.checked;
    await chrome.storage.local.set({ zcaConsentV1: true });
    if (auto) await startDevice();
    else await refresh();
  }));
  byId("decline").addEventListener("click", () => {
    byId("heading").textContent = "사용 중지";
    byId("notice").hidden = true;
    byId("declined").hidden = false;
  });
  byId("return").addEventListener("click", () => run(refresh));
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (form.hidden) return;
    run(async () => {
      notice = "";
      if (setup && pass.value !== repeat.value) {
        message.textContent = "두 암호가 일치하지 않습니다."; repeat.focus(); return;
      }
      const password = pass.value;
      clearPasswords();
      message.textContent = setup ? "저장 자료를 보호하는 중…" : "암호를 확인하는 중…";
      try {
        if (setup) await vault.setup(password);
        else await vault.unlock(password);
      } catch (error) {
        const reason = showError(error);
        await refresh();
        message.textContent = reason;
        return;
      }
      await refresh();
    });
  });
  function showCredential(kind) {
    cancel();
    closeTools();
    mode = kind;
    const recovering = kind === "recover", enabling = kind === "enable";
    const label = { issue: "복구 코드 발급", recover: "암호 재설정", enable: "암호 설정", disable: "암호 사용 해제", change: "암호 변경" };
    const hint = {
      issue: "암호를 잊었을 때 쓸 코드를 발급합니다. 재발급하면 이전 코드는 만료됩니다.",
      disable: "현재 암호를 확인하면 초안과 AI 결과를 유지하고 복구 코드를 폐기합니다. 이후 같은 Chrome 프로필에서 누구나 열 수 있습니다.",
      enable: `자료는 유지됩니다. ${vault.minLength}자 이상의 암호를 설정하면 Chrome을 다시 열 때 필요합니다. 분실에 대비해 복구 코드도 발급하세요.`
    };
    byId("instructions").textContent = hint[kind] || (recovering ? "복구 코드로 기존 자료를 유지합니다. " : "기존 자료는 유지됩니다. ")
      + `새 암호는 ${vault.minLength}자 이상입니다. 변경 후에는 복구 코드를 새로 발급하세요.`;
    byId("proof-label").textContent = recovering ? "복구 코드" : "현재 암호";
    byId("proof-wrap").hidden = proof.disabled = enabling;
    byId("new-wrap").hidden = next.disabled = again.disabled = kind === "issue" || kind === "disable";
    byId("save-key").textContent = label[kind];
    byId("close-tools").textContent = "취소";
    byId("close-tools").hidden = recovering;
    credential.hidden = false;
    (enabling ? next : proof).focus();
  }
  for (const kind of ["issue", "change", "enable", "disable"]) {
    byId(kind).addEventListener("click", () => {
      if (started && !workspace.hidden && !busy && !byId(kind).hidden) showCredential(kind);
    });
  }
  byId("close-tools").addEventListener("click", () => { closeTools(); actionStatus.textContent = ""; });

  byId("forgot").addEventListener("click", () => run(async () => {
    if (started || setup || form.hidden) return;
    const info = await vault.recoveryInfo();
    clearPasswords();
    marker = info.marker;
    notice = message.textContent = "";
    controls.hidden = form.hidden = byId("forgot").hidden = true;
    recovery.hidden = byId("start-reset").hidden = false;
    byId("no-code").hidden = info.issued;
    byId("heading").textContent = "암호 재설정";
    byId("recovery-form").append(tools);
    if (info.issued) showCredential("recover");
    else byId("back").focus();
  }));
  byId("back").addEventListener("click", () => run(refresh));
  byId("start-reset").addEventListener("click", () => {
    if (busy || !marker || recovery.hidden) return;
    closeTools();
    message.textContent = "";
    byId("heading").textContent = "보관함 초기화";
    byId("no-code").hidden = byId("start-reset").hidden = true;
    byId("reset-box").hidden = false;
    confirmation.focus();
  });
  byId("reset").addEventListener("click", () => run(async () => {
    if (!marker || recovery.hidden || byId("reset-box").hidden || started) return;
    if (confirmation.value !== "초기화") {
      message.textContent = "삭제하려면 ‘초기화’를 정확히 입력하세요.";
      confirmation.focus();
      return;
    }
    await vault.resetLocked(marker, confirmation.value);
    optIn.checked = false;
    notice = "보관함을 초기화했습니다. 다시 동의하고 암호 사용 여부를 선택하세요.";
    await refresh();
  }));
  credential.addEventListener("submit", event => {
    event.preventDefault();
    const kind = mode, feedback = kind === "recover" ? message : actionStatus;
    if (credential.hidden || !kind || busy) return;
    run(async () => {
      if (!next.disabled && next.value !== again.value) {
        feedback.textContent = "두 새 암호가 일치하지 않습니다.";
        again.focus();
        return;
      }
      const secret = proof.value, replacement = next.value;
      clearSecrets();
      feedback.textContent = "보관함을 확인하고 있습니다…";
      try {
        if (kind === "recover") {
          await vault.recover(secret, replacement);
          notice = "초안과 AI 결과를 유지했습니다. 새 암호로 잠금을 풀고 복구 코드를 다시 발급하세요.";
          await refresh();
        } else if (kind === "issue") {
          const { code, receipt } = await vault.issueRecovery(secret);
          if (mode !== kind || workspace.hidden || !controls.open) return;
          closeTools();
          displayedReceipt = receipt;
          byId("code").textContent = code;
          byId("code-box").hidden = byId("close-tools").hidden = false;
          byId("close-tools").textContent = "보관 완료";
          feedback.textContent = "";
          byId("code").focus();
        } else if (["change", "enable", "disable"].includes(kind)) {
          const save = globalThis.ZetaCharacterPromptUI?.saveBeforeLock;
          if (save && !await save()) {
            feedback.textContent = "초안을 저장하지 못해 암호 변경을 중단했습니다. 초안 상태를 먼저 확인하세요.";
            return;
          }
          if (kind === "enable") await vault.enablePassword(replacement);
          else if (kind === "disable") await vault.disablePassword(secret);
          else await vault.changePassword(secret, replacement);
          closeTools();
          displayMode(kind === "disable");
          feedback.textContent = kind === "disable" ? "암호 사용을 해제했습니다. 같은 Chrome 프로필에서 자동으로 열립니다."
            : kind === "enable" ? "암호를 설정했습니다. 복구 코드를 발급해 따로 보관하세요."
              : "암호를 변경했습니다. 복구 코드를 새로 발급하세요.";
        }
      } catch (error) {
        feedback.textContent = showError(error);
        if (error.code === "REOPEN") protect();
        else (proof.disabled ? next : proof).focus();
      }
    }, feedback);
  });
  const actions = {
    lock: ["잠그기", "모든 작업창을 잠그고 임시 전달 자료를 지울까요? 다시 열 때 암호가 필요합니다."],
    withdraw: ["동의 철회", "제타 자료 처리를 중지합니다. 저장한 자료는 유지되며 다시 사용하려면 동의가 필요합니다. 암호를 설정했다면 잠금도 해제해야 합니다."],
    erase: ["영구 삭제", "이 기기의 캐릭터 초안·백업·참고 설정·임시 자료와 암호 설정을 삭제하고 동의를 철회합니다. 복구할 수 없습니다. 다운로드 파일, 클립보드와 제타에 입력한 내용은 남습니다."]
  };
  for (const [action, labels] of Object.entries(actions)) {
    byId(action).addEventListener("click", () => {
      closeTools();
      cancel(); pending = action;
      byId("question").textContent = device && action === "withdraw"
        ? "자료 처리를 중지합니다. 다시 동의하면 이 프로필에서 저장 자료가 자동으로 열립니다." : labels[1];
      byId("proceed").textContent = labels[0];
      byId("warning").hidden = false;
      byId("cancel").focus();
    });
  }
  byId("cancel").addEventListener("click", cancel);
  controls.addEventListener("toggle", () => {
    if (!controls.open && recovery.hidden) { cancel(); closeTools(); }
  });
  byId("proceed").addEventListener("click", () => run(async () => {
    const action = pending;
    if (!Object.hasOwn(actions, action)) return;
    if (action === "lock" && !workspace.hidden && globalThis.ZetaCharacterPromptUI?.saveBeforeLock) {
      const saved = await globalThis.ZetaCharacterPromptUI.saveBeforeLock();
      if (!saved && !byId("proceed").dataset.force) {
        byId("proceed").dataset.force = "true";
        byId("question").textContent = "최신 변경을 저장하지 못했습니다. 변경을 잃어도 잠글까요?";
        return;
      }
    }
    ending = true;
    try { await vault[action](); }
    finally {
      ending = false;
      if (started && workspace.hidden) protect();
    }
    if (started && workspace.hidden) return;
    protect();
    if (!started) await refresh();
  }, actionStatus));
  chrome.storage.onChanged.addListener((changes, area) => {
    const session = area === "session" && changes.zcaVaultSessionV1;
    const consent = area === "local" && changes.zcaConsentV1;
    const metadata = area === "local" && changes.zcaVaultV1;
    if (!session && !consent && !metadata) return;
    const closed = (session && !session.newValue && !device) || (consent && consent.newValue !== true) || (metadata && !metadata.newValue);
    if (started && closed) {
      if (ending) { clearPasswords(); workspace.hidden = controls.hidden = true; }
      else protect();
      return;
    }
    if (started && metadata && device !== (metadata.newValue?.mode === "device")) {
      if (!busy) { cancel(); closeTools(); }
      displayMode(metadata.newValue?.mode === "device");
    }
    // A storage change event can arrive after our own issue call resolves.
    if (started && metadata && displayedReceipt && metadata.newValue?.recovery?.wrapped?.iv !== displayedReceipt) {
      closeTools();
      actionStatus.textContent = "다른 창에서 보관함 설정을 변경했습니다. 최신 복구 코드를 사용하세요.";
    }
    if (!started) {
      if (busy) updatePending = true;
      else void run(refresh);
    }
  });
  globalThis.addEventListener("pageshow", event => { if (event.persisted) protect(); });
  globalThis.addEventListener("pagehide", () => { clearPasswords(); workspace.hidden = true; });
  run(refresh);
})();
