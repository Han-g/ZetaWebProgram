"use strict";
(function () {
  const ids = ["image-prompt", "prompt-count", "copy-edited-prompt", "edited-prompt-status",
    "profile-image-card", "profile-image-choice", "profile-image-status", "profile-image-preview-wrap", "profile-image-preview", "use-profile-image", "clear-profile-image", "copy-profile-image", "profile-copy-status",
    "profile-contact-choices", "profile-contact-count", "prepare-profile-contact", "copy-profile-contact", "profile-contact-status", "profile-contact-preview-wrap", "profile-contact-preview"];
  const ui = Object.fromEntries(ids.map(id => [id, document.getElementById(id)]));

  const prompt = ui["image-prompt"];
  const limit = globalThis.ZetaCharacterPromptCore.MAX_PROMPT_CHARS;
  let closed = false, copyingText = false;
  let profileImages = [], selectedProfile = null;
  let profileLoaded = null, profilePreviewUrl = null, profileJob = null, profileEpoch = 0;
  let profileClipboardPng = null, profileCopyJob = null;
  let contactSelection = new Set(), contactInputs = [], contactEpoch = 0, contactJob = null;
  let contactResult = null, contactPreviewUrl = null, contactCopyJob = null;
  let contactGallery = null;
  const maxContactImages = globalThis.ZetaProfileImageClipboard?.MAX_CONTACT_IMAGES || 9;

  function promptStatus(text, error = false) {
    ui["edited-prompt-status"].textContent = text;
    ui["edited-prompt-status"].classList.toggle("error", error);
  }

  function updatePrompt() {
    const size = prompt.value.length, excess = Math.max(0, size - limit);
    ui["prompt-count"].textContent = `${size.toLocaleString("ko-KR")} / 권장 ${limit.toLocaleString("ko-KR")}자`
      + (excess ? ` · ${excess.toLocaleString("ko-KR")}자 초과 · 내용은 유지됩니다.` : "");
    ui["prompt-count"].classList.toggle("error", excess > 0);
    ui["copy-edited-prompt"].disabled = closed || copyingText || !prompt.value.trim();
    promptStatus("");
  }
  prompt.addEventListener("input", updatePrompt);
  ui["copy-edited-prompt"].addEventListener("click", async () => {
    const text = prompt.value;
    if (closed || copyingText || !text.trim()) return;
    copyingText = true;
    ui["copy-edited-prompt"].disabled = true;
    try {
      await navigator.clipboard.writeText(text);
      if (!closed && text === prompt.value) promptStatus("이미지 요청문을 복사했습니다. 외부 AI 입력창에 붙여넣으세요.");
    } catch {
      if (!closed && text === prompt.value) promptStatus("복사하지 못했습니다. 요청문을 직접 선택해 복사해 주세요.", true);
    } finally {
      copyingText = false;
      ui["copy-edited-prompt"].disabled = closed || !prompt.value.trim();
    }
  });

  function updateControls() {
    ui["profile-image-choice"].disabled = closed || !!profileCopyJob || !profileImages.length;
    ui["use-profile-image"].disabled = closed || !selectedProfile || !!profileJob || !!profileCopyJob;
    ui["use-profile-image"].textContent = profileLoaded ? "프로필 이미지 다시 불러오기" : "프로필 이미지 불러오기";
    ui["clear-profile-image"].disabled = closed || !!profileCopyJob || (!profileLoaded && !profileJob);
    ui["copy-profile-image"].disabled = closed || !profileClipboardPng || !!profileCopyJob || !!contactCopyJob;
    ui["copy-profile-image"].textContent = profileCopyJob ? "이미지 복사 중…" : "선택 이미지 복사";
    ui["prepare-profile-contact"].disabled = closed || !contactSelection.size || !!contactJob || !!contactCopyJob;
    ui["prepare-profile-contact"].textContent = contactJob ? "이미지 합치는 중…" : "합친 이미지 준비";
    ui["copy-profile-contact"].disabled = closed || !contactResult || !!contactJob || !!contactCopyJob || !!profileCopyJob;
    ui["copy-profile-contact"].textContent = contactCopyJob ? "복사 중…" : "모아 복사";
    ui["profile-contact-count"].textContent = `선택 ${contactSelection.size} / ${maxContactImages}장`;
    for (const input of contactInputs) input.disabled = closed || !!contactCopyJob || (!input.checked && contactSelection.size >= maxContactImages);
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
  async function readSelectedProfile() {
    abortProfileRead(); releaseProfilePreview();
    if (!selectedProfile || closed) { updateControls(); return; }
    const meta = { ...selectedProfile }, epoch = profileEpoch;
    const job = { controller: new AbortController() }; profileJob = job;
    profileStatus(`‘${meta.label}’을 불러오고 있습니다.`);
    updateControls();
    try {
      const loader = globalThis.ZetaProfileImageLoader;
      const loaded = await loader.load(meta, { signal: job.controller.signal });
      if (closed || epoch !== profileEpoch || job.controller.signal.aborted || selectedProfile?.url !== meta.url) return;
      const bytes = loader.decodeProfileBytes(loaded);
      profilePreviewUrl = URL.createObjectURL(new Blob([bytes], { type: loaded.mimeType }));
      profileLoaded = loaded;
      ui["profile-image-preview"].src = profilePreviewUrl;
      ui["profile-image-preview-wrap"].hidden = false;
      prepareProfileClipboard(loaded, meta, epoch);
      profileStatus(`‘${meta.label}’을 불러왔습니다.`);
    } catch (error) {
      if (closed || epoch !== profileEpoch || job.controller.signal.aborted) return;
      const detail = globalThis.ZetaProfileImageLoader?.safeError?.(error)?.message;
      profileStatus(detail || "프로필 이미지를 불러오지 못했습니다. 다른 사진을 선택하거나 다시 시도해 주세요.", true);
    } finally {
      if (profileJob === job) profileJob = null;
      if (!closed && epoch === profileEpoch) updateControls();
    }
  }

  function importProfileImages(images, defaultUrl, { load = true, newPlot = false } = {}) {
    if (closed) return;
    abortProfileRead(); releaseProfilePreview();
    if (newPlot) { prompt.value = ""; updatePrompt(); }
    profileStatus("");
    profileImages = (Array.isArray(images) ? images.slice(0, 40) : []).filter(meta => meta && typeof meta.url === "string"
      && typeof meta.sourceUrl === "string" && typeof meta.label === "string" && meta.url.length <= 2048 && meta.label.length <= 100)
      .map(meta => ({ url: meta.url, sourceUrl: meta.sourceUrl, label: meta.label }))
      .filter((meta, index, all) => all.findIndex(item => item.url === meta.url) === index);
    selectedProfile = profileImages.find(meta => meta.url === defaultUrl) || profileImages[0] || null;
    renderContactChoices();
    ui["profile-image-card"].hidden = !selectedProfile;
    fillSelect(ui["profile-image-choice"], profileImages.map((meta, index) => ({ id: String(index), label: meta.label })), String(profileImages.indexOf(selectedProfile)));
    if (load && selectedProfile) readSelectedProfile();
    else {
      if (selectedProfile) profileStatus("저장된 목록의 작은 사진은 보이는 순서대로 불러옵니다. ‘프로필 이미지 불러오기’를 누르면 선택한 사진을 크게 보고 복사할 수 있습니다.");
      updateControls();
    }
  }

  ui["profile-image-choice"].addEventListener("change", () => {
    if (closed || profileCopyJob) return;
    const chosen = profileImages[Number(ui["profile-image-choice"].value)];
    if (!chosen) return;
    selectedProfile = chosen;
    readSelectedProfile();
  });
  ui["use-profile-image"].addEventListener("click", () => {
    if (!closed && !profileJob && !profileCopyJob && selectedProfile) readSelectedProfile();
  });
  ui["clear-profile-image"].addEventListener("click", () => {
    if (closed || profileCopyJob) return;
    abortProfileRead(); releaseProfilePreview();
    profileStatus("미리보기를 닫았습니다. 사진을 선택하거나 ‘프로필 이미지 불러오기’를 누르세요.");
    updateControls();
  });
  globalThis.ZetaImageReferenceUI = Object.freeze({ importProfileImages,
    importProfileImage: meta => importProfileImages(meta ? [meta] : [], meta?.url) });

  globalThis.addEventListener?.("pagehide", () => {
    closed = true;
    invalidateContact();
    contactGallery?.dispose(); contactGallery = null;
    abortProfileRead(); releaseProfilePreview();
  });
  updatePrompt();
  updateControls();
})();
