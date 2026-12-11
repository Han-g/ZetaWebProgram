/* Local rule-based draft suggestions. No model, network, credentials or persistence. */
(function (root, factory) {
  const prompt = typeof module === "object" && module.exports ? require("./character-prompt-core.js") : root.ZetaCharacterPromptCore;
  const api = factory(prompt);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterRecommendationCore = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Prompt) {
  "use strict";
  if (typeof Prompt?.cleanCharacterField !== "function") throw new Error("캐릭터 입력 모듈을 먼저 불러와 주세요.");

  const MAX_SOURCE_CHARS = 40000;
  const MAX_RECOMMENDATION_CHARS = 600;
  const FIELDS = Object.freeze(["episode", "concept", "worldbook", "character", "target", "appearance", "scene", "constraints", "recommendedProfile"]);
  const LIMITS = Object.freeze({ episode: MAX_SOURCE_CHARS, concept: MAX_SOURCE_CHARS, worldbook: MAX_SOURCE_CHARS, character: MAX_SOURCE_CHARS,
    target: 1200, appearance: 600, scene: 500, constraints: 500, recommendedProfile: MAX_SOURCE_CHARS });

  function normalize(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.keys(value).some(key => !FIELDS.includes(key))) {
      throw new TypeError("캐릭터 추천 입력 형식이 올바르지 않습니다.");
    }
    const input = {};
    for (const key of FIELDS) {
      const text = value[key] === undefined ? "" : value[key];
      if (typeof text !== "string") throw new TypeError("캐릭터 추천 항목은 글자로 입력해 주세요.");
      if (text.trim().length > LIMITS[key]) throw new RangeError("추천 입력의 글자 한도를 초과했습니다. 원문을 자동으로 자르지 않습니다.");
      input[key] = Prompt.cleanCharacterField(key, text);
    }
    const sourceLength = input.episode.length + input.concept.length + input.worldbook.length + input.character.length + input.recommendedProfile.length;
    if (!sourceLength) throw new Error("에피소드, 소개, 설정집, 기존 등장인물 중 하나 이상을 불러오거나 입력해 주세요.");
    if (sourceLength > MAX_SOURCE_CHARS) throw new RangeError("참고 자료는 합계 40,000자 이내여야 합니다. 원문을 자동으로 자르지 않습니다.");
    if (!input.target) throw new Error("만들 캐릭터의 역할·성격·관계를 먼저 입력해 주세요.");
    return input;
  }

  // Compare the complete normalized input, not a lossy hash or shortened source.
  function fingerprint(value) {
    // A live form can be temporarily empty or over its limit; only recommend() validates it.
    const keys = FIELDS.filter(key => key !== "recommendedProfile" || (typeof value?.[key] === "string" && value[key].trim()));
    return JSON.stringify(keys.map(key => typeof value?.[key] === "string" ? Prompt.cleanCharacterField(key, value[key]) : ""));
  }

  const ROLES = Object.freeze([
    { id: "mentor", label: "선배·지도자", match: /멘토|스승|선배|교관|지도자|가르치|가르치는|가르침/,
      appearance: ["오래 사용했지만 잘 관리한 복장과 자연스러운 자세로 경험을 드러낸다.", "장식보다 실용적인 복장과 안정적인 자세로 숙련된 인상을 준다."],
      personality: ["상대의 판단을 먼저 듣고, 필요한 순간에 구체적인 조언을 건넨다.", "실수를 즉시 단정하지 않고 원인을 짚어 주며, 행동으로 본보기를 보인다."],
      ability: ["상황 분석과 위험 예측에 능하며, 상대의 숙련도에 맞춰 훈련 방법을 조정한다.", "경험을 바탕으로 동선을 파악하고, 불필요한 충돌을 줄이는 판단에 강하다."] },
    { id: "researcher", label: "연구·기록", match: /연구|학자|기록관|사서|분석가|탐정|조사관/,
      appearance: ["기록을 남기기 편한 실용적인 복장과 정돈된 소지품으로 관찰자의 인상을 준다.", "작은 기록 도구와 간결한 복장으로 자료를 다루는 역할을 드러낸다."],
      personality: ["작은 단서를 놓치지 않고, 확인한 사실과 추측을 구분해 설명한다.", "호기심을 지니되 성급히 단정하지 않으며, 여러 가능성을 차분히 비교한다."],
      ability: ["관찰·자료 대조·기록 정리에 능하며, 반복되는 패턴을 찾아낸다.", "흩어진 단서를 연결하고, 복잡한 정보를 이해하기 쉬운 순서로 정리한다."] },
    { id: "guardian", label: "보호·현장", match: /히어로|기사|수호|경호|경비|전사|군인|요원|구조대/,
      appearance: ["움직임을 방해하지 않는 실용적인 복장과 주변을 살피는 자세를 제안한다.", "과도한 장식 없이 임무에 맞춘 복장으로 현장 경험을 표현한다."],
      personality: ["긴박한 상황에서 우선순위를 세우고, 동료의 상태를 살피며 행동한다.", "자신의 역할을 끝까지 수행하고, 협력할 때 정보를 분명히 전달한다."],
      ability: ["주변 지형과 위험을 빠르게 파악하고, 보호 대상의 이동 경로를 확보한다.", "상대의 움직임을 관찰하고, 체력과 장비를 아끼며 임무를 지속한다."] },
    { id: "healer", label: "치료·돌봄", match: /의사|치료사|치유사|간호|의무병|약사/,
      appearance: ["역할에 맞게 정돈된 복장과 필요한 도구를 간결하게 갖춘 모습을 제안한다.", "돌봄에 방해되지 않는 간결한 복장과 상대를 관찰하는 자세를 제안한다."],
      personality: ["상대의 말을 끝까지 듣고, 필요한 도움을 구체적으로 설명한다.", "급한 상황에서도 순서를 정해 대응하며 상대가 이해할 수 있게 안내한다."],
      ability: ["상태 관찰과 기록에 능하며, 세계관에서 허용된 치료 지식과 도구를 활용한다.", "치료 과정의 변화를 세심히 살피고, 도움의 우선순위를 판단한다."] },
    { id: "artisan", label: "제작·기술", match: /장인|대장장이|정비|기술자|공학|발명|제작자/,
      appearance: ["작업하기 편한 복장과 잘 관리한 도구로 실무 경험을 드러낸다.", "세계관에서 쓰이는 재료에 맞춘 작업복과 절제된 소지품을 제안한다."],
      personality: ["작은 불편을 발견하면 개선 방법을 찾고, 완성도에 책임을 진다.", "문제를 단계별로 나누어 살피며 다른 사람에게 작업 과정을 설명한다."],
      ability: ["구조를 관찰해 원인을 찾고, 세계관에서 허용된 도구로 수리·제작한다.", "사용 목적에 맞춰 도구를 조정하고, 반복되는 고장을 예방한다."] },
    { id: "general", label: "입력한 역할", match: /./,
      appearance: ["세계관의 생활 방식에 맞는 실용적인 복장과 자연스러운 자세를 제안한다.", "과도한 장식을 줄이고, 입력한 역할이 드러나는 복장과 소지품을 제안한다."],
      personality: ["상대의 반응을 관찰하고, 목표와 상황에 맞춰 자신의 의사를 분명히 표현한다.", "경험에서 배운 점을 행동에 반영하고, 중요한 선택의 이유를 일관되게 유지한다."],
      ability: ["입력한 역할에 필요한 관찰력과 상황 판단을 강점으로 삼는다.", "익숙한 환경의 변화를 알아차리고, 가진 도구와 경험을 활용해 문제를 해결한다."] }
  ]);

  function chooseEra(world) {
    const groups = [
      ["future", /우주|사이버펑크|미래 도시|미래도시|우주선|안드로이드|첨단 기술|첨단기술|SF/i],
      ["historical", /중세|고대|조선|왕조|역사물|무협/],
      ["modern", /현대|현실|학교|직장|도시|히어로/]
    ];
    const found = groups.filter(([, pattern]) => pattern.test(world)).map(([id]) => id);
    // "미래 도시" is not a second modern-world signal by itself.
    if (found.includes("future") && found.includes("modern") && !/현대|현실|학교|직장|히어로/.test(world)) found.splice(found.indexOf("modern"), 1);
    return { era: found.length === 1 ? found[0] : "unspecified", mixed: found.length > 1 };
  }
  function hasPowerRestriction(text) {
    return /(?:마법|초능력|초자연|이능력|능력자)[^.!?\n]{0,32}(?:없|금지|불가|존재하지|불가능|못한|못함|제외|허용하지)|(?:금지|없는|없다|제외)[^.!?\n]{0,20}(?:마법|초능력|초자연|이능력)|현실(?:적|적인|물)|비마법|무능력|비능력자/.test(text);
  }
  function detectExplicitTraits(target) {
    const vocabulary = ["차분", "명랑", "활발", "수줍", "냉정", "냉소", "냉혹", "무뚝뚝", "다정", "친절", "신중", "대담", "용감", "겁이 많", "성급", "내성", "외향", "책임감", "장난", "정의", "이기적", "계산적", "충동", "낙천", "비관", "소심", "말수"];
    return vocabulary.filter(word => target.includes(word));
  }

  function appearanceCandidate(role, era, choice) {
    const outfits = {
      modern: ["먹색 짧은 재킷과 활동하기 편한 바지", "짙은 남색 셔츠와 갈색 겉옷"],
      historical: ["짙은 녹색 짧은 망토와 담갈색 튜닉", "먹색 겉옷과 천으로 된 허리끈"],
      future: ["남색 기능성 재킷과 회색 작업 장갑", "회색 경량 작업복과 작은 도구 수납대"],
      unspecified: ["짙은 남색의 단순한 겉옷", "갈색의 장식을 줄인 겉옷"]
    };
    const roleDetail = {
      mentor: "소매 끝의 작은 사용 흔적과 반듯한 자세로 경험을 표현한다.",
      researcher: "작은 기록 도구를 손에 들고 대상을 관찰하는 자세를 취한다.",
      guardian: "움직임을 막는 장식을 줄이고 주변을 살피는 자세를 취한다.",
      healer: "필요한 도구를 담는 작은 가방과 상대의 상태를 살피는 시선을 더한다.",
      artisan: "복장에 작업 흔적을 약하게 남기고 작은 수리 도구를 소지한다.",
      general: "역할에 맞는 작은 소지품 하나와 자연스러운 자세로 개성을 드러낸다."
    }[role.id];
    const hair = choice ? "귀 뒤로 정돈한 어깨 길이의 검은 머리" : "짧게 층낸 짙은 갈색 머리";
    return `외형 후보: ${hair}, ${outfits[era][choice]}. ${roleDetail} 성별·나이·종족은 입력한 설정을 따르며, 기존 외형이나 세계관의 복식 제한과 맞지 않는 요소는 적용하지 않는다.`;
  }

  function personalityCandidate(target, role, choice) {
    // Negated trait keywords must not become positive personality recommendations.
    const clauses = target.split(/[,.;。\n]|하지만|지만|않고|아니고/);
    const positive = pattern => clauses.some(clause => {
      const match = pattern.exec(clause);
      return match && !/(?:하지|않|아니|없|금지|제외|못)/.test(clause.slice(match.index + match[0].length, match.index + match[0].length + 15));
    });
    let action = role.personality[choice];
    if (positive(/명랑|활발|외향|장난|낙천/)) action = choice
      ? "대화에 반응할 때 눈썹과 손짓의 변화를 살려 표현하고, 먼저 짧은 질문을 건넨다."
      : "상대를 바라보며 작은 미소와 열린 손동작으로 반응하고, 분위기가 가라앉으면 먼저 말을 건넨다.";
    else if (positive(/차분|냉정|신중/)) action = choice
      ? "주변을 한 번 살핀 뒤 짧고 분명하게 답하고, 손의 움직임을 작게 유지한다."
      : "답하기 전 잠시 시선을 멈추고 생각하며, 급한 상황에도 자세와 말의 속도를 일정하게 유지한다.";
    else if (positive(/무뚝뚝|말수|내성|수줍|소심/)) action = choice
      ? "긴 설명 대신 짧은 대답과 고개를 끄덕이는 동작을 쓰고, 필요할 때 행동으로 의사를 보인다."
      : "큰 손짓보다 짧은 시선과 작은 고갯짓으로 반응하며, 중요한 순간에 필요한 말만 건넨다.";
    else if (positive(/다정|친절|배려/)) action = "상대의 불편을 먼저 살피고 작은 도움을 건네며, 대화할 때 시선 높이를 맞춘다.";
    else if (positive(/냉소|계산적|냉혹/)) action = "감정을 크게 드러내기 전에 상대의 반응을 살피고, 짧은 질문으로 선택의 의도를 확인한다.";
    return `성격·행동 후보: ${action} 사용자가 명시한 성격·관계와 부정·제외 조건을 우선하며, 반대 성향으로 교체하지 않는다.`;
  }

  function allowedPowerKind(world) {
    const permission = "(?:존재|있|사용|가능|허용|배우|다루|통용|공존)";
    const magic = new RegExp(`(?:마법|마법사)[^.!?\\n]{0,30}${permission}`).test(world);
    const superhuman = new RegExp(`(?:초능력|이능력|능력자)[^.!?\\n]{0,30}${permission}`).test(world);
    return magic ? "magic" : superhuman ? "superhuman" : null;
  }

  function powerCandidate(role, kind, choice) {
    const magic = {
      mentor: ["위험 표식: 눈앞의 위험 지점에 희미한 표식을 남겨 동료에게 알려 준다. 직접 관찰한 위험만 표시할 수 있고, 멀리 떨어지면 표식이 사라진다.", "보호막 마법: 가까운 한 사람 앞에 작은 방벽을 잠시 만든다. 집중하는 동안만 유지되며 강한 충격이 이어지면 무너진다."],
      researcher: ["흔적 감응: 손이 닿는 물건에 남은 최근의 마법 흔적을 짧게 읽는다. 기억이나 사람의 속마음은 읽지 못하고 여러 흔적이 겹치면 흐려진다.", "기록 빛: 가까운 물체의 표면 무늬를 빛으로 잠시 재현한다. 숨겨진 내부나 과거의 사건은 복원하지 못한다."],
      guardian: ["보호막 마법: 자신의 앞에 작은 방벽을 잠시 세운다. 넓은 범위를 동시에 지킬 수 없으며 방벽을 유지하는 동안 움직임이 제한된다.", "발걸음 안정화: 잠시 균형을 잃지 않도록 몸을 지탱한다. 공격력을 높이지 않으며 오래 유지하면 피로가 쌓인다."],
      healer: ["작은 치유 마법: 가벼운 상처의 회복을 돕는다. 중상·질병을 즉시 치료하지 못하며 연속 사용 후 휴식이 필요하다.", "안정화 마법: 한 사람의 통증과 흔들리는 호흡을 잠시 완화한다. 원인 자체를 치료하지 못하며 접촉을 유지해야 한다."],
      artisan: ["재료 감응: 만진 재료의 균열과 약한 부분을 느낀다. 구조를 아는 재료에만 쓸 수 있고 자동 수리나 물질 생성은 불가능하다.", "미세 고정: 작은 부품 한 개를 짧은 시간 고정한다. 무거운 물건에는 효과가 없고 동시에 여러 곳에 쓸 수 없다."],
      general: ["미약한 빛 마법: 손 가까이에 작은 빛을 만든다. 넓은 장소를 밝히거나 공격에 쓸 수 없고 집중을 잃으면 꺼진다.", "가까운 소리 구분: 주변의 작은 소리를 잠시 또렷이 구분한다. 벽 너머나 먼 거리에는 효과가 없고 소음이 많으면 사용하기 어렵다."]
    };
    const superhuman = {
      mentor: ["위험 감지: 가까운 공격의 전조를 짧게 감지한다. 범위 밖의 위협은 알 수 없고 여러 자극이 겹치면 판단이 흐려진다.", "집중 보조: 가까운 동료 한 사람의 감각적 혼란을 잠시 줄인다. 마음을 읽거나 조종할 수 없고 오래 유지하면 자신도 피로해진다."],
      researcher: ["패턴 감각: 눈앞에서 반복되는 움직임의 작은 차이를 빠르게 알아차린다. 보지 못한 정보나 미래를 알 수 없고 복잡한 자극이 겹치면 한계가 있다.", "접촉 진동 감지: 손을 댄 물체의 작은 진동을 감지한다. 내부를 영상처럼 볼 수 없고 진동이 약하거나 잡음이 크면 정확도가 낮아진다."],
      guardian: ["충격 분산: 가까운 접촉으로 받은 충격 일부를 몸 전체로 분산한다. 충격을 없애지는 못하고 연속 사용하면 체력 부담이 커진다.", "위험 감지: 가까운 움직임의 급격한 변화를 감지한다. 공격 의도나 먼 곳의 위험까지 알 수 없으며 감각 과부하에 약하다."],
      healer: ["생체 리듬 감지: 접촉한 사람의 호흡과 맥박 변화를 민감하게 느낀다. 진단을 확정하거나 상처를 즉시 치료할 수는 없다.", "근육 이완 보조: 접촉한 부위의 긴장을 잠시 낮춘다. 중상이나 질병을 치료하지 못하고 한 번에 한 사람에게만 쓸 수 있다."],
      artisan: ["미세 진동 조절: 손에 쥔 작은 도구의 떨림을 줄인다. 무거운 장치나 먼 물체에는 작용하지 않으며 집중이 필요하다.", "재료 감각: 만진 물체의 작은 균열을 감지한다. 재료를 변형하거나 없는 부품을 만들 수는 없다."],
      general: ["감각 집중: 한 가지 감각을 짧게 예민하게 만든다. 다른 자극에 대한 주의가 줄고 오래 쓰면 피로가 누적된다.", "균형 보조: 흔들리는 발판 위에서 몸의 균형을 빠르게 회복한다. 공중 부양이나 큰 충격의 무효화는 불가능하다."]
    };
    return `새 능력 후보(원작의 확정 설정 아님): ${(kind === "magic" ? magic : superhuman)[role.id][choice]} 세계관에 명시된 계통·등급·금지 조건과 맞지 않으면 이 후보는 적용하지 않는다.`;
  }

  function recommend(value, options = {}) {
    const input = normalize(value);
    if (!options || typeof options !== "object" || Array.isArray(options)
      || Object.keys(options).some(key => !["variant", "sources"].includes(key))
      || !Number.isSafeInteger(options.variant ?? 0) || (options.variant ?? 0) < 0) {
      throw new TypeError("추천 순서는 0 이상의 정수여야 합니다.");
    }
    const lorebooks = Prompt.getLorebookSources(Prompt.normalizeSources(options.sources));
    const variant = options.variant ?? 0, choice = variant % 2;
    // NPC facts never decide the new character's identity, innate ability or appearance.
    // Collection metadata and URL slugs are not evidence about a world's era or powers.
    // Keep any manually provided prose, including text added below a collected link list.
    const worldbookText = input.worldbook.split("\n").filter(line =>
      line.trim() !== "설정집 링크만 수집했습니다. 본문은 읽지 않았습니다.")
      .map(line => line.replace(/https?:\/\/[^\s<>"']+/gi, "").trim())
      .filter(line => line && !/^설정집\s+\d+:\s*$/.test(line) && !/^출처:\s*$/.test(line)
        && !/^\[(?:연결 )?설정집(?: \d+)?\]$/.test(line)).join("\n");
    const world = `${input.episode}\n${input.concept}\n${worldbookText}`;
    const role = ROLES.find(item => item.match.test(input.target));
    const era = chooseEra(world);
    const warnings = ["키워드와 역할을 조합한 로컬 추천 초안입니다. 문맥 전체의 모순이나 설정 준수를 자동으로 판단하지는 않습니다. 사용자 지정 특성과 세계관의 명시적 제한을 우선합니다."];
    if (lorebooks.length) warnings.push("연결 설정집은 링크만 수집합니다. 링크의 본문을 확인했다고 가정하지 않으며, 화면에 직접 제공된 텍스트만 로컬 추천에 사용합니다.");
    const rationale = [`입력한 역할에서 ‘${role.label}’에 맞는 행동·기술 후보를 골랐습니다.`];

    let appearance;
    if (input.appearance) {
      appearance = input.appearance;
      rationale.push("직접 입력한 외형·의상·특징을 변경하지 않았습니다.");
    } else if (/머리|머리카락|눈동자|눈색|외형|외모|은발|금발|흑발|적발|갈색 눈|회색 눈|의상|코트|갑옷|키\s*[:：]?\s*\d|cm\b/i.test(`${input.target}\n${input.constraints}`)) {
      appearance = `역할·성격·관계 또는 유지·제외 입력에 지정한 외형·의상 조건을 그대로 유지한다. 별도의 머리색·눈색·체형을 추가하지 않는다. 표현 후보: ${role.appearance[choice]}`;
      rationale.push("역할 입력에 외형 조건이 있어 새로운 색·체형으로 덮어쓰지 않았습니다.");
    } else {
      appearance = appearanceCandidate(role, era.era, choice);
      if (era.era === "unspecified") appearance += " 시대는 새로 확정하지 않는다.";
    }

    const explicitTraits = detectExplicitTraits(input.target);
    const personality = personalityCandidate(input.target, role, choice);
    if (explicitTraits.length) rationale.push("사용자가 지정한 성격 표현을 새로운 반대 성향으로 교체하지 않았습니다.");

    let ability;
    if (/능력\s*[:：]|특기\s*[:：]|전문\s*[:：]|염동력|순간이동|텔레포트|시간\s*(?:정지|조작)|치유\s*마법|중력\s*조작|불꽃\s*조종|무능력|능력[이가은는]?\s*없/.test(input.target)) {
      ability = "역할·성격·관계 입력에 지정한 능력·특기 또는 능력이 없다는 조건을 유지한다. 새로운 계통·등급·강화 효과를 덧붙이지 않으며, 명시된 제한과 사용 조건 안에서만 표현한다.";
      rationale.push("직접 지정한 능력·제한은 그대로 두고 별도의 초능력을 덧붙이지 않았습니다.");
    } else {
      ability = role.ability[choice];
      if (hasPowerRestriction(`${world}\n${input.constraints}\n${input.target}`)) {
        ability += " 초자연적 능력과 마법 효과는 새로 부여하지 않는다.";
        rationale.push("능력 제한 또는 현실 지향 표현을 발견해 일반적인 기술을 추천했습니다.");
      } else if (allowedPowerKind(world)) {
        ability = powerCandidate(role, allowedPowerKind(world), choice);
        rationale.push("특수 능력의 존재·사용 표현을 바탕으로 역할에 맞는 새 능력과 약점을 제안했습니다. 원작 설정을 확인한 결과는 아닙니다.");
      } else if (/마법|초능력|이능력|판타지|능력자/.test(world)) {
        ability += " 특수 능력의 사용 가능 여부가 분명하지 않아 새로운 초능력은 정하지 않는다.";
        rationale.push("특수 능력의 사용 허용을 확인할 문구가 없어 역할에 필요한 일반 기술을 제안했습니다.");
      }
    }
    if (era.mixed) warnings.push("서로 다른 시대·기술의 키워드가 있어 특정 시대의 장비나 복식을 임의로 정하지 않았습니다.");
    if (!world.trim()) warnings.push("세계관 본문이 없어 기존 등장인물의 설정만으로 새 캐릭터의 시대·능력을 확정하지 않았습니다.");
    if (input.constraints) warnings.push("유지·제외 조건은 최종 프롬프트에도 별도로 포함됩니다. 로컬 추천이 모든 자연어 조건을 해석할 수는 없습니다.");
    if (input.recommendedProfile) warnings.push("추천 대화 프로필 전체는 최종 프롬프트에 별도 참고 자료로 전달합니다. 로컬 추천은 서로 다른 프로필을 하나의 확정된 설정으로 합치지 않습니다.");
    if ([appearance, personality, ability].some(text => text.length > MAX_RECOMMENDATION_CHARS)) {
      throw new RangeError("추천 내용의 글자 한도를 초과했습니다. 내용을 자동으로 자르지 않습니다.");
    }
    return { appearance, personality, ability, rationale, warnings,
      inputFingerprint: fingerprint(input), variant };
  }

  return Object.freeze({ MAX_SOURCE_CHARS, MAX_RECOMMENDATION_CHARS, recommend, fingerprint });
});
