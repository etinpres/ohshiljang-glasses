// 문자 보내기·전화 걸기 확인(12-04 해커톤판, 사용자 요청 「안경 다리에 버튼을 눌러서 최종 확인」): 두뇌가 glasses_send_sms·glasses_call을 부르면
// 바로 보내지 않고 안경마다(앱 번호 cid) 기다리는 동작 하나를 만든다. 안경에는 확인 카드(받는 이·끝번호 넷·내용 / 전화)를 띄운다.
// - 승낙은 안경다리 누르기(앱 → POST /api/phone/confirm, 그 동작 번호)뿐이다. 말(「응」「보내」)로는 절대 승낙되지 않는다:
//   안경 마이크는 옆 사람 말도 듣는다(「51장」 Codex p회차 P1). 오히려 새 말이 들리면 기다리던 동작을 취소한다
// - 취소: 밀기(앱 → /api/phone/cancel), 20초 지남, 새 말, 새 확인(한 번에 하나), 안경이 떠남
// - 승낙되면 오실장 서버 /act-confirmed(보내기 열쇠, server/phone-bridge.mjs)로 보낸다. 오실장 서버가 번호·내용을 다시 검사한다
// - 결과는 폰이 돌려준 것만 카드에 쓴다(보냈어요 / 못 보냈어요(까닭) / 결과를 확인 못 함). 지어내지 않는다
import crypto from "node:crypto";
import { phoneHub, actKey, checkAct } from "./phone-bridge.mjs";
import type { Card, Line } from "./brain.ts";

export const ACT_TTL_MS = Number(process.env.CG_ACT_TTL_MS || 20000);
// 오실장 서버는 문자 결과를 60초까지 기다린다 → 그보다 길게
const SEND_WAIT_MS = 75000;

export type ActReq = { op: "sms" | "call"; name: string; number: string; body?: string };
type Act = ActReq & { id: string; cid: string; at: number; timer: NodeJS.Timeout };
type Out = { card: Card; speech: string };
const pending = new Map<string, Act>(); // 안경(cid)마다 하나

// 안경에 알리기(main.ts가 SSE push를 넣는다): 서버 쪽에서 끝난 확인(20초·새 말)을 앱이 알게
let notify: (cid: string, ev: { id: string; state: string; why: string }) => void = () => {};
let logRow: (row: object) => void = () => {};
export function wireActs(o: { notify: typeof notify; log: typeof logRow }) { notify = o.notify; logRow = o.log; }

const hhmm = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(11, 16);
const last4 = (n: string) => n.replace(/\D/g, "").slice(-4);
const spell = (s: string) => [...s].map(c => "공일이삼사오육칠팔구"[Number(c)] ?? "").join(" ");
const card = (title: string, lines: Line[], extra: Partial<Card> = {}): Card => ({ kind: "phone", title, lines, source: ["phone"], at: hhmm(), ...extra });
const who = (a: ActReq) => a.name ? `${a.name} · 끝 ${last4(a.number)}` : `연락처에 없는 번호 · 끝 ${last4(a.number)}`;
// 확인 카드 내용 줄: 23자씩 넷까지(BODY_MAX 90자가 다 보이게)
function bodyLines(body: string): Line[] {
  const s = [...`「${body}」`];
  const out: Line[] = [];
  for (let i = 0; i < s.length && out.length < 4; i += 23) out.push({ t: s.slice(i, i + 23).join("") });
  return out;
}

export function confirmCard(a: ActReq & { id: string }): Card {
  const sms = a.op === "sms";
  const lines: Line[] = sms
    ? [{ t: `받는 이: ${who(a)}` }, ...bodyLines(a.body || ""), { t: "누르면 보내요 · 밀면 취소", tone: "big" }]
    : [{ t: a.name || "연락처에 없는 번호", tone: "big" }, { t: `끝번호 ${last4(a.number)}` }, { t: "누르면 걸어요 · 밀면 취소", tone: "big" }];
  return card(sms ? "문자 보내기 확인" : "전화 걸기 확인", lines, { kind: "confirm", foot: `${Math.round(ACT_TTL_MS / 1000)}초 지나면 저절로 취소돼요`, confirm: { id: a.id, op: a.op, ttl: ACT_TTL_MS } });
}
// 목소리로도 짧게 읽는다. 받는 이가 연락처에 없으면 끝번호를, 내용은 짧을 때만(길면 화면으로)
export function confirmSpeech(a: ActReq): string {
  // 조사: 끝 숫자 소리에 받침이 있으면(공·삼·육) 「으로」, 받침이 없거나 ㄹ(일·칠·팔)이면 「로」(12-04 실제 시험: 「공 공 공 공로」)
  const n4 = last4(a.number);
  const to = a.name ? `${a.name}에게` : `끝번호 ${spell(n4)}${/[036]$/.test(n4) ? "으로" : "로"}`;
  if (a.op === "call") return `${to} 전화 걸까요? 안경다리를 누르면 걸고, 밀면 취소해요.`;
  const body = a.body || "";
  const said = body.replace(/[.!?~。]+$/u, ""); // 「늦어요., 라고」처럼 읽히지 않게 끝 문장부호는 말에서만 뺀다(카드·보내는 글은 그대로)
  return [...body].length <= 30 ? `${to} ${said}, 라고 보낼까요? 안경다리를 누르면 보내고, 밀면 취소해요.` : `${to} 문자 보낼까요? 내용은 화면에서 보시고, 누르면 보내고 밀면 취소해요.`;
}

// 두뇌가 부른 동작으로 확인을 연다. cid가 없으면(웹 흉내·시험) 누를 안경다리가 없으니 열지 않는다
export function openAct(cid: string, req: ActReq): Out & { id?: string } {
  // 두뇌가 넘긴 값을 서버에서도 같은 규칙으로 다시 본다
  const c = checkAct(req.op === "sms" ? "glasses_send_sms" : "glasses_call", req.op === "sms" ? { name: req.name, to: req.number, body: req.body } : { name: req.name, number: req.number });
  if (c.error) return { speech: `${req.op === "sms" ? "문자" : "전화"} 확인을 띄우지 못했어요. ${c.error}`, card: card("X 확인을 못 띄웠어요", [{ t: c.error, tone: "bad" }]) };
  if (!cid) return { speech: "문자·전화는 안경에서 안경다리를 눌러 확인할 때만 보낼 수 있어요.", card: card("안경에서만 돼요", [{ t: "문자·전화는 안경다리로 확인해요", tone: "warn" }, { t: "이 화면에서는 보내지 않아요", tone: "dim" }]) };
  cancelAct(cid, "replaced");
  const a: Act = { ...(c.act as ActReq), id: crypto.randomBytes(9).toString("base64url"), cid, at: Date.now(), timer: undefined as unknown as NodeJS.Timeout };
  a.timer = setTimeout(() => { if (pending.get(cid) === a) { pending.delete(cid); logRow({ kind: "act", op: a.op, state: "expired" }); notify(cid, { id: a.id, state: "cancelled", why: "timeout" }); } }, ACT_TTL_MS);
  a.timer.unref?.();
  pending.set(cid, a);
  logRow({ kind: "act", op: a.op, state: "open", named: !!a.name });
  return { id: a.id, card: confirmCard(a), speech: confirmSpeech(a) };
}

// 취소: id를 주면 그 동작일 때만. 서버 쪽에서 끝낸 것(새 말·새 확인·안경 떠남)은 앱에도 알린다(fromApp: 앱이 민 것·앱 20초는 알리지 않음)
export function cancelAct(cid: string, why: string, id?: string, fromApp = false): boolean {
  const a = pending.get(cid);
  if (!a || (id !== undefined && a.id !== id)) return false;
  pending.delete(cid);
  clearTimeout(a.timer);
  logRow({ kind: "act", op: a.op, state: "cancelled", why });
  if (!fromApp) notify(cid, { id: a.id, state: "cancelled", why });
  return true;
}
export function hasAct(cid: string) { return pending.has(cid); }
// 안경 앱이 승낙 열쇠(ak)를 소식 연결에 싣지 않았을 때(옛 앱): 확인을 열지 않는다
export function noAppKey(): Out {
  return { speech: "문자·전화 확인을 띄우지 못했어요. 안경 앱을 다시 켜 주세요.", card: card("X 확인을 못 띄웠어요", [{ t: "안경 앱 확인 열쇠가 없어요", tone: "bad" }, { t: "앱을 다시 켜 주세요 · 보내지 않았어요", tone: "dim" }]) };
}
// 두뇌가 확인을 만드는 사이 새 말이 들림: 늦게 끝난 앞 요청의 확인은 띄우지 않는다
export function actSuperseded(op: string): Out {
  const what = op === "call" ? "전화" : "문자";
  return { speech: `새 말이 들려서 ${what} 확인은 띄우지 않았어요.`, card: card("취소했어요", [{ t: `${what}는 ${op === "call" ? "걸지" : "보내지"} 않았어요` }, { t: "새 말이 들려서 확인을 띄우지 않았어요", tone: "dim" }]) };
}
// 승낙 열쇠가 맞지 않는 승낙 요청(안경 앱이 아닌 쪽): 보내지 않는다. 기다리던 확인은 그대로 둔다(진짜 안경의 누르기를 막지 않게)
export function actDenied(): Out {
  return { speech: "이 요청으로는 보낼 수 없어요. 안경다리를 눌러 주세요.", card: card("X 승낙할 수 없어요", [{ t: "안경 앱의 누르기가 아니에요", tone: "bad" }, { t: "보내지 않았어요", tone: "dim" }]) };
}

// 안경다리 누르기 승낙. 그 안경의 그 동작이 아직 기다리는 중일 때만 한 번 보낸다
export async function confirmAct(cid: string, id: string): Promise<Out & { ok: boolean; state: string }> {
  const a = pending.get(cid);
  if (!a || a.id !== id) {
    logRow({ kind: "act", state: "gone" });
    return { ok: false, state: "gone", speech: "확인할 것이 없어요. 이미 취소됐어요.", card: card("이미 취소됐어요", [{ t: "보내지 않았어요" }, { t: "다시 하려면 다시 말해 주세요", tone: "dim" }]) };
  }
  pending.delete(cid);
  clearTimeout(a.timer);
  const t0 = Date.now();
  const sms = a.op === "sms";
  const key = actKey();
  const r = key
    ? await phoneHub("/act-confirmed", { op: a.op, args: sms ? { to: a.number, body: a.body } : { number: a.number } }, key, SEND_WAIT_MS)
    : { ok: false, status: 0, error: "폰 연결 열쇠가 없어요", result: undefined as any, timeout: false };
  const ms = Date.now() - t0;
  if (r.ok) {
    // 폰이 문자 결과를 20초 안에 못 받으면 sent:"unknown"(보내기는 맡김). 두 번 갈 수 있어 다시 보내지 말라고 알린다
    if (sms && r.result?.sent === "unknown") {
      logRow({ kind: "act", op: a.op, state: "unknown", ms });
      return { ok: true, state: "unknown", speech: "보내기는 맡겼는데 결과를 확인하지 못했어요. 두 번 갈 수 있으니 다시 보내지 마세요.", card: card("보냈는지 확인 못 했어요", [{ t: who(a) }, { t: "보내기는 폰에 맡겼어요", tone: "warn" }, { t: "다시 보내지 마세요(두 번 갈 수 있어요)", tone: "warn" }]) };
    }
    logRow({ kind: "act", op: a.op, state: "done", ms });
    return sms
      ? { ok: true, state: "done", speech: "보냈어요.", card: card("문자 보냈어요", [{ t: who(a) }, { t: "보냈어요", tone: "ok" }]) }
      : { ok: true, state: "done", speech: "전화 걸었어요. 폰에서 통화가 시작돼요.", card: card("전화 걸었어요", [{ t: who(a) }, { t: "폰에서 통화가 시작돼요", tone: "ok" }]) };
  }
  // 오실장 서버가 시간 안에 답하지 않았거나, 폰에 넘긴 뒤 연결이 끊기거나 폰이 일을 멈췄으면(unknown) 보냈는지 모른다(폰은 보냈을 수 있음)
  // → 「못 보냈어요」라고 하지 않고, 다시 보내지 말고 폰에서 확인하라고 한다(Codex 12-04 두 저장소 1회차 P2)
  if ((r as any).timeout || (r as any).unknown) {
    logRow({ kind: "act", op: a.op, state: "unknown", ms, why: (r as any).timeout ? "timeout" : "lost" });
    return { ok: false, state: "unknown", speech: `${sms ? "보냈는지" : "걸렸는지"} 확인하지 못했어요. 두 번 갈 수 있으니 다시 하지 말고 폰에서 확인해 주세요.`, card: card(`${sms ? "보냈는지" : "걸렸는지"} 확인 못 했어요`, [{ t: who(a) }, { t: (r as any).timeout ? "폰 답이 늦어요" : "폰 결과를 못 받았어요", tone: "warn" }, { t: "다시 하지 말고 폰에서 확인해 주세요", tone: "warn" }]) };
  }
  logRow({ kind: "act", op: a.op, state: "failed", ms, status: r.status });
  const why = String(r.error || "알 수 없는 까닭");
  return { ok: false, state: "failed", speech: `${sms ? "못 보냈어요" : "못 걸었어요"}. ${why}`, card: card(sms ? "X 못 보냈어요" : "X 못 걸었어요", [{ t: who(a) }, { t: why.slice(0, 30), tone: "bad" }, ...(why.length > 30 ? [{ t: why.slice(30, 60), tone: "dim" as const }] : [])]) };
}
