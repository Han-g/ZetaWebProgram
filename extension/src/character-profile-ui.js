/* Explicit preview, open and fill. The destination's save/select button is never clicked. */
"use strict";
(function () {
  const Core = globalThis.ZetaCharacterProfileCore;
  const fields = ["target", "appearance"];
  const ids = ["profile-prepare", "profile-preview", "profile-target-info", "profile-draft-name", "profile-draft-description",
    "profile-confirmation", "profile-confirm-detail", "profile-confirm-write", "profile-confirm-cancel",
    "profile-draft-count", "profile-apply", "profile-apply-status", ...fields.map(key => `prompt-${key}`)];
  const ui = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
  if (ids.some(id => !ui[id])) return;
  // The async draft restore may have populated the preview before this script loaded.
  let target = null, preparedInputs = "", activeJob = null, serial = 0;
  const available = !!Core?.fromFields && !!Core?.normalizeDraft && typeof globalThis.chrome?.runtime?.sendMessage === "function";
  const sourceFields = () => Object.fromEntries(fields.map(key => [key, ui[`prompt-${key}`].value]));
  const validPlotId = value => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  function sourcePlotId() {
    const id = globalThis.ZetaCharacterPromptUI?.getSourcePlotId?.();
    return validPlotId(id) ? id : "";
  }
  const fingerprint = () => JSON.stringify([sourcePlotId(), sourceFields()]);
  const destinationRequest = type => {
    const id = sourcePlotId();
    return id ? { type, sourcePlotId: id } : { type };
  };
  function targetWarning(value) {
    const id = sourcePlotId();
    if (!id || !value.plotId) return "참고 자료와 같은 작품인지 확인할 수 없습니다.";
    return id === value.plotId ? "" : "참고 자료와 다른 작품의 편집창입니다.";
  }
  function destinationText(value) {
    const tab = value.tabIndex === undefined ? "탭 순서 확인 불가" : "왼쪽에서 " + (value.tabIndex + 1) + "번째 탭";
    return tab + " · 기존 이름 " + (value.name || "비어 있음") + " · 기존 설명 " + value.descriptionChars.toLocaleString("ko-KR") + "자";
  }
  const cleanDescription = value => Core?.stripImageOnlySections ? Core.stripImageOnlySections(value) : value;
  const previewDraft = () => ({ name: ui["profile-draft-name"].value, description: cleanDescription(ui["profile-draft-description"].value) });
  const current = () => !!target && preparedInputs === fingerprint();
  // Target discovery can expire or fail independently of the editable preview.
  // Keep that preview while its source fields are unchanged, including blank user edits.
  let previewInputs = ui["profile-preview"].hidden ? null : fingerprint();
  // A saved preview may predate the profile-only export scope. Preserve its
  // edited name and other sections while removing generated image instructions.
  ui["profile-draft-description"].value = cleanDescription(ui["profile-draft-description"].value);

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
    const previewCurrent = !ui["profile-preview"].hidden && previewInputs === fingerprint();
    let hasSource = false;
    try { hasSource = !!Core?.fromFields(sourceFields()); } catch { /* Blank templates are not a profile. */ }
    ui["profile-apply"].disabled = !available || !!activeJob || (previewCurrent ? !!draftProblem() : !hasSource);
    ui["profile-draft-name"].disabled = !!activeJob;
    ui["profile-draft-description"].disabled = !!activeJob;
    ui["profile-preview"].setAttribute("aria-busy", String(!!activeJob));
  }
  function validTarget(value) {
    return value && typeof value === "object" && typeof value.token === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(value.token)
      && Number.isSafeInteger(value.tabId) && value.tabId >= 0
      && (value.tabIndex === undefined || (Number.isSafeInteger(value.tabIndex) && value.tabIndex >= 0))
      && (value.plotId === undefined || validPlotId(value.plotId))
      && typeof value.label === "string" && value.label.length <= 400
      && typeof value.name === "string" && value.name.length <= 1000
      && Number.isSafeInteger(value.descriptionChars) && value.descriptionChars >= 0 && value.descriptionChars <= 40000
      && Number.isSafeInteger(value.nameMaxLength) && value.nameMaxLength > 0 && value.nameMaxLength <= 40000
      && Number.isSafeInteger(value.descriptionMaxLength) && value.descriptionMaxLength > 0 && value.descriptionMaxLength <= 40000;
  }
  const confirmation = ui["profile-confirmation"];
  function confirmWrite(job, warning) {
    job.phase = "confirming";
    message(warning + " 이 탭의 프로필에 입력할까요?", true);
    ui["profile-confirm-detail"].textContent = destinationText(target);
    confirmation.hidden = false;
    return new Promise(resolve => {
      job.answer = resolve;
      ui["profile-confirm-cancel"].focus?.();
    });
  }
  ui["profile-confirm-cancel"].addEventListener("click", () => activeJob?.answer?.(false));
  ui["profile-confirm-write"].addEventListener("click", () => activeJob?.answer?.(true));
  confirmation.addEventListener("keydown", event => {
    if (event.key === "Escape") activeJob?.answer?.(false);
  });
  async function send(value) {
    let response;
    try { response = await chrome.runtime.sendMessage(value); }
    catch { throw new Error("확장과 연결하지 못했습니다. 확장을 새로고침했다면 생성 화면도 다시 열어 주세요."); }
    if (response?.ok !== true) {
      const error = new Error(typeof response?.error === "string" && response.error.length <= 400
        ? response.error : "프로필 편집창을 확인하지 못했습니다. 적용할 제타 플롯이나 채팅 탭을 열고 다시 적용해 주세요.");
      error.code = response?.code;
      throw error;
    }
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
      const result = await send(destinationRequest("ZETA_PROFILE_EDITOR_INSPECT"));
      if (activeJob !== job || job.source !== fingerprint()) return;
      if (!validTarget(result.target)) throw new Error("프로필 편집창의 응답 형식을 확인하지 못했습니다. ‘적용 대상 확인’을 다시 눌러 주세요.");
      target = { ...result.target }; preparedInputs = job.source;
      const warning = targetWarning(target);
      if (!warning && !preservePreview && !draft.name) ui["profile-draft-name"].value = target.name;
      ui["profile-target-info"].textContent = `${target.label} · 기존 이름: ${target.name || "비어 있음"} · 기존 설명 ${target.descriptionChars.toLocaleString("ko-KR")}자. 아래에서 작성한 칸의 기존 입력을 교체합니다.`;
      const problem = draftProblem();
      message(problem || (warning ? warning + " ‘제타에 적용’을 누르면 입력 대상을 다시 확인합니다."
        : "미리보기를 확인하거나 수정한 뒤 ‘제타에 적용’을 누르세요. 제타의 저장·선택 버튼은 직접 눌러야 합니다."), !!(problem || warning));
    } catch (error) {
      if (activeJob !== job) return;
      target = null;
      ui["profile-target-info"].textContent = "";
      if (error?.code === "TARGET") {
        message("열린 편집창이 없습니다. 같은 Chrome 창에 제타를 열어 두고 ‘제타에 적용’을 누르면 편집창을 찾아 입력합니다.");
      } else message(errorMessage(error, "열린 프로필을 확인하지 못했습니다."), true);
    } finally {
      if (activeJob === job) activeJob = null;
      update();
      globalThis.ZetaCharacterPromptUI?.queueDraftSave?.();
    }
  });

  for (const key of fields) ui[`prompt-${key}`].addEventListener("input", () => {
    if (!target && !activeJob && !preparedInputs) { update(); return; }
    target = null;
    ui["profile-target-info"].textContent = "";
    if (activeJob?.kind === "inspect") activeJob = null;
    if (activeJob?.phase === "confirming") {
      activeJob.invalidated = true; activeJob.answer(false); return;
    }
    if (activeJob?.kind === "apply" && activeJob.phase === "opening") activeJob.invalidated = true;
    message(activeJob?.kind === "apply"
      ? activeJob.phase === "opening" ? "편집창을 여는 동안 작성 내용이 바뀌었습니다. 입력 반영을 중단합니다. 변경한 내용을 확인한 뒤 다시 적용해 주세요."
        : "적용 요청 중 작성 내용이 바뀌었습니다. 진행 중인 요청은 클릭 당시의 미리보기를 사용합니다."
      : "작성 내용이 바뀌어 이전 적용 대상을 해제했습니다. ‘제타에 적용’을 누르면 새 내용으로 편집창을 다시 연결합니다.", true);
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
      message("역할·배경·외형을 반영했습니다. ‘제타에 적용’을 누르면 편집창을 열고 입력합니다.");
      update(); return true;
    },
    restoreDraft(value) {
      if (activeJob || !value || typeof value.name !== "string" || typeof value.description !== "string"
        || value.name.length > 40000 || value.description.length > 40000 || typeof value.visible !== "boolean") return false;
      target = null; preparedInputs = "";
      ui["profile-draft-name"].value = value.name;
      ui["profile-draft-description"].value = cleanDescription(value.description);
      ui["profile-preview"].hidden = !value.visible;
      previewInputs = value.visible ? fingerprint() : null;
      ui["profile-target-info"].textContent = value.visible ? "보관한 프로필 미리보기입니다. 적용할 때 제타 편집창을 다시 연결합니다." : "";
      if (value.visible) message(`이름·설명 편집 내용을 복원했습니다.${value.description !== ui["profile-draft-description"].value ? " 이전 미리보기의 장면·구도와 유지 조건은 제외했습니다." : ""} ‘제타에 적용’을 누르면 이 내용을 입력합니다.`);
      update();
      return true;
    }
  });
  for (const id of ["profile-draft-name", "profile-draft-description"]) ui[id].addEventListener("input", () => {
    if (activeJob?.phase === "confirming") {
      activeJob.invalidated = true; activeJob.answer(false); return;
    }
    if (activeJob?.kind === "apply" && activeJob.phase === "opening") activeJob.invalidated = true;
    update();
    if (current() && !activeJob) {
      const problem = draftProblem();
      message(problem || "미리보기를 수정했습니다. 적용 버튼을 누르면 작성한 칸을 교체하며, 빈 칸은 기존 입력을 유지합니다.", !!problem);
    }
  });
  ui["profile-apply"].addEventListener("click", async () => {
    if (!available || activeJob) return;
    if (!current()) { target = null; preparedInputs = ""; ui["profile-target-info"].textContent = ""; }
    let draft;
    try {
      const preservePreview = !ui["profile-preview"].hidden && previewInputs === fingerprint();
      const next = preservePreview ? previewDraft() : Core.fromFields(sourceFields());
      ui["profile-draft-name"].value = next.name;
      ui["profile-draft-description"].value = next.description;
      ui["profile-preview"].hidden = false;
      previewInputs = fingerprint();
      draft = validatedDraft();
      globalThis.ZetaCharacterPromptUI?.queueDraftSave?.();
    }
    catch (error) { message(errorMessage(error, "프로필 미리보기를 확인해 주세요."), true); update(); return; }
    const job = { id: ++serial, kind: "apply", phase: target ? "filling" : "opening", source: fingerprint(),
      preview: JSON.stringify(previewDraft()), token: target?.token || null, invalidated: false };
    activeJob = job;
    message(target ? "열린 프로필을 확인하고 있습니다."
      : "제타에서 프로필 편집창을 열고 있습니다. 작품이 일치하는지 확인합니다."); update();
    try {
      if (!target) {
        const opened = await send(destinationRequest("ZETA_PROFILE_EDITOR_OPEN"));
        if (activeJob !== job || job.invalidated || job.source !== fingerprint() || job.preview !== JSON.stringify(previewDraft())) {
          throw new Error("편집창을 여는 동안 작성 내용이 바뀌어 입력하지 않았습니다. 변경한 내용을 확인한 뒤 다시 적용해 주세요.");
        }
        if (!validTarget(opened.target)) throw new Error("프로필 편집창의 응답 형식을 확인하지 못했습니다. 다시 적용해 주세요.");
        target = { ...opened.target }; preparedInputs = job.source; job.token = target.token;
        ui["profile-target-info"].textContent = `${target.label} · 기존 이름: ${target.name || "비어 있음"} · 기존 설명 ${target.descriptionChars.toLocaleString("ko-KR")}자`;
        draft = validatedDraft();
      }
      const warning = targetWarning(target);
      if (warning) {
        const accepted = await confirmWrite(job, warning);
        if (activeJob !== job || job.invalidated || job.source !== fingerprint() || job.preview !== JSON.stringify(previewDraft())) {
          throw new Error("확인하는 동안 자료나 미리보기가 바뀌어 입력하지 않았습니다. 대상을 다시 확인해 주세요.");
        }
        if (!accepted) {
          ui["profile-target-info"].textContent = "";
          message("취소했습니다. 제타 입력칸은 변경하지 않았습니다.");
          return;
        }
      }
      confirmation.hidden = true;
      job.phase = "filling";
      message("확인한 편집창에 입력하고 있습니다. 저장·선택 버튼은 누르지 않습니다.");
      const result = await send({ type: "ZETA_PROFILE_EDITOR_APPLY", token: job.token, draft, ...(warning ? { confirmed: true } : {}) });
      if (result.applied !== true || result.saved !== false) throw new Error("프로필 입력 결과를 확인하지 못했습니다. 제타 화면에서 확인한 뒤 ‘적용 대상 확인’을 다시 눌러 주세요.");
      message(job.source === fingerprint()
        ? "제타 프로필 입력칸에 채웠습니다. 저장·선택 버튼은 누르지 않았습니다. 제타에서 내용을 확인한 뒤 ‘이 프로필 선택하기’ 또는 저장 버튼을 직접 눌러 주세요."
        : "요청 당시 미리보기를 제타 입력칸에 채웠습니다. 그 뒤 바꾼 작성 내용은 적용하지 않았습니다. 제타에서 확인하고 필요하면 ‘제타에 적용’을 다시 눌러 주세요.");
    } catch (error) {
      ui["profile-target-info"].textContent = "";
      message(errorMessage(error, "프로필 입력을 확인하지 못했습니다. 제타 화면을 확인해 주세요."), true);
    }
    finally {
      confirmation.hidden = true; ui["profile-confirm-detail"].textContent = "";
      target = null; preparedInputs = ""; activeJob = null; update();
      if (job.answer) ui["profile-apply"].focus?.();
      globalThis.ZetaCharacterPromptUI?.queueDraftSave?.();
    }
  });
  if (!available) message("프로필 적용 모듈을 불러오지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.", true);
  update();
})();
