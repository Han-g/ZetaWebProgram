/* Local, advisory checks. Only canonical labels may become prompt instructions. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ZetaCharacterProfileTemplate = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  const labels = new Map();
  const key = value => value.replace(/[\s·ㆍ・/]/g, "");
  // 이름, 기본 역할 and 설명 are added by the collector to every card.
  for (const group of [
    ["별호", "호"], ["별명", "별칭", "이명"], ["나이", "연령"], ["경지", "무공 경지", "경지 단계"],
    ["성별"], ["신분", "지위"], ["외형", "외모", "생김새", "용모"],
    ["사용 무공", "무공", "무공명", "고유 무공", "주력 무공", "대표 무공", "고유 무공명", "사용 무공명"],
    ["종족"], ["직업", "클래스"], ["속성", "마법 속성"], ["마법", "사용 마법"],
    ["능력", "고유 능력", "특수 능력", "이능력"], ["특기", "주특기"], ["스킬", "스킬명", "고유 스킬", "보유 스킬"],
    ["등급", "랭크", "헌터 등급"], ["각성 계기", "각성 배경"], ["특성"], ["소속", "소속 조직"],
    ["문파", "소속 문파"], ["학년"], ["학과", "전공"], ["재능"], ["성격", "성향"], ["말투"],
    ["관계", "인간관계", "대화 상대와의 관계"], ["배경", "과거", "이력"], ["목표"], ["취미"],
    ["생활 습관", "습관"], ["가치관"], ["연애관"], ["출신", "출신지"], ["출신 행성"], ["신체 개조"], ["특수 기능"]
  ]) for (const label of group) labels.set(key(label), group[0]);

  const clean = line => line.trim().replace(/^[\s#*►▶◆◇■□◦○●▪▫•※·\-–—]+/, "").replace(/\*\*/g, "").trim();
  const empty = value => !value || /^(?:없음|미정|미상|생략|미입력|해당 없음|별호|무공명|고유 무공명|직접 입력한 기본 설정 유지|[-.…?]+)$/i.test(value);
  function readFields(text) {
    const fields = new Map();
    let waiting = "";
    for (const raw of text.normalize("NFKC").split(/[\n\r]|[,;|/·](?= *[가-힣 ]{1,15}:)/)) {
      const line = clean(raw);
      if (!line) continue;
      const sep = line.search(/[:—–]| - /);
      const label = labels.get(key((sep < 0 ? line : line.slice(0, sep)).replace(/[\[\]【】]/g, "").replace(/\(한자\)$/, "")));
      if (label) {
        const value = sep < 0 ? "" : clean(line.slice(sep + 1));
        if (!fields.has(label) || !fields.get(label)) fields.set(label, value);
        waiting = value ? "" : label;
      } else if (waiting) {
        if (!fields.get(waiting)) fields.set(waiting, line);
        waiting = "";
      }
    }
    return fields;
  }

  function properName(value, requireNotation = false) {
    if (!value) return "";
    const line = clean(value.normalize("NFKC")).replace(/^[「『“"'‘\[]/, "");
    const match = /^([가-힣A-Za-z\p{Script=Han}]{2,20})(?=\s*(?:[(:\-—–」』”"'’\]]|$))/u.exec(line);
    if (!match || empty(match[1]) || /^(?:능력|특기|무공|숙련|기술|사용|은닉|수련|기본기|기세은닉)$/.test(match[1])) return "";
    if (requireNotation && !/[(:\-—–]/.test(line) && !/(?:공|결|법|경|술|보|식|진)$/.test(match[1])) return "";
    return match[1];
  }

  function analyze(text = "") {
    if (typeof text !== "string") throw new TypeError("추천 대화 프로필은 문자열이어야 합니다.");
    if (text.length > 40000) throw new RangeError("추천 대화 프로필은 합계 40,000자 이내여야 합니다.");
    const votes = new Map(), aliases = new Set(), arts = new Set();
    let count = 0;
    // Split on card boundaries, never names. Each section has at most one vote per field.
    const parts = text.split(/^[ \t]*\[추천[ \t]*대화[ \t]*프로필[ \t]*[0-9]+\][ \t]*\r?$/m);
    for (const part of parts.length > 1 ? parts.slice(1) : parts) {
      if (!part.trim()) continue;
      count++;
      const profile = readFields(part);
      for (const [label, value] of profile) {
        if (!empty(value)) votes.set(label, (votes.get(label) || 0) + 1);
      }
      const alias = properName(profile.get("별호")), art = properName(profile.get("사용 무공"));
      if (alias) aliases.add(alias);
      if (art) arts.add(art);
    }
    const fields = [...votes.keys()].filter(label => votes.get(label) > count / 2);
    return { count, fields, martial: fields.includes("사용 무공"), aliases: [...aliases], arts: [...arts] };
  }

  function missing(label, fields, candidate) {
    if (!empty(fields.get(label))) return false;
    const target = candidate.target || "";
    switch (label) {
      case "외형": return empty(candidate.appearance);
      case "성격": case "말투": return empty(candidate.personality);
      case "능력": case "특기": case "스킬": case "마법": return empty(candidate.ability);
      case "신분": case "직업": return !/역할(?:·직업)?\s*[:：]\s*\S/.test(target);
      case "배경": case "목표": return !/목표·배경\s*[:：]\s*\S/.test(target);
      case "나이": return !/(?:\d+\s*(?:세|살|대)|약관|불명)/.test(target + "\n" + candidate.appearance);
      case "성별": return !/(?:남성|여성|남자|여자|무성|논바이너리)/.test(target + "\n" + candidate.appearance);
      case "경지": return !/[가-힣]경(?:\s|[),·]|$)/.test(target);
      default: return true;
    }
  }

  function conditions(input) {
    const desired = [input?.target, input?.constraints].join("\n");
    const fixed = readFields(desired);
    const fixedAbility = /^\s*능력·특기\s*[:：]\s*([^\r\n]+)/m.exec(desired);
    if (!fixed.has("사용 무공") && fixedAbility && properName(fixedAbility[1], true)) fixed.set("사용 무공", fixedAbility[1]);
    const excluded = new Set();
    if (/별호(?:는|를)?\s*[:：]?\s*(?:없[이음]|생략|제외|금지)/.test(desired)) excluded.add("별호");
    if (/무공(?:명)?(?:은|을)?\s*[:：]?\s*(?:없[이음]|생략|제외|금지)/.test(desired)) excluded.add("사용 무공");
    return { fixed, excluded };
  }

  function forRequest(template, desired) {
    if (!template) return null;
    const { excluded } = conditions(desired);
    const fields = template.fields.filter(field => !excluded.has(field));
    return { ...template, fields, martial: fields.includes("사용 무공") };
  }

  function inspect(template, candidates, options = {}) {
    const issues = candidates.map(() => []);
    if (!template?.count || options.fieldModes?.target === "manual") return issues;
    const { fixed, excluded } = conditions(options.desired);
    const seen = new Map();
    function checkName(index, label, name, originals, fixedLabel) {
      if (excluded.has(fixedLabel)) {
        if (name) issues[index].push(label + " 제외 조건 확인");
        return;
      }
      if (!name) { issues[index].push(label + " 누락"); return; }
      const locked = properName(fixed.get(fixedLabel));
      if (name === locked) return;
      if (locked) issues[index].push(label + " 직접 입력값 확인");
      if (originals.includes(name)) issues[index].push("원문 " + fixedLabel.replace("사용 무공", "무공명") + " 복제");
      const id = label + ":" + name;
      if (!seen.has(id)) seen.set(id, []);
      seen.get(id).push(index);
    }
    candidates.forEach((candidate, index) => {
      const target = readFields(candidate.target || "");
      for (const label of template.fields) {
        if (!excluded.has(label) && fixed.get(label) && empty(fixed.get(label))) continue;
        if (label === "별호") {
          checkName(index, "별호", properName(target.get(label)), template.aliases, label);
        } else if (label === "사용 무공") {
          // Applying a recommendation replaces the target's ability section with candidate.ability.
          const ability = (candidate.ability || "").trim();
          const named = readFields(ability).get(label);
          const firstLine = ability.split(/[\r\n]/, 1)[0].replace(/^능력·특기\s*[:：]\s*/, "");
          checkName(index, "고유 무공명", properName(named) || properName(firstLine, true), template.arts, label);
        } else if (missing(label, target, candidate) && !(label === "외형" && options.fieldModes?.appearance === "manual")) {
          issues[index].push(label + " 누락");
        }
      }
    });
    for (const [id, indices] of seen) {
      if (indices.length > 1) for (const index of indices) issues[index].push(id.split(":")[0] + " 중복");
    }
    return issues;
  }
  return Object.freeze({ analyze, inspect, forRequest });
});
