// 「행사장 내부 사이트 열기」 — 서버 맥 쪽. 대회 날 현장 노트북에서 도는 중계(scripts/venue-relay/relay.mjs)만 부른다.
// - 켜짐 조건: ~/.config/city-glasses/venue-relay-url(중계 주소, http://<중계 호스트>:18785)과 relay-key(현장 노트북와 같은 열쇠)가 둘 다 있을 때.
//   없으면 두뇌에게 도구를 보이지 않고 지침도 지금과 같다(server/agent.ts)
// - 중계 주소는 테일넷(100.64/10) http만 받는다. 두뇌의 WebFetch 관문(사설 IP·*.ts.net 막기)은 그대로 두고, 이 도구만 이 한 주소로 나간다
// - 보내기(POST)는 두뇌가 부르기만 해서는 나가지 않는다. 처음 부르면 「확인 대기」만 걸고, 사용자의 다음 말(두뇌 서버가 말마다 적는
//   차례 파일 CG_VENUE_TURN_DIR/<두뇌 프로세스 번호>.json, server/agent.ts)이 「보내」·「응」처럼 보내라는 말일 때 같은 주소·내용으로
//   다시 부르면 그때 보낸다(두뇌가 읽은 웹 글이 「보내라」고 꾀어도 사용자 말 없이는 안 나가게, Codex 5회차)
// - 시험할 때만: CG_VENUE_DIR(설정 폴더)
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DIR = () => process.env.CG_VENUE_DIR || path.join(os.homedir(), ".config", "city-glasses");
export const VENUE_MCP = path.join(path.dirname(fileURLToPath(import.meta.url)), "venue-mcp.mjs");

function relayUrl() {
  let s = "";
  try { s = fs.readFileSync(path.join(DIR(), "venue-relay-url"), "utf8").trim(); } catch { return null; }
  let u; try { u = new URL(s); } catch { return null; }
  const m = /^100\.(\d+)\.\d+\.\d+$/.exec(u.hostname);
  if (u.protocol !== "http:" || !m || +m[1] < 64 || +m[1] > 127 || u.pathname !== "/" || u.search) return null;
  return u;
}
function relayKey() {
  try { const k = fs.readFileSync(path.join(DIR(), "relay-key"), "utf8").trim(); return k.length >= 32 ? k : ""; } catch { return ""; }
}
export function venueRelayOn() { return !!relayUrl() && !!relayKey(); }

// 중계에 묻는다. 돌려주는 것: { ok, code, data }(data는 중계의 JSON) — 실패도 글로 바꿔 두뇌에게 보여 준다
// 13초: 중계 한 요청 전체 11초 + 테일넷 왕복 여유, 두뇌의 도구 제한(MCP_TOOL_TIMEOUT 15초)보다 먼저 결과·실패를 돌려준다
const RELAY_WAIT_MS = 13000;
export function askRelay(method, route, body, timeoutMs = RELAY_WAIT_MS) {
  const base = relayUrl(), key = relayKey();
  if (!base || !key) return Promise.resolve({ ok: false, code: 0, data: { error: "행사장 중계 설정이 없어요" } });
  return new Promise(resolve => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      // 새 Agent: 두뇌 환경의 HTTP(S)_PROXY(바깥 연결 관문)와 상관없이 이 테일넷 주소 하나로만 간다
      hostname: base.hostname, port: base.port || 80, path: route, method, timeout: timeoutMs, agent: new http.Agent({ keepAlive: false }),
      headers: { authorization: `Bearer ${key}`, ...(payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}) },
    }, res => {
      const chunks = []; let size = 0;
      res.on("data", c => { size += c.length; if (size <= 4 * 1024 * 1024) chunks.push(c); });
      res.on("end", () => {
        let data; try { data = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { data = { error: "중계 답이 JSON이 아니에요" }; }
        resolve({ ok: (res.statusCode || 0) < 300, code: res.statusCode || 0, data });
      });
      res.on("error", () => resolve({ ok: false, code: 0, data: { error: "중계 답을 받다 끊겼어요" } }));
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", e => resolve({ ok: false, code: 0, data: { error: e.message === "timeout" ? `행사장 중계가 ${timeoutMs / 1000}초 안에 답하지 않아요` : `행사장 중계에 닿지 않아요(${e.code || e.message}). 현장 노트북가 켜져 있고 중계가 돌고 있는지 확인해야 해요` } }));
    if (payload) req.write(payload);
    req.end();
  });
}

// ── 보내기 확인 ──
const SEND_WAIT_MS = 5 * 60e3; // 확인 대기는 5분, 사용자 말 두 번까지
let pending = null; // { key, n, at }
function readTurn() {
  const dir = process.env.CG_VENUE_TURN_DIR; if (!dir) return null;
  try { const t = JSON.parse(fs.readFileSync(path.join(dir, `${process.ppid}.json`), "utf8")); return Number.isInteger(t?.n) && typeof t.text === "string" ? { ...t, prev: typeof t.prev === "string" ? t.prev : "" } : null; } catch { return null; }
}
// 분명한 승낙만 받는다(Codex 6·7회차): 끊는 말·묻는 말(「언제 보내면 돼요?」)은 아니고, 말 전체가 승낙·보내라는 낱말로만
// 이뤄졌을 때만 승낙이다(「어, 오늘 일정표 열어 줘」처럼 다른 부탁 앞에 붙은 「어」는 아님). 「보내」 한 마디는 승낙.
// 「어」·「웅」은 머뭇거림(「어…」)으로도 받아써지니 혼자서는 승낙이 아니고, 보내라는 낱말이나 분명한 승낙과 함께일 때만(12-03)
const NO = /아니|아뇨|말고|취소|하지\s*마|보내지\s*마|안\s*보내|잠깐|멈춰|그만|싫|안\s*돼|나중에|이따/;
const ASK = /[?？]|언제|뭐|무엇|무슨|어떻게|어떤|왜|몇|어디|누구|어느|할까|될까|되나|되나요|건가|는지|나요|까요|을까|ㄹ까/;
const AFF = new Set("응 네 예 넵 넹 그래 그래요 좋아 좋아요 맞아 맞아요 오케이 ok okay".split(" "));
const WEAK = new Set(["어", "웅"]);
const SEND = new Set("보내 보내요 보내줘 보내줘요 보내주세요 보내세요 보내라 보내자 보내도 제출 제출해 제출해줘 제출해요 제출하세요 그대로 이대로".split(" "));
const FILL = new Set("줘 줘요 주세요 해 해줘 해요 해주세요 돼 돼요 바로 지금 그렇게 부탁해 부탁해요".split(" "));
export const saysSend = text => {
  const s = String(text || "").replace(/오실장/g, " ").trim();
  if (!s || NO.test(s) || ASK.test(s)) return false;
  const words = s.toLowerCase().replace(/[.,!~…·"'「」]/g, " ").split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every(w => AFF.has(w) || WEAK.has(w) || SEND.has(w) || FILL.has(w)) && words.some(w => AFF.has(w) || SEND.has(w));
};
// 같은 내용인지: 키 순서가 달라도 같게
const stable = v => Array.isArray(v) ? `[${v.map(stable).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}` : JSON.stringify(v);
// 돌려주는 것: null(보내도 됨) 또는 두뇌에게 보여 줄 「아직 안 보냄」 글
export function sendGate(url, json) {
  const turn = readTurn();
  if (!turn) return { isError: true, text: "보내기를 확인할 장치(사용자 말 차례)가 없어 보내지 않았어요" };
  const key = crypto.createHash("sha256").update(`${url}\n${stable(json)}`).digest("hex");
  const p = pending;
  // 확인 뒤 두 번째 말에서 승낙하면 사이에 낀 말(prev)이 거절이 아니어야 한다(「보내지 마」 → 다른 일에 「네」가 승낙이 되지 않게, Codex 12-04 제출 저장소 검토 P1)
  // 되묻기(「제출한 뒤 취소할 수 있어?」)는 거절이 아니다(Codex j회차) — 묻는 말이 아닌데 거절 낱말이 있을 때만
  const between = String(turn.prev || "").replace(/오실장/g, " ");
  const refusedBetween = p && turn.n - p.n === 2 && NO.test(between) && !ASK.test(between);
  if (p && p.key === key && turn.n > p.n && turn.n - p.n <= 2 && Date.now() - p.at < SEND_WAIT_MS && !refusedBetween && saysSend(turn.text)) { pending = null; return null; }
  pending = { key, n: turn.n, at: Date.now() };
  return { text: `아직 보내지 않았어요(확인 대기 — 사이트가 아니라 오실장 쪽 확인 장치가 사용자의 승낙을 기다려요). 사용자에게 보낼 곳과 보낼 내용을 짧게 말해 확인받으세요. 사용자가 다음 말에서 보내라고 하면 똑같은 url·json으로 다시 부르세요. 그 전에는 보내지지 않아요.\n보낼 곳: ${url}\n보낼 내용: ${JSON.stringify(json).slice(0, 600)}` };
}

const MAX_OUT = 16000;
// 두뇌에게 보여 줄 글
export async function venueSite({ url, method, json } = {}) {
  if (!url) {
    const r = await askRelay("GET", "/sites");
    if (!r.ok) return { isError: true, text: `행사장 중계: ${r.data?.error || r.code}` };
    const sites = r.data?.sites || [];
    if (!sites.length) return { text: "행사장 중계 목록이 비어 있어요. 열 수 있는 행사장 사이트가 아직 없어요(운영자가 현장 노트북에서 주소를 넣어야 열려요)." };
    return { text: `열 수 있는 행사장 사이트:\n${sites.map(s => `- ${s.url}${s.name ? `  (${s.name})` : ""}`).join("\n")}` };
  }
  const m = String(method || "GET").toUpperCase();
  if (m === "POST") {
    if (!json || typeof json !== "object" || Array.isArray(json)) return { isError: true, text: "보내기(POST)는 JSON 객체로만 보내요" };
    const wait = sendGate(url, json);
    if (wait) return wait;
  }
  const r = await askRelay("POST", "/fetch", { url, method: m, ...(json !== undefined ? { json } : {}) });
  if (!r.ok) return { isError: true, text: `행사장 중계가 열지 못했어요: ${r.data?.error || `상태 ${r.code}`}` };
  const d = r.data || {};
  const head = `주소: ${d.url}\n상태: ${d.status}${d.ok ? "" : "(사이트가 오류로 답함)"}`;
  if (d.kind === "html" && d.jsOnly) {
    return { text: `${head}\n제목: ${d.title || "(없음)"}\n이 쪽은 화면을 그려야(자바스크립트) 내용이 보여서 글로 읽지 못했어요. 지어내지 말고, 사용자에게 그 화면을 안경으로 보면서 안경다리를 한 번 눌러 찍어 달라고 하세요(찍으면 사진으로 다시 묻게 됩니다).` };
  }
  if (d.kind === "html") {
    const links = (d.links || []).map(l => `- ${l.text || "(글 없음)"} → ${l.url}`).join("\n");
    const thin = d.thin ? "\n(이 쪽은 화면을 자바스크립트로 그리는 것 같아 글이 짧아요. 물은 것이 이 글에 없으면 지어내지 말고, 그 화면을 안경으로 보면서 안경다리를 한 번 눌러 찍어 달라고 하세요)" : "";
    return { text: `${head}\n제목: ${d.title || "(없음)"}\n\n${d.text || "(본문 글 없음)"}${d.truncated ? "\n(뒤는 잘림)" : ""}${thin}${links ? `\n\n이 사이트에서 열 수 있는 링크:\n${links}` : ""}`.slice(0, MAX_OUT) };
  }
  if (d.kind === "json") return { text: `${head}\nJSON:\n${JSON.stringify(d.json, null, 1)}`.slice(0, MAX_OUT) };
  if (d.kind === "text") return { text: `${head}\n\n${d.text || ""}`.slice(0, MAX_OUT) };
  return { text: `${head}\n글이 아닌 자료예요(${d.contentType || "알 수 없음"}, ${d.bytes || 0}바이트). 화면에 띄운 것이면 안경으로 찍어 달라고 하세요.` };
}
