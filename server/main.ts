// 안경 위 오실장(음성 비서) 서버. 두뇌는 server/agent.ts(도구를 연 claude -p)
//  - POST /v1/chat/completions : OpenAI Chat Completions 꼴(stream SSE 포함). Agora Conversational AI의 LLM 자리에 꽂는 곳.
//                                「오실장」으로 시작하는 말에만 답한다. 「이거·여기서」처럼 눈앞을 가리키면 안경에 찍으라는 신호(capture)를 보내고 사진과 함께 묻는다
//  - GET  /hud/events          : 안경 앱이 받는 SSE(카드 card, 말 speech, 찍기 capture)
//  - POST /api/camera-raw      : 안경 카메라 사진(날 바이트). ?capture=<번호>면 통화 중 기다리던 질문에 붙이고, 아니면 ?q=질문(없으면 방금 질문)과 함께 묻는다
//  - POST /api/listen          : 녹음 예비 길(받아쓰기 → 두뇌). 눈앞을 가리키면 needPhoto로 돌려 앱이 찍어 보내게 한다
//  - POST /api/camera          : 웹 흉내의 사진 올리기(dataURL)
//  - GET  /api/tts             : 한국어 소리(WAV, ?format=pcm이면 머리 없는 16bit PCM). ElevenLabs YUNHAE(Agora 통화와 같은 목소리), 실패할 때만 맥 say(로그 kind:"tts")
//  - POST /api/where           : 안경 기기 위치(앱 번호마다, server/where.ts). 질문에도 ?loc=로 실려 온다
//  - POST /api/client-log      : 안경 앱의 재생 결과(시작·끝·오류 이름) 같은 짧은 기록(kind:"client", 말 내용·열쇠는 안 받음)
//  - POST /api/phone/confirm   : 문자·전화 확인 카드 승낙(안경다리 누르기만, {id}). 말로는 승낙되지 않는다(server/phone-act.ts)
//  - POST /api/phone/cancel    : 확인 카드 취소(밀기·앱 20초·앱 닫음, {id, why})
//  - GET  /                    : 안경 화면 흉내(우리 것, Rokid 공식 시뮬레이터 아님)
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { HOST, PORT, ROOT, HERE } from "./config.ts";
import type { Answer } from "./brain.ts";
import { stopTools } from "./tools.ts";
import { agent, askAgent, stopAgent, dropLane, noteTurn, forgetLanePlace, wake, wakeUi, wantsPhoto, setPhoneGate, lanePrivate, forgetLanePrivate, type ToolCall } from "./agent.ts";
import { speakable } from "./speakable.ts";
import { LANGS, MULTI, langOf, say as sayIn, fromLastWake } from "./langs.ts";
import { elSpeak } from "./voice.ts";
import { parseLoc, placeFor, placeLog, usedPlace, withPlaceFoot, remember, forgetWhere, forgetFromLoc, type Place } from "./where.ts";
import { uiIntent } from "./ui-intent.ts";
import { openAct, cancelAct, confirmAct, wireActs, noAppKey, actDenied, actSuperseded, hasAct, type ActReq } from "./phone-act.ts";
import { phoneBridgeOn, phoneAppKey } from "./phone-bridge.mjs";

const run = promisify(execFile);
const CACHE = path.join(ROOT, ".cache");
const LOG = path.join(CACHE, "log.jsonl");
fs.mkdirSync(path.join(CACHE, "tts"), { recursive: true });
fs.mkdirSync(path.join(CACHE, "uploads"), { recursive: true });
// 운영 기록(대략 위치·질문)과 찍은 사진은 이 맥의 다른 계정이 못 읽게(Codex 12-04 a회차)
for (const [f, m] of [[CACHE, 0o700], [LOG, 0o600]] as const) { try { if (fs.existsSync(f)) fs.chmodSync(f, m); } catch {} }
// 대회 날 Agora에 넣을 api_key와 맞춰 볼 값(없으면 검사하지 않음. 이 시험판은 127.0.0.1에만 열림)
// 공개 터널로 열 때는 CG_API_KEY_FILE(권한 600 파일)로 넘긴다(명령줄·환경에 값이 안 보이게)
// 파일을 지정했으면 파일이 먼저다(환경에 남은 옛 CG_API_KEY가 끼어들지 않게)
const API_KEY = process.env.CG_API_KEY_FILE ? fs.readFileSync(process.env.CG_API_KEY_FILE, "utf8").trim() : (process.env.CG_API_KEY || "");
if (process.env.CG_API_KEY_FILE && !API_KEY) throw new Error("CG_API_KEY_FILE이 비어 있어요");
const STARTED = Date.now();
let lastChatAt = 0, lastChatOk = true, chats = 0;
// ---- 안경 카드 밀어 주기 ---------------------------------------------------------------
// 안경 앱은 켤 때마다 번호(cid)를 만들어 소식 연결·질문·사진·통화(백엔드가 Agora llm.params.cg_client로 넘김)에 붙인다.
// 대화·호출어 창·방금 질문·찍기 신호는 이 번호마다 따로 둔다(다른 안경·다음 사람과 섞이지 않게)
// 안경 앱(AIUI EventSource)은 onmessage만 확실히 받으므로 ?plain=1 연결에는 이름 없는 메시지로 보내고 종류는 안에 넣는다
const hudClients = new Map<http.ServerResponse, { plain: boolean; cid: string; owner: boolean }>();
const cidOf = (v: unknown) => { const s = String(v || ""); return /^[a-z0-9]{8,32}$/.test(s) ? s : ""; };
const laneOf = (cid: string) => cid ? `c:${cid}` : "glasses";
// 소식은 그 번호의 연결에만 보낸다: 안경 질문·답·찍기 신호는 그 안경에만, 번호 없는 것(웹 흉내·/api/ask, 옛 앱)은 번호 없는 연결에만.
// (다른 안경이나 웹 흉내가 남의 질문·답·번호를 받지 않게. 모두를 보는 시연 화면은 두지 않는다)
function push(event: string, data0: object, cid = "") {
  // 세 언어 판: 질문(q)이 든 소식에는 서버가 정한 질문 언어(lang)를 붙인다 → 새 앱이 화면 언어를 따로 판정하지 않게(Codex 12-06b P2). 끈 판은 그대로
  const q0 = (data0 as any).q;
  const data = MULTI && typeof q0 === "string" && !("lang" in data0) ? { ...data0, lang: langOf(q0) } : data0;
  const named = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const plain = `data: ${JSON.stringify({ event, ...data })}\n\n`;
  // 폰 앱 열쇠로 묶인 안경 번호(actOwner)의 소식은 그 승낙 열쇠로 붙은 연결에만 보낸다: 일반 열쇠와 번호만 아는 쪽이 같은 번호로 소식을 받아
  // 문자·카톡을 읽은 답·확인 카드(받는 이·내용)를 엿보지 못하게(Codex 12-04 안경 3회차 P1)
  const own = !!cid && actOwner.has(cid);
  for (const [c, m] of hudClients) if (m.cid === cid && (!own || m.owner)) c.write(m.plain ? plain : named);
}
const connected = (cid: string) => !!cid && [...hudClients.values()].some(m => m.cid === cid);
// 안경이 떠나면(소식 연결이 끊기고 잠시 다시 안 붙으면) 그 안경의 대화·상태를 버린다
const DROP_AFTER_MS = 60e3;
const dropTimers = new Map<string, NodeJS.Timeout>();
function forget(cid: string) { dropTimers.delete(cid); if (connected(cid)) return; cancelAct(cid, "gone"); actOwner.delete(cid); turnSeq.delete(cid); dropLane(laneOf(cid)); forgetLanePrivate(laneOf(cid)); wakeUntil.delete(cid); lastQ.delete(cid); forgetWhere(cid); }

// 요청이 들어온 길(주소·이름은 남기지 않음): Tailscale Funnel(바깥), tailnet, cloudflared 같은 다른 터널, 이 맥 안
function via(req: http.IncomingMessage) {
  const h = req.headers;
  return h["tailscale-funnel-request"] ? "funnel" : h["tailscale-user-login"] ? "tailnet" : h["cf-connecting-ip"] ? "cloudflare" : h["x-forwarded-for"] ? "proxy" : "local";
}

function log(row: object) { fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...row }) + "\n", { mode: 0o600 }); }
// 서버 쪽에서 끝난 문자·전화 확인(20초·새 말·새 확인·안경 떠남)은 그 안경에 알린다(앱이 확인 카드를 내리게)
wireActs({ notify: (cid, ev) => push("act", { ...ev, cid }, cid), log });

// 두뇌가 문자·전화 확인을 열었으면(act, server/agent.ts) 그 안경에 확인 대기를 만들고 말·카드를 확인 것으로 바꾼다.
// 두뇌가 넘긴 값(번호·내용)은 떼어 내서 앱 응답·소식으로 나가지 않게 하고, 기록에는 종류만(acted)
// turnNo: 이 요청을 받을 때 매긴 그 안경의 말 순번(newTurn). 두뇌가 답을 만드는 사이 새 말이 왔으면(순번이 바뀜) 확인을 열지 않는다
function withAct<T extends { speech: string; card: any; ok: boolean; act?: ActReq }>(a: T, cid: string, turnNo = 0): Omit<T, "act"> & { acted?: string; stale?: boolean } {
  const { act, ...rest } = a;
  if (!act || !a.ok) return rest;
  if (cid && !actOwner.has(cid)) return { ...rest, ...noAppKey(), acted: act.op }; // 폰 앱 열쇠로 붙은 안경이 아니면 확인을 열지 않는다
  if (cid && turnNo && turnSeq.get(cid) !== turnNo) return { ...rest, ...actSuperseded(act.op), acted: act.op, stale: true };
  const o = openAct(cid, act);
  return { ...rest, speech: o.speech, card: o.card, acted: act.op };
}
// 기록에 남길 말: 확인 차례는 받는 이·내용이 든 확인 말 대신 표시만. 사용자가 한 말(heard·q)도 번호·내용이 들어 있어 남기지 않는다(Codex 12-04 안경 1회차)
// 문자·전화 도구를 불렀지만 확인을 못 연 차례(연락처와 번호가 다름·너무 김 등)도 두뇌 답이 번호·내용을 되풀이할 수 있어 남기지 않는다(Codex 12-04 안경 3회차 P2)
// 개인 정보가 오가는 폰 도구(문자·카톡 읽기·연락처·폰 위치·작성 창)를 부른 차례도 질문·답을 남기지 않는다(agent.ts PHONE_PRIVATE, 12-04 실제 시험)
// lane: 두뇌 답이 없거나(묻기 전에 끊김·실패) 그 차례에 표시가 없어도, 그 대화가 앞서 폰 개인 정보를 봤으면 가린다(Codex 12-04 7회차)
// was: 요청을 받을 때 잰 그 대화의 가림 상태(받아쓰기·두뇌를 기다리는 사이 안경이 떠나 forget이 표시를 지워도 가림을 잇게, Codex 12-04 11회차)
const isPrivate = (a: { phonePrivate?: boolean } | null | undefined, lane = "", was = false) => was || !!a?.phonePrivate || (!!lane && lanePrivate(lane));
const logSpeech = (a: { speech?: string; acted?: string; actTried?: boolean; phonePrivate?: boolean } | null | undefined, lane = "", was = false) => a?.acted ? `(${a.acted} 확인 카드)` : a?.actTried ? "(문자·전화 부탁의 답, 원문 안 남김)" : isPrivate(a, lane, was) ? "(폰 개인 정보 답, 원문 안 남김)" : a?.speech;
// 문자·전화 도구를 부른 차례는 확인을 못 열었어도(번호가 연락처와 다름·90자 넘음 등) 원문을 남기지 않는다(Codex 12-04 안경 2회차 P2)
const logQ = (a: { acted?: string; actTried?: boolean; phonePrivate?: boolean } | null | undefined, q: string, lane = "", was = false) => a?.acted || a?.actTried ? "(문자·전화 부탁, 원문 안 남김)" : isPrivate(a, lane, was) ? "(폰 개인 정보 부탁, 원문 안 남김)" : q;
// 오류 원문에도 폰에서 온 글·번호가 섞일 수 있어 개인 정보·문자·전화 차례는 오류도 고정 문구로 남긴다(Codex 14회차)
const logErr = (a: { acted?: string; actTried?: boolean; phonePrivate?: boolean } | null | undefined, e: unknown, lane = "", was = false) => !e ? undefined : a?.acted || a?.actTried || isPrivate(a, lane, was) ? "(폰 개인 정보 차례 오류, 원문 안 남김)" : e;
// 문자·전화 승낙 열쇠(ak): 안경 앱이 켤 때마다 만든 비밀을 소식 연결(/hud/events)에 실어 오면 그 안경 번호(cid)에 처음 것 하나를 묶는다.
// 승낙·취소는 이 열쇠가 맞을 때만 받는다 — 일반 열쇠와 cid만 아는 쪽(Agora 통화 설정·웹 흉내·시험)이 안경다리 누르기를 흉내 내지 못하게(Codex 12-04 1회차 P1)
// 승낙 열쇠는 폰 앱 열쇠(pk, ~/.config/city-glasses/phone-app.key)를 함께 보낸 연결에서만 받는다. 폰 앱 열쇠는 안경 앱 묶음(config.js PHONE_KEY)에만 넣고
// 통화 설정(Agora)·웹 흉내에는 주지 않는다 → 일반 열쇠만 가진 쪽이 스스로 번호·승낙 열쇠를 만들어 폰 기능을 여는 것을 막는다(Codex 12-04 안경 2회차 P1).
// 이렇게 묶인 번호(actOwner에 있는 cid)의 두뇌에만 폰 도구를 연다(agent.ts phoneLaneOk)
const actOwner = new Map<string, string>();
setPhoneGate(cid => actOwner.has(cid));
const akOf = (v: unknown) => { const s = String(v || ""); return /^[a-z0-9]{24,64}$/.test(s) ? s : ""; };
function pkOk(v: unknown) {
  const want = phoneAppKey(), got = String(v || "");
  return !!want && got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
}
// 늦게 끝난 앞 차례의 카드는 안경에 보내지 않는다: 그사이 새 말이 연 문자·전화 확인 카드를 덮어 안경에서 그 확인이 사라지지 않게.
// 확인을 열려다 새 말에 밀린 차례(stale)의 「취소했어요」 카드도 보내지 않는다(Codex 12-04 안경 3회차 P2)
const lateCard = (a: { stale?: boolean } | null | undefined, cid: string, turnNo: number) => !!a?.stale || (!!cid && !!turnNo && turnSeq.get(cid) !== turnNo && hasAct(cid));
// 새 말 순번(안경마다): 새 말(사진으로 새로 묻기 포함)이 오면 기다리던 확인을 취소하고 순번을 올린다(Codex 12-04 안경 2회차 P2)
const turnSeq = new Map<string, number>();
function newTurn(cid: string, why: string) {
  if (!cid) return 0;
  cancelAct(cid, why);
  const n = (turnSeq.get(cid) || 0) + 1;
  turnSeq.set(cid, n);
  return n;
}
function akOk(cid: string, v: unknown) {
  const want = actOwner.get(cid), got = akOf(v);
  return !!cid && !!want && !!got && want.length === got.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got));
}

// 위치를 쓴 답이면 카드 아랫줄에 「○○ 기준」을 붙인다(server/where.ts usedPlace: 두뇌가 위치 도구·웹 찾기에 넘긴 좌표·지명이 그 위치일 때만, q는 쓰지 않음).
// 두뇌가 넘긴 값(calls)은 여기서 떼어 낸다(앱 응답·소식·기록으로 나가지 않게)
// 위치는 두뇌에 실제로 보낸 것(대기열에서 기다린 뒤 다시 고른 것, askAgent가 돌려줌)으로 본다
function placed<T extends { card: any; tools: { tool: string }[]; calls?: ToolCall[]; place?: Place }>(a: T, q: string, p: Place): Omit<T, "calls" | "place"> {
  const { calls, place: sent, ...rest } = a;
  const pl = sent || p;
  if (!rest.card || !usedPlace(pl, calls || [])) return rest;
  return { ...rest, card: withPlaceFoot(rest.card, pl, langOf(q)) };
}

// ---- 말 나누기: 문장 단위로 흘려보낸다 -------------------------------------------------------
// 숫자 사이 소수점(1.2킬로)은 문장 끝으로 보지 않는다
const sentences = (s: string) => s.match(/(?:\d\.\d|[^.!?。])+[.!?。]?/g)?.map(x => x.trim()).filter(Boolean) || [s];

function lastUserText(body: any): string {
  const msgs = Array.isArray(body?.messages) ? body.messages : [];
  const u = [...msgs].reverse().find((m: any) => m?.role === "user");
  if (!u) return "";
  if (typeof u.content === "string") return u.content;
  if (Array.isArray(u.content)) return u.content.filter((p: any) => p?.type === "text").map((p: any) => p.text).join(" ");
  return "";
}

// 늦으면 먼저 짧게 말해 둔다(첫 소리를 빨리). 그 시간(ms)
// 12-03 Agora 측정: 캐시가 비면 날씨 예보 첫 조회가 1.3초라 700ms 채움말이 늘 나갔다 → 450ms로 당겨 첫 소리를 앞당긴다
const FILLER_AFTER = Number(process.env.CG_FILLER_MS || 450);
const FILLER = "잠깐만요, 찾아볼게요.";
// 웹 검색처럼 오래 걸리면 한 번 더(말 없이 오래 있으면 끊긴 줄 안다)
const FILLER2_AFTER = Number(process.env.CG_FILLER2_MS || 8000);
const FILLER2 = "조금만 더 기다려 주세요.";
// 호출어만 부르고 쉬면(「오실장.」 → 「근처 약국 있어?」) 다음 한 말은 호출어 없이 받는다(안경마다)
const WAKE_WINDOW_MS = 12000;
const wakeUntil = new Map<string, number>();
// 통화 중 사진: 찍으라는 신호를 그 안경에만 보내고 이만큼 기다린다(안경 찍기 + 올리기)
const CAPTURE_WAIT_MS = Number(process.env.CG_CAPTURE_MS || 12000);
type Img = { mediaType: string; base64: string };
type Pending = { id: string; cid: string; q: string; at: number; resolve: (img: Img | null) => void };
const pendingCaptures = new Map<string, Pending>();
// 안경다리 「지금 찍기」에 붙일 방금 질문(90초 안, 안경마다)
const lastQ = new Map<string, { q: string; at: number }>();

// 부른 쪽 연결이 끊기면(signal) 기다리기를 그만둔다
function waitPhoto(q: string, cid: string, signal?: AbortSignal): Promise<Img | null> {
  const id = crypto.randomUUID().slice(0, 8);
  const promise = new Promise<Img | null>(resolve => {
    const t = setTimeout(() => done(null), CAPTURE_WAIT_MS);
    const done = (img: Img | null) => { clearTimeout(t); pendingCaptures.delete(id); signal?.removeEventListener("abort", off); resolve(img); };
    const off = () => done(null);
    signal?.addEventListener("abort", off, { once: true });
    pendingCaptures.set(id, { id, cid, q, at: Date.now(), resolve: done });
  });
  push("capture", { id, q, cid }, cid);
  return promise;
}

// 사진을 모델에 넣기 좋게 줄인다(긴 변 1568, JPEG). 실패하면 원본 그대로
async function shrink(file: string, type: string): Promise<{ mediaType: string; base64: string }> {
  const out = file.replace(/\.[a-z]+$/, "") + ".small.jpg";
  try {
    await run("sips", ["-Z", "1568", "-s", "format", "jpeg", "-s", "formatOptions", "80", file, "--out", out], { timeout: 8000 });
    return { mediaType: "image/jpeg", base64: fs.readFileSync(out).toString("base64") };
  } catch {
    return { mediaType: type, base64: fs.readFileSync(file).toString("base64") };
  } finally { fs.rmSync(out, { force: true }); }
}

function saveUpload(bytes: Buffer, ext: string) {
  const file = path.join(CACHE, "uploads", `${Date.now()}.${ext}`);
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  // 사진은 마지막 몇 장만 남긴다(주변 사람·물건이 찍힐 수 있음)
  const all = fs.readdirSync(path.join(CACHE, "uploads")).filter(n => !n.includes(".small.")).sort();
  for (const n of all.slice(0, Math.max(0, all.length - 5))) fs.rmSync(path.join(CACHE, "uploads", n), { force: true });
  return file;
}

async function chat(req: http.IncomingMessage, res: http.ServerResponse, body: any) {
  const t0 = performance.now();
  // 세 언어 판: 앞서 건너뛴 말이 이어 붙어 오면 마지막 부름말부터(langs.ts fromLastWake). 끄면 그대로
  // Agora 통화(cg_speak)에서만: 웹 글 요청(「Please translate this:\n\n오실장, …」)의 앞말을 지우지 않게(Codex 12-06a P2)
  const heard = body?.cg_speak === true ? fromLastWake(lastUserText(body).trim(), (x) => wake(x).hit || !!wakeUi(x, uiIntent)) : lastUserText(body).trim();
  const id = `chatcmpl-${crypto.randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  const model = body?.model || "city-glasses";
  const stream = body?.stream === true;
  // Agora(llm.params.cg_speak, scripts/agora-props.mjs)가 부를 때만 숫자를 한국어 읽기로 바꿔 보낸다. 웹 「안경 화면 흉내」는 이 글을 자막으로 그대로 보여 줘서 원문
  // 세 언어 판: 숫자 한국어 읽기는 한국어 글에만(영어·중국어 글은 그대로 ElevenLabs가 읽음)
  const say = body?.cg_speak === true ? (s: string) => (langOf(s) === "ko" ? speakable(s) : s) : (s: string) => s;
  // 어느 안경의 통화인지(음성 백엔드가 llm.params.cg_client로 넣음). 없으면 옛 길(안경 하나로 봄)
  const cid = cidOf(body?.cg_client);
  const was = !!cid && lanePrivate(laneOf(cid)); // 받을 때의 가림 상태(위 isPrivate)
  // 호출어: Agora 통화(cg_speak)에서만 따진다. 웹 흉내·시험은 그대로 묻는다
  // 「50장 + 화면 명령」(「오실장, 다시 보여 줘」를 잘못 받아씀)은 화면 명령일 때만 부른 말로 본다(Codex u회차)
  const w0 = wake(heard);
  const ui50 = w0.hit ? null : wakeUi(heard, uiIntent);
  const w = ui50 ? { hit: true, rest: ui50 } : w0;
  const armed = Date.now() < (wakeUntil.get(cid) || 0);
  const needWake = body?.cg_speak === true;
  let q = w.hit ? w.rest : heard;
  // 서버가 직접 하는 말의 언어 = 부름말을 뗀 질문의 언어(「오실장, 几点了？」처럼 부름말이 한글로 찍혀도 질문 언어로). 끄면 늘 한국어
  const L = langOf(q || heard);
  let reply = ""; // 두뇌 없이 바로 할 말
  let skip = false; // 호출어 없는 말: 아무 말도 안 한다
  if (needWake && !w.hit && !armed) skip = true;
  else if (w.hit && !q) { reply = sayIn("wakeOnly", L); if (needWake) wakeUntil.set(cid, Date.now() + WAKE_WINDOW_MS); }
  if (needWake && !skip && !reply) wakeUntil.delete(cid); // 창은 통화 말만 쓴다(웹 흉내 질문이 사용자 다음 말의 창을 지우지 않게)
  if (!heard) reply = sayIn("noQ", L);
  // 새 말이 들리면(호출어로 부른 말·화면 명령 포함, 옆 사람 말로 건너뛴 것은 빼고) 그 안경의 문자·전화 확인은 취소한다. 말로는 승낙되지 않는다
  const turnNo = !skip && cid ? newTurn(cid, "say") : 0; // 새 말이면 기다리던 문자·전화 확인은 취소(말로는 승낙되지 않음)
  // 화면만 바꾸는 말(「지워 줘」「됐어」「다시 보여 줘」, server/ui-intent.ts): 두뇌에 묻지 않고 그 안경에 알린 뒤 아주 짧게만 답한다(통화 길)
  const ui = needWake && !skip && !reply ? uiIntent(q) : null;
  if (ui) { push("ui", { action: ui, cid }, cid); reply = sayIn("uiOk", L); noteTurn(laneOf(cid), q); } // 행사장 보내기 확인 차례에는 센다(Codex 12-04 b회차)
  // 이번 질문의 「여기」: 그 안경이 보낸 기기 위치(10분 안, 한국 땅) → 아니면 CG_HERE(server/where.ts)
  // 사진을 기다리는 질문은 사진에 실려 온 첫 위치를 쓸 수 있게, 사진을 받은 뒤 한 번 더 본다(Codex w회차)
  let place = placeFor(needWake ? cid : "");
  const placeNow = () => placeFor(needWake ? cid : "");

  const send = (res2: http.ServerResponse, delta: object, finish: string | null = null) =>
    res2.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
  if (skip || reply) {
    // 호출어 없이 들린 말(옆 사람 말일 수 있음)은 글을 남기지 않고 건너뛴 사실만
    log({ kind: "chat", via: via(req), stream, speak: body?.cg_speak === true, ...(skip ? { skipped: true, ...(process.env.CG_LOG_HEARD === "1" && !was ? { heardRaw: heard } : {}) } : { heard: cid ? logQ(null, heard, laneOf(cid), was) : heard }), wake: w.hit, reply: reply || undefined, ui: ui || undefined });
    if (!stream) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id, object: "chat.completion", created, model, choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }] }));
    }
    res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" });
    send(res, { role: "assistant" });
    if (reply) send(res, { content: say(reply) });
    send(res, {}, "stop");
    res.write("data: [DONE]\n\n");
    return res.end();
  }
  if (needWake) lastQ.set(cid, { q, at: Date.now() }); // 안경 「지금 찍기」에 붙일 방금 질문(웹 흉내 질문은 넣지 않음)
  // 통화(Agora)는 그 안경의 대화, 그 밖(웹 흉내·시험)은 웹 대화를 쓴다
  const lane = needWake ? laneOf(cid) : "web";
  // 연결이 끊기면(Agora가 말을 끊고 새로 묻는 경우 포함) 사진 기다리기와 묻는 중인 질문을 멈추고, 그 질문의 카드·말은 보내지 않는다
  const ac = new AbortController();
  res.on("close", () => { if (!res.writableEnded) ac.abort(); });
  const gone = () => ac.signal.aborted;
  // 사진은 통화 질문에서만, 그 안경에만 찍으라고 한다(웹 흉내의 「이거」 질문이 착용자 모르게 안경을 찍게 하지 않음)
  const photoWanted = needWake && wantsPhoto(q);
  const camOk = photoWanted && connected(cid);

  if (!stream) {
    const photo = camOk ? await waitPhoto(q, cid, ac.signal) : null;
    if (camOk) place = placeFor(cid); // 사진을 기다리는 사이 온 첫 위치·허락 거둠을 반영(Codex w·x회차)
    const a0 = await askAgent(q, { lane, signal: ac.signal, place, placeNow, ...(photo ? { image: photo } : {}) }).catch(e => ({ error: String(e?.message || e) }) as any);
    if (a0?.place) place = a0.place; // 기록·판정은 두뇌에 실제로 보낸 위치로(Codex z회차)
    const a = a0 ? withAct(placed(a0, q, place), needWake && !gone() ? cid : "", turnNo) : a0;
    const speech = a?.speech || sayIn("noQ", L);
    // via:"call" = Agora 통화(/v1)에서 나온 카드. 안경 통화 화면은 이것만(그리고 제 cid 것만) 그린다
    if (a?.card && !gone() && !lateCard(a, cid, turnNo)) push("card", { q, ...a, ms: Math.round(performance.now() - t0), via: "call", cid }, cid);
    log({ kind: "chat", via: via(req), stream: false, q: logQ(a, q, lane, was), loc: placeLog(place), photo: photoWanted ? (photo ? "ok" : camOk ? "none" : "no-glasses") : undefined, path: a?.path, totalMs: Math.round(performance.now() - t0), tools: a?.tools?.map((x: any) => x.tool), ok: a?.ok, err: logErr(a, a?.err || a?.error, lane, was), speech: logSpeech(a, lane, was), act: a?.acted, gone: gone() || undefined });
    lastChatAt = Date.now(); lastChatOk = !!a?.ok; chats++;
    if (gone()) return;
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ id, object: "chat.completion", created, model,
      choices: [{ index: 0, message: { role: "assistant", content: say(speech) }, finish_reason: "stop" }] }));
  }

  res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" });
  const chunk = (delta: object, finish: string | null = null) => { if (!res.writableEnded && !gone()) send(res, delta, finish); };
  chunk({ role: "assistant" });
  let firstMs: number | null = null, fillers = 0, spoke = false;
  const speak = (s: string) => { if (!s.trim()) return; if (firstMs === null) firstMs = Math.round(performance.now() - t0); spoke = true; chunk({ content: say(s) + " " }); };
  // 말은 문장이 끝날 때마다 보낸다(숫자가 조각으로 갈려 읽기가 틀리지 않게). 문장 끝 = 마침표 뒤에 빈칸·줄바꿈(1.2킬로의 점은 아님)
  let buf = "";
  const onSpeech = (d: string) => {
    buf += d;
    let m: RegExpExecArray | null;
    // 세 언어 판: 중국어는 문장 끝(。！？) 뒤에 빈칸이 없어 빈칸 없이도 끊는다(안 그러면 답 전체가 끝에서 한 번에 나감)
    const END = MULTI ? /^([\s\S]*?(?:[.!?](?=\s)|[。！？]|\n))\s*/ : /^([\s\S]*?(?:[.!?。](?=\s)|\n))\s*/;
    while ((m = END.exec(buf))) { speak(m[1].trim()); buf = buf.slice(m[0].length); }
  };
  const filler1 = setTimeout(() => { if (!spoke && !gone()) { fillers++; speak(sayIn("filler", L)); push("speech", { q, text: sayIn("filler", L), filler: true, cid }, cid); } }, FILLER_AFTER);
  let filler2: NodeJS.Timeout | null = null;
  const armFiller2 = () => { filler2 = setTimeout(() => { fillers++; speak(sayIn("filler2", L)); }, FILLER2_AFTER); };
  armFiller2();

  let image: Img | null = null, photoMs: number | null = null;
  if (photoWanted) {
    clearTimeout(filler1);
    if (camOk) {
      speak(sayIn("photo", L));
      const t = performance.now();
      image = await waitPhoto(q, cid, ac.signal);
      photoMs = Math.round(performance.now() - t);
      place = placeFor(cid); // 사진을 기다리는 사이 온 첫 위치·허락 거둠을 반영(Codex w·x회차)
      if (!image && !gone()) speak(sayIn("noPhoto", L));
    } else speak(sayIn("noCam", L));
    if (filler2) clearTimeout(filler2);
    armFiller2();
  }
  let a: (Answer & { firstMs: number | null; ok: boolean; err?: string; place?: Place; act?: ActReq; acted?: string; actTried?: boolean; phonePrivate?: boolean; toolOk?: string[]; toolFail?: string[] }) | null = null, err = "";
  // 첫 말이 나오면 두 번째 채움말은 거둔다
  let agentSpoke = false;
  const onAgent = (d: string) => { agentSpoke = true; if (filler2) { clearTimeout(filler2); filler2 = null; } clearTimeout(filler1); onSpeech(d); };
  if (!gone()) { try { a = await askAgent(q, { lane, signal: ac.signal, place, placeNow, ...(image ? { image } : {}), onSpeech: onAgent }); } catch (e: any) { err = String(e?.message || e); } }
  if (a) { if (a.place) place = a.place; a = withAct(placed(a, q, place), needWake && !gone() ? cid : "", turnNo); } // 기록·판정은 두뇌에 실제로 보낸 위치로(Codex z회차). 문자·전화 확인이면 확인 말·카드로
  clearTimeout(filler1); if (filler2) clearTimeout(filler2);
  // 실패면 쓰다 만 문장(아직 안 보낸 조각)은 버리고 실패 안내를 읽는다. 앞부분이 이미 나갔으면 「끝까지 못 찾았다」고 잇는다
  // 세 언어 판: 첫 말 전에 실패하면(기한·대기열) 두뇌가 돌려준 한국어 실패 말·카드 대신 질문 언어로(Codex 12-06a P2)
  if (a && !a.ok && MULTI && L !== "ko") a = { ...a, speech: sayIn("failNone", L), card: { ...a.card, title: L === "en" ? "X No answer" : "X 没有找到答案",
    lines: [{ t: L === "en" ? "Couldn't find an answer now" : "现在没有查到答案", tone: "bad" }, { t: L === "en" ? "Please ask again soon" : "请稍后再问", tone: "dim" }] } };
  if (a && !a.ok) { buf = ""; speak(agentSpoke ? sayIn("failMid", L) : a.speech); }
  else if (buf.trim()) { speak(buf.trim()); buf = ""; }
  const answerMs = Math.round(performance.now() - t0);
  // 두뇌가 말을 흘려보내지 못하고 끝난 경우(대기열에서 시간이 지남 등)도 안내를 읽어 준다
  if (!a) speak(sayIn("failNone", L));
  else if (a.ok && (a.acted || !agentSpoke)) speak(a.speech); // 확인 차례는 두뇌 말을 흘려보내지 않았다 → 확인 말을 읽는다
  if (a && !gone() && !lateCard(a, cid, turnNo)) push("card", { q, ...a, ms: answerMs, via: "call", cid }, cid);
  chunk({}, "stop");
  if (!res.writableEnded && !gone()) { res.write("data: [DONE]\n\n"); res.end(); }
  if (!gone()) push("speech", { q, text: a?.speech || "", firstMs, answerMs, cid }, cid);
  log({ kind: "chat", via: via(req), stream: true, speak: body?.cg_speak === true, cid: !!cid, heard: logQ(a, heard, lane, was), q: logQ(a, q, lane, was), loc: placeLog(place), wake: w.hit, armed: armed || undefined, photo: photoWanted ? (image ? "ok" : camOk ? "none" : "no-glasses") : undefined, photoMs: photoMs ?? undefined,
    firstMs, agentFirstMs: a?.firstMs, answerMs, fillers, tools: a?.tools?.map(x => x.tool), ok: a?.ok, toolFail: a?.toolFail, speech: logSpeech(a, lane, was), act: a?.acted, err: logErr(a, err || a?.err, lane, was), gone: gone() || undefined });
  lastChatAt = Date.now(); lastChatOk = !!a?.ok; chats++;
}

async function camera(res: http.ServerResponse, body: any, signal: AbortSignal) {
  const m = /^data:image\/(png|jpe?g|webp|heic);base64,(.+)$/.exec(String(body?.image || ""));
  if (!m) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "image(dataURL)가 필요해요" })); }
  return cameraBytes(res, Buffer.from(m[2], "base64"), m[1] === "jpeg" ? "jpg" : m[1], { q: String(body?.q || ""), capture: String(body?.capture || ""), cid: cidOf(body?.cid), signal });
}

// 안경 앱(AIUI)은 찍은 사진을 날 바이트로 보낸다(content-type: image/jpeg·webp·png)
// - capture: 통화 중 두뇌가 기다리는 질문 번호 → 같은 안경(cid)의 그 질문에 사진을 넘기고 바로 202(답은 통화 목소리와 카드 SSE로 간다)
// - 번호가 없어도 같은 안경의 기다리는 질문이 있으면(신호를 못 받고 안경다리로 찍은 경우) 가장 최근 것에 붙인다
// - 아니면 q(없으면 그 안경의 90초 안 방금 질문, 그것도 없으면 「이게 뭔지」)로 두뇌에 묻고 말·카드를 JSON으로 돌려준다
// signal: 요청이 들어올 때부터 잡은 「연결 끊김」(올리기·줄이기 중에 앱을 닫아도 놓치지 않게). 끊겼으면 사진을 넘기거나 묻거나 카드를 보내지 않는다
async function cameraBytes(res: http.ServerResponse, bytes: Buffer, ext: string, o: { q?: string; capture?: string; cid?: string; startedAt?: number; signal: AbortSignal; loc?: string; was?: boolean }) {
  const t0 = performance.now();
  const cid = o.cid || "";
  const was = !!o.was || (!!cid && lanePrivate(laneOf(cid))); // 받을 때의 가림 상태(위 isPrivate). 날 바이트 길은 올리기 전에 잰 것(o.was)도
  if (forgetFromLoc(cid, o.loc)) forgetLanePlace(laneOf(cid)); // 앱이 위치 허락을 거뒀는데 지우기 요청이 아직 안 닿았으면 먼저 지운다(Codex z·12-04 c회차)
  const locW = o.loc ? parseLoc(o.loc, o.startedAt || Date.now()) : null; // 받은 때 기준(줄이는 사이 온 새 위치를 덮지 않게)
  if (o.signal.aborted) return log({ kind: "camera", gone: true, bytes: bytes.length });
  if (!bytes.length) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "사진이 비었어요" })); }
  // 번호를 달고 온 사진은 같은 안경의 그 질문에만 붙인다. 끝난 번호(12초가 지나 사진 없이 답함)·다른 안경의 번호면 다른 질문에 붙이거나 새로 묻지 않는다
  const expired = (why: string) => {
    log({ kind: "camera", capture: o.capture, expired: why, bytes: bytes.length });
    res.writeHead(410, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "사진을 기다리던 질문이 끝났어요" }));
  };
  const mine = (p?: Pending) => !!p && p.cid === cid;
  if (o.capture && !mine(pendingCaptures.get(o.capture))) return expired("before");
  const file = saveUpload(bytes, ext);
  const img = await shrink(file, ext === "jpg" ? "image/jpeg" : `image/${ext}`);
  if (o.signal.aborted) return log({ kind: "camera", gone: true, bytes: bytes.length });
  // 줄이는 동안 기다림이 끝났으면(통화는 이미 사진 없이 답함) 늦은 사진으로 새로 묻지 않는다
  if (o.capture && !mine(pendingCaptures.get(o.capture))) return expired("while-shrinking");
  // 번호 없이 온 사진(안경다리 「지금 찍기」)은 같은 안경의 기다리는 질문이 있으면 가장 최근 것에 붙인다
  const pend = o.capture ? pendingCaptures.get(o.capture) : [...pendingCaptures.values()].filter(p => p.cid === cid).sort((x, y) => y.at - x.at)[0];
  if (pend) {
    // 사진에 실려 온 최신 위치는 이 안경의 마지막 위치로 기억해 둔다(기다리던 통화 질문의 위치는 이미 정해졌고, 다음 질문부터 쓰임)
    remember(cid, locW);
    pend.resolve(img);
    log({ kind: "camera", cid: !!cid, capture: pend.id, matched: o.capture === pend.id, bytes: bytes.length, ms: Math.round(performance.now() - t0) });
    res.writeHead(202, { "content-type": "application/json" });
    return res.end(JSON.stringify({ accepted: true, capture: pend.id }));
  }
  const last = lastQ.get(cid);
  const fresh = wake(String(o.q || "")).rest; // 녹음 길 「이거 보고…」가 함께 보낸 방금 말. 없으면 앞 질문을 다시 쓴다
  const q = fresh || (last && Date.now() - last.at < 90e3 ? last.q : "") || "이게 뭔지 짧게 알려 주고, 도움이 될 만한 게 있으면 같이 알려 줘.";
  // 안경은 사진 요청 전체를 40초 기다린다(올리기 포함) → 요청이 들어온 때부터 38초 안에. 앱이 닫혀 연결이 끊기면 멈춘다
  // 앞 질문을 다시 쓴 차례(안경다리 누르기)는 사용자가 새로 말한 것이 아니다 → 행사장 보내기 승인으로 치지 않게 said를 비운다
  const place0 = placeFor(cid, locW);
  const turnNo = newTurn(cid, "photo"); // 사진으로 새로 묻는 것도 새 말이다(기다리던 문자·전화 확인은 취소)
  const a0 = await askAgent(q, { image: img, lane: laneOf(cid), deadline: (o.startedAt || Date.now()) + 38000, signal: o.signal, said: fresh, place: place0, placeNow: () => placeFor(cid, locW) });
  const place = a0.place || place0; // 기록·판정은 두뇌에 실제로 보낸 위치로(Codex z회차)
  const a = withAct(placed(a0, q, place), cid, turnNo);
  const ms = Math.round(performance.now() - t0);
  const out = { q: `(사진) ${q}`, ...a, ms };
  log({ kind: "camera", cid: !!cid, q: logQ(a, q, laneOf(cid), was), loc: placeLog(place), bytes: bytes.length, totalMs: ms, agentFirstMs: a.firstMs, tools: a.tools.map(x => x.tool), ok: a.ok, speech: logSpeech(a, laneOf(cid), was), act: a.acted, err: logErr(a, a.err, laneOf(cid), was), gone: o.signal.aborted || undefined });
  if (o.signal.aborted) return;
  const late = lateCard(a, cid, turnNo);
  if (!late) {
    push("card", { ...out, cid }, cid);
    push("speech", { q: out.q, text: a.speech, answerMs: ms, cid }, cid);
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(late ? { ...out, card: null, late: true } : out)); // 안경 앱은 카드가 있을 때만 그린다(takePhoto)
}

// WAV 파일에서 소리 바이트(data)와 형식을 꺼낸다(?format=pcm: 안경 앱이 받아서 AudioPlayer 흘려 틀기로 튼다)
function wavPcm(buf: Buffer): { pcm: Buffer; rate: number; channels: number; bits: number } | null {
  if (buf.length < 44 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") return null;
  let rate = 0, channels = 0, bits = 0;
  for (let i = 12; i + 8 <= buf.length;) {
    const id = buf.toString("ascii", i, i + 4), size = buf.readUInt32LE(i + 4);
    if (id === "fmt ") { channels = buf.readUInt16LE(i + 10); rate = buf.readUInt32LE(i + 12); bits = buf.readUInt16LE(i + 22); }
    if (id === "data") return rate && bits === 16 ? { pcm: buf.subarray(i + 8, Math.min(buf.length, i + 8 + size)), rate, channels, bits } : null;
    i += 8 + size + (size % 2);
  }
  return null;
}

// 소리를 보낸다. 어떤 길로 몇 바이트를 보냈는지 기록한다(말 내용은 글자 수만) — 안경이 소리를 받으러 왔는지 운영 기록으로 알 수 있게(12-03 시뮬레이터 목소리)
function sendVoice(res: http.ServerResponse, file: string, voice: string, o: { format: string; chars: number; t0: number; via: string; cid: string }) {
  const buf = fs.readFileSync(file);
  const p = o.format === "pcm" ? wavPcm(buf) : null;
  if (o.format === "pcm" && p) {
    res.writeHead(200, { "content-type": "application/octet-stream", "x-tts-voice": voice, "x-pcm-rate": String(p.rate), "x-pcm-channels": String(p.channels), "content-length": String(p.pcm.length) });
    res.end(p.pcm);
  } else {
    res.writeHead(200, { "content-type": "audio/wav", "x-tts-voice": voice, "content-length": String(buf.length) });
    res.end(buf);
  }
  log({ kind: "tts", ok: true, voice, format: p ? "pcm" : "wav", bytes: p ? p.pcm.length : buf.length, chars: o.chars, ms: Math.round(performance.now() - o.t0), via: o.via, cid: !!o.cid });
}

async function tts(req: http.IncomingMessage, res: http.ServerResponse, text: string, format = "wav", cid = "") {
  const t = text.slice(0, 400);
  const t0 = performance.now();
  const o = { format, chars: t.length, t0, via: via(req), cid };
  // 기본: ElevenLabs YUNHAE(Agora 통화와 같은 목소리). 실패할 때만 맥 say(마지막 길)로 물러나고 로그에 남긴다
  try {
    // 9초 안에 안 오면 맥 say로(안경은 이 요청을 15초 기다린다. ElevenLabs가 15초 매달리면 say 소리를 받기 전에 끊겨서, Codex w회차)
    return sendVoice(res, await elSpeak(t, { timeoutMs: 9000 }), "elevenlabs", o);
  } catch (e: any) {
    log({ kind: "tts", fallback: "say", err: String(e?.message || e).slice(0, 120), chars: t.length, ms: Math.round(performance.now() - t0) });
  }
  // 캐시 키는 실제로 읽힐 글(speakable 뒤)로 — 숫자 읽기 규칙이 바뀌면 옛 소리를 다시 쓰지 않게
  const said = langOf(t) === "ko" ? speakable(t) : t; // 세 언어 판: 숫자 한국어 읽기는 한국어 글에만
  const h = crypto.createHash("sha1").update(`say\n${said}`).digest("hex").slice(0, 16);
  const wav = path.join(CACHE, "tts", `${h}.wav`);
  if (!fs.existsSync(wav)) {
    const aiff = wav.replace(/\.wav$/, ".aiff");
    await run("say", ["-v", "Yuna", "-r", "210", "-o", aiff, "--", said]);
    await run("afconvert", ["-f", "WAVE", "-d", "LEI16@22050", aiff, wav]);
    fs.rmSync(aiff, { force: true });
  }
  sendVoice(res, wav, "say", o);
}

// 안경 앱이 보내는 짧은 기록(재생 결과 등). 정한 칸만, 짧게 받는다. 오류 글에 주소가 섞여 오면 열쇠·말 내용(key=·text=)은 지운다
const CLIENT_KINDS = new Set(["voice", "loc", "ui"]);
const scrub = (v: unknown, n: number) => String(v ?? "").replace(/(key|text)=[^&\s"']*/gi, "$1=…").replace(/Bearer\s+\S+/gi, "Bearer …").slice(0, n);
function clientLog(req: http.IncomingMessage, body: any, cid: string) {
  const kind = String(body?.kind || "");
  if (!CLIENT_KINDS.has(kind)) return false;
  const row: Record<string, unknown> = { kind: "client", what: kind, via: via(req), cid: !!cid };
  for (const k of ["ev", "path", "step", "name", "why", "view", "player"]) if (body?.[k] != null) row[k] = scrub(body[k], 40);
  if (body?.msg != null) row.msg = scrub(body.msg, 160);
  for (const k of ["vid", "ms", "chars", "bytes", "rate", "tries"]) { const n = Number(body?.[k]); if (Number.isFinite(n)) row[k] = Math.round(n); }
  log(row);
  return true;
}

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".json": "application/json" };
function serveStatic(res: http.ServerResponse, urlPath: string) {
  const rel = urlPath === "/" ? "index.html" : decodeURIComponent(urlPath).replace(/^\/+/, "");
  const file = path.resolve(ROOT, "web", rel);
  if (!file.startsWith(path.join(ROOT, "web") + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end("없음"); }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
}

function readRaw(req: http.IncomingMessage, limit = 15e6): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0; const parts: Buffer[] = [];
    req.on("data", d => { size += d.length; if (size > limit) { reject(new Error("너무 커요")); req.destroy(); } else parts.push(d); });
    req.on("end", () => resolve(Buffer.concat(parts)));
    req.on("error", reject);
  });
}

// 안경 에이전트용: 말과 카드를 한 번에 JSON으로(스트림 없이)
async function askJson(req: http.IncomingMessage, res: http.ServerResponse, body: any) {
  const t0 = performance.now();
  // 글로 묻기(웹 흉내·시험). 호출어는 붙어 있으면 떼고, 없어도 묻는다
  const q = wake(String(body?.q || "")).rest.slice(0, 300);
  if (!q) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "q가 필요해요" })); }
  const place = placeFor("");
  const a = withAct(placed(await askAgent(q, { lane: "web", place }), q, place), ""); // 웹 흉내에는 안경다리가 없어 문자·전화 확인을 열지 않는다
  const ms = Math.round(performance.now() - t0);
  push("card", { q, ...a, ms });
  push("speech", { q, text: a.speech, answerMs: ms });
  log({ kind: "ask", via: via(req), q, path: a.path, totalMs: ms, agentFirstMs: a.firstMs, tools: a.tools.map(x => x.tool), ok: a.ok, speech: logSpeech(a), act: a.acted, err: a.err });
  lastChatAt = Date.now(); lastChatOk = a.ok; chats++;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ speech: a.speech, card: a.card, intent: a.intent, ok: a.ok, ms }));
}

// 예비 길(Agora 통화가 안경에서 안 될 때): 안경이 녹음한 소리 → ElevenLabs 받아쓰기(Scribe) → 같은 두뇌 → 카드·말
// 키는 CG_ELEVENLABS_KEY_FILE(기본 ~/.config/city-glasses/elevenlabs.key)에서 읽고 출력하지 않는다. 받아쓰기는 낭독 글자 한도를 쓰지 않는다(시간 요금)
const EL_KEY_FILE = (process.env.CG_ELEVENLABS_KEY_FILE || path.join(process.env.HOME || "", ".config/city-glasses/elevenlabs.key"));
async function listen(req: http.IncomingMessage, res: http.ServerResponse, cid: string, signal: AbortSignal, loc = "") {
  const t0 = performance.now();
  const was = !!cid && lanePrivate(laneOf(cid)); // 받을 때의 가림 상태(위 isPrivate)
  const startedAt = Date.now(); // 안경은 녹음 요청 전체(올리기 + 받아쓰기 + 두뇌)를 40초 기다린다
  // 실려 온 위치의 「잰 지 몇 ms」는 받은 때 기준으로 읽는다(받아쓰는 사이 /api/where로 온 새 위치를 옛 것이 덮지 않게, Codex 9회차)
  if (forgetFromLoc(cid, loc)) forgetLanePlace(laneOf(cid)); // 앱이 위치 허락을 거뒀는데 지우기 요청이 아직 안 닿았으면 먼저 지운다(Codex z·12-04 c회차)
  const locW = loc ? parseLoc(loc, startedAt) : null;
  const audio = await readRaw(req, 4e6);
  const type = String(req.headers["content-type"] || "audio/wav").split(";")[0];
  if (!audio.length) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "소리가 비었어요" })); }
  // 현장에서 「못 알아들음」을 따져 볼 수 있게 마지막 녹음 하나만 남긴다(덮어씀, 저장소 밖 .cache)
  // 녹음 원본(아이 증상·주변 목소리)은 기본으로 남기지 않는다. 현장에서 「못 알아들음」을 따질 때만 CG_KEEP_LISTEN=1로 켜고 마지막 하나만(덮어씀, 저장소 밖 .cache)
  if (process.env.CG_KEEP_LISTEN === "1") {
    for (const n of ["listen-last.ogg", "listen-last.wav"]) fs.rmSync(path.join(CACHE, n), { force: true });
    fs.writeFileSync(path.join(CACHE, /ogg/.test(type) ? "listen-last.ogg" : "listen-last.wav"), audio, { mode: 0o600 });
  }
  const form = new FormData();
  form.append("model_id", "scribe_v1");
  if (!MULTI) form.append("language_code", "kor"); // 세 언어 판은 Scribe가 언어를 스스로 고르게(녹음 예비 길, Codex 12-06a P2)
  // 소리 사건 표시(「[테이프 뜯는 소리]」 같은 것)는 받지 않는다(12-03 Studio 시험: 말이 없을 때 이 표시가 질문으로 두뇌에 들어감)
  form.append("tag_audio_events", "false");
  form.append("file", new Blob([new Uint8Array(audio)], { type }), /ogg/.test(type) ? "q.ogg" : "q.wav");
  const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", body: form,
    headers: { "xi-api-key": fs.readFileSync(EL_KEY_FILE, "utf8").trim() }, signal: AbortSignal.any([AbortSignal.timeout(10000), signal]) }).catch(e => { if (signal.aborted) return null; throw e; }); // 받아쓰기 10초. 앱이 닫히면 바로 그만
  if (!r) return log({ kind: "listen", via: via(req), gone: true, bytes: audio.length });
  if (!r.ok) { res.writeHead(502, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: `받아쓰기 실패 ${r.status}` })); }
  // 그래도 붙어 오는 소리 표시(Scribe는 대괄호 [..])만 지운다. 둥근 괄호 속 말(「(부산으로)」)은 질문이라 남긴다.
  // 글자·숫자가 하나도 안 남으면(「[테이프 뜯는 소리].」 → 「.」) 「못 알아들음」(422 → 안경은 다시 말하기 화면)
  const sj = (await r.json()) as any;
  const heard = String(sj?.text || "");
  // 마지막 낱말이 끝난 때(초). 앱은 녹음이 최대 길이로 끊겼을 때 말이 끝까지 이어졌는지 보고만 「○초까지만 들었어요」를 붙인다(12-03 밤 2차 점검: 짧은 말에도 붙음)
  const ends = Array.isArray(sj?.words) ? sj.words.filter((x: any) => x?.type === "word").map((x: any) => Number(x.end)).filter(Number.isFinite) : [];
  const speechEnd = ends.length ? Math.round(Math.max(...ends) * 100) / 100 : undefined;
  const cleaned = heard.replace(/\[[^\]]{0,40}\]/g, " ").replace(/\s+/g, " ").trim();
  const q = /[\p{L}\p{N}]/u.test(cleaned) ? cleaned.slice(0, 300) : "";
  const sttMs = Math.round(performance.now() - t0);
  const turnNo = q ? newTurn(cid, "say") : 0; // 새 말이 들리면 기다리던 문자·전화 확인은 취소(말로는 승낙되지 않음)
  // 누르고 말하는 길이라 호출어는 없어도 된다(붙어 있으면 뗀다). 호출어만 말했으면 다시 말하게
  const ask = wakeUi(q, uiIntent) || wake(q).rest;
  if (!q || !ask) { log({ kind: "listen", via: via(req), q: logQ(null, q || "", laneOf(cid), was), ...(heard.trim() && !q && !was && !lanePrivate(laneOf(cid)) ? { heardTag: heard.trim().slice(0, 60) } : {}), bytes: audio.length, sttMs, ok: false }); res.writeHead(422, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: q ? "네, 말씀하세요" : "말을 알아듣지 못했어요" })); }
  // 화면만 바꾸는 말(「지워 줘」「다시 보여 줘」): 두뇌에 묻지 않고 앱에 알린다(말은 내지 않음)
  const ui = uiIntent(ask);
  if (ui) {
    noteTurn(laneOf(cid), ask); // 행사장 보내기 확인 차례에는 센다(Codex 12-04 b회차)
    log({ kind: "listen", via: via(req), cid: !!cid, q: logQ(null, ask, laneOf(cid), was), bytes: audio.length, sttMs, ui });
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ heard: ask, ui, sttMs }));
  }
  lastQ.set(cid, { q: ask, at: Date.now() });
  // 눈앞을 가리키면 앱이 찍어서 /api/camera-raw?q= 로 다시 보낸다(녹음 길에는 통화 SSE가 없을 수 있어 응답으로 알린다)
  if (wantsPhoto(ask)) {
    // 질문 원문은 사진 차례(/api/camera-raw)가 두뇌 답을 본 뒤 가려서 남긴다: 여기서 먼저 남기면 그 차례가 문자·카톡 차례여도 원문이 남는다(Codex 16회차)
    log({ kind: "listen", via: via(req), cid: !!cid, q: "(사진 차례로 넘김, 질문은 그 줄에)", bytes: audio.length, sttMs, needPhoto: true });
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ heard: ask, needPhoto: true, sttMs, speechEnd }));
  }
  if (signal.aborted) return log({ kind: "listen", via: via(req), gone: true, bytes: audio.length, sttMs });
  const place0 = placeFor(cid, locW);
  const a0 = await askAgent(ask, { lane: laneOf(cid), deadline: startedAt + 38000, signal, place: place0, placeNow: () => placeFor(cid, locW) });
  const place = a0.place || place0; // 기록·판정은 두뇌에 실제로 보낸 위치로(Codex z회차)
  const a = withAct(placed(a0, ask, place), cid, turnNo);
  const ms = Math.round(performance.now() - t0);
  log({ kind: "listen", via: via(req), cid: !!cid, q: logQ(a, ask, laneOf(cid), was), loc: placeLog(place), bytes: audio.length, sttMs, path: a.path, totalMs: ms, agentFirstMs: a.firstMs, tools: a.tools.map(x => x.tool), ok: a.ok, act: a.acted, err: logErr(a, a.err, laneOf(cid), was), gone: signal.aborted || undefined });
  lastChatAt = Date.now(); lastChatOk = a.ok; chats++;
  if (signal.aborted) return;
  if (!lateCard(a, cid, turnNo)) {
    push("card", { q: ask, ...a, ms, cid }, cid);
    push("speech", { q: ask, text: a.speech, answerMs: ms, cid }, cid);
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ heard: ask, speech: a.speech, card: a.card, intent: a.intent, ok: a.ok, sttMs, ms, speechEnd }));
}

function readBody(req: http.IncomingMessage, limit = 15e6): Promise<any> {
  return new Promise((resolve, reject) => {
    let size = 0; const parts: Buffer[] = [];
    req.on("data", d => { size += d.length; if (size > limit) { reject(new Error("너무 커요")); req.destroy(); } else parts.push(d); });
    req.on("end", () => { try { resolve(parts.length ? JSON.parse(Buffer.concat(parts).toString("utf8")) : {}); } catch { reject(new Error("JSON이 아니에요")); } });
    req.on("error", reject);
  });
}

// 대회 날 터널로 열 때 CG_API_KEY를 정하면 정적 파일 말고 모든 주소가 열쇠를 요구한다
// (Agora·안경 에이전트는 Authorization 머리글, 브라우저 흉내는 ?key=)
function allowed(req: http.IncomingMessage, url: URL) {
  if (!API_KEY) return true;
  const got = req.headers.authorization === `Bearer ${API_KEY}` || url.searchParams.get("key") === API_KEY;
  return got;
}

// 안경 에이전트 미리보기(aix preview, 로컬)와 AIUI Studio 웹 시뮬레이션에서 부를 수 있게 그 출처에만 CORS를 연다
const CORS_ORIGIN = /^(http:\/\/(127\.0\.0\.1|localhost):\d+|https:\/\/aiui-global\.rokid\.com)$/;
function cors(req: http.IncomingMessage, res: http.ServerResponse) {
  const o = String(req.headers.origin || "");
  if (!CORS_ORIGIN.test(o)) return;
  res.setHeader("access-control-allow-origin", o);
  res.setHeader("vary", "origin");
  res.setHeader("access-control-allow-headers", "content-type, authorization, x-cg-client");
  res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
  res.setHeader("access-control-expose-headers", "x-pcm-rate, x-pcm-channels, x-tts-voice");
  // 공개 페이지(https)에서 내 컴퓨터(127.0.0.1)로 부를 때 크롬이 묻는 사설망 허락
  if (req.headers["access-control-request-private-network"]) res.setHeader("access-control-allow-private-network", "true");
}

function status(res: http.ServerResponse) {
  const ago = (t: number) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "방금" : m < 60 ? `${m}분 전` : `${Math.floor(m / 60)}시간 ${m % 60}분 전`; };
  const hhmm = (t: number) => new Date(t).toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit" });
  const rows = [
    ["두뇌 서버", `켜짐 · ${hhmm(STARTED)}부터 (${ago(STARTED)})`],
    ["열쇠(CG_API_KEY)", API_KEY ? "켜짐" : "꺼짐 — 아무나 부를 수 있어요"],
    ["안경 카드 연결", `${hudClients.size}개 (앱 번호 있음 ${[...hudClients.values()].filter(m => m.cid).length}개)`],
    ["「여기」 위치(흉내)", `${HERE.city} ${HERE.name}`],
    ["폰 연결(오실장 서버)", phoneBridgeOn() ? "켜짐 · 문자·전화는 안경다리 확인" : "꺼짐"],
    ["질문(Agora·안경)", chats ? `${chats}번 · 마지막 ${ago(lastChatAt)}${lastChatOk ? "" : " (실패)"}` : "아직 없음"],
  ];
  res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="30">
<title>도시 비서 상태</title><body style="background:#000;color:#40ff5e;font:18px/1.5 -apple-system,sans-serif;padding:16px">
<h1 style="font-size:22px;font-weight:500">도시 비서 상태</h1>${rows.map(([k, v]) => `<p><b style="font-weight:500">${k}</b><br>${v}</p>`).join("")}
<p style="opacity:.48">이 화면이 안 열리면 서버나 터널이 끊긴 거예요. 30초마다 새로 고쳐요.</p></body>`);
}

// 안경 앱 음성 통화(공식 agora-aiui-sdk)의 세션 요청은 scripts/sdk-voice/backend.mjs(127.0.0.1:18796)가 맡는다.
// 같은 공개 주소(Funnel :10000) 하나로 받으려고 /voice/ 아래를 그대로 넘긴다. 열쇠 검사·CORS는 여기서 하고 Origin은 떼고 넘긴다
const VOICE_PORT = Number(process.env.CG_VOICE_PORT || 18796);
function voiceProxy(req: http.IncomingMessage, res: http.ServerResponse) {
  const headers = { ...req.headers, host: `127.0.0.1:${VOICE_PORT}` };
  delete headers.origin;
  const up = http.request({ host: "127.0.0.1", port: VOICE_PORT, method: req.method, path: req.url, headers }, (r) => {
    res.writeHead(r.statusCode || 502, r.headers);
    r.pipe(res);
  });
  up.setTimeout(30000, () => up.destroy(new Error("timeout")));
  up.on("error", () => {
    if (!res.headersSent) { res.writeHead(503, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "VOICE_BACKEND_DOWN" })); }
    else res.destroy();
  });
  req.pipe(up);
}

const server = http.createServer(async (req, res) => {
  // 주소·Host를 못 읽는 요청은 400으로만 끝낸다(비동기 처리기 밖으로 예외가 새면 서버 전체가 죽어서. Codex 12-04 제출 저장소 검토 P1)
  let url: URL;
  try { url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`); } catch { res.writeHead(400); return res.end(); }
  cors(req, res);
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  try {
    if ((/^\/(v1|api|hud|chat|voice)\b/.test(url.pathname)) && !allowed(req, url)) { res.writeHead(401); return res.end(); }
    if (url.pathname.startsWith("/voice/")) return voiceProxy(req, res);
    if (req.method === "POST" && /^\/(v1\/)?chat\/completions$/.test(url.pathname)) {
      return await chat(req, res, await readBody(req));
    }
    if (req.method === "GET" && url.pathname === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ object: "list", data: [{ id: "city-glasses", object: "model", owned_by: "local" }] }));
    }
    if (req.method === "GET" && url.pathname === "/hud/events") {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" });
      res.write(": 연결됨\n\n");
      const cid = cidOf(url.searchParams.get("cid"));
      const entry = { plain: url.searchParams.get("plain") === "1", cid, owner: false };
      hudClients.set(res, entry);
      // 승낙 열쇠는 폰 앱 열쇠가 맞는 연결에서, 그 안경 번호에 처음 온 것만 묶는다(나중에 다른 열쇠로 붙은 연결은 소식만 받고 승낙은 못 함)
      const ak = akOf(url.searchParams.get("ak"));
      if (cid && ak && pkOk(url.searchParams.get("pk"))) {
        if (!actOwner.has(cid)) actOwner.set(cid, ak);
        else if (actOwner.get(cid) !== ak) log({ kind: "act-key", cid: true, mismatch: true });
      }
      entry.owner = !!cid && !!ak && actOwner.get(cid) === ak;
      // 안경이 붙으면 그 안경의 두뇌를 미리 띄워 둔다(첫 질문이 띄우는 시간을 기다리지 않게)
      if (cid) { clearTimeout(dropTimers.get(cid)); dropTimers.delete(cid); agent(laneOf(cid)).prewarm(); }
      const ping = setInterval(() => res.write(": ping\n\n"), 15000);
      req.on("close", () => {
        clearInterval(ping); hudClients.delete(res);
        if (cid && !connected(cid)) { clearTimeout(dropTimers.get(cid)); dropTimers.set(cid, setTimeout(() => forget(cid), DROP_AFTER_MS)); }
      });
      return;
    }
    // 사진·녹음은 올리기부터 오래 걸린다 → 요청이 들어올 때 바로 「연결 끊김」을 잡는다(중간에 끊겨도 놓치지 않게)
    const hangup = () => { const ac = new AbortController(); res.on("close", () => { if (!res.writableEnded) ac.abort(); }); return ac.signal; };
    if (req.method === "POST" && url.pathname === "/api/camera") { const sig = hangup(); return await camera(res, await readBody(req), sig); }
    if (req.method === "POST" && url.pathname === "/api/listen") { const sig = hangup(); return await listen(req, res, cidOf(url.searchParams.get("cid")), sig, url.searchParams.get("loc") || ""); }
    if (req.method === "POST" && (url.pathname === "/api/ask" || url.pathname === "/api/camera-raw")) {
      if (url.pathname === "/api/ask") return await askJson(req, res, await readBody(req));
      const type = String(req.headers["content-type"] || "");
      const ext = /png/.test(type) ? "png" : /webp/.test(type) ? "webp" : "jpg";
      const startedAt = Date.now();
      const sig = hangup();
      // 가림 상태는 사진을 다 받기 전에 잰다(올리는 사이 안경 연결이 정리돼 forget이 표시를 지워도 그 요청의 기록은 가리게, Codex 12-04 13회차)
      const rawCid = cidOf(url.searchParams.get("cid"));
      const was = !!rawCid && lanePrivate(laneOf(rawCid));
      return await cameraBytes(res, await readRaw(req), ext, { q: url.searchParams.get("q") || "", capture: url.searchParams.get("capture") || "", cid: rawCid, startedAt, signal: sig, loc: url.searchParams.get("loc") || "", was });
    }
    // 안경 기본 호출어(Hi Rokid)로 깨웠을 때: 다음 한 말은 「오실장」 없이 받는다
    if (req.method === "POST" && url.pathname === "/api/wake") { const cid = cidOf(url.searchParams.get("cid")); wakeUntil.set(cid, Date.now() + WAKE_WINDOW_MS); log({ kind: "wake", via: via(req), cid: !!cid }); res.writeHead(204); return res.end(); }
    if (req.method === "GET" && url.pathname === "/api/tts") return await tts(req, res, url.searchParams.get("text") || "", url.searchParams.get("format") === "pcm" ? "pcm" : "wav", cidOf(url.searchParams.get("cid")));
    // 안경 기기 위치(바뀔 때마다). 질문에 실려 오지 못하는 통화(Agora) 질문이 앱 번호로 찾아 쓴다
    if (req.method === "POST" && url.pathname === "/api/where") {
      const cid = cidOf(url.searchParams.get("cid"));
      const body = await readBody(req, 4096);
      // 안경에서 위치 허락을 거뒀으면 가진 위치를 버린다(Codex v회차)
      if (cid && body && body.forget === true) { forgetWhere(cid, Number(body.pg) || 0); forgetLanePlace(laneOf(cid)); log({ kind: "where", cid: true, forget: true }); res.writeHead(204); return res.end(); }
      const w = parseLoc(body);
      if (!cid || !w) { res.writeHead(400, { "content-type": "application/json" }); return res.end(JSON.stringify({ error: "위치 모양이 아니에요" })); }
      remember(cid, w);
      log({ kind: "where", cid: true, ...placeLog(placeFor(cid)) });
      res.writeHead(204); return res.end();
    }
    // 문자·전화 확인 카드: 누르기 = 승낙(그 안경의 그 번호일 때만 한 번), 밀기·앱 20초·앱 닫음 = 취소
    if (req.method === "POST" && url.pathname === "/api/phone/confirm") {
      const cid = cidOf(url.searchParams.get("cid"));
      const body = await readBody(req, 4096);
      if (!akOk(cid, body?.ak)) {
        log({ kind: "act-confirm", via: via(req), cid: !!cid, state: "denied", ok: false });
        const d = actDenied();
        res.writeHead(200, { "content-type": "application/json" }); // 앱이 까닭 카드를 그대로 보이게 200
        return res.end(JSON.stringify({ ok: false, state: "denied", speech: d.speech, card: d.card }));
      }
      const r = await confirmAct(cid, String(body?.id || ""));
      log({ kind: "act-confirm", via: via(req), cid: !!cid, state: r.state, ok: r.ok });
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: r.ok, state: r.state, speech: r.speech, card: r.card }));
    }
    if (req.method === "POST" && url.pathname === "/api/phone/cancel") {
      const cid = cidOf(url.searchParams.get("cid"));
      const body = await readBody(req, 4096);
      const why = ["swipe", "timeout", "hide", "connecting", "say"].includes(String(body?.why)) ? `app-${body.why}` : "app";
      const done = akOk(cid, body?.ak) && cancelAct(cid, why, String(body?.id || ""), true);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ ok: true, cancelled: done }));
    }
    if (req.method === "POST" && url.pathname === "/api/client-log") {
      const ok = clientLog(req, await readBody(req, 4096), cidOf(url.searchParams.get("cid")));
      res.writeHead(ok ? 204 : 400); return res.end();
    }
    // 폰으로 보는 상태(열쇠 없이 열림). 질문 내용·위치·열쇠는 넣지 않는다
    if (req.method === "GET" && url.pathname === "/status") return status(res);
    if (req.method === "GET" && url.pathname === "/api/health") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, ...(MULTI ? { langs: LANGS } : {}) })); } // 세 언어 판이면 켠 언어(새 앱이 첫 화면을 세 언어로). 끈 판은 옛 판 그대로
    if (req.method === "GET") return serveStatic(res, url.pathname);
    res.writeHead(405); res.end();
  } catch (e: any) {
    if (!res.headersSent) { res.writeHead(500, { "content-type": "application/json" }); res.end(JSON.stringify({ error: String(e?.message || e) })); }
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`도시 비서: http://${HOST}:${PORT}  (PID ${process.pid})`);
  agent("web").prewarm(); // 웹 흉내·시험 두뇌를 미리 띄워 둔다(안경 두뇌는 안경이 소식 연결을 열 때 띄움)
});
const bye = () => { stopTools(); stopAgent(); server.close(); process.exit(0); };
process.on("SIGTERM", bye);
process.on("SIGINT", bye);
