// 안경 앱(index.ink) 인터넷 끊김 처리 시험(12-03, 망 막힘 대비 3번): 앱 스크립트를 가짜 런타임(fetch·통화 SDK·AudioPlayer·EventSource)에 넣어 돌린다
// 한 줄: node scripts/net-off-test.mjs  (약 30초. 실기기·시뮬레이터 확인이 아니다 — 앱 코드의 순서·시간만 본다)
// 8번(녹음 길)은 녹음기를 흉내 내지 않고 올리기 실패 뒤 처리(fail → netSoon)만 같은 순서로 부른다
import fs from "node:fs";
const src = fs.readFileSync(new URL("../aiui-agent/pages/index/index.ink", import.meta.url), "utf8");
// 세 언어 판(12-06): 앱이 불러오는 aiui-agent/i18n.js는 import 줄을 지운 대신 전역으로 넣는다
const I18N = { ...(await import("../aiui-agent/i18n.js")) };
let code = /<script setup>([\s\S]*?)<\/script>/.exec(src)[1];
code = code.replace(/^import .*$/gm, "").replace("export default {", "return {");
const T0 = { t: Date.now() };
const now = () => ((Date.now() - T0.t) / 1000).toFixed(1) + "s";
const log = [];
const say = (m) => { log.push(`${now()} ${m}`); };
// 네트워크 상태: up | down(바로 실패) | drop(답 없이 매달림) | noserver(서버만 안 됨) | srv502(터널은 답하는데 서버가 꺼짐) | gblock(서버·gstatic 막힘, 네이버는 됨)
//   srv502pub(터널 502 + 바깥 둘 다 막힘) | naverhang(서버·gstatic 됨, 네이버만 답 없이 매달림)
const NET = { mode: "up" };
const SERVER = "https://glasses.example:10000";
function fakeFetch(url, init = {}) {
  const isServer = String(url).startsWith(SERVER);
  say(`fetch ${isServer ? "서버" : "바깥"} ${String(url).replace(SERVER, "").split("?")[0]}`);
  const fail = NET.mode === "down" || (NET.mode === "noserver" && isServer) || (NET.mode === "gblock" && (isServer || String(url).includes("gstatic")));
  if ((NET.mode === "srv502" || NET.mode === "srv502pub") && isServer) return Promise.resolve({ ok: false, status: 502, json: async () => ({}) });
  if (NET.mode === "srv502pub") return Promise.reject(new TypeError("Network request failed"));
  if (NET.mode === "naverhang" && String(url).includes("naver")) return new Promise((_, rej) => { const sig = init.signal; if (sig) sig.addEventListener("abort", () => rej(new Error("aborted"))); });
  if (NET.mode === "drop") return new Promise((_, rej) => { const sig = init.signal; if (sig) sig.addEventListener("abort", () => rej(new Error("aborted"))); });
  if (fail) return Promise.reject(new TypeError("Network request failed"));
  if (String(url).includes("/api/listen")) return Promise.resolve({ ok: true, status: 200, json: async () => ({ card: { title: "t", lines: [] } }) });
  // 문자·전화 확인(12-04): 승낙·취소를 센다. PHONE.slow면 승낙 답을 늦게 준다(보내는 중 누르기 시험)
  if (String(url).includes("/api/phone/confirm")) {
    PHONE.confirm++; PHONE.aks.push(JSON.parse(init.body || "{}").ak);
    const res = { ok: true, status: 200, json: async () => ({ ok: true, state: "done", speech: "보냈어요.", card: { title: "문자 보냈어요", lines: [{ t: "보냈어요", tone: "ok" }] } }) };
    return PHONE.slow ? new Promise(r => setTimeout(() => r(res), PHONE.slow)) : Promise.resolve(res);
  }
  if (String(url).includes("/api/phone/cancel")) { const b = JSON.parse(init.body || "{}"); PHONE.cancel.push(b.why); PHONE.aks.push(b.ak); return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) }); }
  return Promise.resolve({ ok: true, status: isServer ? 200 : 204, json: async () => ({ ok: true }) });
}
const voices = [];
// AUDIO_BLOCK.on: 소리 켜기가 사용자 동작을 기다리는 기기(12-04 맥 브라우저). 시작은 resumeAudio(누르기)가 불릴 때까지 멈춰 있다
const AUDIO_BLOCK = { on: false };
const CAM = { n: 0 }; // 카메라 takePhoto 부른 횟수(업로드 전에 멈춘 찍기까지 센다)
const PHONE = { confirm: 0, cancel: [], slow: 0, aks: [] }; // 문자·전화 확인 승낙·취소 요청(aks: 실어 보낸 승낙 열쇠)
function createAgoraVoiceSession() {
  const ls = []; let st = { lifecycle: "starting", media: "new", audio: AUDIO_BLOCK.on ? "suspended" : "running" }; let rejectStart;
  const v = {
    addEventListener: (_e, f) => ls.push(f), getState: () => st, getAudioLevels: () => ({ remote: -90 }),
    start: () => new Promise((res, rej) => { rejectStart = rej; v.connect = () => { st = { lifecycle: "running", media: "connected", audio: "running" }; res(); ls.forEach(f => f()); }; }),
    stop: async () => { say("통화 멈춤"); st = { ...st, lifecycle: "stopped" }; rejectStart && rejectStart(Object.assign(new Error("stopped"), { code: "STOPPED" })); },
    drop: () => { st = { lifecycle: "running", media: "reconnecting", audio: "running" }; ls.forEach(f => f()); },
    resumeAudio: async () => { say("소리 켜기(resumeAudio)"); if (st.lifecycle === "starting" && st.audio === "suspended") { st = { ...st, audio: "running" }; ls.forEach(f => f()); v.connect(); } },
  };
  voices.push(v); say("통화 시작"); return v;
}
class AudioPlayer { set src(s) { this._s = s; } play() { say(`소리 ${this._s}`); return Promise.resolve(); } pause() {} }
const events = [];
class EventSource { constructor(u) { this.u = u; events.push(this); say("소식 연결 열림"); } close() { say("소식 연결 닫힘"); } }
function makePage(opts = {}) {
  const g = { fetch: fakeFetch, AudioPlayer, EventSource, createAgoraVoiceSession: opts.noCall ? undefined : createAgoraVoiceSession, createHttpVoiceBackend: () => ({}),
    ...I18N, SERVER, API_KEY: "k".repeat(32), PHONE_KEY: "p".repeat(48), VOICE_MIC: "", CARD_CLEAR_MS: 30000, wx: { media: { createCameraContext: () => ({ takePhoto: async () => { CAM.n++; return { data: new ArrayBuffer(8), mimeType: "image/jpeg" }; } }) } }, navigator: { onLine: opts.offlineAtStart ? false : true, mediaDevices: {} } };
  const def = new Function(...Object.keys(g), "AbortController", "setTimeout", "clearTimeout", "setInterval", "clearInterval", code)(...Object.values(g), AbortController, setTimeout, clearTimeout, setInterval, clearInterval);
  const page = Object.assign(Object.create(null), def);
  page.data = { ...def.data };
  page.setData = (d) => { Object.assign(page.data, d); if (d.view || d.status) say(`화면 view=${page.data.view} status=${page.data.status}${page.data.view === "offline" ? ` 「${page.data.error}」` : ""}`); };
  return page;
}
const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function scenario(name, fn) {
  log.length = 0; voices.length = 0; events.length = 0; NET.mode = "up"; AUDIO_BLOCK.on = false; CAM.n = 0; PHONE.confirm = 0; PHONE.cancel = []; PHONE.slow = 0; PHONE.aks = []; T0.t = Date.now();
  console.log(`\n■ ${name}`);
  const page = await fn();
  console.log(log.map(l => "  " + l).join("\n"));
  if (page) { page.onHide(); }
}
await scenario("1. 보통(인터넷 됨): 켜면 통화, 확인만 하고 아무 일 없음", async () => {
  const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(500); say(`끝 view=${p.data.view}`); return p;
});
await scenario("2. 폰 인터넷 끊김(바로 실패) 상태로 켬 → 통화가 45초 기다리기 전에 바로 알림, 6초 뒤에도 소리는 한 번만, 인터넷 돌아오면 저절로 다시 이음", async () => {
  NET.mode = "down"; const p = makePage(); p.onLoad(); await wait(6500); say(`(인터넷 돌아옴)`); NET.mode = "up"; await wait(5200); say(`끝 view=${p.data.view} status=${p.data.status} 통화 ${voices.length}번 시작`); return p;
});
await scenario("3. 행사장 망이 답 없이 매달림(패킷 버림) → 4초 확인 뒤 알림", async () => {
  NET.mode = "drop"; const p = makePage(); p.onLoad(); await wait(4500); say(`끝 view=${p.data.view}`); return p;
});
await scenario("4. 인터넷은 되는데 서버만 안 됨(허용 목록 망·서버 맥 꺼짐)", async () => {
  NET.mode = "noserver"; const p = makePage(); p.onLoad(); await wait(300); say(`끝 view=${p.data.view}`); return p;
});
await scenario("5. 통화 중 끊김: SDK가 다시 잇는 중으로 바뀜 → 바로 확인 → 알림", async () => {
  const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(3200); say("(폰 인터넷 끊김)"); NET.mode = "down"; voices[0].drop(); await wait(300); say(`끝 view=${p.data.view}`); return p;
});
await scenario("6. 켤 때 안경 네트워크 자체가 없음(navigator.onLine=false) → 통화 안 걸고 바로 알림", async () => {
  NET.mode = "down"; const p = makePage({ offlineAtStart: true }); p.onLoad(); await wait(100); say(`끝 view=${p.data.view} 통화 ${voices.length}번`); return p;
});
await scenario("7. 통화 중 onNetworkStatus(offline) → 바로 알림, 끊긴 화면에서 누르면 바로 다시 확인", async () => {
  const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(200); NET.mode = "down"; p.onNetworkStatus({ online: false }); await wait(100); NET.mode = "up"; say("(누르기)"); p.onTap(); await wait(200); say(`끝 view=${p.data.view} 통화 ${voices.length}번`); return p;
});
await scenario("8. 녹음 길(통화 SDK 없음): 올리기가 네트워크로 실패 → 실패 화면 대신 알림", async () => {
  const p = makePage({ noCall: true }); p.onLoad(); await wait(3200); NET.mode = "down";
  globalThis.MediaRecorder = undefined; // 녹음 대신 listen 실패만 흉내
  p.inflight = new AbortController(); const my = p.seq = (p.seq || 0) + 1;
  try { await p.constructor; } catch {}
  // startRecord 안의 onstop 경로와 같은 처리: fetchJson 실패 → fail → netSoon
  try { throw new TypeError("Network request failed"); } catch (e) { if (my === p.seq) { p.fail(e); if (!(e && e.status)) p.netSoon(); } }
  await wait(200); say(`끝 view=${p.data.view}`); return p;
});
// ── Codex 6회차 지적 ──
await scenario("9. 첫 확인이 끝나기 전에 앱을 닫음(망 매달림) → 늦은 결과가 닫힌 화면을 바꾸지 않음", async () => {
  NET.mode = "drop"; const p = makePage(); p.onLoad(); await wait(1000); say("(앱 닫음 onUnload)"); p.onUnload(); await wait(4000); say(`끝 view=${p.data.view} 다시 보기 타이머 ${p.netTimer ? "있음" : "없음"}`); return null;
});
await scenario("10. 확인 중 숨겼다 바로 다시 엶 → 새 화면의 확인이 건너뛰어지지 않음", async () => {
  NET.mode = "drop"; const p = makePage(); p.onLoad(); await wait(500); say("(숨김)"); p.onHide(); say("(다시 엶)"); NET.mode = "down"; p.onShow(); await wait(300); say(`끝 view=${p.data.view}`); return p;
});
await scenario("11. 녹음 길에서 사무실 서버가 꺼져 터널이 502 → 사진 실패(502) 뒤에도 확인해서 알림", async () => {
  const p = makePage({ noCall: true }); p.onLoad(); await wait(3200); NET.mode = "srv502"; say("(누르기 → 이거 보고 사진)"); await p.takePhoto("", "이거 뭐야"); await wait(300); say(`끝 view=${p.data.view}`); return p;
});
await scenario("12. 켜고 확인이 성공한 뒤 3초 안에 망이 끊김 → 그 실패를 버리지 않고 3초가 차면 확인해서 알림", async () => {
  const p = makePage({ noCall: true }); p.onLoad(); await wait(800); NET.mode = "down"; say("(사진 올리기 실패)"); await p.takePhoto("", "이거 뭐야"); await wait(2700); say(`끝 view=${p.data.view}`); return p;
});
await scenario("13. 서버·gstatic은 막히고 네이버는 열림(허용 목록 망) → 「서버에 닿지 않아요」", async () => {
  NET.mode = "gblock"; const p = makePage(); p.onLoad(); await wait(300); say(`끝 view=${p.data.view} 「${p.data.error}」`); return p;
});
// ── Codex 7회차 지적 ──
await scenario("14. 허용 목록 망: 터널은 502로 답하고 바깥 둘 다 막힘 → 「서버에 닿지 않아요」(터널이 답했으니 인터넷 끊김이 아님)", async () => {
  NET.mode = "srv502pub"; const p = makePage(); p.onLoad(); await wait(300); say(`끝 view=${p.data.view} 「${p.data.error}」`); return p;
});
await scenario("15. 끊긴 화면에서 서버가 돌아옴(네이버만 매달림) → 바깥 답을 기다리지 않고 바로 다시 이음", async () => {
  NET.mode = "down"; const p = makePage(); p.onLoad(); await wait(200); NET.mode = "naverhang"; say("(누르기)"); p.onTap(); await wait(300); say(`끝 view=${p.data.view} status=${p.data.status} 통화 ${voices.length}번`); return p;
});
// ── 12-04 Agora 재확인: 앱이 켜지며 스스로 건 통화가 소리 켜기에서 멈춤(사용자 동작 필요) ──
let bad = 0;
const check = (ok, what) => { say(`${ok ? "맞음" : "틀림"}: ${what}`); if (!ok) bad++; };
await scenario("16. 소리 켜기가 사용자 동작을 기다림 → 2초 뒤 「한 번 누르세요」, 누르면 사진이 아니라 소리 켜기 → 통화 이어짐", async () => {
  AUDIO_BLOCK.on = true; const p = makePage(); p.onLoad(); await wait(1500);
  check(p.data.status === "연결 중", `1.5초: 아직 「연결 중」(${p.data.status})`);
  await wait(800);
  check(p.data.status === "! 소리를 켜려면 한 번 누르세요", `2.3초: 「${p.data.status}」`);
  say("(누르기)"); p.onTap(); await wait(100);
  check(p.data.status === "듣고 있어요", `누른 뒤: 「${p.data.status}」`);
  check(CAM.n === 0, `누르기가 사진을 찍지 않음(카메라 ${CAM.n}번)`);
  return p;
});
await scenario("17. 보통 기기(소리 켜기가 바로 됨) → 「한 번 누르세요」가 안 뜸", async () => {
  const p = makePage(); p.onLoad(); await wait(2300);
  check(p.data.status === "연결 중", `2.3초: 「${p.data.status}」(SDK가 다른 단계에서 오래 걸려도 누르라고 하지 않음)`);
  voices[0].connect(); await wait(100);
  check(p.data.status === "듣고 있어요", `이어진 뒤: 「${p.data.status}」`);
  return p;
});
await scenario("18. 소리 켜기를 기다리는 중에 「Hi Rokid」로 깨움 → 「말씀하세요」가 소리 켜기 안내를 가리지 않음(Codex 12-04 k회차)", async () => {
  AUDIO_BLOCK.on = true; const p = makePage(); p.onLoad(); await wait(300); say("(Hi Rokid)"); p.onVoiceWakeup({}); await wait(2200);
  check(p.data.status === "! 소리를 켜려면 한 번 누르세요", `2.5초: 「${p.data.status}」`);
  await wait(3000);
  check(p.data.status === "! 소리를 켜려면 한 번 누르세요", `5.5초(붙잡은 글이 끝난 뒤): 「${p.data.status}」`);
  say("(누르기)"); p.onTap(); await wait(100);
  check(p.data.status === "듣고 있어요" && CAM.n === 0, `누른 뒤: 「${p.data.status}」, 카메라 ${CAM.n}번`);
  return p;
});
// ── 12-04 문자·전화 확인 카드: 카드가 떠 있을 때만 누르기 = 승낙, 밀기 = 취소, 20초 = 취소. 소리 켜기·잇는 중 처리가 먼저 ──
const confirmCard = (id, ttl = 20000, op = "sms") => ({ kind: "confirm", title: op === "sms" ? "문자 보내기 확인" : "전화 걸기 확인", lines: [{ t: "받는 이: 홍길동 · 끝 5678" }, { t: "「5분 늦어요」" }, { t: "누르면 보내요 · 밀면 취소", tone: "big" }], confirm: { id, op, ttl } });
const sse = (p, m) => { const es = events.at(-1); say(`(소식 ${m.event}${m.card ? " " + m.card.kind : ""})`); es.onmessage({ data: JSON.stringify({ cid: p.cid, ...m }) }); };
const press = (p) => { say("(누르기)"); p.onKeyDown({ code: "Enter", preventDefault() {} }); };
const swipe = (p) => { say("(밀기)"); p.onKeyDown({ code: "ArrowDown", preventDefault() {} }); };
await scenario("19. 통화 중 확인 카드 → 누르기 = 승낙(사진 아님) → 결과 카드, 그다음 누르기는 다시 지금 찍기", async () => {
  const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(50);
  sse(p, { event: "card", via: "call", card: confirmCard("a1") });
  check(p.data.title === "문자 보내기 확인" && p.data.actHint === " · 누르면 보내기 · 밀면 취소", `확인 카드 「${p.data.title}」 안내 「${p.data.actHint}」`);
  press(p); await wait(50);
  check(PHONE.confirm === 1 && CAM.n === 0, `승낙 ${PHONE.confirm}번, 카메라 ${CAM.n}번`);
  check(p.data.title === "문자 보냈어요" && p.data.actHint === "", `결과 카드 「${p.data.title}」`);
  press(p); await wait(50);
  check(PHONE.confirm === 1 && CAM.n === 1, `확인이 끝난 뒤 누르기: 승낙 ${PHONE.confirm}번, 카메라 ${CAM.n}번`);
  return p;
});
await scenario("20. 소리 켜기를 기다리는 중(잇는 중)에 확인 카드가 오면 확인으로 띄우지 않고 취소, 누르기는 소리 켜기", async () => {
  AUDIO_BLOCK.on = true; const p = makePage(); p.onLoad(); await wait(300);
  sse(p, { event: "card", via: "call", card: confirmCard("a2") });
  await wait(20);
  check(!p.pendAct && PHONE.cancel.includes("connecting") && p.data.title === "취소했어요", `확인 대기 ${p.pendAct ? "있음" : "없음"}, 취소 ${JSON.stringify(PHONE.cancel)}, 화면 「${p.data.title}」`);
  press(p); await wait(100);
  check(PHONE.confirm === 0 && p.data.status === "듣고 있어요" && CAM.n === 0, `누른 뒤: 승낙 ${PHONE.confirm}번, 「${p.data.status}」, 카메라 ${CAM.n}번`);
  return p;
});
await scenario("21. 통화 중 소리가 멈춘 상태에서 확인 카드 → 첫 누르기는 소리 다시 켜기, 다음 누르기가 승낙", async () => {
  const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(50);
  sse(p, { event: "card", via: "call", card: confirmCard("a3") });
  const v = voices[0]; let st = { lifecycle: "running", media: "connected", audio: "suspended" };
  v.getState = () => st; v.resumeAudio = async () => { say("소리 켜기(resumeAudio)"); st = { ...st, audio: "running" }; };
  press(p); await wait(50);
  check(PHONE.confirm === 0 && st.audio === "running", `첫 누르기: 승낙 ${PHONE.confirm}번, 소리 ${st.audio}`);
  press(p); await wait(50);
  check(PHONE.confirm === 1 && CAM.n === 0, `둘째 누르기: 승낙 ${PHONE.confirm}번, 카메라 ${CAM.n}번`);
  return p;
});
await scenario("22. 확인 카드에서 밀기 = 취소(보내지 않음) → 「취소했어요」, 그다음 밀기는 화면 비우기", async () => {
  const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(50);
  sse(p, { event: "card", via: "call", card: confirmCard("a4", 20000, "call") });
  check(p.data.actHint === " · 누르면 걸기 · 밀면 취소", `전화 확인 안내 「${p.data.actHint}」`);
  swipe(p); await wait(30);
  check(PHONE.confirm === 0 && JSON.stringify(PHONE.cancel) === '["swipe"]' && p.data.title === "취소했어요" && p.data.lines[0].text === "전화를 걸지 않았어요", `승낙 ${PHONE.confirm}번, 취소 ${JSON.stringify(PHONE.cancel)}, 「${p.data.title} / ${p.data.lines[0].text}」`);
  swipe(p); await wait(30);
  check(p.data.title === "" && PHONE.cancel.length === 1, `둘째 밀기: 화면 「${p.data.title}」(비움), 취소 ${PHONE.cancel.length}번`);
  return p;
});
await scenario("23. 아무것도 안 하면(시험은 3초) 저절로 취소 → 그 뒤 누르기는 지금 찍기", async () => {
  const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(50);
  sse(p, { event: "card", via: "call", card: confirmCard("a5", 3000) });
  await wait(2800);
  check(!!p.pendAct && p.data.title === "문자 보내기 확인", `2.8초: 아직 확인 중(「${p.data.title}」)`);
  await wait(400);
  check(!p.pendAct && JSON.stringify(PHONE.cancel) === '["timeout"]' && p.data.title === "취소했어요", `3.2초: 취소 ${JSON.stringify(PHONE.cancel)}, 「${p.data.title} / ${p.data.lines[1] && p.data.lines[1].text}」`);
  press(p); await wait(50);
  check(PHONE.confirm === 0 && CAM.n === 1, `그 뒤 누르기: 승낙 ${PHONE.confirm}번, 카메라 ${CAM.n}번`);
  return p;
});
await scenario("24. 서버가 새 말로 확인을 끝냄(소식 act) → 확인 내림, 누르기는 지금 찍기", async () => {
  const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(50);
  sse(p, { event: "card", via: "call", card: confirmCard("a6") });
  sse(p, { event: "act", id: "a6", state: "cancelled", why: "say" });
  check(!p.pendAct && p.data.title === "취소했어요", `확인 대기 ${p.pendAct ? "있음" : "없음"}, 「${p.data.title}」`);
  press(p); await wait(50);
  check(PHONE.confirm === 0 && CAM.n === 1, `누르기: 승낙 ${PHONE.confirm}번, 카메라 ${CAM.n}번`);
  return p;
});
await scenario("25. 녹음 길: 응답으로 받은 확인 카드 → 누르기 = 승낙(녹음 시작이 아님)", async () => {
  const p = makePage({ noCall: true }); p.onLoad(); await wait(100);
  p.showCard({ heard: "홍길동한테 5분 늦는다고 문자", speech: "", card: confirmCard("a7") }, true);
  press(p); await wait(50);
  check(PHONE.confirm === 1 && p.data.view === "home" && p.data.title === "문자 보냈어요", `승낙 ${PHONE.confirm}번, view=${p.data.view} 「${p.data.title}」`);
  return p;
});
await scenario("26. 보내는 중 다시 누르기·밀기는 무시(한 번만 보냄, 취소 안 됨)", async () => {
  PHONE.slow = 300; const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(50);
  sse(p, { event: "card", via: "call", card: confirmCard("a8") });
  press(p); await wait(20); press(p); swipe(p); await wait(20);
  check(PHONE.confirm === 1 && PHONE.cancel.length === 0 && p.data.view === "loading", `보내는 중: 승낙 ${PHONE.confirm}번, 취소 ${PHONE.cancel.length}번, view=${p.data.view}`);
  await wait(400);
  check(p.data.title === "문자 보냈어요" && CAM.n === 0, `끝: 「${p.data.title}」, 카메라 ${CAM.n}번`);
  return p;
});
async function scene_ok30() {
  await scenario("30. 보내는 중에 새 답 카드가 오고 그 뒤 앞 결과가 늦게 옴 → 새 답 카드를 덮지 않음, 확인 카드에는 들은 말(번호)을 안 보임", async () => {
    PHONE.slow = 300; const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(50);
    sse(p, { event: "card", via: "call", q: "공일공 일이삼사 오육칠팔로 5분 늦어요 문자", card: confirmCard("c1") });
    check(p.data.heard === "", `확인 카드 위 들은 말 「${p.data.heard}」`);
    press(p); await wait(50);
    sse(p, { event: "card", via: "call", q: "날씨", card: { title: "오늘 날씨", lines: [{ t: "맑음" }] } });
    await wait(400);
    check(p.data.title === "오늘 날씨" && p.data.heard === "날씨", `늦은 결과 뒤: 「${p.data.title}」`);
    return p;
  });
}
await scenario("27. 승낙 열쇠: 소식 연결 주소와 승낙·취소 요청에 같은 열쇠(32자)를 싣는다(일반 열쇠·번호만으로는 승낙이 안 되게)", async () => {
  const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(50);
  const ak = new URL(events.at(-1).u).searchParams.get("ak") || "";
  check(/^[a-z0-9]{32}$/.test(ak), `소식 연결 열쇠 ${ak.length}자`);
  check(new URL(events.at(-1).u).searchParams.get("pk") === "p".repeat(48), "소식 연결에 폰 앱 열쇠(pk)를 싣는다");
  sse(p, { event: "card", via: "call", card: confirmCard("b1") }); swipe(p); await wait(20);
  sse(p, { event: "card", via: "call", card: confirmCard("b2") }); press(p); await wait(50);
  check(PHONE.aks.length === 2 && PHONE.aks.every(k => k === ak), `취소·승낙 요청 열쇠 ${PHONE.aks.length}개 모두 같음`);
  const q = makePage(); q.onLoad(); await wait(50);
  check(new URL(events.at(-1).u).searchParams.get("ak") !== ak, "앱을 새로 켜면 새 열쇠");
  q.onHide();
  return p;
});
await scenario("28. 확인 카드가 떠 있는데 인터넷이 끊김 → 카드 글을 「취소했어요」로 바꿈, 돌아온 뒤 누르기는 승낙이 아님", async () => {
  const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(50);
  sse(p, { event: "card", via: "call", card: confirmCard("b3") });
  NET.mode = "down"; p.onNetworkStatus({ online: false }); await wait(50);
  check(p.data.view === "offline" && p.data.title === "취소했어요" && !p.data.lines.some(l => /누르면/.test(l.text)), `끊긴 동안 view=${p.data.view} 카드 「${p.data.title}」`);
  NET.mode = "up"; press(p); await wait(300);
  check(PHONE.confirm === 0, `돌아온 뒤 누르기: 승낙 ${PHONE.confirm}번(view=${p.data.view} 「${p.data.title}」)`);
  return p;
});
await scenario("29. 보내는 중에 새 확인 카드가 옴 → 늦게 온 앞 결과가 새 카드를 덮지 않고, 새 카드의 누르기는 그 확인을 승낙", async () => {
  PHONE.slow = 300; const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(50);
  sse(p, { event: "card", via: "call", card: confirmCard("b4") }); press(p); await wait(50);
  sse(p, { event: "card", via: "call", card: confirmCard("b5", 20000, "call") });
  await wait(400);
  check(p.data.title === "전화 걸기 확인" && p.pendAct && p.pendAct.id === "b5" && p.data.actHint !== "" && p.data.loadTitle === "", `앞 결과 뒤: 「${p.data.title}」, 기다리는 확인 ${p.pendAct && p.pendAct.id}`);
  PHONE.slow = 0; press(p); await wait(50);
  check(PHONE.confirm === 2 && CAM.n === 0, `새 카드 누르기: 승낙 ${PHONE.confirm}번, 카메라 ${CAM.n}번`);
  return p;
});
await scene_ok30();
await scenario("31. 보내는 중에 새 답 카드가 옴 → 결과를 기다리지 않고 새 카드의 밀기는 화면 비우기, 누르기는 지금 찍기(Codex 3회차 P3)", async () => {
  PHONE.slow = 600; const p = makePage(); p.onLoad(); await wait(50); voices[0].connect(); await wait(50);
  sse(p, { event: "card", via: "call", card: confirmCard("c2") }); press(p); await wait(50);
  sse(p, { event: "card", via: "call", q: "날씨", card: { title: "오늘 날씨", lines: [{ t: "맑음" }] } });
  check(!p.pendAct, `새 카드 뒤 기다리는 확인 ${p.pendAct ? p.pendAct.id : "없음"}`);
  swipe(p); await wait(20);
  check(p.data.title === "" && PHONE.cancel.length === 0, `밀기: 화면 「${p.data.title}」(비움), 취소 ${PHONE.cancel.length}번`);
  press(p); await wait(50);
  check(CAM.n === 1 && PHONE.confirm === 1, `누르기: 카메라 ${CAM.n}번, 승낙 ${PHONE.confirm}번(앞 것 한 번만)`);
  await wait(700);
  check(p.data.title !== "문자 보냈어요", `늦게 온 앞 결과는 덮지 않음(「${p.data.title}」)`);
  return p;
});
console.log(bad ? `\n틀림 ${bad}개` : "\n16~31 판정 모두 맞음");
process.exit(bad ? 1 : 0);
