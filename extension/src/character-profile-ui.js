/* Explicit preview and fill only. The destination's save/select button is never clicked. */
"use strict";
(function () {
  const Core = globalThis.ZetaCharacterProfileCore;
  const fields = ["target", "appearance", "scene", "constraints"];
  const ids = ["profile-prepare", "profile-preview", "profile-target-info", "profile-draft-name", "profile-draft-description",
    "profile-draft-count", "profile-apply", "profile-apply-status", ...fields.map(key => `prompt-${key}`)];
  const ui = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
  if (ids.some(id => !ui[id])) return;
  // The async draft restore may have populated the preview before this script loaded.
  let target = null, preparedInputs = "", activeJob = null, serial = 0;
  const available = !!Core?.fromFields && !!Core?.normalizeDraft && typeof globalThis.chrome?.runtime?.sendMessage === "function";
  const sourceFields = () => Object.fromEntries(fields.map(key => [key, ui[`prompt-${key}`].value]));
  const fingerprint = () => JSON.stringify(sourceFields());
  const previewDraft = () => ({ name: ui["profile-draft-name"].value, description: ui["profile-draft-description"].value });
  const current = () => !!target && preparedInputs === fingerprint();
  // Target discovery can expire or fail independently of the editable preview.
  // Keep that preview while its source fields are unchanged, including blank user edits.
  let previewInputs = ui["profile-preview"].hidden ? null : fingerprint();

  function message(text, error = false) {
    ui["profile-apply-status"].textContent = text;
    ui["profile-apply-status"].classList.toggle("error", error);
  }
  function errorMessage(error, fallback) {
    return typeof error?.message === "string" && error.message.length <= 400 ? error.message : fallback;
  }
  function nameLimit() { return Math.min(Core?.MAX_NAME_CHARS || 100, target?.nameMaxLength || 100); }
  function descriptionLimit() { return Math.min(Core?.MAX_DESCRIPTION_CHARS || 1000, target?.descriptionMaxLength || 1000); }
  function validatedDraft() {
    const draft = Core.normalizeDraft(previewDraft());
    if (draft.name.length > nameLimit()) throw new Error(`열린 프로필의 이름 한도는 ${nameLimit()}자입니다. 미리보기에서 정리해 주세요.`);
    if (draft.description.length > descriptionLimit()) throw new Error(`열린 프로필의 설명 한도는 ${descriptionLimit().toLocaleString("ko-KR")}자입니다. 미리보기에서 정리해 주세요.`);
    return draft;
  }
  function draftProblem() {
    if (!available) return "프로필 적용 모듈을 불러오지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.";
    try { validatedDraft(); return ""; } catch (error) { return errorMessage(error, "프로필 미리보기의 이름과 설명을 확인해 주세요."); }
  }
  function update() {
    const nameCount = ui["profile-draft-name"].value.trim().length;
    const descriptionCount = ui["profile-draft-description"].value.trim().length;
    ui["profile-draft-count"].textContent = `이름 ${nameCount.toLocaleString("ko-KR")} / ${nameLimit()}자 · 설명 ${descriptionCount.toLocaleString("ko-KR")} / ${descriptionLimit().toLocaleString("ko-KR")}자 · 빈 칸은 기존 입력 유지`;
    ui["profile-draft-count"].classList.toggle("error", nameCount > nameLimit() || descriptionCount > descriptionLimit());
    ui["profile-prepare"].disabled = !available || !!activeJob;
    ui["profile-apply"].disabled = !available || !!activeJob || !current() || !!draftProblem();
    ui["profile-draft-name"].disabled = !!activeJob;
    ui["profile-draft-description"].disabled = !!activeJob;
    ui["profile-preview"].setAttribute("aria-busy", String(!!activeJob));
  }
  function validTarget(value) {
    return value && typeof value === "object" && typeof value.token === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value.token)
      && Number.isSafeInteger(value.tabId) && value.tabId >= 0
      && typeof value.label === "string" && value.label.length <= 400
      && typeof value.name === "string" && value.name.length <= 1000
      && Number.isSafeInteger(value.descriptionChars) && value.descriptionChars >= 0 && value.descriptionChars <= 40000
      && Number.isSafeInteger(value.nameMaxLength) && value.nameMaxLength > 0 && value.nameMaxLength <= 40000
      && Number.isSafeInteger(value.descriptionMaxLength) && value.descriptionMaxLength > 0 && value.descriptionMaxLength <= 40000;
  }
  async function send(value) {
    let response;
    try { response = await chrome.runtime.sendMessage(value); }
    catch { throw new Error("확장과 연결하지 못했습니다. 확장을 새로고침했다면 생성 화면도 다시 열어 주세요."); }
    if (response?.ok !== true) throw new Error(typeof response?.error === "string" && response.error.length <= 400
      ? response.error : "열린 대화 프로필 편집창을 확인하지 못했습니다. 제타에서 프로필 편집창을 열고 다시 준비해 주세요.");
    return response;
  }

  ui["profile-prepare"].addEventListener("click", async () => {
    if (!available || activeJob) return;
    target = null; preparedInputs = "";
    const preservePreview = !ui["profile-preview"].hidden && previewInputs === fingerprint();
    let draft;
    try { draft = preservePreview ? previewDraft() : Core.fromFields(sourceFields()); }
    catch (error) {
      ui["profile-preview"].hidden = true;
      ui["profile-draft-name"].value = ""; ui["profile-draft-description"].value = "";
      previewInputs = null;
      ui["profile-target-info"].textContent = "";
      message(errorMessage(error, "‘내가 만들 캐릭터’의 작성 내용을 확인해 주세요."), true); update(); return;
    }
    const job = { id: ++serial, kind: "inspect", source: fingerprint() };
    activeJob = job;
    ui["profile-draft-name"].value = draft.name;
    ui["profile-draft-description"].value = draft.description;
    ui["profile-preview"].hidden = false;
    previewInputs = job.source;
    ui["profile-target-info"].textContent = "열린 대화 프로필 편집창을 확인하고 있습니다.";
    message("적용할 내용을 미리보기로 정리했습니다. 아직 제타 입력칸은 변경하지 않았습니다."); update();
    try {
      const result = await send({ type: "ZETA_PROFILE_EDITOR_INSPECT" });
      if (activeJob !== job || job.source !== fingerprint()) return;
      if (!validTarget(result.target)) throw new Error("프로필 편집창의 응답 형식을 확인하지 못했습니다. 다시 준비해 주세요.");
      target = { ...result.target }; preparedInputs = job.source;
      if (!preservePreview && !draft.name) ui["profile-draft-name"].value = target.name;
      ui["profile-target-info"].textContent = `${target.label} · 기존 이름: ${target.name || "비어 있음"} · 기존 설명 ${target.descriptionChars.toLocaleString("ko-KR")}자. 아래에서 작성한 칸의 기존 입력을 교체합니다.`;
      const problem = draftProblem();
      message(problem || "미리보기를 확인하거나 수정한 뒤 ‘제타 입력칸 교체’를 누르세요. 제타의 저장·선택 버튼은 직접 눌러야 합니다.", !!problem);
    } catch (error) {
      if (activeJob !== job) return;
      target = null; ui["profile-target-info"].textContent = "적용할 편집창을 확인하지 못했습니다.";
      message(errorMessage(error, "열린 프로필을 확인하지 못했습니다."), true);
    } finally {
      if (activeJob === job) activeJob = null;
      update();
      globalThis.ZetaCharacterPromptUI?.queueDraftSave?.();
    }
  });

  for (const key of fields) ui[`prompt-${key}`].addEventListener("input", () => {
    if (!target && !activeJob && !preparedInputs) return;
    target = null;
    if (activeJob?.kind === "inspect") activeJob = null;
    message(activeJob?.kind === "apply"
      ? "적용 요청 중 작성 내용이 바뀌었습니다. 진행 중인 요청은 클릭 당시의 미리보기를 사용합니다."
      : "작성 내용이 바뀌어 이전 적용 대상을 해제했습니다. ‘적용 대상 확인’를 다시 눌러 주세요.", true);
    update();
  });
  globalThis.ZetaCharacterProfileUI = Object.freeze({
    getDraft() { return { ...previewDraft(), visible: !ui["profile-preview"].hidden }; },
    isApplying() { return activeJob?.kind === "apply"; },
    refreshFromFields() {
      if (activeJob?.kind === "apply") return false;
      const draft = Core.fromFields(sourceFields());
      activeJob = null; target = null; preparedInputs = ""; previewInputs = fingerprint();
      ui["profile-draft-name"].value = draft.name;
      ui["profile-draft-description"].value = draft.description;
      ui["profile-preview"].hidden = false;
      ui["profile-target-info"].textContent = "재작성한 캐릭터로 갱신한 프로필 미리보기입니다.";
      message("역할·배경을 포함한 수정 내용을 반영했습니다. 확인한 뒤 ‘적용 대상 확인’를 눌러 적용 대상을 연결하세요.");
      update(); return true;
    },
    restoreDraft(value) {
      if (activeJob || !value || typeof value.name !== "string" || typeof value.description !== "string"
        || value.name.length > 40000 || value.description.length > 40000 || typeof value.visible !== "boolean") return false;
      target = null; preparedInputs = "";
      ui["profile-draft-name"].value = value.name;
      ui["profile-draft-description"].value = value.description;
      ui["profile-preview"].hidden = !value.visible;
      previewInputs = value.visible ? fingerprint() : null;
      ui["profile-target-info"].textContent = value.visible ? "보관한 프로필 미리보기입니다. 열린 제타 편집창은 다시 확인해야 합니다." : "";
      if (value.visible) message("이름·설명 편집 내용을 복원했습니다. ‘적용 대상 확인’를 누르면 이 내용을 유지한 채 적용 대상을 다시 확인합니다.");
      update();
      return true;
    }
  });
  for (const id of ["profile-draft-name", "profile-draft-description"]) ui[id].addEventListener("input", () => {
    update();
    if (current() && !activeJob) {
      const problem = draftProblem();
      message(problem || "미리보기를 수정했습니다. 적용 버튼을 누르면 작성한 칸을 교체하며, 빈 칸은 기존 입력을 유지합니다.", !!problem);
    }
  });
  ui["profile-apply"].addEventListener("click", async () => {
    if (!available || activeJob) return;
    if (!current()) { target = null; message("작성 내용이나 적용 대상이 바뀌었습니다. ‘적용 대상 확인’를 다시 눌러 주세요.", true); update(); return; }
    let draft;
    try { draft = validatedDraft(); }
    catch (error) { message(errorMessage(error, "프로필 미리보기를 확인해 주세요."), true); update(); return; }
    const job = { id: ++serial, kind: "apply", source: fingerprint(), token: target.token };
    activeJob = job; message("열린 프로필의 입력칸을 채우고 있습니다. 저장·선택 버튼은 누르지 않습니다."); update();
    try {
      const result = await send({ type: "ZETA_PROFILE_EDITOR_APPLY", token: job.token, draft });
      if (result.applied !== true || result.saved !== false) throw new Error("프로필 입력 결과를 확인하지 못했습니다. 제타 화면에서 확인한 뒤 다시 준비해 주세요.");
      message(job.source === fingerprint()
        ? "제타 프로필 입력칸에 채웠습니다. 저장·선택 버튼은 누르지 않았습니다. 제타에서 내용을 확인한 뒤 ‘이 프로필 선택하기’ 또는 저장 버튼을 직접 눌러 주세요."
        : "요청 당시 미리보기를 제타 입력칸에 채웠습니다. 그 뒤 바꾼 작성 내용은 적용하지 않았습니다. 제타에서 확인하고 필요하면 다시 준비해 주세요.");
    } catch (error) { message(errorMessage(error, "프로필 입력을 확인하지 못했습니다. 제타 화면을 확인해 주세요."), true); }
    finally { target = null; preparedInputs = ""; activeJob = null; update(); }
  });
  if (!available) message("프로필 적용 모듈을 불러오지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.", true);
  update();
})();
