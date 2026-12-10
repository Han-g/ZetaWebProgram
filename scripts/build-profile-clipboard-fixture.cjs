"use strict";
// Keep the production markup/controller in this manual real-browser clipboard test.
const fs = require("node:fs"), path = require("node:path");
const root = path.resolve(__dirname, "..");
const input = fs.readFileSync(path.join(root, "extension/options.html"), "utf8");
const dependencies = ["image-settings-core", "image-api-core", "profile-image-loader", "profile-image-clipboard", "profile-image-thumbnails"]
  .map(name => `<script src="../extension/src/${name}.js"></script>`).join("\n  ");
const banner = `<aside id="clipboard-fixture-banner" style="max-width:760px;margin:18px auto;padding:18px;border:1px solid #446450;border-radius:12px;background:#122c23;color:#d1fae5">
  <h1 style="font-size:22px">실제 이미지 클립보드 테스트</h1>
  <p>테스트용 그림만 사용합니다. 사용자 설정·키·저장소·외부 API는 사용하지 않습니다.</p>
  <p id="clipboard-fixture-conversions" role="status">PNG·JPEG·WebP 변환 검사 중…</p>
  <p>한 장 검증: 아래 사진 선택 → ‘선택 이미지 복사’ → 이 입력칸에 Ctrl+V.</p>
  <p>합성 검증: 아래 세 사진을 모두 체크 → ‘합친 이미지 준비’ → ‘모아 복사’ → 이 입력칸에 Ctrl+V. 세로·가로·정사각형의 네 모서리와 가장자리, 여백을 실제 붙여넣은 PNG에서 검사합니다.</p>
  <div id="clipboard-fixture-paste" role="textbox" aria-label="테스트 이미지 붙여넣기" contenteditable="true" tabindex="0" style="min-height:52px;border:2px dashed #6ee7b7;padding:12px;background:#0b1824">여기를 클릭한 뒤 Ctrl+V</div>
  <p id="clipboard-fixture-result" role="status">이미지 붙여넣기 대기</p>
  <img id="clipboard-fixture-pasted-image" alt="클립보드에서 붙여넣은 실제 이미지" hidden style="max-width:100%;max-height:360px;object-fit:contain">
</aside>`;
const fixtureStyle = `<style>main { max-width:760px!important; padding-top:0!important; } main > :not(#workspace-images) { display:none!important; } #workspace-images { display:block!important; } #profile-image-card { margin:0!important; } .profile-image-preview-wrap img { max-height:160px!important; } #profile-image-card > p:last-child { display:none; }</style>`;
const html = input.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
  .replace(/href="options\.css"/, 'href="../extension/options.css"')
  .replace(/<title>[\s\S]*?<\/title>/, "<title>이미지 클립보드 통합 테스트</title>")
  .replace("</head>", `${fixtureStyle}\n</head>`)
  .replace("<body>", `<body>\n${banner}`)
  .replace("</body>", `${dependencies}\n  <script src="profile-clipboard-fixture.browser.js"></script>\n  <script src="../extension/options.js"></script>\n</body>`)
  .replace(/[\t ]+$/gm, "");
fs.writeFileSync(path.join(root, "tests/profile-clipboard-fixture.html"), html);
console.log("Built tests/profile-clipboard-fixture.html from extension/options.html");
