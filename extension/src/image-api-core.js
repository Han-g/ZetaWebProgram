/* Direct image-provider transport. Keep API keys in trusted extension contexts only. */
(function (root, factory) {
  const settings = typeof module === "object" && module.exports
    ? require("./image-settings-core.js") : root.ZetaImageSettingsCore;
  const api = factory(settings);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaImageApiCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Settings) {
  "use strict";

  const MAX_INPUT_BYTES = 5 * 1024 * 1024;
  const MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
  // Advisory length only. Provider/transport limits are checked separately.
  const MAX_PROMPT_CHARS = 15000;
  const MAX_REQUEST_CHARS = 60000;
  const OPENAI_PROMPT_CHARS = 32000;
  const MAX_RESPONSE_BYTES = 24 * 1024 * 1024;
  const messages = Object.freeze({
    INVALID_SELECTION: "제공자·모델·작업 종류를 다시 확인해 주세요.",
    INVALID_PROMPT: "이미지 요청문을 입력해 주세요.",
    PROMPT_TOO_LARGE: "API 전송용 요청문은 60,000자 이내로 입력해 주세요. 15,000자 권장 길이와는 별도의 전송 한도입니다.",
    PROVIDER_PROMPT_TOO_LARGE: "OpenAI 이미지 API는 작업 안내를 포함한 요청문을 32,000자까지 받습니다. API 전송 전에 요청문을 줄여 주세요. 로컬 프롬프트 복사에는 영향을 주지 않습니다.",
    INVALID_IMAGE: "올바른 PNG·JPEG·WebP 이미지 파일을 선택해 주세요.",
    IMAGE_REQUIRED: "참조 생성과 이미지 수정에는 원본 이미지 한 장이 필요합니다.",
    UNEXPECTED_IMAGE: "새 이미지 생성에는 참조 이미지를 전송하지 않습니다. 작업 종류를 바꾸거나 파일을 해제해 주세요.",
    INPUT_TOO_LARGE: "참조 이미지는 5 MiB 이하로 선택해 주세요.",
    OUTPUT_TOO_LARGE: "생성 결과가 이 확장의 크기 한도를 초과했습니다. 다시 요청하기 전에 제공자 사용 내역을 확인하세요.",
    AUTH: "API 키가 유효하지 않습니다. 선택한 제공자의 키를 다시 등록해 주세요.",
    FORBIDDEN: "이 키로 요청할 권한이 없습니다. API 제한·프로젝트 권한·조직 인증 상태를 확인해 주세요.",
    MODEL_UNAVAILABLE: "선택한 모델을 사용할 수 없습니다. 모델 이름과 계정의 사용 권한을 확인해 주세요.",
    RATE_LIMIT: "요청 한도에 도달했습니다. 제공자의 사용량·결제 상태를 확인하고 잠시 뒤 직접 다시 시도하세요.",
    QUOTA: "API 사용 잔액 또는 할당량이 부족합니다. 제공자의 결제·사용량 화면을 확인해 주세요.",
    SAFETY: "제공자의 콘텐츠 검사로 이미지가 반환되지 않았습니다. 요청문이나 참조 이미지를 확인해 주세요.",
    REQUEST: "제공자가 요청을 처리하지 못했습니다. 선택한 모델과 요청문·참조 이미지 조건을 확인해 주세요.",
    SERVER: "제공자 서버에 일시적인 문제가 있습니다. 자동 재시도는 하지 않았습니다.",
    RESPONSE: "완성된 이미지 응답을 확인하지 못했습니다. 다시 생성하기 전에 제공자 사용 내역을 확인하세요.",
    NETWORK: "API에 연결하지 못했습니다. 접속 권한과 네트워크 상태를 확인해 주세요.",
    TIMEOUT: "응답 대기 시간이 초과되었습니다. 서버 처리가 계속될 수 있으므로 사용 내역을 확인한 뒤 다시 시도하세요.",
    CANCELLED: "요청 대기를 중단했습니다. 이미 전송된 요청의 서버 처리나 요금까지 취소되는 것은 아닙니다."
  });
  class ImageApiError extends Error {
    constructor(code) { super(messages[code] || messages.RESPONSE); this.name = "ImageApiError"; this.code = messages[code] ? code : "RESPONSE"; }
  }
  function fail(code) { throw new ImageApiError(code); }
  function safeError(error) {
    const code = error instanceof ImageApiError && Object.hasOwn(messages, error.code) ? error.code : "NETWORK";
    return { code, message: messages[code] };
  }
  function selection(value) {
    try {
      Settings.getModel(value?.providerId, value?.modelId);
      return { providerId: value.providerId, modelId: value.modelId };
    } catch { fail("INVALID_SELECTION"); }
  }
  function key(value) {
    try { return Settings.normalizeApiKey(value); } catch { fail("AUTH"); }
  }
  function normalizeImage(value, maxBytes = MAX_INPUT_BYTES) {
    const tooLarge = maxBytes === MAX_INPUT_BYTES ? "INPUT_TOO_LARGE" : "OUTPUT_TOO_LARGE";
    if (!value || !["image/png", "image/jpeg", "image/webp"].includes(value.mimeType)
      || typeof value.dataBase64 !== "string" || !value.dataBase64) fail("INVALID_IMAGE");
    const encoded = value.dataBase64;
    if (encoded.length > 4 * Math.ceil(maxBytes / 3)) fail(tooLarge);
    const padding = encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0;
    // Avoid a repeated regex group over multi-megabyte input (V8 can exhaust its stack).
    if (encoded.length % 4 || /[^A-Za-z0-9+/]/.test(encoded.slice(0, encoded.length - padding))) fail("INVALID_IMAGE");
    let bytes;
    try { bytes = atob(encoded); } catch { fail("INVALID_IMAGE"); }
    if (bytes.length > maxBytes) fail(tooLarge);
    if (btoa(bytes) !== encoded) fail("INVALID_IMAGE");
    const starts = signature => signature.every((byte, index) => bytes.charCodeAt(index) === byte);
    const valid = value.mimeType === "image/png" ? starts([137, 80, 78, 71, 13, 10, 26, 10])
      : value.mimeType === "image/jpeg" ? starts([255, 216, 255])
      : bytes.startsWith("RIFF") && bytes.slice(8, 12) === "WEBP" && bytes.length >= 16;
    if (!valid) fail("INVALID_IMAGE");
    return { mimeType: value.mimeType, dataBase64: encoded };
  }
  function normalizeGenerationRequest(value) {
    const chosen = selection(value), model = Settings.getModel(chosen.providerId, chosen.modelId);
    if (!model.operations.includes(value.operation)) fail("INVALID_SELECTION");
    const budget = analyzePromptLength(value);
    if (budget.errorCode) fail(budget.errorCode);
    const request = { ...chosen, operation: value.operation, prompt: value.prompt.trim() };
    if (request.operation === "generate") {
      if (value.referenceImage != null) fail("UNEXPECTED_IMAGE");
    } else {
      if (!value.referenceImage) fail("IMAGE_REQUIRED");
      request.referenceImage = normalizeImage(value.referenceImage);
    }
    return request;
  }
  function operationPrompt(request) {
    const prefix = request.operation === "reference"
      ? "Create exactly one new image using the supplied image as a visual reference. Follow the user's request to decide whether the reference defines the target character or only the style and setting. When the request specifies a new character, prioritize that character's explicit traits and do not replace them with the person in the reference. Otherwise preserve the referenced character's identity and explicit appearance constraints."
      : request.operation === "edit"
        ? "Edit the supplied image and return exactly one finished image. Apply the requested changes while preserving other parts of the image and the character's identity as much as possible."
        : "Create exactly one finished image from the following request.";
    return `${prefix}\n\nUser request:\n${request.prompt}`;
  }
  function analyzePromptLength(value = {}) {
    const raw = typeof value.prompt === "string" ? value.prompt : "";
    const prompt = raw.trim(), totalChars = raw.length;
    const transmittedChars = operationPrompt({ operation: value.operation, prompt }).length;
    const errorCode = !prompt ? "INVALID_PROMPT"
      : prompt.length > MAX_REQUEST_CHARS ? "PROMPT_TOO_LARGE"
      : value.providerId === "openai" && transmittedChars > OPENAI_PROMPT_CHARS ? "PROVIDER_PROMPT_TOO_LARGE" : null;
    return { totalChars, limit: MAX_PROMPT_CHARS,
      excessChars: Math.max(0, totalChars - MAX_PROMPT_CHARS), withinLimit: totalChars <= MAX_PROMPT_CHARS,
      transmittedChars, errorCode, errorMessage: errorCode ? messages[errorCode] : "" };
  }
  function buildGenerationRequest(value, apiKey) {
    const request = normalizeGenerationRequest(value), secret = key(apiKey);
    const prompt = operationPrompt(request);
    if (request.providerId === "openai") {
      const body = { model: request.modelId, prompt, n: 1, size: "1024x1024", quality: "medium", output_format: "png" };
      if (request.referenceImage) body.images = [{ image_url: `data:${request.referenceImage.mimeType};base64,${request.referenceImage.dataBase64}` }];
      return { request, url: `https://api.openai.com/v1/images/${request.operation === "generate" ? "generations" : "edits"}`,
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" }, body: JSON.stringify(body) };
    }
    const input = [{ type: "text", text: prompt }];
    if (request.referenceImage) input.push({ type: "image", mime_type: request.referenceImage.mimeType, data: request.referenceImage.dataBase64 });
    return { request, url: "https://generativelanguage.googleapis.com/v1beta/interactions",
      headers: { "x-goog-api-key": secret, "Content-Type": "application/json", "Api-Revision": "2026-05-20" },
      body: JSON.stringify({ model: request.modelId, input, store: false,
        response_format: { type: "image", mime_type: "image/png", aspect_ratio: "1:1", image_size: "1K" } }) };
  }
  function numericUsage(value) {
    if (!value || typeof value !== "object") return undefined;
    const allowed = ["input_tokens", "output_tokens", "total_tokens", "total_input_tokens", "total_output_tokens", "total_thought_tokens", "total_cached_tokens"];
    const usage = Object.fromEntries(allowed.filter(name => Number.isSafeInteger(value[name]) && value[name] >= 0).map(name => [name, value[name]]));
    return Object.keys(usage).length ? usage : undefined;
  }
  function remoteCode(payload) {
    const error = payload?.error;
    const codes = [error?.code, error?.type, error?.status, payload?.status];
    if (Array.isArray(error?.details)) for (const detail of error.details) codes.push(detail?.reason);
    return codes.filter(value => typeof value === "string").join(" ").toUpperCase();
  }
  function errorForResponse(status, payload) {
    const codes = remoteCode(payload);
    if (/API_KEY_INVALID|INVALID_API_KEY|UNAUTHENTICATED/.test(codes) || status === 401) return new ImageApiError("AUTH");
    if (/INSUFFICIENT_QUOTA|BILLING_HARD_LIMIT|BILLING_NOT_ACTIVE|QUOTA_EXCEEDED/.test(codes)) return new ImageApiError("QUOTA");
    if (/MODERATION_BLOCKED|CONTENT_POLICY_VIOLATION|SAFETY|PROHIBITED_CONTENT/.test(codes)) return new ImageApiError("SAFETY");
    if (status === 403) return new ImageApiError("FORBIDDEN");
    if (status === 404) return new ImageApiError("MODEL_UNAVAILABLE");
    if (status === 429) return new ImageApiError("RATE_LIMIT");
    return new ImageApiError(status >= 500 ? "SERVER" : "REQUEST");
  }
  function parseGenerationResponse(request, payload) {
    if (!payload || typeof payload !== "object") fail("RESPONSE");
    if (payload.error) throw errorForResponse(400, payload);
    let output;
    if (request.providerId === "openai") {
      if (Array.isArray(payload.data) && payload.data.length === 1 && typeof payload.data[0]?.b64_json === "string") {
        const mimeType = ({ png: "image/png", jpeg: "image/jpeg", webp: "image/webp" })[payload.output_format || "png"];
        output = { mimeType, dataBase64: payload.data[0].b64_json };
      }
    } else {
      if (payload.status !== "completed") fail("RESPONSE");
      const outputs = (Array.isArray(payload.steps) ? payload.steps : [])
        .filter(step => step?.type === "model_output")
        .flatMap(step => Array.isArray(step.content) ? step.content : [])
        .filter(content => content?.type === "image");
      // Do not surface thought images, arbitrary remote URLs, or textual provider output.
      if (outputs.length === 1) output = { mimeType: outputs[0].mime_type, dataBase64: outputs[0].data };
      if (!output && (payload.steps || []).some?.(step => step?.type === "model_output"
        && step.content?.some?.(content => content?.type === "refusal"))) fail("SAFETY");
    }
    if (!output) fail("RESPONSE");
    let image;
    try { image = normalizeImage(output, MAX_OUTPUT_BYTES); }
    catch (error) { if (error.code === "OUTPUT_TOO_LARGE") throw error; fail("RESPONSE"); }
    const usage = numericUsage(payload.usage);
    return { providerId: request.providerId, modelId: request.modelId, operation: request.operation, ...image, ...(usage ? { usage } : {}) };
  }
  async function readJson(response, limit = MAX_RESPONSE_BYTES) {
    const announced = Number(response.headers?.get?.("content-length"));
    if (Number.isFinite(announced) && announced > limit) {
      await response.body?.cancel?.().catch(() => {});
      fail("OUTPUT_TOO_LARGE");
    }
    let text = "";
    if (response.body?.getReader) {
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > limit) { await reader.cancel().catch(() => {}); fail("OUTPUT_TOO_LARGE"); }
          text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
      } finally { reader.releaseLock(); }
    } else {
      text = await response.text();
      if (new TextEncoder().encode(text).byteLength > limit) fail("OUTPUT_TOO_LARGE");
    }
    try { return JSON.parse(text); } catch { fail("RESPONSE"); }
  }
  function createClient({ fetchImpl = globalThis.fetch, timeoutMs = 180000 } = {}) {
    if (typeof fetchImpl !== "function" || !Number.isFinite(timeoutMs) || timeoutMs <= 0) fail("NETWORK");
    async function execute(url, options, signal, limit) {
      const controller = new AbortController();
      let timedOut = false;
      const abort = () => controller.abort();
      if (signal?.aborted) fail("CANCELLED");
      signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
      try {
        const response = await fetchImpl(url, { ...options, signal: controller.signal, credentials: "omit", redirect: "error", cache: "no-store" });
        if (!response.ok) {
          let payload;
          try { payload = await readJson(response, 1024 * 1024); } catch { /* Never include provider error text. */ }
          throw errorForResponse(response.status, payload);
        }
        return await readJson(response, limit);
      } catch (error) {
        if (timedOut) fail("TIMEOUT");
        if (signal?.aborted) fail("CANCELLED");
        if (error instanceof ImageApiError) throw error;
        fail("NETWORK");
      } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
    }
    async function verify(value) {
      const request = selection(value), secret = key(value.apiKey);
      const openai = request.providerId === "openai";
      const url = openai ? `https://api.openai.com/v1/models/${encodeURIComponent(request.modelId)}`
        : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(request.modelId)}`;
      const headers = openai ? { Authorization: `Bearer ${secret}` } : { "x-goog-api-key": secret };
      const payload = await execute(url, { method: "GET", headers }, value.signal, 1024 * 1024);
      const matches = openai ? payload.id === request.modelId : payload.name === `models/${request.modelId}` || payload.baseModelId === request.modelId;
      if (!matches) fail("RESPONSE");
      return { ...request, verifiedAt: Date.now(), scope: "model_metadata" };
    }
    async function generate(value) {
      const built = buildGenerationRequest(value, value.apiKey);
      const payload = await execute(built.url, { method: "POST", headers: built.headers, body: built.body }, value.signal, MAX_RESPONSE_BYTES);
      return parseGenerationResponse(built.request, payload);
    }
    return Object.freeze({ verify, generate });
  }

  return Object.freeze({ MAX_INPUT_BYTES, MAX_OUTPUT_BYTES, MAX_PROMPT_CHARS, MAX_REQUEST_CHARS, OPENAI_PROMPT_CHARS, ImageApiError, safeError,
    analyzePromptLength, normalizeImage, normalizeGenerationRequest, buildGenerationRequest, parseGenerationResponse, createClient });
});
