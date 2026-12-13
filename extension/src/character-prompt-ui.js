"use strict";
(function () {
  const Core = globalThis.ZetaCharacterPromptCore;
  const promptWarningLimit = Core?.MAX_PROMPT_CHARS || 15000;
  const Recommendation = globalThis.ZetaCharacterRecommendationCore;
  const Design = globalThis.ZetaCharacterDesignCore;
  const Lorebooks = globalThis.ZetaCharacterLorebooks;
  const downloadContext = document.getElementById("download-design-context");
  const downloadRevision = document.getElementById("download-revision-context");
  const downloadRepair = document.getElementById("download-repair-context");
  const fileHelp = document.getElementById("design-file-help");
  const fileInstruction = "외부 AI의 새 대화에 ‘참고 자료 JSON 저장’으로 받은 파일과 복사한 요청문을 함께 올리세요.";
  let contextBooks = [], bookStamp = "", repairAttachment = null;
  const Export = globalThis.ZetaCharacterPromptExportCore;
  const Traits = globalThis.ZetaCharacterTraitsCore;
  const sourceFields = ["episode", "concept", "worldbook", "character", "recommendedProfile"];
  const fields = [...sourceFields, "target", "appearance", "scene", "constraints"];
  const recommendationFields = ["appearance", "personality", "ability"];
  const ids = ["workflow-mode", "workflow-status", "image-workflow", "prompt-workflow", "generation-form", "cancel-request",
    "local-prompt-form", "local-prompt-status", "local-prompt-result", "local-prompt-output", "local-prompt-count",
    "prompt-budget-total", "prompt-budget-note", "prompt-budget-details", "prompt-budget-parts",
    "build-local-prompt", "copy-local-prompt", "apply-local-prompt", "image-prompt",
    "character-import-status", "character-import-time", "character-import-sources", "character-import-warnings",
    "character-import-pending", "apply-imported-context", "keep-current-context",
    "recommend-character", "recommendation-status", "recommendation-result", "recommendation-rationale", "recommendation-warnings",
    "recommendation-stale", "refresh-recommendation", "keep-recommendation",
    ...recommendationFields.flatMap(key => [`recommendation-${key}`, `recommendation-${key}-count`]),
    ...fields.flatMap(key => [`prompt-${key}`, `prompt-${key}-count`])];
  const ui = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
  if (ids.some(id => !ui[id])) return;
  const exportUI = Object.fromEntries(["txt", "json"].map(format => [format, document.getElementById(`export-character-${format}`)]));
  const designEditFields = ["title", "target", "appearance", "personality", "ability", "scene", "constraints"];
  const designIds = ["design-count", "design-creativity", "build-design-request", "design-status", "design-source-summary",
    "design-request-result", "design-request-output", "copy-design-request", "design-response-input", "parse-design-response",
    "design-response-status", "design-quote-repair", "design-quote-repair-note", "repair-design-response",
    "design-response-original", "design-response-original-text",
    "design-results", "design-world-summary", "design-cast-summary", "design-unknowns", "design-candidates",
    "design-selected-preview", "apply-design-candidate", "design-editor", "design-editor-status", "reset-design-edits",
    ...designEditFields.flatMap(key => [`design-edit-${key}`, `design-edit-${key}-count`])];
  const designUI = Object.fromEntries(designIds.map(id => [id, document.getElementById(id)]));
  const hasDesignUI = designIds.every(id => designUI[id]);
  const profileMode = document.getElementById("design-profile-mode");
  const profileSummary = document.getElementById("design-profile-summary");
  const profileReview = document.getElementById("design-profile-review");
  const profileRepair = document.getElementById("design-profile-repair");
  const profileRepairText = document.getElementById("design-profile-repair-text");
  const designApiIds = ["recommend-design-api", "cancel-design-api", "design-api-status", "design-api-fallback"];
  const designApiUI = Object.fromEntries(designApiIds.map(id => [id, document.getElementById(id)]));
  const hasDesignApiUI = hasDesignUI && designApiIds.every(id => designApiUI[id]);
  const DesignService = globalThis.ZetaCharacterDesignService;
  const ContextStore = globalThis.ZetaCharacterContextStore;
  const DraftStore = globalThis.ZetaCharacterDraftStore;
  const contextUI = Object.fromEntries(["design-reuse-context", "forget-design-context", "design-context-status"]
    .map(id => [id, document.getElementById(id)]));
  const hasContextUI = Object.values(contextUI).every(Boolean);
  const traitsUI = Object.fromEntries(["character-traits-groups", "character-traits-summary", "character-traits-error", "reset-character-traits"]
    .map(id => [id, document.getElementById(id)]));
  const hasTraitsUI = Object.values(traitsUI).every(Boolean) && !!Traits?.inspect && !!Traits?.mergeFields;
  const designFieldKeys = ["target", "appearance", "scene", "constraints"];
  const fieldModeUI = Object.fromEntries(designFieldKeys.map(key => [key, {
    recommend: document.getElementById(`design-mode-${key}-recommend`),
    manual: document.getElementById(`design-mode-${key}-manual`),
    wrap: document.getElementById(`design-manual-${key}-wrap`),
    input: document.getElementById(`design-manual-${key}`)
  }]));
  let fieldModes = Object.fromEntries(designFieldKeys.map(key => [key, "recommend"]));
  let aiOrigins = {};
  let traitSelections = {};
  const traitControls = new Map();
  let contextStore = null, sourceRevision = 0, contextStoreBusy = false;
  let contextMeta = { warnings: [], createdAt: null };
  const incomingContext = (globalThis.location?.hash || "").startsWith("#character-context=");
  let designService = null, designJob = null, designClosed = false;
  let generated = "", generatedInputs = null, pendingContext = null;
  let contextSources = [], recommendation = null, recommendationInputs = null, recommendationEdited = false;
  let contextProfileImages = [], exportJob = null, exportClosed = false;
  let designRequest = null, designResponse = null, designResponseText = "", selectedDesignId = "", appliedDesign = null;
  const designDrafts = new Map();
  const designRevisions = new Map();
  let revisionPending = null;
  const revisionUI = Object.fromEntries(["design-revision-result", "design-revision-request", "copy-design-revision",
    "design-revision-response", "apply-design-revision", "cancel-design-revision", "design-revision-status"]
    .map(id => [id, document.getElementById(id)]));
  let designRequestSeed = null, requestOutputCleared = false;
  let designResponseMode = "request", designImportInputs = null;
  let designResponseOriginalText = "", designRepairInput = null;
  let draftStore = null, draftRevision = 0, draftReady = !DraftStore?.createStore, draftRestoring = false;
  let draftInitialized = false, draftChanged = false, draftTimer = null, draftSaving = null, draftRestored = false;
  let draftBlocked = false, draftLocalEdits = 0, draftLastSaved = "", draftPendingImport = null;
  let draftLoadPromise = Promise.resolve();
  const draftStatus = document.getElementById("character-draft-status"), saveDraftButton = document.getElementById("save-character-draft");
  const startFreshButton = document.getElementById("start-current-work");
  const undoWorkButton = document.getElementById("restore-previous-work");
  const importNote = document.getElementById("character-import-note");
  let previousWork = null, pendingBackup = null;
  const cloneDraft = value => JSON.parse(JSON.stringify(value));
  // options.js also marks the form busy while loading preferences or saving a key.
  // Only a cancellable API request must keep its request screen visible.
  const imageBusy = () => ui["generation-form"].getAttribute("aria-busy") === "true" && !ui["cancel-request"].disabled;

  // Keep collapsed help out of the normal flow, but reveal the result of an
  // explicit action before focusing it (including clipboard fallbacks).
  function revealWorkspaceField(element, panel) {
    if (panel) globalThis.ZetaCharacterWorkspaceUI?.open?.(panel);
    for (let parent = element?.parentElement; parent; parent = parent.parentElement) {
      if (parent.tagName?.toLowerCase() === "details") parent.open = true;
    }
  }

  function message(text, error = false) {
    ui["local-prompt-status"].textContent = text;
    ui["local-prompt-status"].classList.toggle("error", error);
  }
  function importMessage(text, error = false) {
    ui["character-import-status"].textContent = text;
    ui["character-import-status"].classList.toggle("error", error);
  }
  function rawValues() { return Object.fromEntries(fields.map(key => [key, ui[`prompt-${key}`].value])); }
  // An unused new reference must not invalidate previously saved AI results.
  function fingerprintFields(input) {
    return Object.fromEntries(Object.entries(input).filter(([key, value]) => key !== "recommendedProfile" || value.trim()));
  }
  function traitInfo() { return hasTraitsUI ? Traits.inspect(traitSelections) : { valid: true, errors: [], selectedCount: 0, fingerprint: "" }; }
  function requireTraits() { const info = traitInfo(); if (!info.valid) throw new Error(info.errors.join(" ")); }
  function values() { return hasTraitsUI ? Traits.mergeFields(rawValues(), traitSelections, { strict: false }) : rawValues(); }
  // Only the next recommendation separates suggestions from direct conditions.
  // Profile, export and image actions still see the visible character verbatim.
  function originalConditions() {
    const raw = rawValues();
    for (const key of designFieldKeys) {
      if (fieldModes[key] === "recommend" && aiOrigins[key]?.applied === raw[key]) raw[key] = aiOrigins[key].original;
    }
    return raw;
  }
  function requestValues() {
    const input = originalConditions();
    return hasTraitsUI ? Traits.mergeFields(input, traitSelections, { strict: false }) : input;
  }
  function refreshFieldModeControls() {
    for (const key of designFieldKeys) {
      const control = fieldModeUI[key];
      if (!control.input || !control.wrap || !control.manual || !control.recommend) continue;
      const manual = fieldModes[key] === "manual";
      control.manual.setAttribute("aria-pressed", String(manual));
      control.recommend.setAttribute("aria-pressed", String(!manual));
      control.wrap.hidden = !manual; control.input.disabled = !manual;
      const text = ui[`prompt-${key}`].value;
      if (control.input.value !== text) control.input.value = text;
    }
    const count = designFieldKeys.filter(key => fieldModes[key] === "manual").length;
    const summary = document.getElementById("design-field-modes-summary");
    if (summary) summary.textContent = `AI 추천 ${4 - count}개 · 직접 입력 ${count}개${count === 4 ? " · 입력한 내용을 유지해 설정 적합성을 검토합니다." : ""}`;
  }
  function selectionOptions() { return { fieldModes: { ...fieldModes }, fields: values() }; }
  function draftMessage(text, error = false) {
    if (!draftStatus) return;
    draftStatus.textContent = text; draftStatus.classList.toggle("error", error);
  }
  function captureDraft() {
    const preview = globalThis.ZetaCharacterProfileUI?.getDraft?.() || {
      name: document.getElementById("profile-draft-name")?.value || "",
      description: document.getElementById("profile-draft-description")?.value || "",
      visible: document.getElementById("profile-preview")?.hidden === false
    };
    return {
      fields: rawValues(), traits: cloneDraft(traitSelections),
      context: { sources: contextSources, ...bookOptions(), profileImages: contextProfileImages, warnings: contextMeta.warnings, createdAt: contextMeta.createdAt },
      recommendation: { present: !!recommendation, values: recommendationValues(), variant: recommendation?.variant || 0,
        inputs: recommendationInputs, edited: recommendationEdited, rationale: ui["recommendation-rationale"].textContent,
        warnings: ui["recommendation-warnings"].textContent },
      design: { workScoped: true, count: hasDesignUI ? Number(designUI["design-count"].value || 3) : 3,
        creativity: designOptions().creativity, fieldModes: { ...fieldModes }, requestSeed: designRequestSeed, requestOutputCleared,
        profileMode: designOptions().profileMode,
        aiOrigins: cloneDraft(aiOrigins), responseMode: designResponseMode, importInputs: designImportInputs,
        responseText: hasDesignUI ? designUI["design-response-input"].value : "",
        responseOriginalText: designResponseOriginalText,
        validatedText: designResponseText, selectedId: selectedDesignId,
        drafts: [...designDrafts].map(([id, edits]) => ({ id, edits })),
        revisions: [...designRevisions].map(([id, candidate]) => ({ id, text: JSON.stringify(candidate) })), applied: appliedDesign },
      generated: { text: generated, inputs: generatedInputs }, imagePrompt: ui["image-prompt"].value,
      workflow: ui["workflow-mode"].value === "image" ? "image" : "prompt", profileDraft: preview
    };
  }
  function queueDraftSave() {
    if (!draftInitialized || draftRestoring || !draftStore || designClosed) return;
    draftChanged = true;
    // Button actions and asynchronous previews may mutate work without an input event.
    if (!draftReady) draftLocalEdits++;
    if (!draftReady || draftBlocked) return;
    if (draftTimer !== null) globalThis.clearTimeout?.(draftTimer);
    if (typeof globalThis.setTimeout === "function") draftTimer = globalThis.setTimeout(() => { draftTimer = null; flushDraft(); }, 300);
    else Promise.resolve().then(() => flushDraft());
  }
  async function flushDraft() {
    if (draftTimer !== null) { globalThis.clearTimeout?.(draftTimer); draftTimer = null; }
    if (!draftStore || !draftReady || draftRestoring || draftBlocked || !draftChanged) return false;
    if (draftSaving) { await draftSaving; return draftChanged ? flushDraft() : true; }
    let snapshot, signature;
    try { snapshot = captureDraft(); signature = JSON.stringify(snapshot); }
    catch { draftMessage("작성 내용을 보관하지 못했습니다. 현재 입력은 유지됩니다. 필요한 내용은 파일로 저장해 주세요.", true); return false; }
    draftChanged = false;
    const previous = pendingBackup;
    if (signature === draftLastSaved && !previous) return true;
    const work = (async () => {
      try {
        const savedDraft = await draftStore.save(snapshot, { expectedRevision: draftRevision, previous });
        if (pendingBackup === previous) pendingBackup = null;
        draftRevision = savedDraft.revision; draftLastSaved = signature;
        if (!designClosed) draftMessage(`저장됨 · ${new Date(savedDraft.savedAt).toLocaleTimeString("ko-KR")}`);
        return true;
      } catch (error) {
        draftChanged = true;
        if (error?.code === "CONFLICT") {
          draftBlocked = true;
          draftMessage("다른 생성 창에서 더 최근 초안을 저장했습니다. 현재 입력은 유지했으며 덮어쓰지 않았습니다. 이 창의 필요한 내용을 파일로 보존한 뒤 새 생성 화면에서 최신 초안을 확인하세요.", true);
        } else draftMessage("AI 결과와 캐릭터 초안을 보관하지 못했습니다. 현재 입력은 유지됩니다. ‘지금 초안 저장’으로 다시 시도하거나 파일로 내보내 주세요.", true);
        return false;
      }
    })();
    draftSaving = work;
    try { return await work; }
    finally { if (draftSaving === work) draftSaving = null; }
  }
  function restoreDraft(snapshot, newPlot = false) {
    draftRestoring = true;
    try {
      for (const key of fields) ui[`prompt-${key}`].value = snapshot.fields[key] || "";
      traitSelections = cloneDraft(snapshot.traits);
      for (const [key, control] of traitControls) control.input.value = traitSelections[key]?.custom || "";
      refreshTraitControls();
      contextSources = cloneDraft(snapshot.context.sources); contextProfileImages = cloneDraft(snapshot.context.profileImages);
      setLorebooks(snapshot.context.lorebooks);
      contextMeta = { warnings: [...snapshot.context.warnings], createdAt: snapshot.context.createdAt };
      globalThis.ZetaImageReferenceUI?.importProfileImages?.(contextProfileImages, contextProfileImages[0]?.url, { load: false, ...(newPlot ? { newPlot } : {}) });
      ui["character-import-sources"].replaceChildren(...contextSources.map(source => {
        const link = document.createElement("a"); link.textContent = source.label; link.href = source.url;
        link.target = "_blank"; link.rel = "noopener noreferrer"; return link;
      }));
      ui["character-import-warnings"].textContent = contextMeta.warnings.join("\n");
      ui["character-import-warnings"].hidden = !contextMeta.warnings.length;
      ui["character-import-time"].textContent = contextMeta.createdAt ? `읽은 시각: ${new Date(contextMeta.createdAt).toLocaleString("ko-KR")}` : "초안과 함께 보관한 참고 자료입니다.";
      const rec = snapshot.recommendation;
      for (const key of recommendationFields) ui[`recommendation-${key}`].value = rec.values[key];
      recommendation = rec.present ? { ...rec.values, variant: rec.variant } : null;
      recommendationInputs = rec.inputs; recommendationEdited = rec.edited;
      ui["recommendation-result"].hidden = !rec.present;
      ui["recommendation-rationale"].textContent = rec.rationale; ui["recommendation-warnings"].textContent = rec.warnings;
      ui["recommendation-warnings"].hidden = !rec.warnings;
      appliedDesign = cloneDraft(snapshot.design.applied);
      aiOrigins = cloneDraft(snapshot.design.aiOrigins || {});
      if (hasDesignUI) {
        designUI["design-count"].value = String(snapshot.design.count);
        designUI["design-creativity"].value = snapshot.design.creativity || "balanced";
        if (profileMode) profileMode.value = snapshot.design.profileMode || "template";
        fieldModes = Object.fromEntries(designFieldKeys.map(key => [key, snapshot.design.fieldModes?.[key] || "recommend"]));
        refreshFieldModeControls();
        designRequestSeed = cloneDraft(snapshot.design.requestSeed);
        requestOutputCleared = snapshot.design.requestOutputCleared === true;
        if (designRequestSeed) {
          try {
            const { fields: savedFields, ...savedOptions } = designRequestSeed;
            designRequest = Design.buildRequest(savedFields, savedOptions);
            designUI["design-request-output"].value = requestOutputCleared ? "" : designRequest.text;
            designUI["design-source-summary"].textContent = designRequest.sourceSummary;
            designUI["design-request-result"].hidden = false;
          } catch { designRequest = null; designMessage("이전 요청문은 에피소드를 추가한 뒤 다시 만들 수 있습니다. 보관한 AI 결과와 편집 내용은 유지합니다.", true); }
        }
        if (snapshot.design.validatedText) {
          try {
            let mode = snapshot.design.responseMode || "request";
            if (mode === "request") {
              try { Design.parseResponse(snapshot.design.validatedText, designRequest); }
              catch { mode = "import"; }
            }
            adoptDesignResponse(snapshot.design.validatedText, mode);
            if (mode === "import") {
              // Old snapshots had neither episode nor creativity. Keep their reviewed
              // candidates editable; a new recommendation still requires an episode.
              const savedStamp = snapshot.design.importInputs;
              if ((snapshot.design.responseMode || "request") === "import") {
                designImportInputs = migrateLegacyDesignStamp(savedStamp);
              } else {
                const seed = snapshot.design.requestSeed;
                const sameSeed = seed && !seed.fields.episode && !values().episode
                  && legacyDesignStamp(seed.fields, seed.sources, seed.count) === legacyDesignStamp();
                const sameApplied = snapshot.design.applied
                  && migrateLegacyDesignStamp(snapshot.design.applied.designInputs) === importInputFingerprint();
                designImportInputs = sameSeed || sameApplied ? importInputFingerprint() : null;
              }
            }
          } catch { designResponse = null; designResponseText = ""; designMessage("보관한 AI 원문은 복원했지만 결과를 재확인하지 못했습니다. 내용을 확인하고 다시 불러오세요.", true); }
        }
        designUI["design-response-input"].value = snapshot.design.responseText;
        previewQuoteRepair();
        designResponseOriginalText = snapshot.design.responseOriginalText || "";
        renderResponseOriginal();
        for (const item of snapshot.design.drafts) designDrafts.set(item.id, { ...item.edits });
        for (const item of snapshot.design.revisions || []) {
          try {
            const candidate = JSON.parse(item.text);
            if (candidate.id !== item.id || !designResponse?.candidates.some(value => value.id === item.id)) continue;
            const revisedResponse = { ...designResponse,
              candidates: designResponse.candidates.map(value => value.id === item.id ? candidate : value) };
            const checked = designResponseMode === "import" ? Design.candidateForEditing(revisedResponse, item.id)
              : Design.parseResponse(JSON.stringify(revisedResponse), designRequest).candidates.find(value => value.id === item.id);
            designRevisions.set(item.id, checked);
          } catch { /* An invalid stored revision never replaces the original recommendation. */ }
        }
        if (snapshot.design.selectedId && designResponse?.candidates.some(item => item.id === snapshot.design.selectedId)) {
          selectedDesignId = snapshot.design.selectedId;
          const edits = designDrafts.get(selectedDesignId) || originalDesignEdits();
          for (const key of designEditFields) designUI[`design-edit-${key}`].value = edits[key];
          designUI["design-editor"].hidden = false;
          if (currentDesignResponse()) selectedDesignPreview(false);
        }
      }
      // Rebind only an exact old-shape match. Stale saved results remain stale.
      if (!values().episode && !(values().recommendedProfile || "").trim()) {
        const oldSource = JSON.stringify([["concept", "worldbook", "character"].map(key => ui[`prompt-${key}`].value), contextSources]);
        if (appliedDesign?.sourceFingerprint === oldSource) appliedDesign.sourceFingerprint = sourceFingerprint();
        const stamp = JSON.parse(inputFingerprint());
        stamp[0] = JSON.stringify(JSON.parse(stamp[0]).slice(1));
        if (recommendationInputs === JSON.stringify(stamp)) recommendationInputs = inputFingerprint();
        if (appliedDesign) appliedDesign.designInputs = migrateLegacyDesignStamp(appliedDesign.designInputs);
      }
      generated = snapshot.generated.text; generatedInputs = snapshot.generated.inputs;
      // Stored results become copyable only when the current builder reproduces them.
      if (generated) {
        try { if (Core.buildCharacterPrompt(effectivePromptInput(values()), { recommendation: recommendationValues(), sources: contextSources }) !== generated) generatedInputs = null; }
        catch { generatedInputs = null; }
      }
      ui["local-prompt-output"].value = generated; ui["local-prompt-result"].hidden = !generated;
      renderGeneratedCount();
      ui["image-prompt"].value = snapshot.imagePrompt;
      ui["image-prompt"].dispatchEvent(new Event("input", { bubbles: true }));
      ui["workflow-mode"].value = snapshot.workflow;
      if (globalThis.ZetaCharacterProfileUI?.restoreDraft) globalThis.ZetaCharacterProfileUI.restoreDraft(snapshot.profileDraft);
      else {
        for (const key of ["name", "description"]) { const field = document.getElementById(`profile-draft-${key}`); if (field) field.value = snapshot.profileDraft[key]; }
        const preview = document.getElementById("profile-preview"); if (preview) preview.hidden = !snapshot.profileDraft.visible;
      }
      fields.forEach(updateCount); recommendationFields.forEach(updateRecommendationCount);
      updateRecommendationState(); updateDesignState(); showWorkflow();
      importMessage("AI 결과·캐릭터 초안·참고 자료를 복원했습니다.");
      draftRestored = true; sourceRevision++;
    } finally { draftRestoring = false; }
  }
  function refreshTraitControls() {
    if (!hasTraitsUI) return;
    const info = traitInfo();
    traitsUI["character-traits-summary"].textContent = info.selectedCount ? info.summary || "기타 내용 입력 대기" : "선택한 조건 없음 · 미정인 항목은 추천에 맡깁니다.";
    traitsUI["character-traits-error"].textContent = info.errors.join(" ");
    traitsUI["character-traits-error"].hidden = info.valid;
    traitsUI["reset-character-traits"].disabled = !info.selectedCount;
    for (const [key, control] of traitControls) {
      const selection = traitSelections[key] || { option: "unset", custom: "" };
      for (const [id, button] of control.buttons) button.setAttribute("aria-pressed", String(selection.option === id));
      control.customWrap.hidden = selection.option !== "other";
      control.input.disabled = selection.option !== "other";
      control.input.setAttribute("aria-invalid", String(!Traits.inspect({ [key]: selection }).valid));
      control.count.textContent = `${selection.custom.trim().length} / ${Traits.CUSTOM_LIMIT}자`;
    }
  }
  function traitsChanged() {
    refreshTraitControls();
    // Effective input changed while the user's original text remains untouched.
    for (const key of ["target", "appearance"]) ui[`prompt-${key}`].dispatchEvent(new Event("input", { bubbles: true }));
    if (designRequest) designMessage("기본 조건이 바뀌었습니다. 추천 요청문을 다시 만들거나 Gemini 추천을 새로 요청해 주세요.");
  }
  function initializeTraits() {
    if (!hasTraitsUI) return;
    const groups = Traits.GROUPS.map(group => {
      const fieldset = document.createElement("fieldset"), legend = document.createElement("legend");
      legend.textContent = group.label;
      const buttons = new Map(), row = document.createElement("div"); row.className = "trait-options";
      for (const option of group.options) {
        const button = document.createElement("button"); button.type = "button"; button.className = "trait-option";
        button.id = `trait-${group.key}-${option.id}`; button.textContent = option.label;
        button.setAttribute("aria-pressed", String(option.id === "unset"));
        button.addEventListener("click", () => {
          traitSelections[group.key] = { option: option.id, custom: traitSelections[group.key]?.custom || "" };
          traitsChanged();
          if (option.id === "other") traitControls.get(group.key).input.focus();
        });
        buttons.set(option.id, button);
      }
      row.replaceChildren(...buttons.values());
      const customWrap = document.createElement("div"); customWrap.className = "trait-custom"; customWrap.hidden = true;
      const label = document.createElement("label"), input = document.createElement("input"), count = document.createElement("p");
      input.id = `trait-${group.key}-custom`; input.type = "text"; input.autocomplete = "off"; input.disabled = true;
      input.placeholder = `원하는 ${group.label} 입력`; label.textContent = `${group.label} 직접 입력`;
      label.setAttribute("for", input.id); count.id = `${input.id}-count`; count.className = "hint";
      input.setAttribute("aria-describedby", `${count.id} character-traits-error`);
      input.addEventListener("input", () => {
        traitSelections[group.key] = { option: "other", custom: input.value }; traitsChanged();
      });
      customWrap.replaceChildren(label, input, count);
      fieldset.replaceChildren(legend, row, customWrap);
      traitControls.set(group.key, { buttons, input, customWrap, count });
      return fieldset;
    });
    traitsUI["character-traits-groups"].replaceChildren(...groups);
    traitsUI["reset-character-traits"].addEventListener("click", () => {
      traitSelections = {};
      for (const control of traitControls.values()) control.input.value = "";
      traitsChanged();
    });
    refreshTraitControls();
  }
  function contextMessage(text, error = false) {
    if (!hasContextUI) return;
    contextUI["design-context-status"].textContent = text;
    contextUI["design-context-status"].classList.toggle("error", error);
  }
  function sourceSnapshot(input = values()) {
    return { fields: Object.fromEntries(sourceFields.map(key => [key, input[key] || ""])),
      ...bookOptions(),
      sources: contextSources.map(source => ({ ...source })), profileImages: contextProfileImages.map(image => ({ ...image })),
      warnings: [...contextMeta.warnings], createdAt: contextMeta.createdAt };
  }
  async function rememberAppliedContext(value, revision) {
    if (!contextStore) return;
    try {
      await contextStore.save(value);
      if (!designClosed && sourceRevision === revision && !designJob) {
        contextMessage("참고 설정 저장됨 · 이미지 파일 제외");
      }
    } catch {
      if (!designClosed && sourceRevision === revision && !designJob) {
        contextMessage("현재 설정은 사용할 수 있지만 다시 열기용 참고 설정을 보관하지 못했습니다. 필요한 내용은 파일로 내보내 주세요.", true);
      }
    }
  }
  function updateContextControls() {
    if (!hasContextUI) return;
    const busy = !contextStore || contextStoreBusy || designClosed || !!designJob;
    contextUI["design-reuse-context"].disabled = busy;
    contextUI["forget-design-context"].disabled = busy;
  }
  function recommendationValues() { return Object.fromEntries(recommendationFields.map(key => [key, ui[`recommendation-${key}`].value])); }
  function effectivePromptInput(input, summary = appliedDesign) {
    return summary ? { ...input,
      concept: summary.referenceSummary.concept ? `선택한 추천 결과의 세계관 요약 · 원문 검증 결과가 아님:\n${summary.referenceSummary.concept}` : input.concept,
      character: summary.referenceSummary.character ? `선택한 추천 결과의 기존 등장인물 요약 · 새 이미지의 주인공이 아님:\n${summary.referenceSummary.character}` : input.character,
      worldbook: summary.referenceSummary.concept ? "" : input.worldbook } : input;
  }
  function updatePromptBudget() {
    const total = ui["prompt-budget-total"], note = ui["prompt-budget-note"];
    try {
      requireTraits();
      if (!Core?.analyzeCharacterPrompt) throw new Error("프롬프트 길이 계산 모듈을 불러오지 못했습니다. 확장을 다시 로드한 뒤 생성 화면을 열어 주세요.");
      if (!currentDesignSummary()) throw new Error("참고 설정이 바뀌어 선택한 요약을 사용할 수 없습니다. 캐릭터 유형 추천을 새로 받거나 로컬 추천으로 교체해 주세요.");
      const input = values();
      let summary = appliedDesign, selected = recommendationValues(), automatic = false;
      if (!currentRecommendation()) {
        if (recommendation && recommendationEdited) throw new Error("편집한 추천을 현재 입력에 유지할지 먼저 선택해 주세요. 결정 전에는 생성할 요청문의 합계를 계산하지 않습니다.");
        if (!Recommendation?.recommend) throw new Error("로컬 추천 모듈을 불러오지 못해 생성할 요청문의 합계를 계산할 수 없습니다.");
        // Predict the same local recommendation as submit, without adopting it,
        // overwriting edits, changing the selected summary, or performing any I/O.
        const next = Recommendation.recommend(input, { variant: 0, sources: contextSources });
        selected = Object.fromEntries(recommendationFields.map(key => [key, next[key]]));
        summary = null; automatic = true;
      }
      const analysis = Core.analyzeCharacterPrompt(effectivePromptInput(input, summary), { recommendation: selected, sources: contextSources });
      total.textContent = `총 ${analysis.totalChars.toLocaleString("ko-KR")} / ${analysis.limit.toLocaleString("ko-KR")}자 · ${analysis.withinLimit
        ? `${analysis.remainingChars.toLocaleString("ko-KR")}자 남음` : `${analysis.excessChars.toLocaleString("ko-KR")}자 초과`}`;
      total.classList.toggle("error", !analysis.withinLimit);
      note.textContent = [automatic ? "생성 버튼에서 사용할 로컬 추천을 포함해 미리 계산했습니다. 입력칸과 추천 초안은 변경하지 않았습니다."
        : "현재 적용된 캐릭터와 추천 기준입니다. 위에서 편집 중인 후보는 적용 버튼을 누른 뒤 반영됩니다.",
        analysis.deduplicatedAppearance ? "같은 외형은 한 번만 포함합니다." : "",
        `자동 안내·참고 링크·서식도 합계에 포함합니다. ${Core.MAX_PROMPT_CHARS.toLocaleString("ko-KR")}자는 권장 길이이며, 초과해도 생성·복사·저장할 수 있습니다. 작성한 내용은 자동으로 줄이지 않습니다.`].filter(Boolean).join(" ");
      ui["prompt-budget-parts"].replaceChildren(...analysis.parts.map(part => {
        const row = document.createElement("li"); row.textContent = `${part.label}: ${part.chars.toLocaleString("ko-KR")}자`; return row;
      }));
      ui["prompt-budget-details"].hidden = false;
    } catch (error) {
      total.textContent = "총 글자 수 계산 대기";
      total.classList.toggle("error", true);
      note.textContent = typeof error?.message === "string" && error.message.length <= 500
        ? error.message : "설정과 캐릭터 입력을 확인한 뒤 다시 계산해 주세요.";
      ui["prompt-budget-parts"].replaceChildren();
      ui["prompt-budget-details"].hidden = true;
    }
  }
  function renderGeneratedCount() {
    const limit = promptWarningLimit, excess = Math.max(0, generated.length - limit);
    ui["local-prompt-count"].textContent = `${generated.length.toLocaleString("ko-KR")} / ${limit.toLocaleString("ko-KR")}자`
      + (excess ? ` · 권장 길이 ${excess.toLocaleString("ko-KR")}자 초과 · 복사·저장 가능` : "");
    ui["local-prompt-count"].classList.toggle("error", excess > 0);
  }
  function inputFingerprint() { return JSON.stringify([Recommendation?.fingerprint?.(values()), contextSources, traitInfo().fingerprint]); }
  function currentRecommendation() { return !!recommendation && recommendationInputs === inputFingerprint(); }
  function sourceFingerprint() { return JSON.stringify([sourceFields.filter(key => key !== "recommendedProfile" || ui[`prompt-${key}`].value.trim())
    .map(key => ui[`prompt-${key}`].value), contextSources, ...(bookStamp ? [bookStamp] : [])]); }
  function currentDesignSummary() { return !appliedDesign || appliedDesign.sourceFingerprint === sourceFingerprint(); }
  function outputFingerprint() { return JSON.stringify([fingerprintFields(values()), recommendationValues(), contextSources, appliedDesign]); }
  function fresh() { return !pendingWork() && traitInfo().valid && !!generated && currentRecommendation() && currentDesignSummary() && outputFingerprint() === generatedInputs; }
  function recommendationMessage(text, error = false) {
    ui["recommendation-status"].textContent = text;
    ui["recommendation-status"].classList.toggle("error", error);
  }
  function updateRecommendationState() {
    const stale = !!recommendation && !currentRecommendation();
    ui["recommendation-stale"].hidden = !(stale && recommendationEdited);
    ui["keep-recommendation"].disabled = !currentDesignSummary();
    ui["recommend-character"].textContent = recommendationEdited ? "편집한 추천 교체해 다시 추천"
      : recommendation ? "다른 추천안 보기" : "추천안 먼저 보기";
    if (!currentDesignSummary()) recommendationMessage("참고 설정이 바뀌어 선택한 추천의 요약을 사용할 수 없습니다. 캐릭터 유형 추천을 새로 받거나 로컬 추천으로 교체해 주세요.", true);
    else if (stale) recommendationMessage(recommendationEdited
      ? "입력이 바뀌어 편집한 추천의 반영을 보류했습니다. 아래에서 다시 추천하거나 유지할지 선택해 주세요."
      : "입력이 바뀌었습니다. 최종 프롬프트를 생성할 때 현재 입력에 맞는 추천을 다시 만듭니다.");
  }
  function updateRecommendationCount(key) {
    const count = ui[`recommendation-${key}`].value.trim().length;
    ui[`recommendation-${key}-count`].textContent = `${count.toLocaleString("ko-KR")} / 600자${count > 600 ? " · 한도 초과: 내용을 줄여 주세요. 자동으로 자르지 않습니다." : ""}`;
  }
  function makeRecommendation(nextVariant = false) {
    requireTraits();
    if (!Recommendation?.recommend || !Recommendation?.fingerprint) throw new Error("캐릭터 추천 모듈을 불러오지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.");
    const variant = nextVariant && recommendation ? recommendation.variant + 1 : 0;
    const next = Recommendation.recommend(values(), { variant, sources: contextSources });
    appliedDesign = null;
    sourceFields.forEach(updateCount);
    for (const key of recommendationFields) { ui[`recommendation-${key}`].value = next[key]; updateRecommendationCount(key); }
    recommendation = next; recommendationInputs = inputFingerprint(); recommendationEdited = false;
    ui["recommendation-result"].hidden = false;
    ui["recommendation-rationale"].textContent = next.rationale.join("\n");
    ui["recommendation-warnings"].textContent = next.warnings.join("\n");
    ui["recommendation-warnings"].hidden = !next.warnings.length;
    updateRecommendationState(); updateResultActions();
    recommendationMessage("외형·성격·능력 추천을 만들었습니다. 그대로 생성하거나 원하는 부분만 편집하세요.");
  }
  function recommendationError(error) {
    recommendationMessage(typeof error?.message === "string" && error.message.length <= 300
      ? error.message : "세계관과 만들 캐릭터의 특성을 확인해 주세요.", true);
  }
  ui["recommend-character"].addEventListener("click", () => {
    try { makeRecommendation(true); } catch (error) { recommendationError(error); }
  });
  ui["refresh-recommendation"].addEventListener("click", () => {
    try { makeRecommendation(); } catch (error) { recommendationError(error); }
  });
  ui["keep-recommendation"].addEventListener("click", () => {
    if (!recommendation || !recommendationEdited) return;
    if (!currentDesignSummary()) {
      recommendationMessage("참고 설정이 바뀌었습니다. 캐릭터 유형 추천을 새로 받거나 로컬 추천으로 교체해 주세요. 이전 세계관 요약은 유지하지 않습니다.", true);
      return;
    }
    recommendationInputs = inputFingerprint();
    ui["recommendation-rationale"].textContent = "입력 변경 후 사용자가 편집한 추천을 유지했습니다.";
    ui["recommendation-warnings"].textContent = "유지한 추천이 변경된 세계관과 맞는지 확인해 주세요. 원래 입력한 특성과 세계관 규칙은 최종 프롬프트에 함께 포함됩니다.";
    ui["recommendation-warnings"].hidden = false;
    updateRecommendationState(); updateResultActions();
    recommendationMessage("편집한 추천을 유지했습니다. ‘이미지 프롬프트 만들기’에 반영합니다.");
  });
  for (const key of recommendationFields) {
    ui[`recommendation-${key}`].addEventListener("input", () => {
      recommendationEdited = true; updateRecommendationCount(key); updateRecommendationState(); updateResultActions();
      if (generated) message("추천이 바뀌었습니다. 아래 결과는 이전 추천 기준입니다. 다시 생성한 뒤 복사하거나 적용해 주세요.");
    });
  }
  function updateResultActions() {
    updatePromptBudget();
    ui["build-local-prompt"].disabled = pendingWork() || !Core?.buildCharacterPrompt || !Recommendation?.recommend || !traitInfo().valid;
    ui["copy-local-prompt"].disabled = !fresh();
    ui["apply-local-prompt"].disabled = !fresh();
    for (const button of Object.values(exportUI)) if (button) {
      button.disabled = !fresh() || !Export?.createFiles || !globalThis.chrome?.downloads?.download || !!exportJob || exportClosed;
    }
    const existing = ui["image-prompt"].value.trim();
    ui["apply-local-prompt"].textContent = existing && existing !== generated
      ? "기존 API 이미지 요청문 교체" : "API 이미지 요청문에 넣기";
    queueDraftSave();
  }
  function designMessage(text, error = false) {
    if (!hasDesignUI) return;
    designUI["design-status"].textContent = text;
    designUI["design-status"].classList.toggle("error", error);
  }
  function bookOptions() { return contextBooks.length ? { lorebooks: contextBooks } : {}; }
  function setLorebooks(books) {
    contextBooks = books?.length ? Lorebooks.normalize(books, contextSources) : [];
    bookStamp = contextBooks.length ? Design.lorebookFingerprint(contextBooks) : "";
    const label = document.getElementById("lorebook-status");
    const previews = document.getElementById("lorebook-previews");
    if (!label || !previews) return;
    const links = Core?.getLorebookSources?.(contextSources) || [];
    const total = contextBooks.reduce((n, book) => n + book.text.length, 0);
    label.textContent = links.length ? `설정집 본문 ${contextBooks.length}/${links.length}개 · ${total.toLocaleString("ko-KR")}자 · 캐릭터 추천에 반영`
      + (links.length > contextBooks.length ? " · 미열람 자료는 링크만 전달합니다." : "")
      : "연결된 설정집이 없어도 에피소드로 추천할 수 있습니다.";
    previews.hidden = !links.length;
    previews.replaceChildren(...links.map(({ url }, index) => {
      const book = contextBooks.find(entry => entry.url === url);
      if (!book) {
        const note = document.createElement("p"); note.className = "hint";
        note.textContent = `설정집 ${index + 1} · 본문 미열람 · 제타 프로필에서 ‘설정 불러오기’로 다시 확인하세요.`;
        return note;
      }
      const container = document.createElement("details"), summary = document.createElement("summary");
      container.className = "compact-help";
      summary.textContent = `설정집 ${index + 1} · ${book.title} · ${book.text.length.toLocaleString("ko-KR")}자`;
      const body = document.createElement("pre"); body.textContent = book.text;
      container.replaceChildren(summary, body);
      return container;
    }));
  }
  function designOptions() {
    return { sources: contextSources, ...bookOptions(), count: Number(designUI["design-count"].value || 3),
      creativity: designUI["design-creativity"]?.value || "balanced", fieldModes: { ...fieldModes },
      profileMode: profileMode?.value || "template" };
  }
  // Manual imports do not require a source or a generated request. Still track edits
  // so applying old candidates after changes requires an explicit import/review.
  function importInputFingerprint(input = values()) {
    return JSON.stringify({ fields: fingerprintFields(input), sources: contextSources, count: designOptions().count, creativity: designOptions().creativity,
      ...(bookStamp ? { lorebookFingerprint: bookStamp } : {}),
      ...(designOptions().profileMode !== "template" ? { profileMode: designOptions().profileMode } : {}),
      ...(designFieldKeys.some(key => fieldModes[key] === "manual") ? { fieldModes } : {}) });
  }
  function legacyDesignStamp(input = values(), sources = contextSources, count = designOptions().count) {
    const legacyFields = Object.fromEntries(fields.filter(key => !["episode", "recommendedProfile"].includes(key)).map(key => [key, input[key] || ""]));
    return JSON.stringify({ fields: legacyFields, sources, count });
  }
  function migrateLegacyDesignStamp(stamp) {
    return !values().episode && !(values().recommendedProfile || "").trim() && designOptions().creativity === "balanced" && stamp === legacyDesignStamp()
      ? importInputFingerprint() : stamp ?? null;
  }
  function currentDesignRequest() {
    if (pendingWork()) return false;
    try { return traitInfo().valid && !!designRequest && Design?.fingerprint?.(requestValues(), designOptions()) === designRequest.inputFingerprint; }
    catch { return false; }
  }
  function currentDesignResponse() {
    if (pendingWork() || !traitInfo().valid) return false;
    if (!designResponse || designResponseText !== designUI["design-response-input"].value) return false;
    if (designResponseMode === "import") {
      const stamp = importInputFingerprint();
      return stamp === designImportInputs || (!!appliedDesign && appliedDesign.requestId === designResponse.requestId
        && appliedDesign.designInputs === stamp);
    }
    if (currentDesignRequest()) return true;
    // Applying a candidate intentionally changes desired traits. Keep the same
    // reviewed response selectable while those applied inputs remain untouched.
    // Copying the request still requires its unchanged inputs; manual import is separate.
    try {
      return !!appliedDesign && appliedDesign.requestId === designRequest?.requestId
        && designResponse.requestId === designRequest?.requestId
        && appliedDesign.designInputs === Design.fingerprint(values(), designOptions());
    } catch { return false; }
  }
  function originalDesignEdits() {
    const candidate = designResponse?.candidates.find(item => item.id === selectedDesignId);
    return candidate ? Object.fromEntries(designEditFields.map(key => [key, candidate[key]])) : null;
  }
  function designEdits() {
    return Object.fromEntries(designEditFields.map(key => [key, designUI[`design-edit-${key}`].value]));
  }
  function clearDesignEditor() {
    designDrafts.clear();
    designRevisions.clear(); revisionPending = null;
    if (revisionUI["design-revision-result"]) revisionUI["design-revision-result"].hidden = true;
    designUI["design-editor"].hidden = true;
    for (const key of designEditFields) designUI[`design-edit-${key}`].value = "";
    designUI["design-editor-status"].textContent = "유형을 선택한 뒤 적용할 내용을 직접 수정할 수 있습니다.";
  }
  function selectedDesignValue() {
    if (!currentDesignResponse() || !selectedDesignId) throw new Error("현재 설정에 맞는 추천 유형을 먼저 선택해 주세요.");
    return Design.selectCandidate(revisionResponse(), selectedDesignId, designEdits(), selectionOptions());
  }
  function revisionResponse() {
    const revised = designRevisions.get(selectedDesignId);
    return revised ? { ...designResponse, candidates: designResponse.candidates.map(item => item.id === selectedDesignId ? revised : item) } : designResponse;
  }
  function needsDesignRevision() {
    if (fieldModes.target === "manual") return false;
    const baseline = designRevisions.get(selectedDesignId) || originalDesignEdits();
    if (!baseline) return false;
    const edits = designEdits();
    return ["personality", "ability"].some(key => Design.cleanProposalText(edits[key]).trim() !== baseline[key]);
  }
  function revisionStamp() {
    return JSON.stringify({ fields: values(), options: designOptions(), id: selectedDesignId, edits: designEdits(),
      response: designUI["design-response-input"].value, profile: globalThis.ZetaCharacterProfileUI?.getDraft?.() });
  }
  function updateDesignEditor(responseFresh) {
    const enabled = !!selectedDesignId && responseFresh && !designJob;
    designUI["design-editor"].disabled = !enabled;
    for (const key of designEditFields) {
      const input = designUI[`design-edit-${key}`];
      input.disabled = !enabled || fieldModes[key] === "manual" || (fieldModes.target === "manual" && ["personality", "ability"].includes(key));
      const text = (Design?.cleanProposalText ? Design.cleanProposalText(input.value) : input.value).trim();
      const limit = Design?.LIMITS?.[key] || 0;
      const suppressed = fieldModes.target === "manual" && ["personality", "ability"].includes(key);
      input.setAttribute("aria-invalid", String(!suppressed && !!selectedDesignId && (text.length > limit || (!["scene", "constraints"].includes(key) && !text.trim()))));
      designUI[`design-edit-${key}-count`].textContent = `${text.length.toLocaleString("ko-KR")} / ${limit.toLocaleString("ko-KR")}자${text !== input.value ? " · 표식 정리 후" : ""}${text.length > limit ? " · 한도 초과: 내용을 줄여 주세요. 자동으로 자르지 않습니다." : ""}`;
    }
    const original = originalDesignEdits();
    const changed = !!original && JSON.stringify(designEdits()) !== JSON.stringify(original);
    designUI["reset-design-edits"].disabled = !enabled || !changed;
    if (!selectedDesignId) return false;
    let error = "";
    if (!responseFresh) error = "참고 설정이나 추천 결과가 바뀌었습니다. 편집 내용은 남겨 두었지만 현재 자료의 추천을 다시 받아야 적용할 수 있습니다.";
    else if (designJob) error = "추천 요청을 처리 중입니다. 완료 후 편집할 수 있습니다.";
    else try {
      if (needsDesignRevision()) Design.candidateForEditing(revisionResponse(), selectedDesignId, designEdits(), selectionOptions());
      else selectedDesignValue();
    } catch (reason) { error = reason?.message || "편집한 내용을 확인해 주세요."; }
    designUI["design-editor-status"].textContent = error || (changed
      ? needsDesignRevision() ? "성격·능력이 바뀌었습니다. 아래 적용 버튼을 누르면 Gemini가 역할·배경·관계·장면을 다시 작성한 뒤 캐릭터와 프로필 미리보기에 반영합니다." : "직접 편집한 내용입니다. 아래 적용 버튼을 눌러야 내 캐릭터와 프롬프트에 반영됩니다."
      : "추천 내용은 여기에서 직접 수정할 수 있습니다. 적용하기 전까지 내 캐릭터 입력은 바뀌지 않습니다.");
    designUI["design-editor-status"].classList.toggle("error", !!error);
    if (!error && designFieldKeys.some(key => fieldModes[key] === "manual")) designUI["design-editor-status"].textContent += " 직접 입력한 항목은 위 ‘추천받을 항목’에서 수정하세요.";
    return enabled && !error;
  }
  function reviewedCandidates() {
    return designResponse.candidates.map(candidate => ({
      ...candidate, ...designRevisions.get(candidate.id), ...designDrafts.get(candidate.id)
    }));
  }
  let lastProfileText, lastProfileMode, lastProfileTemplate;
  function updateProfileReview(responseFresh) {
    if (!profileMode || !profileSummary || !profileReview || !profileRepair || !Design?.profileTemplate) return;
    const text = ui["prompt-recommendedProfile"].value;
    const mode = profileMode.value || "template";
    document.getElementById("design-profile-controls").hidden = !text.trim();
    profileReview.hidden = profileRepair.hidden = true;
    profileRepairText.hidden = true;
    profileRepairText.value = "";
    if (!text.trim()) return;
    if (text !== lastProfileText || mode !== lastProfileMode) {
      try {
        lastProfileTemplate = Design.profileTemplate(text, mode);
        lastProfileText = text; lastProfileMode = mode;
      } catch (error) {
        profileSummary.textContent = error.message;
        return;
      }
    }
    const template = lastProfileTemplate;
    if (!template) {
      profileSummary.textContent = mode === "off" ? "이번 캐릭터 추천 요청에서 프로필 원문을 제외합니다."
        : "모든 프로필의 분위기·역할·관계만 참고합니다.";
      return;
    }
    const manual = fieldModes.target === "manual";
    profileSummary.textContent = `프로필 ${template.count}개 · ${template.fields.length ? "공통 항목 " + template.fields.join(" · ") : "반복되는 항목은 AI가 본문에서 확인합니다."}`
      + (manual ? " · 직접 입력한 기본 설정은 유지합니다." : mode === "creative" ? " · 창작 범위 안에서 개성을 더합니다." : "");
    if (!responseFresh || manual || !template.fields.length) return;
    const candidates = reviewedCandidates();
    const issues = Design.inspectProfiles(template, candidates, { desired: requestValues(), fieldModes });
    const warnings = issues.map((list, index) => list.length
      ? `${index + 1}. ${candidates[index].title} · ${list.join(" · ")}` : "").filter(Boolean);
    profileReview.textContent = warnings.length ? ["공통 설정 확인", ...warnings].join("\n")
      : `후보 ${candidates.length}개 · 표시된 공통 항목에서 누락을 찾지 못했습니다.`;
    profileReview.classList.toggle("error", !!warnings.length);
    profileReview.hidden = false;
    profileRepair.hidden = !warnings.length;
    profileRepair.disabled = !!designJob;
  }
  function updateDesignState(announce = false) {
    if (!hasDesignUI) return;
    if (startFreshButton) startFreshButton.disabled = !draftReady || !!pendingContext || !sourceFields.some(key => ui[`prompt-${key}`].value.trim());
    if (undoWorkButton) undoWorkButton.disabled = !draftReady || !!pendingContext;
    if (announce) invalidateDesignJob();
    refreshFieldModeControls();
    updateContextControls();
    const requestFresh = currentDesignRequest(), responseFresh = currentDesignResponse();
    updateProfileReview(responseFresh);
    designUI["copy-design-request"].disabled = !requestFresh || requestOutputCleared || !designUI["design-request-output"].value.trim();
    if (downloadContext) downloadContext.disabled = designUI["copy-design-request"].disabled || !designRequest?.contextText;
    if (fileHelp) fileHelp.textContent = designRequest?.requiresContextFile ? fileInstruction
      : "외부 AI의 새 대화에 요청문만 붙여 넣으세요. 참고 자료 JSON은 별도 보관용입니다.";
    if (downloadRevision) downloadRevision.hidden = !revisionPending?.request?.requiresContextFile || !responseFresh
      || revisionPending.stamp !== revisionStamp();
    if (downloadRepair && (!responseFresh || announce)) {
      downloadRepair.hidden = true; repairAttachment = null;
    }
    designUI["parse-design-response"].disabled = !canImportDesignResponse();
    if (designRepairInput !== null && designRepairInput !== designUI["design-response-input"].value) clearQuoteRepair();
    designUI["repair-design-response"].disabled = designRepairInput === null || !canImportDesignResponse();
    const importNotice = document.getElementById("design-import-status");
    if (importNotice) {
      importNotice.hidden = !designResponse || designResponseMode !== "import";
      importNotice.textContent = "외부에서 가져온 추천 · 현재 에피소드·설정과의 일치 여부 미검증. 내용을 확인하고 후보를 선택해 적용하세요.";
    }
    designUI["apply-design-candidate"].disabled = !updateDesignEditor(responseFresh);
    designUI["build-design-request"].disabled = pendingWork() || !!designJob || !Design?.buildRequest || !traitInfo().valid;
    if (hasDesignApiUI) {
      designApiUI["recommend-design-api"].disabled = pendingWork() || designClosed || !!designJob || !Design?.buildRequest || !DesignService?.createService || !traitInfo().valid;
      designApiUI["cancel-design-api"].disabled = !designJob || designJob.controller.signal.aborted;
      designApiUI["recommend-design-api"].setAttribute("aria-busy", String(!!designJob));
    }
    const meaningfulDraft = ["target", "appearance", "scene", "constraints"].some(key => Core?.cleanCharacterField?.(key, ui[`prompt-${key}`].value));
    designUI["apply-design-candidate"].textContent = needsDesignRevision() ? "AI로 전체 재작성 후 적용" : meaningfulDraft
      ? "내 캐릭터를 추천으로 교체" : "내 캐릭터에 적용";
    if (revisionUI["cancel-design-revision"]) {
      revisionUI["copy-design-revision"].disabled = !revisionUI["design-revision-request"].value.trim();
      revisionUI["cancel-design-revision"].disabled = designJob?.kind !== "revision" || designJob.controller.signal.aborted;
      revisionUI["apply-design-revision"].disabled = !!designJob || !revisionPending || !revisionUI["design-revision-response"].value.trim();
      designUI["apply-design-candidate"].setAttribute("aria-busy", String(designJob?.kind === "revision"));
    }
    if (announce && designResponse && !responseFresh) designMessage("입력이나 추천 결과가 바뀌었습니다. 기존 후보·편집 내용은 유지했습니다. 현재 자료를 검토하고 ‘추천 결과 불러오기’를 다시 눌러 주세요.", true);
    else if (announce && designRequest && !requestFresh) designMessage("입력이 바뀌어 이전 요청문은 복사할 수 없습니다. 새 요청문을 만들거나, 공통 형식의 JSON을 ‘추천 결과 불러오기’로 가져오세요.", true);
    queueDraftSave();
  }
  function designError(error) {
    designMessage(typeof error?.message === "string" && error.message.length <= 500
      ? error.message : "추천 요청문과 붙여 넣은 결과를 확인해 주세요.", true);
  }
  function designApiMessage(text, error = false) {
    if (!hasDesignApiUI) return;
    designApiUI["design-api-status"].textContent = text;
    designApiUI["design-api-status"].classList.toggle("error", error);
  }
  function invalidateDesignJob() {
    if (!designJob || designJob.invalidated) return;
    designJob.invalidated = true;
    designJob.controller.abort();
    if (designJob.kind === "revision") revisionUI["design-revision-status"].textContent = "입력이나 선택이 바뀌어 전체 재작성을 취소했습니다. 늦게 도착한 결과는 적용하지 않습니다.";
    designApiMessage("입력이나 추천 결과가 바뀌어 진행 중인 요청을 취소했습니다. 늦게 도착하는 결과는 적용하지 않습니다.");
  }
  function prepareDesignRequest() {
    if (pendingWork()) throw new Error("새 작품의 설정을 적용하거나 현재 입력 유지를 선택한 뒤 추천을 요청하세요.");
    requireTraits();
    if (!Core.cleanCharacterField("episode", ui["prompt-episode"].value)) {
      revealWorkspaceField(ui["prompt-episode"], "source");
      ui["prompt-episode"].focus();
      throw new Error("에피소드 내용이 없습니다. 제타 공개 프로필에서 설정을 불러오거나 참고 자료의 ‘에피소드’에 도입 상황을 붙여 넣어 주세요. 소개·설정집은 선택입니다.");
    }
    if (!Design?.buildRequest) throw new Error("캐릭터 유형 추천 모듈을 불러오지 못했습니다. 확장을 다시 로드한 뒤 설정 화면을 열어 주세요.");
    const requestFields = requestValues();
    const next = Design.buildRequest(requestFields, designOptions());
    requestOutputCleared = false;
    designRequestSeed = cloneDraft({ fields: requestFields, ...designOptions() });
    // A request is not a result. Preserve prior JSON, selected candidate and edits
    // until a new response passes validation, including quota errors and cancel.
    if (designResponse && designResponseMode === "request") {
      const wasCurrent = currentDesignResponse();
      designResponseMode = "import";
      designImportInputs = wasCurrent ? importInputFingerprint() : null;
    }
    designRequest = next;
    designUI["design-request-output"].value = next.text;
    designUI["design-source-summary"].textContent = next.sourceSummary;
    designUI["design-request-result"].hidden = false;
    if (hasDesignApiUI) designApiUI["design-api-fallback"].hidden = true;
    updateDesignState();
    return next;
  }
  function canImportDesignResponse() {
    return !pendingWork() && !designClosed && !designJob && !imageBusy() && !exportJob && draftReady && !draftRestoring && !draftBlocked
      && !!Design?.parseImportedResponse && !!designUI["design-response-input"]?.value.trim();
  }
  function responseImportMessage(text, error = false) {
    designUI["design-response-status"].textContent = text;
    designUI["design-response-status"].hidden = !text;
    designUI["design-response-status"].classList.toggle("error", error);
  }
  function clearQuoteRepair() {
    designRepairInput = null;
    designUI["parse-design-response"].hidden = false;
    designUI["design-quote-repair"].hidden = true;
    designUI["repair-design-response"].disabled = true;
  }
  function renderResponseOriginal() {
    designUI["design-response-original"].hidden = !designResponseOriginalText;
    designUI["design-response-original-text"].value = designResponseOriginalText;
  }
  function previewQuoteRepair() {
    clearQuoteRepair();
    const pasted = designUI["design-response-input"].value;
    if (!pasted || pasted.length > Design?.MAX_RESPONSE_CHARS || !/(?:}|```)\s*$/.test(pasted)) return;
    try {
      const repair = Design.repairImportedResponseQuotes?.(pasted);
      if (repair && repair.text !== pasted) {
        designRepairInput = pasted;
        const details = [[repair.quoteCount, "따옴표"], [repair.lineBreakCount, "줄바꿈"], [repair.tabCount, "탭"]]
          .filter(([count]) => count).map(([count, name]) => `${name} ${count}곳`).join(" · ");
        designUI["design-quote-repair-note"].textContent = `내용 속 ${details}을 복구하면 추천 ${repair.response.candidates.length}개를 불러올 수 있습니다. 원문은 별도로 보관하며, 내 캐릭터에 자동 적용하지 않습니다.`;
        designUI["design-quote-repair"].hidden = false;
        designUI["parse-design-response"].hidden = true;
      }
    } catch { /* Ambiguous syntax and invalid content require a new AI response. */ }
  }
  function reportResponseImportError(error) {
    previewQuoteRepair();
    designError(error);
    responseImportMessage(`${designUI["design-status"].textContent} 기존 카드와 내 캐릭터는 유지했습니다.`, true);
    updateDesignState();
  }
  function adoptManualDesignResponse(pasted) {
    let mode = "import";
    if (currentDesignRequest()) {
      try { Design.parseResponse(pasted, designRequest); mode = "request"; } catch { /* Manual imports also accept the common format. */ }
    }
    return adoptDesignResponse(pasted, mode);
  }
  function announceResponseImport(response, repaired = false) {
    clearQuoteRepair();
    responseImportMessage(`${repaired ? "JSON 표기를 복구하고 " : ""}추천 ${response.candidates.length}개와 설정 요약을 갱신했습니다. 내 캐릭터는 후보를 선택해 적용할 때 바뀝니다.`);
    revealWorkspaceField(designUI["design-world-summary"], "character");
    queueDraftSave();
  }
  function adoptDesignResponse(pasted, mode = "request") {
    const response = mode === "import" ? Design.parseImportedResponse(pasted) : Design.parseResponse(pasted, designRequest);
    const importedInputs = mode === "import" ? importInputFingerprint() : null;
    // Commit only after validation; invalid JSON never discards the reviewed result.
    designResponse = response; designResponseText = pasted; selectedDesignId = "";
    designResponseMode = mode; designImportInputs = importedInputs;
    clearDesignEditor();
    designUI["design-world-summary"].textContent = response.worldSummary || "제공되지 않음 · 입력한 소개를 유지합니다.";
    designUI["design-cast-summary"].textContent = response.castSummary || "제공되지 않음 · 입력한 기존 인물 설정을 유지합니다.";
    designUI["design-unknowns"].textContent = response.unknowns.join("\n") || "AI가 미확인 사항을 별도로 적지 않았습니다. 링크 열람과 설정의 정확성을 직접 확인하세요.";
    designUI["design-selected-preview"].textContent = "유형을 선택하면 적용할 내용을 미리 볼 수 있습니다.";
    renderDesignCandidates(); designUI["design-results"].hidden = false; updateDesignState();
    designMessage(`추천 ${response.candidates.length}개 · ${mode === "import" ? "공통 형식으로 불러왔습니다. 현재 에피소드·설정과 맞는지 검토하고 선택하세요." : "내용과 미확인 정보를 검토하고 선택하세요."}`);
    return response;
  }
  function designJobCurrent(job) {
    if (job.kind === "revision") return !designClosed && designJob === job && !job.invalidated
      && !job.controller.signal.aborted && currentDesignResponse() && revisionStamp() === job.stamp;
    return !designClosed && designJob === job && !job.invalidated && !job.controller.signal.aborted
      && designRequest === job.request && currentDesignRequest()
      && designUI["design-response-input"].value === job.responseText;
  }
  async function requestDesignRecommendation() {
    if (designClosed || designJob) return;
    let job;
    try {
      // Build the manual handoff first, so missing credentials, quota and network
      // failures never remove the API-free path or silently change the draft.
      const request = prepareDesignRequest();
      job = { request, responseText: designUI["design-response-input"].value,
        controller: new AbortController(), invalidated: false };
      designJob = job; updateDesignState();
      designMessage("추천 요청문 준비됨 · API 실패 시에도 복사해 사용할 수 있습니다.");
      designApiMessage("Gemini에 캐릭터 유형·외형·성격·능력 추천을 요청하고 있습니다. 이 탭을 열어 두세요.");
      if (!DesignService?.createService) throw new Error("unavailable");
      designService ??= DesignService.createService({ chromeApi: globalThis.chrome });
      const options = designOptions();
      const requestFields = requestValues(), sources = options.sources.map(source => ({ ...source }));
      const reuseContext = hasContextUI && contextUI["design-reuse-context"].checked === true;
      sourceRevision++;
      if (reuseContext) {
        try {
          if (!contextStore) throw new Error("unavailable");
          const saved = await contextStore.save(sourceSnapshot(requestFields));
          if (!designJobCurrent(job)) return;
          contextMessage(`다음 창에서도 사용할 참고 설정을 보관했습니다: ${new Date(saved.savedAt).toLocaleString("ko-KR")}. Gemini 파일 연결을 확인하고 있습니다.`);
        } catch {
          contextMessage("참고 설정을 보관하지 못해 파일 재사용 요청을 시작하지 않았습니다. 브라우저 저장소를 확인하거나 재사용을 끄고 다시 요청하세요.", true);
          throw new Error("context storage unavailable");
        }
      }
      const result = await designService.recommend({ fields: requestFields, sources, ...bookOptions(),
        profileMode: options.profileMode,
        count: options.count, creativity: options.creativity, fieldModes: options.fieldModes, signal: job.controller.signal, reuseContext });
      if (!designJobCurrent(job)) return;
      if (result?.requestId !== request.requestId || typeof result.text !== "string") throw new Error("invalid result");
      // Validate before replacing the editable response; never trust a remote
      // JSON object or apply a candidate just because the HTTP request succeeded.
      Design.parseResponse(result.text, request);
      designUI["design-response-input"].value = result.text;
      const response = adoptDesignResponse(result.text);
      designApiMessage(`Gemini 추천 ${response.candidates.length}개를 받았습니다. 후보와 미확인 정보를 검토한 뒤 선택해 적용하세요.`);
      if (result.context?.mode === "file") {
        const expiry = new Date(result.context.expiresAt);
        contextMessage(`${result.context.reused ? "이전에 업로드한 설정 파일을 재사용했습니다." : "설정을 새 Gemini 참조 파일로 업로드했습니다."}${Number.isFinite(expiry.getTime()) ? ` 만료: ${expiry.toLocaleString("ko-KR")}.` : ""} 파일 내용도 입력 토큰·한도에 포함됩니다.`);
      } else if (!reuseContext) contextMessage("이번 추천은 설정 본문을 요청문에 포함해 전송했습니다. 보관한 참고 설정은 변경하지 않았습니다.");
    } catch (error) {
      if (!job) { updateDesignState(); designError(error); return; }
      if (!designJobCurrent(job)) return;
      let safe;
      try { safe = DesignService?.safeError?.(error); } catch { /* Never expose raw credential-bearing exceptions. */ }
      const reason = safe?.code === "RATE_LIMIT"
        ? "Gemini 요청 한도에 도달했습니다. 자동 재시도하거나 다른 유료 모델로 전환하지 않습니다."
        : typeof safe?.message === "string" && safe.message.length <= 500 ? safe.message
          : "Gemini 추천을 완료하지 못했습니다. API 설정과 연결 상태를 확인해 주세요.";
      designApiUI["design-api-fallback"].hidden = false;
      revealWorkspaceField(designUI["design-request-output"]);
      revealWorkspaceField(designUI["design-response-input"]);
      designApiMessage(`${reason} ${job.request.requiresContextFile ? fileInstruction : "아래 ‘추천 요청문 복사’로 외부 AI에 전달하고 JSON 결과를 붙여 넣어 계속할 수 있습니다."}`, true);
    } finally {
      if (designJob === job) { designJob = null; updateDesignState(); }
    }
  }
  function selectedDesignPreview(loadEditor = false) {
    if (!currentDesignResponse()) throw new Error("현재 설정에 맞는 추천 결과를 먼저 확인해 주세요.");
    const selected = Design.selectCandidate(revisionResponse(), selectedDesignId, undefined, selectionOptions());
    if (loadEditor) {
      const draft = { ...(designDrafts.get(selectedDesignId) || originalDesignEdits()) };
      for (const key of designFieldKeys) if (fieldModes[key] === "manual") draft[key] = selected.fields[key];
      if (fieldModes.target === "manual") { draft.personality = ""; draft.ability = ""; }
      designDrafts.set(selectedDesignId, { ...draft });
      for (const key of designEditFields) designUI[`design-edit-${key}`].value = draft[key];
      designUI["design-editor"].hidden = false;
    }
    designUI["design-selected-preview"].textContent = [
      ...(designResponseMode === "import" ? ["외부에서 가져온 추천 · 현재 에피소드·설정과의 일치 여부를 검증하지 않았습니다."] : []),
      `추천 근거·이야기와의 연결:\n${selected.rationale}`,
      `참고 자료 ID: ${selected.sourceIds.join(", ") || "없음"} (AI가 제시한 참조이며 자동 검증 결과가 아닙니다.)`,
      `새로 보완한 설정·확인할 사항:\n${selected.uncertainties.join("\n") || "별도 표기 없음 · 설정과 직접 비교해 주세요."}`
    ].join("\n\n");
    for (const card of designUI["design-candidates"].children) {
      const choose = [...card.children].find(node => node.dataset?.designCandidateId);
      const chosen = choose?.dataset.designCandidateId === selectedDesignId;
      if (choose) choose.setAttribute("aria-pressed", String(chosen));
      card.classList.toggle("selected", chosen);
    }
    updateDesignState();
    return selected;
  }
  function renderDesignCandidates() {
    const nodes = designResponse.candidates.map(candidate => {
      const card = document.createElement("article"), heading = document.createElement("h4");
      const detail = document.createElement("p"), choose = document.createElement("button");
      card.className = "design-candidate"; heading.textContent = candidate.title;
      detail.textContent = `${candidate.target}\n\n추천 근거\n${candidate.rationale}`;
      choose.type = "button"; choose.textContent = `${candidate.title} 선택`;
      choose.dataset.designCandidateId = candidate.id;
      choose.setAttribute("aria-pressed", "false");
      choose.addEventListener("click", () => {
        try {
          if (!currentDesignResponse()) throw new Error("입력이나 결과가 바뀌었습니다. 현재 설정의 추천 결과를 다시 확인해 주세요.");
          invalidateDesignJob();
          selectedDesignId = candidate.id; selectedDesignPreview(true);
          designMessage("후보를 편집한 뒤 적용하세요. 후보별 편집 내용은 유지됩니다.");
        } catch (error) { designError(error); }
      });
      card.replaceChildren(heading, detail, choose); return card;
    });
    designUI["design-candidates"].replaceChildren(...nodes);
  }
  function applySelectedDesign(selected, revisedCandidate = null) {
    if (imageBusy()) throw new Error("이미지 요청을 마치거나 취소한 뒤 적용해 주세요.");
    if (globalThis.ZetaCharacterProfileUI?.isApplying?.()) throw new Error("프로필 입력 요청을 마친 뒤 다시 적용해 주세요.");
    // Imported JSON is not trusted to honor the prompt. Keep direct inputs at
    // the final apply boundary, including whitespace and intentionally empty fields.
    const protectedFields = { ...selected.fields };
    for (const key of designFieldKeys) if (fieldModes[key] === "manual") protectedFields[key] = ui[`prompt-${key}`].value;
    selected = { ...selected, fields: protectedFields, recommendation: { ...selected.recommendation,
      ...(fieldModes.appearance === "manual" ? { appearance: Core.cleanCharacterField("appearance", values().appearance) } : {}) } };
    const nextFields = { ...rawValues(), ...selected.fields };
    const nextValues = Traits?.mergeFields ? Traits.mergeFields(nextFields, traitSelections, { strict: false }) : nextFields;
    // Compare against the unedited, synchronized candidate, not its raw target
    // (applying a candidate also writes its personality and ability lines).
    const untouched = Design.selectCandidate(designResponse, selectedDesignId, undefined, selectionOptions()).fields;
    const original = originalConditions(), nextOrigins = {};
    for (const key of designFieldKeys) {
      if (fieldModes[key] === "manual" || nextFields[key] !== untouched[key] || nextFields[key] === original[key]) continue;
      nextOrigins[key] = { original: original[key], applied: nextFields[key] };
    }
    const designInputs = designResponseMode === "import" ? importInputFingerprint(nextValues) : Design.fingerprint(nextValues, designOptions());
    if (revisedCandidate) {
      const profileCore = globalThis.ZetaCharacterProfileCore;
      if (!profileCore) throw new Error("프로필 모듈을 불러오지 못했습니다. 화면을 다시 열어 주세요.");
      profileCore.normalizeDraft(profileCore.fromFields(selected.fields));
    }
    const cleanedEdits = { title: selected.title, ...selected.fields,
      personality: selected.recommendation.personality, ability: selected.recommendation.ability };
    const boundSources = sourceFingerprint();
    aiOrigins = nextOrigins;
    designDrafts.set(selectedDesignId, cleanedEdits);
    if (revisedCandidate) designRevisions.set(selectedDesignId, { ...revisedCandidate, ...cleanedEdits });
    for (const key of designEditFields) designUI[`design-edit-${key}`].value = cleanedEdits[key];
    for (const [key, text] of Object.entries(selected.fields)) {
      ui[`prompt-${key}`].value = text;
      ui[`prompt-${key}`].dispatchEvent(new Event("input", { bubbles: true }));
    }
    for (const key of recommendationFields) {
      ui[`recommendation-${key}`].value = selected.recommendation[key]; updateRecommendationCount(key);
    }
    recommendation = { ...selected.recommendation, variant: 0 };
    recommendationInputs = inputFingerprint(); recommendationEdited = true;
    appliedDesign = { id: selectedDesignId, title: selected.title,
      rationale: selected.rationale, uncertainties: [...selected.uncertainties],
      referenceSummary: { ...selected.referenceSummary }, sourceFingerprint: boundSources,
      requestId: designResponse.requestId, designInputs };
    sourceFields.forEach(updateCount);
    ui["recommendation-result"].hidden = false;
    ui["recommendation-rationale"].textContent = selected.rationale;
    ui["recommendation-warnings"].textContent = [
      "외부 AI가 제안하고 사용자가 선택한 내용입니다. 원문 검증 결과가 아니며 이미지 요청에는 위 세계관·등장인물 요약과 설정집 링크를 사용합니다.",
      ...selected.uncertainties
    ].join("\n");
    ui["recommendation-warnings"].hidden = false;
    if (revisedCandidate) {
      globalThis.ZetaCharacterProfileUI?.refreshFromFields?.();
      selectedDesignPreview();
    }
    updateRecommendationState(); updateResultActions(); updateDesignState();
    recommendationMessage("추천 적용됨 · 편집 후 이미지 프롬프트를 만드세요.");
    designMessage(revisedCandidate
      ? "전체 설정을 재작성해 캐릭터와 프로필 미리보기에 반영했습니다. ‘제타에 적용’에서 확인하세요."
      : "내 캐릭터에 반영했습니다. ‘제타에 적용’에서 프로필을 준비할 수 있습니다.");
  }
  function applyRevisionText(text, pending) {
    if (!pending || pending.stamp !== revisionStamp() || !currentDesignResponse()) {
      throw new Error("재작성 요청 뒤 입력이나 후보가 바뀌었습니다. 현재 편집 내용으로 다시 적용해 주세요.");
    }
    const response = Design.parseRevisionResponse(text, pending.request), candidate = response.candidates[0];
    const updated = { ...designResponse, candidates: designResponse.candidates.map(item => item.id === candidate.id ? candidate : item) };
    const selected = Design.selectCandidate(updated, candidate.id, undefined, selectionOptions());
    applySelectedDesign(selected, candidate);
    revisionPending = null;
    revisionUI["design-revision-result"].hidden = true;
  }
  async function reviseAndApplyDesign() {
    let job;
    try {
      if (!currentDesignResponse() || imageBusy()) throw new Error("현재 추천과 이미지 요청 상태를 확인한 뒤 적용해 주세요.");
      const input = { fields: cloneDraft(values()), sources: cloneDraft(contextSources), ...bookOptions(), count: designOptions().count, creativity: designOptions().creativity, fieldModes: { ...fieldModes },
        profileMode: designOptions().profileMode,
        response: cloneDraft(revisionResponse()), id: selectedDesignId, edits: designEdits(),
        reuseContext: hasContextUI && contextUI["design-reuse-context"].checked === true };
      const request = Design.buildRevisionRequest(input.fields, designOptions(), input.response, input.id, input.edits);
      revisionPending = { request, stamp: revisionStamp() };
      revisionUI["design-revision-request"].value = request.text;
      revisionUI["design-revision-response"].value = "";
      revisionUI["design-revision-result"].hidden = false;
      job = { ...revisionPending, kind: "revision", controller: new AbortController(), invalidated: false };
      designJob = job; updateDesignState();
      revisionUI["design-revision-status"].textContent = "Gemini가 수정한 성격·능력에 맞춰 역할·배경·관계·장면을 재작성하고 있습니다.";
      if (!DesignService?.createService) throw new Error("unavailable");
      designService ??= DesignService.createService({ chromeApi: globalThis.chrome });
      const result = await designService.revise({ ...input, signal: job.controller.signal });
      if (!designJobCurrent(job)) return;
      if (result?.requestId !== request.requestId || typeof result.text !== "string") throw new Error("invalid result");
      // Release the request before input events from the atomic local apply invalidate it.
      designJob = null;
      applyRevisionText(result.text, revisionPending);
    } catch (error) {
      if (!job) { designError(error); return; }
      if (designJob && !designJobCurrent(job)) return;
      let safe;
      try { safe = DesignService?.safeError?.(error); } catch { /* Do not display raw provider errors. */ }
      const reason = designJob === null && typeof error?.message === "string" && error.message.length <= 500
        ? error.message : safe?.message || "전체 재작성을 완료하지 못했습니다. Google 키와 연결 상태를 확인해 주세요.";
      revisionUI["design-revision-status"].textContent = `${reason} 기존 캐릭터·프로필은 유지했습니다. 재작성 요청문을 복사해 외부 AI의 JSON 결과를 붙여 넣을 수도 있습니다.`;
      if (job.request.requiresContextFile) revisionUI["design-revision-status"].textContent += " 재작성 참고 자료 JSON도 함께 첨부하세요.";
      designMessage("전체 재작성을 완료하지 못해 이전 내용은 적용하지 않았습니다. 아래 재작성 안내를 확인해 주세요.", true);
    } finally {
      if (designJob === job) designJob = null;
      updateDesignState();
    }
  }
  async function downloadReferences(request, isCurrent) {
    if (!request?.contextText || !isCurrent() || designClosed || pendingWork()) return;
    let url;
    try {
      url = URL.createObjectURL(new Blob([request.contextText], { type: "application/json;charset=utf-8" }));
      const filename = `ZetaWebProgram/characters/zeta-character-context-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
      const id = await globalThis.chrome.downloads.download({ url, filename, saveAs: false, conflictAction: "uniquify" });
      if (!Number.isInteger(id) || id < 0) throw new Error();
      if (isCurrent()) designMessage(`참고 자료 JSON 다운로드를 시작했습니다. 다운로드 폴더에서 ${filename} 파일을 확인하세요.`);
    } catch {
      if (isCurrent()) designMessage("참고 자료 JSON 저장을 시작하지 못했습니다. 다운로드 권한과 저장 위치를 확인하세요.", true);
    } finally { if (url) URL.revokeObjectURL(url); }
  }
  if (hasDesignUI) {
    downloadContext?.addEventListener("click", () => {
      const current = designRequest;
      downloadReferences(current, () => designRequest === current && currentDesignRequest() && !requestOutputCleared);
    });
    downloadRevision?.addEventListener("click", () => {
      const current = revisionPending;
      downloadReferences(current?.request, () => current === revisionPending && currentDesignResponse() && current.stamp === revisionStamp());
    });
    downloadRepair?.addEventListener("click", () => {
      const current = repairAttachment;
      downloadReferences(current, () => current === repairAttachment && currentDesignResponse());
    });
    document.getElementById("copy-design-format")?.addEventListener("click", async () => {
      const example = document.getElementById("design-format-example");
      if (!example?.textContent) return;
      try {
        await navigator.clipboard.writeText(example.textContent);
        designMessage("공통 JSON 예시를 복사했습니다. 외부 AI에 이 형식으로 결과를 요청하세요.");
      } catch {
        revealWorkspaceField(example, "character");
        designMessage("예시를 자동으로 복사하지 못했습니다. 펼쳐진 공통 JSON 예시를 선택해 직접 복사해 주세요.", true);
      }
    });
    for (const id of ["profile-draft-name", "profile-draft-description"]) {
      document.getElementById(id)?.addEventListener("input", () => {
        if (designJob?.kind === "revision") invalidateDesignJob();
      });
    }
    for (const id of ["profile-prepare", "profile-apply"]) {
      document.getElementById(id)?.addEventListener("click", () => {
        if (designJob?.kind === "revision") invalidateDesignJob();
      });
    }
    if (revisionUI["copy-design-revision"]) {
      revisionUI["copy-design-revision"].addEventListener("click", async () => {
        const text = revisionUI["design-revision-request"].value;
        if (!text.trim()) return;
        try { await navigator.clipboard.writeText(text); }
        catch {
          if (revisionUI["design-revision-request"].value !== text) return;
          revealWorkspaceField(revisionUI["design-revision-request"], "character"); revisionUI["design-revision-request"].focus(); revisionUI["design-revision-request"].select();
        }
      });
      revisionUI["design-revision-response"].addEventListener("input", () => updateDesignState());
      revisionUI["apply-design-revision"].addEventListener("click", () => {
        if (designJob) return;
        try { applyRevisionText(revisionUI["design-revision-response"].value, revisionPending); }
        catch (error) { designError(error); }
      });
      revisionUI["cancel-design-revision"].addEventListener("click", () => {
        invalidateDesignJob(); updateDesignState();
        revisionUI["design-revision-status"].textContent = "재작성을 취소했습니다. 편집 내용과 기존 캐릭터·프로필은 유지합니다.";
      });
    }
    for (const key of designEditFields) {
      const input = designUI[`design-edit-${key}`];
      input.addEventListener("input", () => {
        if (designJob?.kind === "revision") invalidateDesignJob();
        if (!selectedDesignId || !currentDesignResponse() || designJob) return;
        designDrafts.set(selectedDesignId, designEdits());
        updateDesignState();
      });
      input.addEventListener("change", () => {
        if (designJob?.kind === "revision") invalidateDesignJob();
        if (!selectedDesignId || !currentDesignResponse() || designJob) return;
        // Clean completed edits, without moving the caret during typing/IME composition.
        if (Design?.cleanProposalText) input.value = Design.cleanProposalText(input.value);
        designDrafts.set(selectedDesignId, designEdits()); updateDesignState();
      });
    }
    designUI["reset-design-edits"].addEventListener("click", () => {
      if (!selectedDesignId || !currentDesignResponse() || designJob) return;
      designDrafts.delete(selectedDesignId); designRevisions.delete(selectedDesignId); selectedDesignPreview(true);
      designMessage("선택한 후보의 편집칸을 원래 추천으로 되돌렸습니다. 이미 적용한 내 캐릭터 입력은 바꾸지 않았습니다.");
    });
    designUI["design-count"].addEventListener("change", () => updateDesignState(true));
    designUI["design-creativity"].addEventListener("change", () => updateDesignState(true));
    profileMode?.addEventListener("change", () => updateDesignState(true));
    profileRepair?.addEventListener("click", async () => {
      if (!currentDesignResponse() || designJob || profileRepair.hidden) return;
      try {
        const result = Design.buildProfileRepairRequest({ ...designResponse, candidates: reviewedCandidates() }, requestValues(), designOptions());
        const text = result.text;
        repairAttachment = result.requiresContextFile ? result : null;
        if (downloadRepair) downloadRepair.hidden = !repairAttachment;
        profileRepairText.value = text;
        try {
          await navigator.clipboard.writeText(text);
          if (profileRepairText.value === text) designMessage(repairAttachment ? "보완 요청문을 복사했습니다. 보완 참고 자료 JSON도 함께 첨부하세요." : "보완 요청문을 복사했습니다. 외부 AI의 새 대화에 붙여 넣고 받은 JSON을 ‘추천 결과 불러오기’로 확인하세요.");
        } catch {
          if (profileRepairText.value !== text) return;
          profileRepairText.hidden = false; profileRepairText.focus(); profileRepairText.select();
          designMessage("보완 요청문을 선택했습니다. Ctrl+C 또는 ⌘C로 복사해 외부 AI의 새 대화에 붙여 넣으세요.", true);
        }
      } catch (error) { designError(error); }
    });
    designUI["design-response-input"].addEventListener("input", event => {
      if (!event.isComposing) previewQuoteRepair(); else clearQuoteRepair();
      responseImportMessage(""); updateDesignState(true);
    });
    designUI["build-design-request"].addEventListener("click", () => {
      if (designJob) return;
      try {
        prepareDesignRequest();
        revealWorkspaceField(designUI["design-request-output"], "character");
        revealWorkspaceField(designUI["design-response-input"]);
        designMessage(designRequest.requiresContextFile ? fileInstruction : "요청문을 복사해 외부 AI의 새 대화에 붙여 넣고, 받은 JSON을 불러오세요.");
      } catch (error) { updateDesignState(); designError(error); }
    });
    designUI["copy-design-request"].addEventListener("click", async () => {
      if (!currentDesignRequest()) { updateDesignState(true); return; }
      const request = designRequest;
      const text = designUI["design-request-output"].value;
      if (requestOutputCleared || !text.trim() || text !== request.text) return;
      try {
        await navigator.clipboard.writeText(text);
        if (request === designRequest && currentDesignRequest() && designUI["design-request-output"].value === text) designMessage(request.requiresContextFile ? `추천 요청문을 복사했습니다. ${fileInstruction}` : "추천 요청문을 복사했습니다. 이전 작품이 섞이지 않도록 외부 AI의 새 대화에 붙여 넣으세요.");
      } catch {
        if (request !== designRequest || !currentDesignRequest() || designUI["design-request-output"].value !== text) return;
        revealWorkspaceField(designUI["design-request-output"], "character");
        designUI["design-request-output"].focus(); designUI["design-request-output"].select();
        designMessage("자동 복사가 차단되어 요청문을 선택했습니다. Ctrl+C 또는 ⌘C로 복사해 주세요.", true);
      }
    });
    designUI["parse-design-response"].addEventListener("click", () => {
      if (!canImportDesignResponse()) return;
      try {
        const pasted = designUI["design-response-input"].value;
        announceResponseImport(adoptManualDesignResponse(pasted));
      } catch (error) {
        reportResponseImportError(error);
      }
    });
    designUI["repair-design-response"].addEventListener("click", () => {
      if (!canImportDesignResponse() || designRepairInput === null) return;
      const original = designUI["design-response-input"].value;
      if (original !== designRepairInput) { clearQuoteRepair(); return; }
      try {
        const repair = Design.repairImportedResponseQuotes(original);
        if (repair.text === original) { clearQuoteRepair(); return; }
        const response = adoptManualDesignResponse(repair.text);
        designResponseOriginalText = original;
        designUI["design-response-input"].value = repair.text;
        renderResponseOriginal(); updateDesignState();
        announceResponseImport(response, true);
      } catch (error) { reportResponseImportError(error); }
    });
    designUI["apply-design-candidate"].addEventListener("click", () => {
      if (designClosed || designJob) return;
      try {
        if (imageBusy()) throw new Error("이미지 요청이 진행 중입니다. 완료하거나 취소한 뒤 캐릭터 추천을 적용해 주세요.");
        if (needsDesignRevision()) { void reviseAndApplyDesign(); return; }
        applySelectedDesign(selectedDesignValue());
      } catch (error) { designError(error); }
    });
    if (!Design?.buildRequest) {
      designUI["build-design-request"].disabled = true;
      designMessage("캐릭터 유형 추천 모듈을 불러오지 못했습니다. 기존 캐릭터 입력과 이미지 프롬프트 기능은 사용할 수 있습니다.", true);
    }
    updateDesignState();
  }
  if (hasDesignApiUI) {
    designApiUI["recommend-design-api"].addEventListener("click", requestDesignRecommendation);
    designApiUI["cancel-design-api"].addEventListener("click", () => {
      if (!designJob) return;
      designJob.invalidated = true; designJob.controller.abort(); updateDesignState();
      designApiMessage("캐릭터 추천 요청을 취소했습니다. 요청문은 유지했으며 ‘추천 요청문 복사’로 계속할 수 있습니다. 이미 처리된 요청은 사용량에 반영될 수 있습니다.");
      designApiUI["design-api-fallback"].hidden = false;
      revealWorkspaceField(designUI["design-request-output"]);
      revealWorkspaceField(designUI["design-response-input"]);
    });
    globalThis.addEventListener?.("pagehide", () => {
      designClosed = true;
      if (designJob) { designJob.invalidated = true; designJob.controller.abort(); }
      updateDesignState();
    });
    if (!DesignService?.createService) designApiMessage("Gemini 연결 모듈을 불러오지 못했습니다. ‘추천 요청문 만들기’와 복사는 사용할 수 있습니다.", true);
  }
  function updateCount(key) {
    const rawCount = ui[`prompt-${key}`].value.trim().length;
    const count = ["target", "appearance"].includes(key) ? values()[key].trim().length : rawCount;
    const linked = key === "worldbook" && (Core?.getLorebookSources?.(contextSources).length || 0);
    const summarized = !!appliedDesign && currentDesignSummary() && ["concept", "worldbook", "character"].includes(key)
      && !!appliedDesign.referenceSummary[key === "character" ? "character" : "concept"];
    const limit = linked || summarized ? Core.MAX_SOURCE_CHARS : Core?.CHARACTER_FIELD_LIMITS?.[key];
    const label = linked && contextBooks.length ? `설정집 ${linked}개 중 ${contextBooks.length}개 본문 저장 · 원문은 참고 자료에서 확인`
      : linked ? `${count.toLocaleString("ko-KR")}자 · 설정집 ${linked}개 링크만 수집 · 본문 미수집 · 직접 입력한 텍스트는 유지`
      : summarized ? `${count.toLocaleString("ko-KR")}자 · 원문 보존 · 최종 요청문에는 선택한 요약 사용`
      : sourceFields.includes(key)
      ? `${count.toLocaleString("ko-KR")}자 · 최종 프롬프트 권장 ${promptWarningLimit.toLocaleString("ko-KR")}자`
      : `${count.toLocaleString("ko-KR")} / ${limit?.toLocaleString("ko-KR") || "?"}자`;
    ui[`prompt-${key}-count`].textContent = label + (count !== rawCount ? " · 버튼으로 선택한 조건 포함" : "")
      + (count > limit ? " · 한도 초과: 내용을 줄여 주세요. 자동으로 자르지 않습니다." : "");
  }
  function showWorkflow() {
    const local = ui["workflow-mode"].value === "prompt";
    if (!local && designJob) {
      ui["workflow-mode"].value = "prompt";
      ui["workflow-status"].textContent = "추천 요청 중입니다. 완료하거나 취소한 뒤 전환하세요.";
      ui["workflow-status"].classList.toggle("error", true);
      ui["image-workflow"].hidden = true; ui["prompt-workflow"].hidden = false;
      globalThis.ZetaCharacterWorkspaceUI?.syncWorkflow?.(ui["workflow-mode"].value);
      return;
    }
    if (local && imageBusy()) {
      ui["workflow-mode"].value = "image";
      ui["workflow-status"].textContent = "이미지 요청 중입니다. 완료하거나 취소한 뒤 전환하세요.";
      ui["workflow-status"].classList.toggle("error", true);
      ui["image-workflow"].hidden = false;
      ui["prompt-workflow"].hidden = true;
      globalThis.ZetaCharacterWorkspaceUI?.syncWorkflow?.(ui["workflow-mode"].value);
      return;
    }
    ui["image-workflow"].hidden = local;
    ui["prompt-workflow"].hidden = !local;
    ui["workflow-status"].textContent = "";
    ui["workflow-status"].classList.toggle("error", false);
    updateResultActions();
    globalThis.ZetaCharacterWorkspaceUI?.syncWorkflow?.(ui["workflow-mode"].value);
  }
  for (const key of designFieldKeys) {
    const control = fieldModeUI[key];
    for (const mode of ["recommend", "manual"]) control[mode]?.addEventListener("click", () => {
      if (fieldModes[key] === mode) return;
      fieldModes = { ...fieldModes, [key]: mode };
      updateDesignState(true); queueDraftSave();
      if (mode === "manual") control.input?.focus();
    });
    control.input?.addEventListener("input", () => {
      if (fieldModes[key] !== "manual") return;
      ui[`prompt-${key}`].value = control.input.value;
      ui[`prompt-${key}`].dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  refreshFieldModeControls();
  ui["workflow-mode"].addEventListener("change", showWorkflow);
  ui["image-prompt"].addEventListener("input", updateResultActions);
  for (const key of fields) {
    ui[`prompt-${key}`].addEventListener("input", () => {
      // Trait buttons and candidate application also dispatch input events.
      if (aiOrigins[key] && aiOrigins[key].applied !== ui[`prompt-${key}`].value) delete aiOrigins[key];
      if (sourceFields.includes(key)) {
        sourceRevision++;
        if (contextStore) contextMessage("참고 설정을 수정했습니다. 재사용을 켜고 다음 추천을 요청하면 변경된 설정을 보관하고 새 파일로 연결합니다.");
      }
      if (sourceFields.includes(key)) sourceFields.forEach(updateCount); else updateCount(key);
      updateRecommendationState(); updateResultActions(); updateDesignState(true);
      if (generated) message(fresh() ? "현재 입력에 맞는 결과입니다." : "입력이 바뀌었습니다. 아래 결과는 이전 입력 기준입니다. 다시 생성한 뒤 복사하거나 적용해 주세요.");
    });
  }
  ui["local-prompt-form"].addEventListener("submit", event => {
    event.preventDefault();
    if (pendingWork()) { message("새 작품의 설정을 적용하거나 현재 입력 유지를 선택하세요.", true); return; }
    if (!Core?.buildCharacterPrompt) {
      message("프롬프트 모듈을 불러오지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.", true);
      return;
    }
    try {
      requireTraits();
      let input = values();
      if (!currentDesignSummary()) throw new Error("참고 설정이 바뀌어 이전 추천의 세계관 요약을 사용할 수 없습니다. 캐릭터 유형 추천을 새로 받거나 로컬 추천으로 교체해 주세요.");
      if (!currentRecommendation()) {
        if (recommendation && recommendationEdited) {
          updateRecommendationState();
          throw new Error("입력이 바뀌었습니다. 편집한 추천을 보존했습니다. ‘편집한 추천 교체해 다시 추천’ 또는 ‘편집한 추천 유지’를 먼저 선택해 주세요.");
        }
        makeRecommendation();
      }
      input = effectivePromptInput(input);
      generated = Core.buildCharacterPrompt(input, { recommendation: recommendationValues(), sources: contextSources });
      generatedInputs = outputFingerprint();
      ui["local-prompt-output"].value = generated;
      ui["local-prompt-result"].hidden = false;
      revealWorkspaceField(ui["local-prompt-output"], "image");
      renderGeneratedCount();
      const linked = Core.getLorebookSources(contextSources).length;
      message(linked
        ? `프롬프트 완성 · 설정집 ${linked}개 링크 포함. API는 링크 본문을 읽지 않습니다. 필수 규칙은 ‘유지·제외할 요소’에 적어 주세요.`
        : "프롬프트를 만들었습니다. 복사·저장하거나 API 이미지 요청문에 넣으세요.");
    } catch (error) {
      revealWorkspaceField(ui["local-prompt-status"], "image");
      message(typeof error?.message === "string" && error.message.length <= 300
        ? error.message : "입력 내용을 확인하고 다시 생성해 주세요.", true);
    }
    updateResultActions();
  });
  ui["copy-local-prompt"].addEventListener("click", async () => {
    if (!fresh()) return;
    const copied = generated;
    try {
      await navigator.clipboard.writeText(copied);
      if (generated === copied && fresh()) message("프롬프트를 복사했습니다.");
    } catch {
      if (generated !== copied || !fresh()) return;
      revealWorkspaceField(ui["local-prompt-output"], "image");
      ui["local-prompt-output"].focus(); ui["local-prompt-output"].select();
      message("자동 복사를 사용할 수 없습니다. 선택된 요청문을 Ctrl+C 또는 ⌘C로 복사해 주세요.", true);
    }
  });
  function releaseExportUrl(job) {
    if (job?.url) { URL.revokeObjectURL(job.url); job.url = null; }
  }
  async function exportCharacter(format) {
    if (!fresh() || exportJob || exportClosed || !Export?.createFiles) return;
    if (!globalThis.chrome?.downloads?.download) {
      message("이 화면에서 파일 다운로드를 시작할 수 없습니다. 프롬프트 복사를 사용하거나 확장 프로그램 설정 화면을 다시 열어 주세요.", true);
      return;
    }
    const job = { fingerprint: outputFingerprint(), prompt: generated, url: null, prepared: false };
    exportJob = job; updateResultActions();
    const stillCurrent = () => !exportClosed && fresh() && generated === job.prompt && outputFingerprint() === job.fingerprint;
    try {
      // Only explicit character fields are exported. Never read API settings, keys, chat memories or image bytes.
      const selectedDesign = appliedDesign ? {
        id: appliedDesign.id, title: appliedDesign.title, requestId: appliedDesign.requestId,
        referenceSummary: { ...appliedDesign.referenceSummary }, rationale: appliedDesign.rationale,
        uncertainties: [...appliedDesign.uncertainties]
      } : null;
      const files = Export.createFiles({ fields: values(), recommendation: recommendationValues(), selectedDesign, creativity: designOptions().creativity,
        sources: contextSources, profileImages: contextProfileImages, imagePrompt: generated },
      { extensionVersion: globalThis.chrome.runtime?.getManifest?.().version });
      const file = files[format];
      job.url = URL.createObjectURL(new Blob([file.text], { type: file.mimeType }));
      job.prepared = true;
      message(`${format.toUpperCase()} 파일 다운로드를 준비하고 있습니다.`);
      const downloadId = await globalThis.chrome.downloads.download({
        url: job.url, filename: file.filename, saveAs: false, conflictAction: "uniquify"
      });
      if (!Number.isInteger(downloadId) || downloadId < 0) throw new Error("download not started");
      if (stillCurrent()) message(`${format.toUpperCase()} 다운로드를 시작했습니다. Chrome 다운로드 폴더의 ZetaWebProgram/characters에서 확인하세요. 브라우저의 저장 위치 설정에 따라 위치 선택 창이 열릴 수 있습니다.`);
    } catch {
      if (stillCurrent()) message(job.prepared
        ? `${format.toUpperCase()} 파일 다운로드를 시작하지 못했습니다. Chrome 다운로드 권한·저장 위치를 확인하거나 프롬프트 복사를 사용해 주세요.`
        : "파일에 담을 캐릭터 설정과 최종 프롬프트를 확인하지 못했습니다. 현재 입력으로 프롬프트를 다시 생성하고, 계속 실패하면 확장 프로그램 설정 화면을 다시 열어 주세요.", true);
    } finally {
      // The download API has accepted the Blob, or failed. Do not retain source text in an object URL.
      releaseExportUrl(job);
      if (exportJob === job) exportJob = null;
      if (!exportClosed) updateResultActions();
    }
  }
  for (const [format, button] of Object.entries(exportUI)) button?.addEventListener("click", () => exportCharacter(format));
  globalThis.addEventListener?.("pagehide", () => {
    exportClosed = true; releaseExportUrl(exportJob); updateResultActions();
  });
  ui["apply-local-prompt"].addEventListener("click", () => {
    if (!fresh()) return;
    if (ui["image-prompt"].disabled || imageBusy()) {
      message("이미지 화면을 준비하거나 요청을 처리 중입니다. 작업이 끝난 뒤 적용하거나 프롬프트를 복사해 주세요.", true);
      return;
    }
    ui["image-prompt"].value = generated;
    ui["image-prompt"].dispatchEvent(new Event("input", { bubbles: true }));
    ui["workflow-mode"].value = "image"; showWorkflow();
    ui["workflow-status"].textContent = "이미지 요청문에 넣었습니다. 생성 버튼을 별도로 누르면 유료 API 요청을 보냅니다.";
    revealWorkspaceField(ui["image-prompt"], "image");
    ui["image-prompt"].focus();
  });

  function normalizeContext(value) {
    if (value?.fields) value = { ...value, fields: { episode: "", recommendedProfile: "", ...value.fields } };
    if (!value || typeof value !== "object" || !value.fields || sourceFields.some(key => typeof value.fields[key] !== "string")
      || !sourceFields.some(key => value.fields[key].trim())
      || sourceFields.reduce((total, key) => total + value.fields[key].length, 0) > 40000) {
      throw new Error("불러온 설정 정보의 형식을 확인하지 못했습니다. 제타 프로필에서 다시 불러와 주세요.");
    }
    const sources = [];
    if (Array.isArray(value.sources) && value.sources.length > 10) {
      throw new Error("불러온 참고 링크가 너무 많습니다. 제타 프로필에서 다시 불러와 주세요. 일부 링크를 임의로 제외하지 않았습니다.");
    }
    for (const source of Array.isArray(value.sources) ? value.sources : []) {
      if (typeof source?.url !== "string" || typeof source.label !== "string") continue;
      try {
        const url = new URL(source.url);
        if (url.protocol !== "https:" || url.username || url.password || url.port
          || !(url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io"))) continue;
        const normalized = Core?.normalizeSources?.([{ label: source.label.slice(0, 120), url: url.href }]);
        if (normalized?.length && !sources.some(item => item.url === normalized[0].url)) sources.push(normalized[0]);
      } catch { /* Ignore malformed source links while keeping the text. */ }
    }
    // Validate the complete set outside the per-link catch so overflow cannot silently drop sources.
    Core?.normalizeSources?.(sources);
    const profileImages = [];
    const imageCandidates = Array.isArray(value.profileImages) ? value.profileImages : value.profileImage ? [value.profileImage] : [];
    for (const meta of imageCandidates.slice(0, 40)) {
      try {
        if (!meta || typeof meta.url !== "string" || meta.url.length > 2048 || typeof meta.sourceUrl !== "string"
          || typeof meta.label !== "string" || !meta.label.trim() || meta.label.length > 100) continue;
        const url = new URL(meta.url), source = Core?.normalizeSources?.([{ url: meta.sourceUrl }])?.[0];
        if (url.protocol !== "https:" || url.hostname !== "image.zeta-ai.io" || url.username || url.password || url.port
          || !/^\/(?:profile-image|plot-cover-image)\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+){1,3}\.(?:png|jpe?g|webp)$/i.test(url.pathname)
          || !source || !/\/plots\/[^/]+\/profile$/.test(source.url)
          || !sources.some(item => item.url === source.url) || profileImages.some(item => item.url === url.href)) continue;
        profileImages.push({ url: url.href, sourceUrl: source.url, label: meta.label });
      } catch { /* Invalid image metadata never becomes a request URL. */ }
    }
    const profileImage = profileImages.find(meta => meta.url === value.profileImage?.url) || profileImages[0] || null;
    return { fields: Object.fromEntries(sourceFields.map(key => [key, value.fields[key]])), sources, profileImages, profileImage,
      ...(value.lorebooks !== undefined ? { lorebooks: Lorebooks.normalize(value.lorebooks, sources) } : {}),
      warnings: (Array.isArray(value.warnings) ? value.warnings : []).filter(item => typeof item === "string").slice(0, 10).map(item => item.slice(0, 400)),
      createdAt: Number.isFinite(value.createdAt) && value.createdAt > 0 ? value.createdAt : null };
  }
  function plotId(sources) {
    for (const { url } of sources) {
      const match = /\/plots\/([^/]+)\/profile\/?$/.exec(new URL(url).pathname);
      if (match) return match[1];
    }
    return "";
  }
  function differentWork(value) {
    if (value.singleBookUpdate) return false;
    const current = plotId(contextSources), next = plotId(value.sources);
    const episode = text => text.trim().replace(/\s+/g, " ");
    const before = episode(ui["prompt-episode"].value), after = episode(value.fields.episode);
    if (current && current !== next) return true;
    if (before && before !== after) return true;
    if (current && current === next) return false;
    // An unbound draft opened before a fresh handoff cannot prove its origin.
    // Keep new text typed into a blank form before its first import.
    if (draftRestored || contextMeta.createdAt || designResponse) {
      return !!next || !before || before !== after;
    }
    return false;
  }
  function pendingWork() { return !!pendingContext && differentWork(pendingContext); }
  function rememberPrevious(snapshot) {
    previousWork = pendingBackup = cloneDraft(snapshot);
    if (undoWorkButton) undoWorkButton.hidden = false;
  }
  function hasCharacterWork(snapshot) {
    return designFieldKeys.some(key => Core.cleanCharacterField(key, snapshot.fields[key]))
      || Object.values(snapshot.traits).some(item => item.option !== "unset" || item.custom)
      || snapshot.design.responseText || snapshot.design.validatedText || snapshot.design.requestSeed
      || snapshot.recommendation.present || snapshot.generated.text || snapshot.imagePrompt
      || snapshot.profileDraft.name || snapshot.profileDraft.description;
  }
  function clearCharacterState() {
    invalidateDesignJob();
    aiOrigins = {}; appliedDesign = null;
    fieldModes = Object.fromEntries(designFieldKeys.map(key => [key, "recommend"]));
    for (const key of designFieldKeys) ui[`prompt-${key}`].value = "";
    traitSelections = {};
    for (const control of traitControls.values()) control.input.value = "";
    refreshTraitControls();
    recommendation = recommendationInputs = null; recommendationEdited = false;
    for (const key of recommendationFields) {
      ui[`recommendation-${key}`].value = ""; updateRecommendationCount(key);
    }
    ui["recommendation-result"].hidden = ui["recommendation-warnings"].hidden = true;
    ui["recommendation-rationale"].textContent = ui["recommendation-warnings"].textContent = "";
    recommendationMessage("");
    generated = ""; generatedInputs = null;
    ui["local-prompt-output"].value = ""; ui["local-prompt-result"].hidden = true;
    ui["image-prompt"].value = "";
    ui["image-prompt"].dispatchEvent(new Event("input", { bubbles: true }));
    if (hasDesignUI) {
      designRequest = designRequestSeed = designResponse = designImportInputs = null;
      designResponseText = designResponseOriginalText = selectedDesignId = "";
      designResponseMode = "request"; requestOutputCleared = false;
      clearDesignEditor(); clearQuoteRepair(); renderResponseOriginal();
      designUI["design-response-input"].value = designUI["design-request-output"].value = "";
      designUI["design-candidates"].replaceChildren();
      designUI["design-results"].hidden = designUI["design-request-result"].hidden = true;
      for (const id of ["design-world-summary", "design-cast-summary", "design-selected-preview", "design-unknowns",
        "design-source-summary", "design-quote-repair-note"]) designUI[id].textContent = "";
      for (const id of ["design-revision-request", "design-revision-response"]) if (revisionUI[id]) revisionUI[id].value = "";
      if (revisionUI["design-revision-status"]) revisionUI["design-revision-status"].textContent = "";
      if (hasDesignApiUI) designApiUI["design-api-fallback"].hidden = true;
      if (profileMode) profileMode.value = "template";
      designMessage(""); designApiMessage(""); responseImportMessage("");
    }
    // Invalidate an outstanding editor inspection before clearing the preview.
    ui["prompt-target"].dispatchEvent(new Event("input", { bubbles: true }));
    if (globalThis.ZetaCharacterProfileUI?.restoreDraft) {
      globalThis.ZetaCharacterProfileUI.restoreDraft({ name: "", description: "", visible: false });
    } else {
      for (const id of ["profile-draft-name", "profile-draft-description"]) {
        const field = document.getElementById(id); if (field) field.value = "";
      }
      const preview = document.getElementById("profile-preview"); if (preview) preview.hidden = true;
    }
    designFieldKeys.forEach(updateCount);
  }
  function workBusy() {
    return imageBusy() || !!exportJob || !!globalThis.ZetaCharacterProfileUI?.isApplying?.();
  }
  function applyContext(value, { restore = false, fresh = false } = {}) {
    if (workBusy()) {
      importMessage("이미지 요청·내보내기·프로필 적용을 마친 뒤 설정을 불러와 주세요.", true);
      return false;
    }
    const newPlot = fresh || (!restore && differentWork(value));
    if (newPlot) {
      const snapshot = captureDraft();
      if (hasCharacterWork(snapshot)) rememberPrevious(snapshot);
      clearCharacterState();
    }
    for (const key of sourceFields) { ui[`prompt-${key}`].value = value.fields[key]; updateCount(key); }
    let templateCount = 0;
    for (const [key, template] of Object.entries(restore ? {} : Core?.CHARACTER_TEMPLATES || {})) {
      const field = ui[`prompt-${key}`];
      if (field && !field.value.trim()) {
        field.value = template; updateCount(key); templateCount++;
      }
    }
    contextSources = value.sources.map(source => ({ ...source }));
    setLorebooks(value.lorebooks);
    contextProfileImages = value.profileImages.map(meta => ({ ...meta }));
    contextMeta = { warnings: [...value.warnings], createdAt: value.createdAt };
    sourceFields.forEach(updateCount);
    pendingContext = null; ui["character-import-pending"].hidden = true;
    updateDesignState(true);
    // Restored metadata enables manual preview/copy without downloading images
    // on page load. A pending replacement never reaches the image bridge.
    globalThis.ZetaImageReferenceUI?.importProfileImages?.(value.profileImages, value.profileImage?.url,
      { load: !restore && !fresh, ...(newPlot ? { newPlot } : {}) });
    updateRecommendationState();
    const links = value.sources.map(source => {
      const link = document.createElement("a");
      link.textContent = source.label; link.href = source.url; link.target = "_blank"; link.rel = "noopener noreferrer";
      return link;
    });
    ui["character-import-sources"].replaceChildren(...links);
    ui["character-import-time"].textContent = value.createdAt
      ? `읽은 시각: ${new Date(value.createdAt).toLocaleString("ko-KR")}` : "제타 화면에서 읽은 설정 정보입니다.";
    ui["character-import-warnings"].textContent = value.warnings.join("\n");
    ui["character-import-warnings"].hidden = !value.warnings.length;
    generated = ""; generatedInputs = null;
    ui["local-prompt-output"].value = ""; ui["local-prompt-result"].hidden = true;
    ui["workflow-mode"].value = "prompt"; showWorkflow();
    if (!restore) globalThis.ZetaCharacterWorkspaceUI?.open?.(fresh ? "character" : "source");
    importMessage(newPlot ? "현재 작품의 참고 자료만 사용합니다. 캐릭터 조건과 AI 결과는 새로 시작합니다." : templateCount
      ? "설정을 불러오고 빈 칸에 작성 양식을 넣었습니다. 작성한 내용은 유지했습니다."
      : "설정을 불러왔습니다. 작성한 캐릭터는 유지했습니다.");
    message("캐릭터 특성을 입력한 뒤 ‘이미지 프롬프트 만들기’를 누르세요. 빈 양식 항목은 제외합니다.");
    updateResultActions();
    // Manual prompt users need the same source continuity as API users. Cache
    // only an applied import, never a pending replacement or a character draft.
    if (!restore) rememberAppliedContext(value, ++sourceRevision);
    return true;
  }
  function importContext(value) {
    if (!draftReady) {
      draftPendingImport = normalizeContext(value);
      importMessage("보관한 캐릭터 초안을 확인하고 있습니다. 완료하면 새 참고 설정을 적용할지 확인합니다.");
      return false;
    }
    sourceRevision++;
    let normalized = normalizeContext(value);
    const single = normalized.sources.length === 1 && !plotId(normalized.sources) && normalized.sources[0];
    if (single && plotId(contextSources) && contextSources.some(source => source.url === single.url)) {
      const book = normalized.lorebooks?.[0];
      if (!book) {
        importMessage("이 설정집의 본문을 읽지 못해 기존 작품과 저장한 본문을 유지했습니다.", true);
        return false;
      }
      normalized = { singleBookUpdate: book, sources: contextSources };
    }
    const hasDraft = sourceFields.some(key => ui[`prompt-${key}`].value.trim()) || differentWork(normalized);
    if (hasDraft || workBusy()) {
      pendingContext = normalized; ui["character-import-pending"].hidden = false;
      if (importNote) importNote.textContent = normalized.singleBookUpdate
        ? `연결된 ‘${normalized.singleBookUpdate.title}’ 본문만 갱신합니다. 다른 설정집과 현재 입력은 유지합니다.`
        : pendingWork()
        ? "다른 작품이나 에피소드입니다. 적용하면 이전 캐릭터와 AI 결과는 직전 초안에 분리하고 새 자료로 시작합니다."
        : "참고 자료를 갱신하고 현재 캐릭터 입력을 유지합니다.";
      if (pendingWork()) invalidateDesignJob();
      updateDesignState(); updateResultActions();
      importMessage(workBusy()
        ? "설정 정보를 받았습니다. 진행 중인 작업이 끝난 뒤 ‘불러온 설정 적용’을 눌러 주세요."
        : "입력 중인 참고 자료를 보존했습니다. 교체하려면 ‘불러온 설정 적용’을 눌러 주세요.");
      return false;
    }
    return applyContext(normalized);
  }
  ui["apply-imported-context"].addEventListener("click", () => {
    if (!pendingContext) return;
    const book = pendingContext.singleBookUpdate;
    if (!book) { applyContext(pendingContext); return; }
    if (workBusy() || designJob) { importMessage("진행 중인 요청을 마친 뒤 설정집을 적용하세요.", true); return; }
    setLorebooks([...contextBooks.filter(item => item.url !== book.url), book]);
    const warnings = contextMeta.warnings.filter(line => !/^(설정집 링크만 수집|링크 본문과 접근|설정집 \d+번)/.test(line));
    contextMeta = { warnings, createdAt: contextMeta.createdAt };
    ui["character-import-warnings"].textContent = warnings.join("\n");
    ui["character-import-warnings"].hidden = !warnings.length;
    ui["prompt-worldbook"].value = ui["prompt-worldbook"].value.replace(/^설정집 링크만 수집했습니다\. 본문은 읽지 않았습니다\.\n/, "");
    pendingContext = null;
    ui["character-import-pending"].hidden = true;
    updateCount("worldbook"); updateDesignState(true); updateResultActions();
    rememberAppliedContext(sourceSnapshot(), ++sourceRevision);
    importMessage(`‘${book.title}’ 본문을 갱신했습니다. 새 추천 요청문에 반영됩니다.`);
  });
  ui["keep-current-context"].addEventListener("click", () => {
    pendingContext = null; ui["character-import-pending"].hidden = true;
    updateDesignState(); updateResultActions();
    importMessage("현재 입력을 유지했습니다. 필요하면 제타에서 설정 정보를 다시 불러오세요.");
  });
  startFreshButton?.addEventListener("click", () => {
    if (!draftReady || draftRestoring || pendingContext || designClosed || startFreshButton.disabled) return;
    try { applyContext(normalizeContext(sourceSnapshot()), { fresh: true }); }
    catch (error) { importMessage(error.message, true); }
  });
  undoWorkButton?.addEventListener("click", () => {
    if (!previousWork || !draftReady || draftRestoring || pendingContext || designClosed) return;
    if (workBusy()) { importMessage("진행 중인 작업을 마친 뒤 직전 초안을 복원해 주세요.", true); return; }
    const saved = previousWork;
    rememberPrevious(captureDraft());
    clearCharacterState();
    restoreDraft(saved, true);
    if (sourceFields.some(key => ui[`prompt-${key}`].value.trim())) rememberAppliedContext(sourceSnapshot(), ++sourceRevision);
    queueDraftSave();
    importMessage("직전 작품의 참고 자료와 캐릭터를 함께 복원했습니다. 이미지 파일은 다시 선택해 주세요.");
  });
  function clearableOutput(id) {
    if (id === "local-prompt-output") return ui[id];
    if (id === "design-request-output" && hasDesignUI) return designUI[id];
    if (id === "design-revision-request") return revisionUI[id];
    return null;
  }
  function canClearOutput(id) {
    const field = clearableOutput(id);
    return !!field && !field.disabled && !!field.value.length && draftReady && !draftRestoring && !draftBlocked
      && !designClosed && !exportClosed && !designJob && !imageBusy() && !exportJob;
  }
  function clearOutput(id) {
    if (!canClearOutput(id)) return false;
    clearableOutput(id).value = "";
    draftLocalEdits++;
    if (id === "local-prompt-output") {
      generated = ""; generatedInputs = null;
      renderGeneratedCount();
      updateResultActions();
    } else {
      // Keep request bindings so existing AI JSON and candidate edits still work.
      if (id === "design-request-output") requestOutputCleared = true;
      updateDesignState();
    }
    queueDraftSave();
    return true;
  }
  globalThis.ZetaCharacterPromptUI = Object.freeze({ importContext, queueDraftSave, flushDraft, clearOutput, canClearOutput,
    getFields() { requireTraits(); return values(); } });

  if (DraftStore?.createStore) {
    try { draftStore = DraftStore.createStore(); }
    catch { draftReady = true; draftMessage("초안 저장소를 준비하지 못했습니다. 필요한 내용은 파일로 보존해 주세요.", true); }
    if (draftStore) {
      draftMessage("초안 확인 중…");
      draftLoadPromise = draftStore.load().then(async savedDraft => {
        const backup = await draftStore.loadPrevious?.().catch(() => null);
        if (backup && !previousWork) {
          previousWork = backup.snapshot;
          if (undoWorkButton) undoWorkButton.hidden = false;
        }
        if (savedDraft) draftRevision = savedDraft.revision;
        if (designClosed) return;
        if (savedDraft && draftLocalEdits) {
          draftBlocked = true;
          draftMessage("초안을 읽는 동안 입력한 내용이 있어 자동 복원을 보류했습니다. 기존 저장 초안을 덮어쓰지 않았습니다. 현재 입력을 별도로 보존한 뒤 새 생성 화면에서 저장된 초안을 확인하세요.", true);
          return;
        }
        if (savedDraft) {
          const snapshot = savedDraft.snapshot;
          // An old draft may contain values from a different plot even when
          // its latest request already points to the current one.
          if (!snapshot.design.workScoped && plotId(snapshot.context.sources) && snapshot.fields.episode.trim() && hasCharacterWork(snapshot)) {
            rememberPrevious(snapshot);
            const current = normalizeContext({ ...snapshot.context, fields: snapshot.fields });
            applyContext(current, { restore: true });
            draftRestored = true; draftChanged = true;
            importMessage("업데이트 전 초안은 ‘직전 초안 복원’에 보관했습니다. 현재 작품의 참고 자료만 불러왔습니다.");
          } else {
            restoreDraft(snapshot);
            draftLastSaved = JSON.stringify(captureDraft());
            draftMessage(`복원됨 · ${new Date(savedDraft.savedAt).toLocaleString("ko-KR")}`);
          }
        } else draftMessage("작성한 내용은 이 브라우저에 자동 저장됩니다.");
      }).catch(() => {
        draftBlocked = true;
        draftMessage("보관한 초안을 읽지 못했습니다. 기존 저장 내용은 덮어쓰지 않습니다. 현재 입력을 파일로 보존해 주세요.", true);
      }).finally(() => {
        draftReady = true;
        if (draftPendingImport && !designClosed) { const incoming = draftPendingImport; draftPendingImport = null; importContext(incoming); }
        if (draftChanged && !draftBlocked && !designClosed) queueDraftSave();
        updateDesignState();
      });
    }
  }

  if (hasContextUI) {
    if (ContextStore?.createStore) {
      try { contextStore = ContextStore.createStore(); } catch { /* Recover through inline or copied requests. */ }
    }
    if (!contextStore) {
      contextUI["design-reuse-context"].checked = false;
      contextMessage("설정 재사용 모듈을 불러오지 못했습니다. 확장을 다시 로드해 주세요. 기존 추천 요청문 방식은 사용할 수 있습니다.", true);
    } else {
      contextUI["design-reuse-context"].addEventListener("change", () => {
        if (designJob) invalidateDesignJob();
        contextMessage(contextUI["design-reuse-context"].checked
          ? "다음 추천에서 같은 설정의 Gemini 참조 파일을 확인해 재사용합니다. 만료되었거나 설정이 바뀌면 새로 업로드합니다."
          : "다음 추천에는 설정 본문을 요청문에 포함합니다. 보관한 참고 설정과 원격 파일은 이 선택만으로 삭제하지 않습니다.");
      });
      contextUI["forget-design-context"].addEventListener("click", async () => {
        if (designJob || contextStoreBusy || designClosed) return;
        sourceRevision++; contextStoreBusy = true; updateContextControls();
        try {
          await contextStore.clear();
          contextUI["design-reuse-context"].checked = false;
          contextMessage("별도 참고 설정 보관본을 지웠습니다. 현재 입력과 작업 초안에 포함된 참고 자료는 유지하며 Gemini 파일 재사용을 껐습니다. Google에 업로드한 파일은 원래 만료 시각에 삭제됩니다.");
        } catch { contextMessage("보관한 참고 설정을 지우지 못했습니다. 브라우저 저장소를 확인해 주세요.", true); }
        finally { contextStoreBusy = false; updateContextControls(); }
      });
      // A new page handoff always wins. Restore never starts an API request or image download.
      const revision = sourceRevision;
      if (!incomingContext) draftLoadPromise.then(() => contextStore.load()).then(saved => {
        if (designClosed || draftRestored || draftLocalEdits || sourceRevision !== revision || pendingContext || imageBusy()
          || sourceFields.some(key => ui[`prompt-${key}`].value.trim())) return;
        if (!saved) {
          contextMessage("보관한 참고 설정이 없어 빈 화면으로 시작했습니다. 직접 입력하거나 제타 프로필에서 설정을 불러올 수 있습니다.");
          importMessage("설정을 불러오지 않아도 이 화면을 사용할 수 있습니다. 참고 자료와 만들 캐릭터를 직접 입력해 주세요.");
          return;
        }
        if (applyContext(normalizeContext(saved.context), { restore: true })) {
          contextMessage(`브라우저에 보관한 참고 설정을 불러왔습니다: ${new Date(saved.savedAt).toLocaleString("ko-KR")}. 다음 추천 버튼을 누를 때 Gemini 파일을 확인합니다. 프로필 이미지는 후보 주소만 복원하며, 위 이미지 사용 버튼을 누르면 사진을 불러옵니다.`);
          importMessage("보관한 AI 참고 설정을 불러왔습니다. 저장된 작업 초안이 없어 새 캐릭터 입력과 추천 결과는 빈 상태로 시작합니다.");
        }
      }).catch(() => contextMessage("보관한 참고 설정을 읽지 못했습니다. 제타에서 다시 불러오거나 직접 입력할 수 있습니다.", true));
      else contextMessage("제타에서 새로 전달하는 설정을 기다립니다. 이전 참고 설정은 자동으로 덮어씌우지 않습니다.");
    }
    updateContextControls();
  }

  if (!Core?.buildCharacterPrompt) {
    ui["build-local-prompt"].disabled = true;
    message("프롬프트 모듈을 불러오지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.", true);
  }
  if (!Recommendation?.recommend || !Recommendation?.fingerprint) {
    ui["recommend-character"].disabled = true;
    ui["build-local-prompt"].disabled = true;
    recommendationMessage("캐릭터 추천 모듈을 불러오지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.", true);
  }
  initializeTraits();
  fields.forEach(updateCount);
  recommendationFields.forEach(updateRecommendationCount);
  showWorkflow();
  const draftInputs = [...fields.map(key => ui[`prompt-${key}`]), ...recommendationFields.map(key => ui[`recommendation-${key}`]),
    ui["image-prompt"], ui["workflow-mode"], ...(hasDesignUI ? [designUI["design-response-input"], designUI["design-count"], ...designEditFields.map(key => designUI[`design-edit-${key}`])] : []),
    document.getElementById("profile-draft-name"), document.getElementById("profile-draft-description")].filter(Boolean);
  for (const input of draftInputs) for (const type of ["input", "change"]) input.addEventListener(type, () => {
    if (draftRestoring) return;
    draftLocalEdits++; queueDraftSave();
  });
  saveDraftButton?.addEventListener("click", async () => {
    queueDraftSave(); await flushDraft();
  });
  globalThis.addEventListener?.("pagehide", () => { flushDraft(); });
  globalThis.addEventListener?.("beforeunload", () => { flushDraft(); });
  draftInitialized = true;
})();
