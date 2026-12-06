"use strict";
history.replaceState({}, "", "#/rooms/demo-a");
let turn = 1, room = "a";
const messages = document.getElementById("messages");
const status = text => { document.getElementById("demo-status").textContent = text; };
const latest = () => messages.querySelector('[data-message-role="assistant"]:last-child');
const stop = document.getElementById("stop");
document.getElementById("start").onclick = () => {
  if (!stop.hidden) return;
  const row = document.createElement("article");
  row.dataset.messageId = `assistant-${++turn}`; row.dataset.messageRole = "assistant"; row.dataset.status = "streaming";
  const name = document.createElement("span"); name.className = "speaker"; name.textContent = "서윤";
  const text = document.createElement("p"); text.className = "message-text"; text.textContent = "도서관에서";
  row.append(name, text); messages.append(row); stop.hidden = false; status("생성 중 DOM 신호가 켜졌습니다.");
};
document.getElementById("append").onclick = () => {
  if (stop.hidden) { status("먼저 스트리밍을 시작하세요."); return; }
  latest().querySelector(".message-text").textContent += " 책을 함께 읽자.";
  status("같은 메시지에 토큰을 추가했습니다.");
};
function finish() {
  if (stop.hidden) return;
  latest().dataset.status = "complete"; stop.hidden = true; status("DOM 완료 속성을 표시했습니다.");
}
document.getElementById("finish").onclick = finish; stop.onclick = finish;
document.getElementById("replace").onclick = () => {
  latest().querySelector(".message-text").textContent = `수정한 답변 ${Date.now()}: 약속은 내일 오후 세 시, 도서관이야.`;
  latest().dataset.status = "complete"; stop.hidden = true; status("동일 ID 답변 본문을 교체했습니다.");
};
document.getElementById("remount").onclick = () => { const current = latest(); current.replaceWith(current.cloneNode(true)); status("같은 ID·본문으로 DOM만 다시 만들었습니다."); };
document.getElementById("room").onclick = () => {
  room = room === "a" ? "b" : "a"; history.pushState({}, "", `#/rooms/demo-${room}`);
  stop.hidden = true;
  messages.replaceChildren();
  const row = document.createElement("article"); row.dataset.messageId = `room-${room}-first`; row.dataset.messageRole = "assistant";
  const text = document.createElement("p"); text.className = "message-text"; text.textContent = `가상 방 ${room}의 첫 대사입니다.`;
  row.append(text); messages.append(row); status(`가상 방 demo-${room}`);
};
document.getElementById("edit").onclick = () => document.getElementById("correction-dialog").show();
