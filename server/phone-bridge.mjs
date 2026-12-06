// 안경 위 오실장 × 폰(12-04 해커톤판): 같은 맥의 폰 비서 서버(폰 앱이 붙는 서버) 내부 소켓으로 폰 일을 부탁한다.
// - 오실장 서버는 안경 창구 두 길을 연다: /glasses(열쇠 glasses-tools.key, 읽기·되돌릴 수 있는 조작·작성 창)와
//   /act-confirmed(열쇠 glasses-act.key, 문자 보내기·전화 걸기). 열쇠는 폰 비서 서버가 켜질 때 그 설정 폴더(OSJ)에 만든다(권한 600)
// - 두뇌가 부르는 폰 도구 MCP(server/phone-mcp.mjs)는 도구 열쇠만 쓴다. 보내기 열쇠는 안경 서버(server/phone-act.ts)만 읽고,
//   안경다리 누르기 승낙(확인 카드가 떠 있을 때, 말로는 안 됨)을 받은 뒤에만 쓴다
// - 켜짐: CG_PHONE이 off가 아니고 오실장 내부 소켓과 열쇠 둘, 그리고 폰 앱 열쇠가 있을 때(없으면 두뇌에게 폰 도구를 보이지 않는다)
// - 시험할 때만: CG_OSILJANG_DIR(소켓·열쇠 폴더), CG_PHONE_DEMO(시연 거름 파일)
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PHONE_MCP = path.join(path.dirname(fileURLToPath(import.meta.url)), "phone-mcp.mjs");
const OSJ = () => process.env.CG_OSILJANG_DIR || path.join(os.homedir(), ".config", "phone-hub");
export const osjSock = () => path.join(OSJ(), "internal.sock");
const readKey = name => { try { const k = fs.readFileSync(path.join(OSJ(), name), "utf8").trim(); return k.length >= 32 ? k : ""; } catch { return ""; } };
export const toolsKey = () => readKey("glasses-tools.key");
export const actKey = () => readKey("glasses-act.key");
// 폰 앱 열쇠: 안경 앱 묶음(config.js PHONE_KEY, scripts/aiui-pack.sh가 넣음)에만 들어가고 통화 설정(Agora)·웹 흉내에는 안 가는 열쇠.
// 안경 앱이 소식 연결에 실어 오면 그 안경 번호에만 폰 도구·문자·전화 확인을 연다(server/main.ts). 만들기: zsh scripts/phone-app-key.sh
export const phoneAppKeyFile = () => process.env.CG_PHONE_APP_KEY_FILE || path.join(os.homedir(), ".config", "city-glasses", "phone-app.key");
export const phoneAppKey = () => { try { const k = fs.readFileSync(phoneAppKeyFile(), "utf8").trim(); return k.length >= 32 ? k : ""; } catch { return ""; } };
// 시연 거름: 문자·카톡은 이 파일에 적은 방·번호의 것만 두뇌에 넘긴다(사용자의 실제 문자가 심사 자리에 뜨지 않게). 파일이 없으면 문자 읽기는 실패
// 꼴: {"rooms":["카톡 방 이름", …], "sms":["문자 보낸 연락처 이름", …], "numbers":["연락처에 없는 문자 번호(숫자만, 하이픈 없이)", …],
//      "contacts":["연락처 이름", …](있으면 연락처 찾기도 이 이름만)} — 카톡은 rooms만, 문자는 sms·numbers만 본다
export const demoFile = () => process.env.CG_PHONE_DEMO || path.join(os.homedir(), ".config", "city-glasses", "phone-demo.json");

export function phoneBridgeOn() {
  if (String(process.env.CG_PHONE || "").toLowerCase() === "off") return false;
  try { if (!fs.statSync(osjSock()).isSocket()) return false; } catch { return false; }
  return !!toolsKey() && !!actKey() && !!phoneAppKey();
}

// 오실장 내부 소켓에 POST. 돌려주는 것: { status, ok, result?, error? } — 실패도 글로(두뇌·안경 화면에 그대로 보여 줄 수 있게)
// timeoutMs: 답이 이만큼 안 오면 끊는다(보내기 길은 폰이 문자 결과를 기다리는 시간보다 길게)
export function phoneHub(route, body, key, timeoutMs = 14000) {
  return new Promise(resolve => {
    const data = JSON.stringify(body);
    let settled = false;
    const done = r => { if (!settled) { settled = true; resolve(r); } };
    const req = http.request({ socketPath: osjSock(), path: route, method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data), authorization: `Bearer ${key}` } }, res => {
      const parts = []; let n = 0;
      res.on("data", c => { n += c.length; if (n <= 2e6) parts.push(c); });
      res.on("end", () => {
        let j = null; try { j = JSON.parse(Buffer.concat(parts).toString("utf8")); } catch {}
        // 요청은 갔는데 답을 못 읽음 → 오실장 서버·폰은 했을 수 있다(「모름」, Codex 12-04 안경 2회차 P2)
        if (!j || typeof j !== "object") return done({ status: res.statusCode || 0, ok: false, unknown: true, error: "오실장 서버 답을 읽지 못했어요" });
        const ok = res.statusCode === 200 && j.ok === true;
        // unknown: 오실장 서버가 폰에 넘긴 뒤 결과를 잃었다(연결 끊김·폰이 멈춤·폰 답 늦음) — 실패가 아니라 「모름」
        done({ status: res.statusCode || 0, ok, ...(ok ? { result: j.result } : { error: String(j.error || `상태 ${res.statusCode}`).slice(0, 200), ...(j.unknown === true ? { unknown: true } : {}) }) });
      });
      res.on("error", () => done({ status: 0, ok: false, unknown: true, error: "오실장 서버 답을 받다 끊겼어요" }));
      res.on("aborted", () => done({ status: 0, ok: false, unknown: true, error: "오실장 서버 답을 받다 끊겼어요" }));
    });
    const timer = setTimeout(() => { req.destroy(); done({ status: 0, ok: false, timeout: true, error: `오실장 서버가 ${Math.round(timeoutMs / 1000)}초 안에 답하지 않았어요` }); }, timeoutMs);
    req.on("close", () => clearTimeout(timer));
    // 소켓이 없거나 받지 않음(ENOENT·ECONNREFUSED·EACCES) = 보내지 못함. 그 밖(이어진 뒤 끊김)은 오실장 서버가 받았을 수 있어 「모름」
    req.on("error", e => done(["ENOENT", "ECONNREFUSED", "EACCES"].includes(e?.code)
      ? { status: 0, ok: false, error: "오실장 서버에 닿지 않아요(맥의 폰 오실장 서버가 꺼졌을 수 있어요)" }
      : { status: 0, ok: false, unknown: true, error: "오실장 서버와 이어진 뒤 끊겼어요" }));
    req.end(data);
  });
}

// 전화번호: 띄어쓰기·괄호·줄표·점을 빼고 +82는 0으로. 숫자(앞의 + 하나)만, 3~20자리. 아니면 ""(*#·글자가 섞이면 안 됨)
export function normNumber(v) {
  let n = String(v ?? "").replace(/[\s().-]/g, "");
  if (n.startsWith("+82")) n = "0" + n.slice(3).replace(/^0/, "");
  return /^\+?[0-9]{3,20}$/.test(n) ? n : "";
}
// 화면에 안 보이는 글자(제어·서식·방향 바꿈)와 그림 문자는 뺀다: 확인 카드에 보이는 글과 실제로 보내는 글이 같게(안경 글꼴에 그림 문자 없음)
export const plain = (v, max = 1000) => String(v ?? "").replace(/[\p{Cc}\p{Cf}\p{Extended_Pictographic}\u{FE0F}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
// 확인 카드에 다 보이게 문자 내용은 이 글자 수까지(줄 넷 × 23자)
export const BODY_MAX = 90;
// 두뇌 도구 → 동작. 이 도구는 바로 보내지 않고, 안경 서버가 확인 카드를 띄운다(server/phone-act.ts)
export const ACT_TOOLS = { glasses_send_sms: "sms", glasses_call: "call" };

// 두뇌가 넘긴 값 검사(MCP와 안경 서버가 같은 규칙으로 두 번 본다). 돌려주는 것: { act } 또는 { error }
export function checkAct(tool, input) {
  const op = ACT_TOOLS[tool];
  if (!op) return { error: "없는 동작이에요" };
  const i = input && typeof input === "object" ? input : {};
  const name = plain(i.name, 20);
  if (op === "sms") {
    const number = normNumber(i.to);
    if (!number) return { error: "받는 번호가 맞지 않아요(숫자 번호만, *#는 안 돼요)" };
    const body = plain(i.body, 2000);
    if (!body) return { error: "보낼 내용이 없어요" };
    if ([...body].length > BODY_MAX) return { error: `안경 화면에 다 보이게 ${BODY_MAX}자 안으로 줄여서 다시 불러 주세요(지금 ${[...body].length}자)` };
    return { act: { op, name, number, body } };
  }
  const number = normNumber(i.number);
  if (!number) return { error: "걸 번호가 맞지 않아요(숫자 번호만, *#는 안 돼요)" };
  return { act: { op, name, number } };
}
