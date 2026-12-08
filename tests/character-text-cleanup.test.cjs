"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { clean } = require("../extension/src/character-text-cleanup.js");

const cases = [
  ["창작 제안", ""], ["창작제안", ""], ["창작\t  제안", ""], ["창작\n제안", ""],
  ["[창작 제안] 은빛 머리", "은빛 머리"], ["(창작제안) 차분함", "차분함"],
  ["외형 (창작제안): 은발", "외형 은발"], ["※창작 제안※ 은발", "은발"],
  ["능력: (창작 제안) 순간이동", "능력: 순간이동"],
  ["특성(차분함, 창작 제안)", "특성(차분함)"],
  ["특성(창작 제안, 차분함)", "특성(차분함)"],
  ["특성(차분함, 창작제안, 성실함)", "특성(차분함, 성실함)"],
  ["특성(차분함,창작제안, 성실함)", "특성(차분함, 성실함)"],
  ["[차분함 / 창작제안]", "[차분함]"],
  ["**창작 제안**: 기록관", "기록관"], ["__창작 제안__ 기록관", "기록관"],
  ["_창작제안_ 기록관", "기록관"], ["`창작제안` 기록관", "기록관"],
  ["**[ (창작 제안) ]** — 기록관", "— 기록관"],
  ["【창작제안】: 은발", "은발"], ["‘창작 제안’ 은발", "은발"],
  ['"차분함, 창작 제안"', '"차분함"'],
  ["외형(창작제안)은발", "외형 은발"],
  ["이름: 루나\n외형: [창작 제안] 은발\n능력: 창작", "이름: 루나\n외형: 은발\n능력: 창작"],
  ["  [창작 제안] 은발\n  기록관", "  은발\n  기록관"],
  ["[창작제안] [창작 제안] 은발", "은발"]
];
for (const [input, expected] of cases) test(`removes the exact annotation locally: ${JSON.stringify(input)}`, () => {
  assert.equal(clean(input), expected);
  assert.equal(clean(clean(input)), expected, "cleaning an already processed field must not change it again");
});

test("standalone words, suffixes, compounds and identifier boundaries remain verbatim", () => {
  for (const input of ["창작 활동과 새로운 제안", "창작", "제안", "창작력", "제안서", "재창작 제안", "창작 제안서",
    "경비대와의 협력 관계는 창작 제안이다.", "a창작제안", "창작제안a", "1창작제안", "창작제안1",
    "a_창작제안_b", "_창작제안", "창작제안_", "𐐀창작제안", "창작제안𐐀", "창작제안\u0301", "  창작\n제안서  ",
    "창작은 취미\n제안은 신중하게", "정식 제안: 창작 동아리", "이름: 루나\n\n이전 설정 그대로"]) {
    assert.equal(clean(input), input);
  }
});

test("only prose strings are accepted; objects are never coerced or serialized", () => {
  for (const value of [null, undefined, {}, [], 1, true]) assert.throws(() => clean(value), /문자열/);
});

test("the browser module exposes the same pure cleaner without browser globals", () => {
  const context = {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../extension/src/character-text-cleanup.js"), "utf8"), context);
  assert.equal(context.ZetaCharacterTextCleanup.clean("[창작제안] 기록관"), "기록관");
  assert.equal(typeof context.ZetaCharacterTextCleanup.clean, "function");
});
