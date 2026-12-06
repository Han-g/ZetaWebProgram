"use strict";
(function () {
  const Core = globalThis.ZetaCharacterPromptCore;
  const Recommendation = globalThis.ZetaCharacterRecommendationCore;
  const sourceFields = ["concept", "worldbook", "character"];
  const fields = [...sourceFields, "target", "appearance", "scene", "constraints"];
  const recommendationFields = ["appearance", "personality", "ability"];
  const ids = ["workflow-mode", "workflow-status", "image-workflow", "prompt-workflow", "generation-form", "cancel-request",
    "local-prompt-form", "local-prompt-status", "local-prompt-result", "local-prompt-output", "local-prompt-count",
    "build-local-prompt", "copy-local-prompt", "apply-local-prompt", "image-prompt",
    "character-import-status", "character-import-time", "character-import-sources", "character-import-warnings",
    "character-import-pending", "apply-imported-context", "keep-current-context",
    "recommend-character", "recommendation-status", "recommendation-result", "recommendation-rationale", "recommendation-warnings",
    "recommendation-stale", "refresh-recommendation", "keep-recommendation",
    ...recommendationFields.flatMap(key => [`recommendation-${key}`, `recommendation-${key}-count`]),
    ...fields.flatMap(key => [`prompt-${key}`, `prompt-${key}-count`])];
  const ui = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));
  if (ids.some(id => !ui[id])) return;
  let generated = "", generatedInputs = null, pendingContext = null;
  let contextSources = [], recommendation = null, recommendationInputs = null, recommendationEdited = false;
  // options.js also marks the form busy while loading preferences or saving a key.
  // Only a cancellable API request must keep its request screen visible.
  const imageBusy = () => ui["generation-form"].getAttribute("aria-busy") === "true" && !ui["cancel-request"].disabled;

  function message(text, error = false) {
    ui["local-prompt-status"].textContent = text;
    ui["local-prompt-status"].classList.toggle("error", error);
  }
  function importMessage(text, error = false) {
    ui["character-import-status"].textContent = text;
    ui["character-import-status"].classList.toggle("error", error);
  }
  function values() { return Object.fromEntries(fields.map(key => [key, ui[`prompt-${key}`].value])); }
  function recommendationValues() { return Object.fromEntries(recommendationFields.map(key => [key, ui[`recommendation-${key}`].value])); }
  function inputFingerprint() { return JSON.stringify([Recommendation?.fingerprint?.(values()), contextSources]); }
  function currentRecommendation() { return !!recommendation && recommendationInputs === inputFingerprint(); }
  function outputFingerprint() { return JSON.stringify([values(), recommendationValues(), contextSources]); }
  function fresh() { return !!generated && currentRecommendation() && outputFingerprint() === generatedInputs; }
  function recommendationMessage(text, error = false) {
    ui["recommendation-status"].textContent = text;
    ui["recommendation-status"].classList.toggle("error", error);
  }
  function updateRecommendationState() {
    const stale = !!recommendation && !currentRecommendation();
    ui["recommendation-stale"].hidden = !(stale && recommendationEdited);
    ui["recommend-character"].textContent = recommendationEdited ? "편집한 추천 교체해 다시 추천"
      : recommendation ? "다른 추천안 보기" : "추천안 먼저 보기";
    if (stale) recommendationMessage(recommendationEdited
      ? "입력이 바뀌어 편집한 추천의 반영을 보류했습니다. 아래에서 다시 추천하거나 유지할지 선택해 주세요."
      : "입력이 바뀌었습니다. 최종 프롬프트를 생성할 때 현재 입력에 맞는 추천을 다시 만듭니다.");
  }
  function updateRecommendationCount(key) {
    const count = ui[`recommendation-${key}`].value.trim().length;
    ui[`recommendation-${key}-count`].textContent = `${count.toLocaleString("ko-KR")} / 600자${count > 600 ? " · 한도 초과: 내용을 줄여 주세요. 자동으로 자르지 않습니다." : ""}`;
  }
  function makeRecommendation(nextVariant = false) {
    if (!Recommendation?.recommend || !Recommendation?.fingerprint) throw new Error("캐릭터 추천 모듈을 불러오지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.");
    const variant = nextVariant && recommendation ? recommendation.variant + 1 : 0;
    const next = Recommendation.recommend(values(), { variant });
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
    recommendationInputs = inputFingerprint();
    ui["recommendation-rationale"].textContent = "입력 변경 후 사용자가 편집한 추천을 유지했습니다.";
    ui["recommendation-warnings"].textContent = "유지한 추천이 변경된 세계관과 맞는지 확인해 주세요. 원래 입력한 특성과 세계관 규칙은 최종 프롬프트에 함께 포함됩니다.";
    ui["recommendation-warnings"].hidden = false;
    updateRecommendationState(); updateResultActions();
    recommendationMessage("편집한 추천을 유지했습니다. ‘추천 반영해 프롬프트 생성’을 누르면 반영합니다.");
  });
  for (const key of recommendationFields) {
    ui[`recommendation-${key}`].addEventListener("input", () => {
      recommendationEdited = true; updateRecommendationCount(key); updateRecommendationState(); updateResultActions();
      if (generated) message("추천이 바뀌었습니다. 아래 결과는 이전 추천 기준입니다. 다시 생성한 뒤 복사하거나 적용해 주세요.");
    });
  }
  function updateResultActions() {
    ui["copy-local-prompt"].disabled = !fresh();
    ui["apply-local-prompt"].disabled = !fresh();
    const existing = ui["image-prompt"].value.trim();
    ui["apply-local-prompt"].textContent = existing && existing !== generated
      ? "기존 이미지 요청문을 교체해 적용" : "이미지 요청문에 적용";
  }
  function updateCount(key) {
    const count = ui[`prompt-${key}`].value.trim().length;
    const limit = Core?.CHARACTER_FIELD_LIMITS?.[key];
    const label = sourceFields.includes(key)
      ? `${count.toLocaleString("ko-KR")}자 · 최종 프롬프트 합계 6,000자 이내`
      : `${count.toLocaleString("ko-KR")} / ${limit?.toLocaleString("ko-KR") || "?"}자`;
    ui[`prompt-${key}-count`].textContent = label + (count > limit ? " · 한도 초과: 내용을 줄여 주세요. 자동으로 자르지 않습니다." : "");
  }
  function showWorkflow() {
    const local = ui["workflow-mode"].value === "prompt";
    if (local && imageBusy()) {
      ui["workflow-mode"].value = "image";
      ui["workflow-status"].textContent = "이미지 요청을 처리 중입니다. 완료하거나 취소한 뒤 실행 방식을 바꿔 주세요.";
      ui["workflow-status"].classList.toggle("error", true);
      ui["image-workflow"].hidden = false;
      ui["prompt-workflow"].hidden = true;
      return;
    }
    ui["image-workflow"].hidden = local;
    ui["prompt-workflow"].hidden = !local;
    ui["workflow-status"].textContent = local ? "참고 자료와 만들 캐릭터의 특성을 함께 정리합니다. API 키가 없어도 사용할 수 있습니다." : "";
    ui["workflow-status"].classList.toggle("error", false);
    updateResultActions();
  }
  ui["workflow-mode"].addEventListener("change", showWorkflow);
  ui["image-prompt"].addEventListener("input", updateResultActions);
  for (const key of fields) {
    ui[`prompt-${key}`].addEventListener("input", () => {
      updateCount(key); updateRecommendationState(); updateResultActions();
      if (generated) message(fresh() ? "현재 입력에 맞는 결과입니다." : "입력이 바뀌었습니다. 아래 결과는 이전 입력 기준입니다. 다시 생성한 뒤 복사하거나 적용해 주세요.");
    });
  }
  ui["local-prompt-form"].addEventListener("submit", event => {
    event.preventDefault();
    if (!Core?.buildCharacterPrompt) {
      message("프롬프트 모듈을 불러오지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.", true);
      return;
    }
    try {
      const input = values();
      if (!currentRecommendation()) {
        if (recommendation && recommendationEdited) {
          updateRecommendationState();
          throw new Error("입력이 바뀌었습니다. 편집한 추천을 보존했습니다. ‘편집한 추천 교체해 다시 추천’ 또는 ‘편집한 추천 유지’를 먼저 선택해 주세요.");
        }
        makeRecommendation();
      }
      generated = Core.buildCharacterPrompt(input, { recommendation: recommendationValues(), sources: contextSources });
      generatedInputs = outputFingerprint();
      ui["local-prompt-output"].value = generated;
      ui["local-prompt-result"].hidden = false;
      ui["local-prompt-count"].textContent = `${generated.length.toLocaleString("ko-KR")} / 6,000자`;
      message(`추천 외형·성격·능력${contextSources.length ? "과 참고 링크를" : "을"} 최종 프롬프트에 반영했습니다. 내용을 확인한 뒤 복사하거나 이미지 요청문에 적용하세요.`);
    } catch (error) {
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
      ui["local-prompt-output"].focus(); ui["local-prompt-output"].select();
      message("자동 복사를 사용할 수 없습니다. 선택된 요청문을 Ctrl+C 또는 ⌘C로 복사해 주세요.", true);
    }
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
    ui["workflow-status"].textContent = "프롬프트를 이미지 요청문에 적용했습니다. 내용과 작업 종류를 확인한 뒤 생성 버튼을 별도로 눌러 주세요.";
    ui["image-prompt"].focus();
  });

  function normalizeContext(value) {
    if (!value || typeof value !== "object" || !value.fields || sourceFields.some(key => typeof value.fields[key] !== "string")
      || !sourceFields.some(key => value.fields[key].trim())
      || sourceFields.reduce((total, key) => total + value.fields[key].length, 0) > 40000) {
      throw new Error("불러온 설정 정보의 형식을 확인하지 못했습니다. 제타 프로필에서 다시 불러와 주세요.");
    }
    const sources = [];
    for (const source of Array.isArray(value.sources) ? value.sources.slice(0, 10) : []) {
      if (typeof source?.url !== "string" || typeof source.label !== "string") continue;
      try {
        const url = new URL(source.url);
        if (url.protocol !== "https:" || url.username || url.password || url.port
          || !(url.hostname === "zeta-ai.io" || url.hostname.endsWith(".zeta-ai.io"))) continue;
        const normalized = Core?.normalizeSources?.([{ label: source.label.slice(0, 120), url: url.href }]);
        if (normalized?.length && !sources.some(item => item.url === normalized[0].url) && sources.length < 4) sources.push(normalized[0]);
      } catch { /* Ignore malformed source links while keeping the text. */ }
    }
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
      warnings: (Array.isArray(value.warnings) ? value.warnings : []).filter(item => typeof item === "string").slice(0, 10).map(item => item.slice(0, 400)),
      createdAt: Number.isFinite(value.createdAt) && value.createdAt > 0 ? value.createdAt : null };
  }
  function applyContext(value) {
    if (imageBusy()) {
      importMessage("이미지 요청을 처리 중입니다. 완료하거나 취소한 뒤 ‘불러온 설정 적용’을 눌러 주세요.", true);
      return false;
    }
    for (const key of sourceFields) { ui[`prompt-${key}`].value = value.fields[key]; updateCount(key); }
    let templateCount = 0;
    for (const [key, template] of Object.entries(Core?.CHARACTER_TEMPLATES || {})) {
      const field = ui[`prompt-${key}`];
      if (field && !field.value.trim()) {
        field.value = template; updateCount(key); templateCount++;
      }
    }
    contextSources = value.sources.map(source => ({ ...source }));
    // Only applied context reaches the image bridge; a pending draft must not start a fetch.
    globalThis.ZetaImageReferenceUI?.importProfileImages?.(value.profileImages, value.profileImage?.url);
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
    pendingContext = null; ui["character-import-pending"].hidden = true;
    ui["workflow-mode"].value = "prompt"; showWorkflow();
    importMessage(templateCount
      ? "설정 정보를 불러오고 ‘내가 만들 캐릭터’의 빈 칸에 작성 양식을 넣었습니다. 기존에 작성한 내용은 유지했습니다."
      : "설정 정보를 불러왔습니다. ‘내가 만들 캐릭터’에 작성한 내용은 유지했습니다.");
    message("작성 양식의 콜론 뒤에 원하는 내용을 적어 주세요. 모든 항목을 채울 필요는 없으며, 역할·성격·관계 등 만들 인물의 특성을 입력한 뒤 ‘추천 반영해 프롬프트 생성’을 누르세요. 빈 항목은 결과에 포함하지 않습니다.");
    updateResultActions();
    return true;
  }
  function importContext(value) {
    const normalized = normalizeContext(value);
    const hasDraft = sourceFields.some(key => ui[`prompt-${key}`].value.trim());
    if (hasDraft || imageBusy()) {
      pendingContext = normalized; ui["character-import-pending"].hidden = false;
      importMessage(imageBusy()
        ? "설정 정보를 받았습니다. 이미지 요청이 끝난 뒤 ‘불러온 설정 적용’을 눌러 주세요."
        : "입력 중인 참고 자료를 보존했습니다. 교체하려면 ‘불러온 설정 적용’을 눌러 주세요.");
      return false;
    }
    return applyContext(normalized);
  }
  ui["apply-imported-context"].addEventListener("click", () => { if (pendingContext) applyContext(pendingContext); });
  ui["keep-current-context"].addEventListener("click", () => {
    pendingContext = null; ui["character-import-pending"].hidden = true;
    importMessage("현재 입력을 유지했습니다. 필요하면 제타에서 설정 정보를 다시 불러오세요.");
  });
  globalThis.ZetaCharacterPromptUI = Object.freeze({ importContext });

  if (!Core?.buildCharacterPrompt) {
    ui["build-local-prompt"].disabled = true;
    message("프롬프트 모듈을 불러오지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.", true);
  }
  if (!Recommendation?.recommend || !Recommendation?.fingerprint) {
    ui["recommend-character"].disabled = true;
    ui["build-local-prompt"].disabled = true;
    recommendationMessage("캐릭터 추천 모듈을 불러오지 못했습니다. 확장을 새로고침한 뒤 다시 열어 주세요.", true);
  }
  fields.forEach(updateCount);
  recommendationFields.forEach(updateRecommendationCount);
  showWorkflow();
})();
