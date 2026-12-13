"use strict";
(function () {
  const Core = globalThis.ZetaImageSettingsCore;
  const Api = globalThis.ZetaImageApiCore;
  const RequestService = globalThis.ZetaImageRequestService;
  const ids = ["status", "settings-form", "provider", "model", "operation", "model-description", "operation-description",
    "save-settings", "reload-settings", "save-state", "discard-controls", "confirm-reload", "cancel-reload",
    "key-form", "key-provider", "key-state", "api-key", "toggle-key", "save-key", "delete-key",
    "permission-origin", "permission-state", "grant-permission", "verify-key", "verification-state",
    "generation-form", "image-prompt", "prompt-count", "reference-field", "reference-file", "reference-state",
    "reference-preview-wrap", "reference-preview", "clear-reference", "generation-summary", "send-target",
    "generate-image", "cancel-request", "generation-readiness", "image-result", "result-image", "result-metadata", "download-image",
    "profile-image-card", "profile-image-choice", "profile-image-status", "profile-image-preview-wrap", "profile-image-preview", "use-profile-image", "clear-profile-image", "copy-profile-image", "profile-copy-status",
    "profile-contact-choices", "profile-contact-count", "prepare-profile-contact", "copy-profile-contact", "profile-contact-status", "profile-contact-preview-wrap", "profile-contact-preview"];
  const ui = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
  let saved = null, draft = null, busy = false, permission = null, permissionEpoch = 0;
  let credentials = { google: { hasKey: false }, openai: { hasKey: false } };
  let verified = null, verificationEpoch = 0, activeJob = null, closed = false;
  let referenceImage = null, referenceName = "", referenceUrl = null, resultUrl = null;
  let referenceKind = null, referenceProfileUrl = null, profileImages = [], selectedProfile = null;
  let profileLoaded = null, profilePreviewUrl = null, profileJob = null, profileEpoch = 0, profileAutoUse = false;
  let profileModeRestore = null, profileOperationBusy = false, profileSaveFailed = false, manualFileJob = null;
  let profileClipboardPng = null, profileCopyJob = null;
  let contactSelection = new Set(), contactInputs = [], contactEpoch = 0, contactJob = null;
  let contactResult = null, contactPreviewUrl = null, contactCopyJob = null;
  let contactGallery = null;
  const maxContactImages = globalThis.ZetaProfileImageClipboard?.MAX_CONTACT_IMAGES || 9;

  function status(message, error = false) {
    ui.status.textContent = message;
    ui.status.classList.toggle("error", error);
  }

  if (!Core || !globalThis.chrome?.runtime?.sendMessage || !globalThis.chrome?.permissions) {
    status("설정 화면을 초기화하지 못했습니다. 확장을 새로고침하고 확장 아이콘에서 다시 열어 주세요.", true);
    return;
  }

  const copy = value => JSON.parse(JSON.stringify(value));
  const dirty = () => !!saved && JSON.stringify(draft) !== JSON.stringify(saved);
  const currentProvider = () => Core.getProvider(draft.providerId);
  const currentProfile = () => draft.profiles[draft.providerId];
  let imageService = null;
  try {
    if (Api && RequestService) imageService = RequestService.createService({ chromeApi: chrome, client: Api.createClient() });
  } catch { /* Keep local settings usable if image modules could not initialize. */ }

  function safeMessage(error, source = RequestService) {
    try {
      const value = source?.safeError(error);
      if (typeof value?.message === "string" && value.message.length <= 400) return value.message;
    } catch { /* Do not display raw exceptions from a request containing a credential. */ }
    return "요청을 처리하지 못했습니다. 설정과 네트워크 상태를 확인해 주세요.";
  }

  function invalidateVerification() {
    verified = null;
    verificationEpoch++;
    renderVerification();
  }

  function requestReady() {
    return !!draft && !!imageService && !dirty() && credentials[draft.providerId]?.hasKey === true
      && permission === true && !ui["api-key"].value.trim();
  }

  function promptBudget() {
    return Api.analyzePromptLength({ providerId: draft?.providerId, operation: draft ? currentProfile().operation : "generate",
      prompt: ui["image-prompt"].value });
  }

  function generationProblem() {
    if (!draft) return "설정을 먼저 불러와 주세요.";
    if (!imageService) return "이미지 모듈을 불러오지 못했습니다. 확장을 새로고침하고 설정 화면을 다시 열어 주세요.";
    if (dirty()) return "변경한 제공자·모델·작업 선택을 먼저 저장해 주세요.";
    if (ui["api-key"].value.trim()) return "입력 중인 키를 먼저 등록하거나 입력창을 비워 주세요.";
    if (!credentials[draft.providerId]?.hasKey) return "선택한 제공자의 API 키를 등록해 주세요.";
    if (permission !== true) return "선택한 제공자의 API 접속을 허용해 주세요.";
    if (profileAutoUse && (profileJob || !profileLoaded)) return "프로필 이미지를 불러오는 중이거나 불러오지 못했습니다. 다시 시도하거나 프로필 이미지 참조를 해제해 주세요.";
    if (profileAutoUse && (referenceKind !== "profile" || currentProfile().operation !== "reference")) return "프로필 이미지 참조 작업을 준비 중입니다. 선택 설정과 이미지 안내를 확인해 주세요.";
    const budget = promptBudget();
    if (budget.errorCode) return budget.errorMessage;
    if (currentProfile().operation !== "generate" && !referenceImage) return "참조·수정할 이미지 1장을 선택해 주세요.";
    return "아래 버튼을 누르면 표시된 제공자로 유료 요청을 1회 전송합니다.";
  }

  function generationReady() {
    return requestReady() && !promptBudget().errorCode
      && (!profileAutoUse || (!profileJob && !!profileLoaded && referenceKind === "profile" && currentProfile().operation === "reference"))
      && (currentProfile().operation === "generate" || referenceImage !== null);
  }

  function adoptCredentials(value) {
    for (const provider of Core.PROVIDERS) {
      credentials[provider.id] = { hasKey: value?.[provider.id]?.hasKey === true };
    }
  }

  async function request(type, data = {}) {
    let response;
    try { response = await chrome.runtime.sendMessage({ type, ...data }); }
    catch { throw new Error("확장과 연결하지 못했습니다. 확장을 새로고침했다면 이 설정 페이지도 다시 열어 주세요."); }
    if (!response?.ok) throw new Error(response?.error || "설정 요청을 처리하지 못했습니다.");
    return response;
  }

  function clearKeyInput() {
    ui["api-key"].value = "";
    ui["api-key"].type = "password";
    ui["toggle-key"].textContent = "표시";
    ui["toggle-key"].setAttribute("aria-pressed", "false");
    ui["toggle-key"].setAttribute("aria-label", "입력 중인 API 키 표시");
  }

  function updateControls() {
    const unavailable = busy || !draft;
    for (const id of ["provider", "model", "operation", "api-key", "toggle-key", "image-prompt", "reference-file"]) ui[id].disabled = unavailable;
    ui["reload-settings"].disabled = busy;
    ui["save-settings"].disabled = unavailable || !dirty();
    ui["save-key"].disabled = unavailable || !ui["api-key"].value.trim();
    ui["delete-key"].disabled = unavailable || !credentials[draft?.providerId]?.hasKey;
    ui["grant-permission"].disabled = unavailable || permission === true;
    ui["confirm-reload"].disabled = busy;
    ui["cancel-reload"].disabled = busy;
    ui["verify-key"].disabled = unavailable || !requestReady();
    ui["generate-image"].disabled = unavailable || !generationReady();
    ui["cancel-request"].disabled = !activeJob || activeJob.controller.signal.aborted;
    ui["clear-reference"].disabled = unavailable || !referenceImage;
    ui["profile-image-choice"].disabled = busy || !!profileCopyJob || !profileImages.length;
    // Copy is local and does not depend on credentials, provider readiness or API requests.
    ui["copy-profile-image"].disabled = closed || !profileClipboardPng || !!profileCopyJob || !!contactCopyJob;
    ui["copy-profile-image"].textContent = profileCopyJob ? "이미지 복사 중…" : "선택 이미지 복사";
    ui["use-profile-image"].disabled = unavailable || !selectedProfile || !!profileJob;
    ui["clear-profile-image"].disabled = unavailable || (!profileAutoUse && referenceKind !== "profile" && !profileJob);
    ui["use-profile-image"].textContent = referenceKind === "manual" ? "첨부 파일 대신 프로필 이미지 사용"
      : profileLoaded ? "프로필 이미지를 참조로 사용" : "프로필 이미지 불러오기";
    ui["settings-form"].setAttribute("aria-busy", String(busy));
    ui["key-form"].setAttribute("aria-busy", String(busy));
    ui["generation-form"].setAttribute("aria-busy", String(busy));
    ui["prepare-profile-contact"].disabled = closed || !contactSelection.size || !!contactJob || !!contactCopyJob;
    ui["prepare-profile-contact"].textContent = contactJob ? "이미지 합치는 중…" : "합친 이미지 준비";
    ui["copy-profile-contact"].disabled = closed || !contactResult || !!contactJob || !!contactCopyJob || !!profileCopyJob;
    ui["copy-profile-contact"].textContent = contactCopyJob ? "복사 중…" : "모아 복사";
    ui["profile-contact-count"].textContent = `선택 ${contactSelection.size} / ${maxContactImages}장`;
    for (const input of contactInputs) input.disabled = closed || !!contactCopyJob || (!input.checked && contactSelection.size >= maxContactImages);
    ui["generation-readiness"].textContent = activeJob ? (activeJob.kind === "verify" ? "선택한 모델의 정보를 조회하고 있습니다." : "이미지를 요청하고 있습니다. 이 탭을 열어 두세요.") : generationProblem();
    if (saved) ui["save-state"].textContent = dirty() ? "저장하지 않은 선택 변경이 있습니다." : "현재 선택은 저장된 설정과 같습니다.";
  }

  function setBusy(value) {
    busy = value; updateControls();
    if (!value) Promise.resolve().then(flushProfileWork);
  }

  function fillSelect(select, choices, value) {
    select.replaceChildren();
    for (const choice of choices) {
      const option = document.createElement("option");
      option.value = choice.id;
      option.textContent = choice.label;
      select.append(option);
    }
    select.value = value;
  }

  function renderCredentials() {
    if (!draft) return;
    const registered = credentials[draft.providerId]?.hasKey === true;
    ui["key-provider"].textContent = currentProvider().label;
    ui["key-state"].textContent = registered ? (verified ? "키 등록됨 · 모델 조회 확인됨" : "키 등록됨 · 인증 미검증") : "등록된 키 없음";
    ui["key-state"].classList.toggle("registered", registered);
    ui["save-key"].textContent = registered ? "입력한 키로 교체" : "키 등록";
    updateControls();
  }

  function renderVerification() {
    ui["verification-state"].textContent = verified
      ? `${Core.getModel(verified.providerId, verified.modelId).label} 모델 정보 조회에 성공했습니다. 이미지 생성 권한이나 결제 가능 상태까지 확인한 것은 아닙니다.`
      : "저장한 모델의 정보 조회로 키를 확인합니다. 조회 성공이 이미지 생성 권한이나 결제 가능 상태를 보장하지는 않습니다.";
    if (draft) renderCredentials();
  }

  function renderGeneration() {
    if (Api?.analyzePromptLength) {
      const budget = promptBudget();
      ui["prompt-count"].textContent = `${budget.totalChars.toLocaleString("ko-KR")} / 권장 ${budget.limit.toLocaleString("ko-KR")}자`
        + (budget.excessChars ? ` · ${budget.excessChars.toLocaleString("ko-KR")}자 초과 · 내용은 유지됩니다.` : "");
      ui["prompt-count"].classList.toggle("error", !budget.withinLimit);
    }
    if (!draft) return;
    const provider = currentProvider(), profile = currentProfile(), model = Core.getModel(provider.id, profile.modelId);
    const operation = Core.OPERATIONS.find(item => item.id === profile.operation);
    ui["reference-field"].hidden = profile.operation === "generate";
    ui["generation-summary"].textContent = `${provider.label} · ${model.label} · ${operation.label} · 이미지 1장 · 1:1`;
    ui["send-target"].textContent = profile.operation === "generate"
      ? `전송 대상: 위의 요청문. ${provider.label}로 전송하며, 선택해 둔 이미지가 있어도 새 이미지 생성에는 보내지 않습니다.`
      : `전송 대상: 위의 요청문과 ${referenceImage ? `선택한 이미지 ‘${referenceName}’` : "선택할 참조 이미지 1장"}. ${provider.label}로 전송합니다.`;
    updateControls();
  }

  function renderPermission() {
    if (!draft) return;
    ui["permission-origin"].textContent = currentProvider().origin;
    ui["permission-state"].textContent = permission === true ? "접속 권한이 허용되어 있습니다. 인증 상태는 위의 인증 확인 항목에서 확인하세요."
      : permission === false ? "이 제공자의 API 접속 권한이 아직 없습니다."
      : "접속 권한을 확인하고 있습니다.";
    ui["grant-permission"].textContent = permission === true ? "접속 권한 허용됨" : "선택한 제공자 접속 허용";
    updateControls();
  }

  async function refreshPermission() {
    if (!draft) return;
    const provider = currentProvider(), epoch = ++permissionEpoch;
    permission = null;
    renderPermission();
    try {
      const allowed = await chrome.permissions.contains({ origins: [provider.origin] });
      if (epoch !== permissionEpoch || draft.providerId !== provider.id) return;
      permission = allowed === true;
      if (!permission && verified) invalidateVerification();
      renderPermission();
    } catch {
      if (epoch !== permissionEpoch || draft.providerId !== provider.id) return;
      permission = null;
      ui["permission-state"].textContent = "접속 권한을 확인하지 못했습니다. 확장 상태를 확인하거나 접속 허용을 다시 눌러 주세요.";
      updateControls();
    }
  }

  function renderSelection() {
    const provider = currentProvider(), profile = currentProfile();
    const model = Core.getModel(provider.id, profile.modelId);
    fillSelect(ui.provider, Core.PROVIDERS, provider.id);
    fillSelect(ui.model, provider.models, model.id);
    fillSelect(ui.operation, Core.OPERATIONS.filter(operation => model.operations.includes(operation.id)), profile.operation);
    ui["model-description"].textContent = model.description;
    ui["operation-description"].textContent = Core.OPERATIONS.find(operation => operation.id === profile.operation)?.description || "";
    renderCredentials();
    renderGeneration();
    updateControls();
  }

  async function loadSettings() {
    if (busy) return;
    setBusy(true);
    status("저장된 설정을 불러오고 있습니다.");
    try {
      const response = await request("ZETA_IMAGE_SETTINGS_GET");
      saved = Core.normalizeSettings(response.settings);
      draft = copy(saved);
      profileSaveFailed = false;
      adoptCredentials(response.credentials);
      invalidateVerification();
      clearKeyInput();
      ui["discard-controls"].hidden = true;
      renderSelection();
      await refreshPermission();
      status("저장된 설정을 불러왔습니다. 키 등록과 접속 허용은 별도로 처리됩니다.");
    } catch (error) { status(error.message, true); }
    finally { setBusy(false); }
  }

  ui.provider.addEventListener("change", () => {
    if (busy || !draft) return;
    clearKeyInput();
    invalidateVerification();
    draft.providerId = ui.provider.value;
    ui["discard-controls"].hidden = true;
    renderSelection();
    refreshPermission();
    status("제공자를 변경했습니다. 선택 설정을 저장하면 다음에 다시 사용할 수 있습니다.");
    flushProfileWork();
  });

  ui.model.addEventListener("change", () => {
    if (busy || !draft) return;
    const model = Core.getModel(draft.providerId, ui.model.value);
    invalidateVerification();
    const profile = currentProfile();
    profile.modelId = model.id;
    if (!model.operations.includes(profile.operation)) profile.operation = model.operations[0];
    ui["discard-controls"].hidden = true;
    renderSelection();
    flushProfileWork();
  });

  ui.operation.addEventListener("change", () => {
    if (busy || !draft) return;
    currentProfile().operation = ui.operation.value;
    profileModeRestore = null;
    profileSaveFailed = false;
    if (profileAutoUse && ui.operation.value !== "reference") {
      profileAutoUse = false;
      profileStatus("작업 종류를 직접 바꿨습니다. 프로필 사진은 새 이미지 생성에 자동 첨부되지 않습니다. 다시 사용하려면 아래 버튼을 누르세요.");
    }
    ui["discard-controls"].hidden = true;
    renderSelection();
  });

  ui["settings-form"].addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !draft || !dirty()) return;
    setBusy(true);
    try {
      const response = await request("ZETA_IMAGE_SETTINGS_SAVE", { settings: copy(draft), expectedRevision: saved.revision });
      saved = Core.normalizeSettings(response.settings);
      draft = copy(saved);
      adoptCredentials(response.credentials);
      ui["discard-controls"].hidden = true;
      renderSelection();
      status("제공자·모델·작업 선택을 저장했습니다. 키와 접속 권한의 상태는 오른쪽에서 확인하세요.");
    } catch (error) {
      status(`${error.message} 현재 선택은 유지했습니다. 필요한 경우 ‘저장된 설정 불러오기’를 사용하세요.`, true);
    } finally { setBusy(false); }
  });

  ui["reload-settings"].addEventListener("click", () => {
    if (busy) return;
    if (dirty() || ui["api-key"].value) {
      ui["discard-controls"].hidden = false;
      ui["confirm-reload"].focus();
      return;
    }
    loadSettings();
  });
  ui["confirm-reload"].addEventListener("click", () => loadSettings());
  ui["cancel-reload"].addEventListener("click", () => {
    ui["discard-controls"].hidden = true;
    ui["reload-settings"].focus();
  });

  ui["api-key"].addEventListener("input", () => {
    ui["discard-controls"].hidden = true;
    invalidateVerification();
    updateControls();
  });
  ui["toggle-key"].addEventListener("click", () => {
    if (busy || !draft) return;
    const reveal = ui["api-key"].type === "password";
    ui["api-key"].type = reveal ? "text" : "password";
    ui["toggle-key"].textContent = reveal ? "숨기기" : "표시";
    ui["toggle-key"].setAttribute("aria-pressed", String(reveal));
    ui["toggle-key"].setAttribute("aria-label", reveal ? "입력 중인 API 키 숨기기" : "입력 중인 API 키 표시");
  });

  ui["key-form"].addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || !draft || !ui["api-key"].value.trim()) return;
    const providerId = draft.providerId;
    setBusy(true);
    try {
      const response = await request("ZETA_IMAGE_KEY_SET", { providerId, apiKey: ui["api-key"].value });
      clearKeyInput();
      invalidateVerification();
      adoptCredentials(response.credentials);
      renderCredentials();
      status(`${Core.getProvider(providerId).label} 키를 이번 세션에 등록했습니다. API 인증은 아직 검증하지 않았습니다.`);
    } catch {
      // Do not echo a key-related exception or request payload into the page.
      status("키를 저장하지 못했습니다. 키에 공백·줄바꿈이 없는지 확인하고 다시 시도하세요. 확장을 재로드했다면 설정 페이지도 다시 열어 주세요.", true);
    } finally { setBusy(false); }
  });

  ui["delete-key"].addEventListener("click", async () => {
    if (busy || !draft) return;
    const providerId = draft.providerId;
    setBusy(true);
    try {
      const response = await request("ZETA_IMAGE_KEY_DELETE", { providerId });
      clearKeyInput();
      invalidateVerification();
      adoptCredentials(response.credentials);
      renderCredentials();
      status(`${Core.getProvider(providerId).label}에 등록한 키를 삭제했습니다. 다른 제공자의 키와 모델 선택은 유지됩니다.`);
    } catch { status("키를 삭제하지 못했습니다. 확장 상태를 확인하고 다시 시도하세요.", true); }
    finally { setBusy(false); }
  });

  ui["grant-permission"].addEventListener("click", () => {
    if (busy || !draft) return;
    const provider = currentProvider();
    let permissionRequest;
    try {
      // Start directly in the click handler, before any await, to preserve the user gesture.
      permissionRequest = chrome.permissions.request({ origins: [provider.origin] });
    } catch {
      status("접속 권한을 요청하지 못했습니다. 확장을 새로고침하고 다시 열어 주세요.", true);
      return;
    }
    setBusy(true);
    Promise.resolve(permissionRequest).then(async granted => {
      await refreshPermission();
      status(granted ? `${provider.label} API 도메인 접속을 허용했습니다. 외부 요청은 실행하지 않았습니다.`
        : "접속 권한이 허용되지 않았습니다. 저장된 설정과 키는 유지됩니다.");
    }).catch(() => {
      status("접속 권한을 요청하지 못했습니다. 확장 상태를 확인하고 다시 시도하세요.", true);
    }).finally(() => setBusy(false));
  });

  function selectionSnapshot() {
    const profile = currentProfile();
    return { expectedRevision: saved.revision, providerId: draft.providerId, modelId: profile.modelId, operation: profile.operation };
  }

  async function runImageRequest(kind, payload) {
    if (busy || !imageService || closed) return;
    const job = { kind, controller: new AbortController(), verificationEpoch };
    activeJob = job;
    setBusy(true);
    // Request inputs were snapshotted before the await.
    status(kind === "verify" ? "선택한 모델의 정보를 조회하고 있습니다." : "이미지 생성 요청을 전송합니다. 이 탭을 열어 두세요.");
    try {
      const result = await imageService[kind]({ ...payload, signal: job.controller.signal });
      if (closed || activeJob !== job || job.controller.signal.aborted) return;
      if (kind === "verify") {
        if (job.verificationEpoch !== verificationEpoch) {
          status("키 또는 설정이 변경되어 확인 결과를 적용하지 않았습니다. 다시 인증을 확인해 주세요.");
          return;
        }
        verified = { providerId: result.providerId, modelId: result.modelId, verifiedAt: result.verifiedAt };
        renderVerification();
        status("키로 선택한 모델의 정보를 조회했습니다. 실제 이미지 생성 권한과 결제 상태는 생성 요청에서 별도로 확인됩니다.");
      } else {
        showImageResult(result);
        status("이미지 1장을 받았습니다. 결과를 확인하고 다운로드하세요.");
      }
    } catch (error) {
      if (closed || activeJob !== job) return;
      if (job.controller.signal.aborted) {
        status("응답 대기를 취소했습니다. 서버에서 이미 처리되었을 수 있어 요금 취소는 보장되지 않습니다. 자동 재시도하지 않습니다.");
      } else {
        if (kind === "verify") invalidateVerification();
        status(safeMessage(error), true);
      }
    } finally {
      if (activeJob === job) {
        activeJob = null;
        if (!closed) setBusy(false);
      }
    }
  }

  ui["verify-key"].addEventListener("click", () => {
    if (busy || !requestReady()) return;
    invalidateVerification();
    const { expectedRevision, providerId, modelId } = selectionSnapshot();
    runImageRequest("verify", { expectedRevision, providerId, modelId });
  });

  ui["image-prompt"].addEventListener("input", () => {
    if (!busy) renderGeneration();
  });

  function imageBlobUrl(image) {
    const normalized = Api.normalizeImage(image, Api.MAX_OUTPUT_BYTES);
    const binary = atob(normalized.dataBase64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return URL.createObjectURL(new Blob([bytes], { type: normalized.mimeType }));
  }

  function profileStatus(text, error = false) {
    ui["profile-image-status"].textContent = text;
    ui["profile-image-status"].classList.toggle("error", error);
  }
  function abortProfileRead() {
    profileEpoch++;
    profileJob?.controller.abort(); profileJob = null;
  }
  function releaseProfilePreview() {
    if (profilePreviewUrl) URL.revokeObjectURL(profilePreviewUrl);
    profilePreviewUrl = null; profileLoaded = null;
    profileClipboardPng = null;
    copyStatus("");
    ui["profile-image-preview"].removeAttribute("src");
    ui["profile-image-preview-wrap"].hidden = true;
  }
  function copyStatus(text, error = false) {
    ui["profile-copy-status"].textContent = text;
    ui["profile-copy-status"].classList.toggle("error", error);
  }
  async function prepareProfileClipboard(image, meta, epoch) {
    copyStatus("붙여넣을 PNG 이미지를 준비하고 있습니다.");
    try {
      if (!globalThis.ZetaProfileImageClipboard?.preparePng) throw new Error("missing clipboard module");
      const png = await globalThis.ZetaProfileImageClipboard.preparePng(image);
      if (closed || epoch !== profileEpoch || selectedProfile?.url !== meta.url || profileLoaded !== image) return;
      profileClipboardPng = png;
      copyStatus("이미지 복사 준비 완료 · 버튼을 누른 뒤 외부 AI 입력창에 Ctrl+V로 붙여넣으세요.");
    } catch (error) {
      if (closed || epoch !== profileEpoch || profileLoaded !== image) return;
      const detail = globalThis.ZetaProfileImageClipboard?.safeError?.(error)?.message;
      copyStatus(detail || "복사용 이미지를 준비하지 못했습니다. 다른 사진을 선택한 뒤 다시 선택해 주세요.", true);
    } finally {
      if (!closed && epoch === profileEpoch) updateControls();
    }
  }
  ui["copy-profile-image"].addEventListener("click", async () => {
    if (closed || !profileClipboardPng || profileCopyJob || contactCopyJob) return;
    const job = { epoch: profileEpoch, label: selectedProfile?.label || "선택 이미지" };
    profileCopyJob = job;
    updateControls();
    try {
      // Call write immediately within the user gesture; conversion was completed beforehand.
      await globalThis.ZetaProfileImageClipboard.writePng(profileClipboardPng);
      if (!closed && job.epoch === profileEpoch) copyStatus(`‘${job.label}’ 이미지를 복사했습니다. 외부 AI 입력창에 Ctrl+V로 붙여넣은 다음 프롬프트를 복사하세요.`);
    } catch (error) {
      if (!closed && job.epoch === profileEpoch) {
        const detail = globalThis.ZetaProfileImageClipboard?.safeError?.(error)?.message;
        copyStatus(detail || "이미지를 복사하지 못했습니다. 이 창을 활성화한 뒤 ‘선택 이미지 복사’를 다시 눌러 주세요.", true);
      }
    } finally {
      if (profileCopyJob === job) profileCopyJob = null;
      if (!closed) updateControls();
    }
  });
  function contactStatus(text, error = false) {
    ui["profile-contact-status"].textContent = text;
    ui["profile-contact-status"].classList.toggle("error", error);
  }
  function invalidateContact() {
    contactEpoch++;
    contactJob?.controller.abort(); contactJob = null;
    contactResult = null;
    if (contactPreviewUrl) URL.revokeObjectURL(contactPreviewUrl);
    contactPreviewUrl = null;
    ui["profile-contact-preview"].removeAttribute("src");
    ui["profile-contact-preview-wrap"].hidden = true;
  }
  function renderContactChoices() {
    invalidateContact();
    contactGallery?.dispose(); contactGallery = null;
    contactSelection = new Set(); contactInputs = [];
    ui["profile-contact-choices"].replaceChildren();
    if (globalThis.ZetaProfileImageThumbnails?.createGallery) {
      contactGallery = globalThis.ZetaProfileImageThumbnails.createGallery({ container: ui["profile-contact-choices"] });
    }
    profileImages.forEach((meta, index) => {
      const card = document.createElement("article"), label = document.createElement("label"), input = document.createElement("input"), text = document.createElement("span");
      const preview = document.createElement("span"), image = document.createElement("img"), thumbStatus = document.createElement("span"), retry = document.createElement("button");
      card.className = "profile-contact-choice";
      preview.className = "profile-contact-thumbnail";
      image.alt = `${meta.label} 미리보기`; image.hidden = true;
      thumbStatus.className = "profile-contact-thumbnail-status";
      thumbStatus.textContent = "미리보기 대기";
      retry.type = "button"; retry.className = "text-button profile-contact-retry";
      retry.textContent = "미리보기 다시 불러오기"; retry.hidden = true;
      retry.setAttribute("aria-label", `${meta.label} 미리보기 다시 불러오기`);
      preview.append(image, thumbStatus);
      input.type = "checkbox"; input.value = String(index); input.checked = false;
      input.setAttribute("aria-label", `${index + 1}. ${meta.label}`);
      text.textContent = `${index + 1}. ${meta.label}`;
      text.className = "profile-contact-label";
      input.addEventListener("change", () => {
        if (closed || contactCopyJob) { input.checked = contactSelection.has(index); return; }
        if (input.checked && contactSelection.size >= maxContactImages) {
          input.checked = false;
          contactStatus(`최대 ${maxContactImages}장까지 선택할 수 있습니다. 선택한 사진을 해제한 뒤 다른 사진을 선택하세요.`, true);
          updateControls(); return;
        }
        if (input.checked) contactSelection.add(index); else contactSelection.delete(index);
        card.classList.toggle("selected", input.checked);
        invalidateContact();
        contactStatus(contactSelection.size ? "선택한 사진으로 ‘합친 이미지 준비’를 눌러 미리보기를 확인하세요." : "모아 복사할 이미지를 선택하세요.");
        updateControls();
      });
      contactInputs.push(input); label.append(input, preview, text); card.append(label, retry);
      ui["profile-contact-choices"].append(card);
      if (contactGallery) contactGallery.attach(meta, { card, image, status: thumbStatus, retry });
      else thumbStatus.textContent = "미리보기를 사용할 수 없습니다. 설정 화면을 다시 열어 주세요.";
    });
    contactStatus("모아 복사할 이미지를 선택하세요.");
  }
  ui["prepare-profile-contact"].addEventListener("click", async () => {
    if (closed || !contactSelection.size || contactJob || contactCopyJob) return;
    invalidateContact();
    const metas = [...contactSelection].sort((a, b) => a - b).map(index => ({ ...profileImages[index] }));
    const job = { epoch: contactEpoch, controller: new AbortController() }; contactJob = job;
    const current = () => !closed && contactJob === job && contactEpoch === job.epoch && !job.controller.signal.aborted;
    const images = [];
    updateControls();
    try {
      for (const [index, meta] of metas.entries()) {
        contactStatus(`사진 ${index + 1} / ${metas.length}장 불러오는 중…`);
        let loaded;
        try {
          loaded = selectedProfile?.url === meta.url && profileLoaded ? profileLoaded
            : await globalThis.ZetaProfileImageLoader.load(meta, { signal: job.controller.signal });
        } catch {
          if (current()) contactStatus(`‘${meta.label}’ 사진을 불러오지 못했습니다. 일부 사진을 제외한 합성본은 만들지 않았습니다. 다시 준비하거나 선택을 바꿔 주세요.`, true);
          return;
        }
        if (!current()) return;
        images.push(loaded);
      }
      contactStatus(`${images.length}장을 비율에 맞게 합치고 있습니다…`);
      const result = await globalThis.ZetaProfileImageClipboard.prepareContactSheet(images);
      if (!current()) return;
      contactPreviewUrl = URL.createObjectURL(result.blob);
      contactResult = result;
      ui["profile-contact-preview"].src = contactPreviewUrl;
      ui["profile-contact-preview-wrap"].hidden = false;
      contactStatus(`${result.count}장 합치기 완료 · ${result.width} × ${result.height} 픽셀 · 미리보기를 확인하고 ‘모아 복사’를 누르세요.`);
    } catch (error) {
      if (current()) contactStatus(globalThis.ZetaProfileImageClipboard?.safeError?.(error)?.message || "이미지를 합치지 못했습니다. 다시 준비해 주세요.", true);
    } finally {
      images.length = 0;
      if (contactJob === job) contactJob = null;
      if (!closed && contactEpoch === job.epoch) updateControls();
    }
  });
  ui["copy-profile-contact"].addEventListener("click", async () => {
    if (closed || !contactResult || contactJob || contactCopyJob || profileCopyJob) return;
    const job = { epoch: contactEpoch, count: contactResult.count }; contactCopyJob = job;
    updateControls();
    try {
      // The PNG is ready before this gesture, just like the single-image copy path.
      await globalThis.ZetaProfileImageClipboard.writePng(contactResult.blob);
      if (!closed && contactEpoch === job.epoch) contactStatus(`${job.count}장을 모은 이미지 1장을 복사했습니다. 외부 AI에 Ctrl+V로 붙여넣은 다음 프롬프트를 복사하세요.`);
    } catch (error) {
      if (!closed && contactEpoch === job.epoch) contactStatus(globalThis.ZetaProfileImageClipboard?.safeError?.(error)?.message || "합친 이미지를 복사하지 못했습니다. 다시 눌러 주세요.", true);
    } finally {
      if (contactCopyJob === job) contactCopyJob = null;
      if (!closed) updateControls();
    }
  });
  function installProfileReference() {
    if (!profileAutoUse || !profileLoaded || busy || !draft || referenceKind === "manual") return;
    if (referenceKind === "profile" && referenceProfileUrl === selectedProfile?.url) return;
    clearReference();
    referenceImage = { mimeType: profileLoaded.mimeType, dataBase64: profileLoaded.dataBase64 };
    referenceName = selectedProfile.label;
    referenceKind = "profile"; referenceProfileUrl = selectedProfile.url;
    referenceUrl = imageBlobUrl(referenceImage);
    ui["reference-preview"].src = referenceUrl;
    ui["reference-preview-wrap"].hidden = false;
    ui["reference-state"].textContent = `${referenceName} · 프로필에서 자동으로 불러온 이미지 · 아직 전송하지 않았습니다.`;
    renderGeneration();
  }
  async function flushProfileWork() {
    if (closed || busy || !draft || profileOperationBusy) return;
    installProfileReference();
    const profile = currentProfile(), model = Core.getModel(draft.providerId, profile.modelId);
    let desired = null, restoring = false;
    if (profileAutoUse && referenceKind === "profile") {
      if (!model.operations.includes("reference")) {
        profileStatus("선택한 모델은 참조 이미지 생성을 지원하지 않습니다. 다른 모델을 선택하거나 프로필 이미지 참조를 해제해 주세요.", true);
        updateControls(); return;
      }
      if (profile.operation !== "reference") {
        profileModeRestore = { providerId: draft.providerId, modelId: profile.modelId, operation: profile.operation };
        desired = "reference";
      } else {
        if (profileSaveFailed && dirty()) { updateControls(); return; }
        profileStatus(`‘${referenceName}’을 참조로 사용합니다. 이미지 생성 시 사진과 요청문이 함께 전달됩니다.${dirty() ? " 변경한 제공자·모델 선택은 먼저 저장해 주세요." : ""}`);
        updateControls(); return;
      }
    } else if (!profileAutoUse && profileModeRestore) {
      const previous = profileModeRestore;
      profileModeRestore = null;
      if (previous.providerId === draft.providerId && previous.modelId === profile.modelId
        && profile.operation === "reference" && model.operations.includes(previous.operation)) {
        desired = previous.operation; restoring = true;
      }
    }
    if (!desired) { updateControls(); return; }
    const hadDraft = dirty();
    profile.operation = desired;
    renderSelection();
    if (hadDraft) {
      profileStatus(restoring ? "프로필 이미지 참조를 해제했습니다. 변경한 선택 설정은 직접 저장해 주세요."
        : "프로필 이미지를 참조로 연결했습니다. 편집 중인 제공자·모델 선택을 보존했으므로 ‘선택 설정 저장’을 눌러 주세요.");
      return;
    }
    // Only the operation changes. Existing provider/model drafts are never auto-saved.
    const saveEpoch = profileEpoch;
    profileOperationBusy = true; setBusy(true);
    try {
      const response = await request("ZETA_IMAGE_SETTINGS_SAVE", { settings: copy(draft), expectedRevision: saved.revision });
      if (closed) return;
      saved = Core.normalizeSettings(response.settings); draft = copy(saved);
      profileSaveFailed = false;
      adoptCredentials(response.credentials); renderSelection();
      if (saveEpoch !== profileEpoch) return;
      profileStatus(restoring ? "프로필 이미지 참조를 해제하고 이전 작업 종류로 돌아갔습니다."
        : `‘${referenceName}’을 참조로 연결하고 작업 종류를 참조 이미지 생성으로 저장했습니다. 생성 버튼을 누를 때 사진이 함께 전달됩니다.`);
    } catch {
      if (saveEpoch !== profileEpoch) return;
      profileSaveFailed = true;
      if (!closed) profileStatus("프로필 사진은 준비됐지만 작업 종류를 저장하지 못했습니다. 현재 선택을 확인하고 ‘선택 설정 저장’을 눌러 주세요.", true);
    } finally {
      profileOperationBusy = false;
      if (!closed) setBusy(false);
    }
  }
  async function readSelectedProfile() {
    abortProfileRead(); releaseProfilePreview();
    if (referenceKind === "profile") clearReference();
    if (!selectedProfile || closed) { updateControls(); return; }
    const meta = { ...selectedProfile }, epoch = profileEpoch;
    const job = { controller: new AbortController() }; profileJob = job;
    profileStatus(`‘${meta.label}’을 불러오고 있습니다. 이미지 API에는 아직 전송하지 않습니다.`);
    updateControls();
    try {
      if (!globalThis.ZetaProfileImageLoader?.load) throw new Error("missing image loader");
      const loaded = await globalThis.ZetaProfileImageLoader.load(meta, { signal: job.controller.signal });
      if (closed || epoch !== profileEpoch || job.controller.signal.aborted || selectedProfile?.url !== meta.url) return;
      const normalized = Api.normalizeImage(loaded);
      profileLoaded = { ...normalized };
      profilePreviewUrl = imageBlobUrl(normalized);
      ui["profile-image-preview"].src = profilePreviewUrl;
      ui["profile-image-preview-wrap"].hidden = false;
      prepareProfileClipboard(profileLoaded, meta, epoch);
      if (referenceKind === "manual") {
        profileAutoUse = false;
        profileStatus("프로필 사진을 불러왔습니다. 직접 첨부한 파일은 유지했습니다. 교체하려면 ‘첨부 파일 대신 프로필 이미지 사용’을 누르세요.");
      } else if (!profileAutoUse) profileStatus("프로필 사진을 불러왔습니다. 참조로 사용하려면 아래 버튼을 누르세요.");
      else profileStatus("프로필 사진을 불러왔습니다. 참조 작업을 준비하고 있습니다.");
    } catch (error) {
      if (closed || epoch !== profileEpoch || job.controller.signal.aborted) return;
      const detail = globalThis.ZetaProfileImageLoader?.safeError?.(error)?.message;
      profileStatus(typeof detail === "string" && detail.length <= 400 ? detail : "프로필 이미지를 불러오지 못했습니다. 다시 시도하거나 파일을 직접 첨부해 주세요.", true);
    } finally {
      if (profileJob === job) profileJob = null;
      if (!closed && epoch === profileEpoch) { updateControls(); flushProfileWork(); }
    }
  }
  function resetPlotImages() {
    // Only jobs tied to the previous plot lose ownership. Verification and
    // settings operations may still own the busy state and must finish normally.
    if (activeJob?.kind === "generate") {
      activeJob.controller.abort();
      activeJob = null;
      setBusy(false);
      status("이전 작품의 이미지 응답 대기를 중단했습니다. 이미 처리된 요청의 요금은 취소되지 않을 수 있습니다.");
    } else if (manualFileJob) {
      manualFileJob = null;
      setBusy(false);
    } else if (!busy && (resultUrl || referenceImage)) {
      status("이전 작품의 이미지와 요청문을 비웠습니다.");
    }
    ui["image-prompt"].value = "";
    clearReference();
    profileStatus("");
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = null;
    ui["result-image"].removeAttribute("src");
    ui["download-image"].removeAttribute("href");
    ui["download-image"].removeAttribute("download");
    ui["result-metadata"].textContent = "";
    ui["image-result"].hidden = true;
  }
  function importProfileImages(images, defaultUrl, { load = true, newPlot = false } = {}) {
    abortProfileRead(); releaseProfilePreview();
    if (newPlot) resetPlotImages();
    else if (referenceKind === "profile") clearReference();
    profileImages = (Array.isArray(images) ? images.slice(0, 40) : []).filter(meta => meta && typeof meta.url === "string"
      && typeof meta.sourceUrl === "string" && typeof meta.label === "string" && meta.url.length <= 2048 && meta.label.length <= 100)
      .map(meta => ({ url: meta.url, sourceUrl: meta.sourceUrl, label: meta.label }))
      .filter((meta, index, all) => all.findIndex(item => item.url === meta.url) === index);
    selectedProfile = profileImages.find(meta => meta.url === defaultUrl) || profileImages[0] || null;
    renderContactChoices();
    profileAutoUse = load && !!selectedProfile && referenceKind !== "manual";
    profileSaveFailed = false;
    ui["profile-image-card"].hidden = !selectedProfile;
    fillSelect(ui["profile-image-choice"], profileImages.map((meta, index) => ({ id: String(index), label: meta.label })), String(profileImages.indexOf(selectedProfile)));
    if (!selectedProfile) { flushProfileWork(); updateControls(); return; }
    if (!load) {
      profileStatus("저장된 프로필 사진 목록을 불러왔습니다. 목록의 작은 사진은 보이는 순서대로 불러옵니다. ‘프로필 이미지 불러오기’를 누르면 위에서 선택한 사진을 크게 보고 한 장씩 복사할 수 있습니다.");
      flushProfileWork(); updateControls(); return;
    }
    readSelectedProfile();
  }
  function stopProfileReference() {
    abortProfileRead(); profileAutoUse = false;
    if (referenceKind === "profile") clearReference();
    profileStatus("프로필 이미지 참조를 해제했습니다. 미리보기 사진은 생성 요청에 자동으로 포함되지 않습니다.");
    flushProfileWork(); updateControls();
  }
  ui["profile-image-choice"].addEventListener("change", () => {
    if (busy || profileCopyJob) return;
    const chosen = profileImages[Number(ui["profile-image-choice"].value)];
    if (!chosen) return;
    selectedProfile = chosen;
    profileAutoUse = referenceKind !== "manual";
    readSelectedProfile();
  });
  ui["use-profile-image"].addEventListener("click", () => {
    if (busy || !draft || !selectedProfile) return;
    if (referenceKind === "manual") clearReference();
    profileAutoUse = true;
    if (profileLoaded) flushProfileWork(); else readSelectedProfile();
  });
  ui["clear-profile-image"].addEventListener("click", () => { if (!busy) stopProfileReference(); });
  globalThis.ZetaImageReferenceUI = Object.freeze({ importProfileImages,
    importProfileImage: meta => importProfileImages(meta ? [meta] : [], meta?.url) });

  function clearReference() {
    if (referenceUrl) URL.revokeObjectURL(referenceUrl);
    referenceUrl = null; referenceImage = null; referenceName = ""; referenceKind = null; referenceProfileUrl = null;
    ui["reference-file"].value = "";
    ui["reference-preview"].removeAttribute("src");
    ui["reference-preview-wrap"].hidden = true;
    ui["reference-state"].textContent = "선택한 이미지가 없습니다.";
    renderGeneration();
  }

  ui["clear-reference"].addEventListener("click", () => {
    if (!busy) { if (referenceKind === "profile") stopProfileReference(); else clearReference(); }
  });

  ui["reference-file"].addEventListener("change", async () => {
    if (busy || !draft) return;
    abortProfileRead(); profileAutoUse = false; profileModeRestore = null;
    const file = ui["reference-file"].files?.[0];
    clearReference();
    if (!file) return;
    if (!Api || !["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size <= 0 || file.size > 5 * 1024 * 1024) {
      status("PNG·JPEG·WebP 이미지 1장, 최대 5 MiB까지 선택할 수 있습니다.", true);
      return;
    }
    const job = {};
    manualFileJob = job;
    setBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (closed || manualFileJob !== job) return;
      let binary = "";
      for (let index = 0; index < bytes.length; index += 32768) binary += String.fromCharCode(...bytes.subarray(index, index + 32768));
      const normalized = Api.normalizeImage({ mimeType: file.type, dataBase64: btoa(binary) });
      const url = imageBlobUrl(normalized);
      referenceImage = normalized;
      referenceName = file.name;
      referenceKind = "manual";
      profileAutoUse = false; profileModeRestore = null;
      referenceUrl = url;
      ui["reference-preview"].src = url;
      ui["reference-preview-wrap"].hidden = false;
      ui["reference-state"].textContent = `${file.name} · ${(file.size / 1024).toFixed(1)} KiB · 아직 전송하지 않았습니다.`;
      renderGeneration();
      status("이미지를 선택했습니다. 생성 버튼을 누르기 전에는 외부로 전송하지 않습니다.");
      if (selectedProfile) profileStatus("직접 첨부한 파일을 사용합니다. 프로필 사진으로 교체하려면 위의 사용 버튼을 누르세요.");
    } catch (error) {
      if (!closed && manualFileJob === job) status(safeMessage(error, Api), true);
    } finally {
      if (manualFileJob === job) {
        manualFileJob = null;
        if (!closed) setBusy(false);
      }
    }
  });

  ui["generation-form"].addEventListener("submit", event => {
    event.preventDefault();
    if (busy || !generationReady()) {
      if (!busy) status(generationProblem(), true);
      return;
    }
    const payload = { ...selectionSnapshot(), prompt: ui["image-prompt"].value.trim() };
    // Never attach a previously selected image when the chosen operation is text-only generation.
    if (payload.operation !== "generate") payload.referenceImage = copy(referenceImage);
    runImageRequest("generate", payload);
  });

  ui["cancel-request"].addEventListener("click", () => {
    if (!activeJob) return;
    activeJob.controller.abort();
    status("요청 취소를 전달했습니다. 서버에서 이미 처리되었을 수 있어 요금 취소는 보장되지 않습니다. 자동 재시도하지 않습니다.");
    updateControls();
  });

  function showImageResult(result) {
    const provider = Core.getProvider(result.providerId);
    const model = Core.getModel(result.providerId, result.modelId);
    const operation = Core.OPERATIONS.find(item => item.id === result.operation);
    if (!operation) throw new Error("Invalid result operation");
    const url = imageBlobUrl(result);
    const oldUrl = resultUrl;
    resultUrl = url;
    ui["result-image"].src = url;
    ui["download-image"].href = url;
    const extension = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[result.mimeType];
    ui["download-image"].download = `zeta-image-${result.providerId}-${Date.now()}.${extension}`;
    ui["result-metadata"].textContent = `${provider.label} · ${model.label} · ${operation.label}`;
    ui["image-result"].hidden = false;
    if (oldUrl) URL.revokeObjectURL(oldUrl);
  }

  // A key changed in another settings tab makes an earlier metadata check obsolete.
  chrome.storage?.onChanged?.addListener((changes, area) => {
    if (area !== "session" || !Object.keys(changes).some(key => key.startsWith(Core.KEY_PREFIX))) return;
    invalidateVerification();
    request("ZETA_IMAGE_SETTINGS_GET").then(response => {
      if (!closed) { adoptCredentials(response.credentials); renderCredentials(); }
    }).catch(() => {});
  });

  globalThis.addEventListener?.("pagehide", () => {
    closed = true;
    invalidateContact();
    contactGallery?.dispose(); contactGallery = null;
    manualFileJob = null;
    abortProfileRead(); releaseProfilePreview();
    activeJob?.controller.abort();
    if (referenceUrl) URL.revokeObjectURL(referenceUrl);
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    referenceUrl = resultUrl = null;
  });

  chrome.permissions.onAdded?.addListener(() => refreshPermission());
  chrome.permissions.onRemoved?.addListener(() => refreshPermission());
  loadSettings();
})();
