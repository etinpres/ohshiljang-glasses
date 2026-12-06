// 도시 비서 두뇌: 질문 → 의도 → 도시 조회 → 말(짧게) + 안경 카드(HUD)
// 자주 묻는 것은 LLM 없이 바로(빠른 길), 애매한 말만 띄워 둔 Claude에 넘긴다.
import { callTool, type ToolResult } from "./tools.ts";
import { route } from "./llm.ts";
import { HERE, WORK, HOME_STATION } from "./config.ts";
import * as P from "./parse.ts";

export type Line = { t: string; tone?: "ok" | "warn" | "bad" | "dim" | "big" };
export type Card = { kind: string; title: string; lines: Line[]; foot?: string; link?: { label: string; url: string; app?: string };
  source: string[]; at: string; photo?: string;
  // 문자·전화 확인 카드(server/phone-act.ts, kind "confirm"): 안경다리 누르기로 승낙할 동작 번호·종류·남은 시간(ms)
  confirm?: { id: string; op: string; ttl: number } };
export type Answer = { speech: string; card: Card; intent: string; path: "fast" | "llm" | "agent"; tools: { tool: string; ms: number; cached: boolean; ok: boolean }[];
  llmMs?: number; raw: Record<string, string> };

const kst = () => new Date(Date.now() + 9 * 3600e3);
const hhmm = () => kst().toISOString().slice(11, 16);
const mmdd = () => { const d = kst().toISOString(); return `${d.slice(5, 7)}/${d.slice(8, 10)}`; };
// "05:57" → "5시 57분"
const say = (t: string) => { const [h, m] = t.split(":").map(Number); return `${h % 24}시${m ? ` ${m}분` : ""}`; };
const shortName = (n: string) => n.replace(/^(학교법인|의료법인|재단법인)\s*/, "").replace(/대학교병원$/, "대병원").replace(/^대구(?=[가-힣]{2,}병원$)/, "");

function used(rs: ToolResult[]) { return rs.map(r => ({ tool: r.tool, ms: r.ms, cached: r.cached, ok: r.ok })); }
function rawOf(rs: ToolResult[]) { return Object.fromEntries(rs.map(r => [`${r.tool} ${JSON.stringify(r.args)}`, r.text])); }
const failed = (r: ToolResult) => !r.ok || /^조회 실패/.test(r.text);

// ---- 의도 고르기(빠른 길) --------------------------------------------------------------
export function fastIntent(q: string): { intent: string; slots: Record<string, string> } | null {
  const s = q.replace(/\s+/g, " ");
  if (/(애|아이|아기|딸|아들|우리 ?애).*(열|아파|아프|토|기침|경련)|열이 ?\d|해열/.test(s)) return { intent: "kid_fever", slots: {} };
  if (/응급실/.test(s)) return { intent: "er", slots: {} };
  if (/약국/.test(s)) return { intent: "pharmacy", slots: {} };
  if (/(지하철|도시철도|[123]호선)/.test(s)) return { intent: "commute", slots: {} };
  if (/(KTX|ktx|SRT|srt|기차|열차|케이티엑스)/.test(s)) {
    const st = ["동대구", "서대구", "서울", "수서", "부산", "광명", "대전", "울산", "포항", "경주", "신경주", "김천구미", "오송", "천안아산", "용산", "마산", "창원", "진주", "대구"];
    const from = (new RegExp(`(${st.join("|")})(역)?\\s*(에서|발)`).exec(s) || [])[1] || "동대구";
    const to = (new RegExp(`(${st.join("|")})(역)?\\s*(으로|로|가는|행|까지)`).exec(s) || [])[1] || (from === "서울" ? "동대구" : "서울");
    const day = /모레/.test(s) ? "2" : /내일/.test(s) ? "1" : /(\d+\s*월|\d+\s*일|[월화수목금토일]요일|주말|다음 ?주)/.test(s) ? "?" : "";
    return { intent: "train", slots: { from, to, day, arrive: /도착/.test(s) || (/(오는|와\?|오나)/.test(s) && !/출발/.test(s)) ? "1" : "" } };
  }
  if (/(비행기|항공|공항|제주 ?가는|비행편|뱅기)/.test(s)) {
    const to = (/(제주|인천|김포|후쿠오카|오사카|도쿄|나리타|괌|다낭|방콕|타이베이|상하이|베이징|세부|나트랑)/.exec(s) || [])[1] || "";
    return { intent: "flight", slots: { to } };
  }
  if (/(날씨|우산|미세먼지|지하철|출근)/.test(s)) return { intent: "commute", slots: {} };
  if (/(막혀|막히|길 ?어때|네비|내비|운전|가는 길|회사까지|차 ?막)/.test(s)) {
    const d = (/([가-힣A-Za-z0-9]+?)(?:까지|으로|로 가)/.exec(s) || [])[1] || "회사";
    return { intent: "drive", slots: { dest: d } };
  }
  return null;
}

// ---- 장면별 조립 --------------------------------------------------------------------
async function kidFever(): Promise<Omit<Answer, "intent" | "path">> {
  const here = { lat: HERE.lat, lng: HERE.lng };
  const erP = callTool("emergency_rooms", here);
  const clinicP = callTool("clinics", { ...here, dept: "소아청소년과" });
  const pharmP = callTool("pharmacies", here);
  const er = await erP;
  const ers = P.parseEr(er.text);
  // 추천: 자리가 있고 소아를 안 받는다는 안내가 없는 가장 가까운 곳(못 본 안내가 남으면 「전화 확인」을 붙임)
  // 추천: 자리가 있고 「소아 응급 불가」 안내가 없는 가장 가까운 곳. 일부 제한·못 본 안내는 카드에 밝히고 전화 먼저
  const msgFail = /진료 제한 안내를 받지 못했어요/.test(er.text);
  const usable = (e: P.Er) => (e.left ?? 0) > 0 && e.kid !== "no";
  const pick = ers.find(e => usable(e) && !e.stale && !msgFail && e.hidden === 0 && (e.kid === "ok" || e.kid === "limited")) || ers.find(usable) || null;
  // 확인이 덜 된 곳(병상 입력이 오래됨·제한 안내를 못 받음·못 본 안내가 남음)은 「가 보세요」가 아니라 「전화로 먼저 확인」
  const unsure = !!pick && (pick.stale || msgFail || pick.kid === "unknown" || pick.hidden > 0);
  const routeP = pick ? callTool("route_time", { origin: HERE.name, destination: pick.name }) : null;
  let [clinic, pharm, drive] = await Promise.all([clinicP, pharmP, routeP]);
  const rs: ToolResult[] = [er, clinic, pharm, ...(drive ? [drive] : [])];
  // 약국 위치 조회가 0건이면(국립중앙의료원 쪽 문제) 카카오 장소로 가까운 약국만 보여 주고 영업 여부는 모른다고 밝힌다
  let pharmLine: Line, pharmSpeech = "";
  const pharms = P.parseDuty(pharm.text).filter(p => p.open);
  if (pharms.length) {
    const p = pharms[0];
    pharmLine = { t: `약국 ${p.name} ${p.km}km · ${p.status}`, tone: "ok" };
    pharmSpeech = `해열제는 ${p.name}이 ${p.status} 열어요.`;
  } else if (/약국이 없어요/.test(pharm.text) || failed(pharm)) {
    const near = await callTool("nearby_places", { near: HERE.name, query: "약국" });
    rs.push(near);
    const n = P.parsePlaces(near.text)[0];
    pharmLine = { t: n ? "약국 영업정보 조회 안 됨(공공 API)" : "약국 조회 안 됨", tone: "warn" };
    pharmSpeech = "";
  } else {
    pharmLine = { t: "지금 문 연 약국 못 찾음", tone: "warn" };
    pharmSpeech = "";
  }
  const kidsFailed = failed(clinic);
  const kids = kidsFailed ? [] : P.parseDuty(clinic.text).filter(c => c.open && /소아|아동|어린이|키즈/.test(c.name));
  const lines: Line[] = [];
  let speech = "";
  if (failed(er) || !ers.length) {
    lines.push({ t: "응급실 조회 실패", tone: "bad" });
    // 위급 기준(119)을 먼저, 소아과는 그 증상이 없을 때의 길로
    speech = "응급실 정보를 지금 못 받았어요. 숨이 차거나 축 처지면 바로 119예요." + (kids.length ? ` 그게 아니면 ${kids[0].name}부터 가 보세요, ${kids[0].status} 해요.` : "");
  } else {
    const r = drive ? P.parseRoute(drive.text) : null;
    if (pick) {
      lines.push({ t: `① 응급실 ${shortName(pick.name)} ${r?.min ? `차 ${r.min}분` : `${pick.km}km`} · 자리 ${pick.left}`, tone: "big" });
      if (pick.kid === "limited") lines.push({ t: `  일부 제한: ${pick.kidNote}`, tone: "warn" });
      // 안경 카드는 7줄까지라 경고는 전화 줄에 합친다(약국 줄이 밀려나지 않게)
      lines.push(unsure ? { t: `  ☎ ${pick.tel} · 전화 먼저(${pick.stale ? "병상 입력 오래됨" : "소아 제한 안내 미확인"})`, tone: "warn" } : { t: `  ☎ ${pick.tel} · 가기 전 전화`, tone: "dim" });
    }
    for (const e of ers.filter(e => e !== pick && e.kid !== "ok" && e.kid !== "unknown").slice(0, 2))
      lines.push({ t: `${shortName(e.name)} ${e.kid === "no" ? "소아 응급 불가" : "소아 일부 제한"}`, tone: e.kid === "no" ? "bad" : "warn" });
    const no = ers.filter(e => e.kid === "no");
    // 순서: 문 연 소아과가 있으면 거기부터, 없으면 소아를 안 막은 가까운 응급실
    const how = pick ? `${r?.min ? `차로 ${r.min}분` : `${pick.km}킬로`}, 자리 ${pick.left}개예요` : "";
    const noKids = kidsFailed ? "소아과 정보는 지금 못 받았어요." : "문 연 소아과가 없어요.";
    if (kids.length) speech = `119까지 아니면 ${kids[0].name}부터 가 보세요, ${kids[0].status} 해요.` + (pick ? ` 응급실은 ${shortName(pick.name)}이 ${how}.` : "");
    else if (pick && unsure) speech = `${noKids} 가까운 응급실은 ${shortName(pick.name)}이에요, ${how}. 다만 아이 진료가 되는지 확인이 안 돼서 가기 전에 전화부터 해 보세요.`;
    else speech = pick ? `${noKids} 119까지 아니면 ${shortName(pick.name)} 응급실부터 가 보세요, ${how}.` : `${noKids} 자리 있는 응급실도 못 찾았어요.`;
    // 추천한 곳에 소아 일부 제한이 있으면 말로도 알린다(열성 경련은 열 나는 아이에게 흔한 경우라 따로)
    if (pick && pick.kid === "limited") {
      const kidNotes = pick.notes.filter(n => /소아|영유아|신생아/.test(n)).join(" ");
      // 「경련 … 불가」가 분명할 때만(「열성 경련은 수용 가능」 같은 문구는 아님)
      const noSeizure = /경련[^/]*(불가|못|안 ?됨)/.test(kidNotes) && !/경련[^/,]*가능/.test(kidNotes);
      speech += noSeizure ? ` 다만 ${shortName(pick.name)}은 경련 환자를 못 받아요, 경련하면 바로 119예요.` : ` ${shortName(pick.name)}은 아이 진료 일부가 제한돼 있어서 가기 전에 전화해 보세요.`;
    }
    if (no.length) speech += ` ${shortName(no[0].name)}은 지금 소아 응급이 안 된대요.`;
  }
  // 문 연 소아과가 있으면 말(「소아과부터」)과 같게 카드도 소아과를 ①, 응급실을 ②로 둔다
  if (kids.length) {
    const er1 = lines.findIndex(l => l.t.startsWith("① 응급실"));
    // 응급실은 순서만 내린다(소아 미확인·제한 경고와 어긋나지 않게 긍정 표시는 붙이지 않음)
    if (er1 >= 0) lines[er1] = { t: lines[er1].t.replace("① 응급실", "② 응급실") };
    lines.unshift({ t: `① 소아과 ${kids[0].name} · ${kids[0].status}`, tone: "big" });
  } else lines.push(kidsFailed ? { t: "② 소아과 조회 실패", tone: "bad" } : { t: "② 지금 연 소아과 없음(신고 기준)", tone: "dim" });
  lines.push({ ...pharmLine, t: `③ ${pharmLine.t}` });
  speech += ` ${pharmSpeech} 숨이 차거나 축 처지면 바로 119예요.`;
  return { speech: speech.replace(/\s+/g, " ").trim(), card: { kind: "kid_fever", title: `아이 열 · 지금 갈 곳 (${hhmm()})`, lines,
    foot: "위급하면 119 · 의료 판단 아님 · 가기 전 전화", source: ["국립중앙의료원 응급실·병의원·약국", "카카오내비"], at: hhmm() }, tools: used(rs), raw: rawOf(rs) };
}

async function pharmacyOnly(label = ""): Promise<Omit<Answer, "intent" | "path">> {
  const pharm = await callTool("pharmacies", { lat: HERE.lat, lng: HERE.lng });
  const rs = [pharm];
  const open = P.parseDuty(pharm.text).filter(p => p.open).slice(0, 3);
  const lines: Line[] = [];
  let speech: string;
  if (open.length) {
    open.forEach((p, i) => lines.push({ t: `${i + 1}. ${p.name} ${p.km}km · ${p.status}`, tone: i ? undefined : "big" }));
    speech = `${label}지금 문 연 약국은 ${open[0].name}, ${open[0].km}킬로, ${open[0].status} 열어요. 가기 전에 전화해 보세요.`;
  } else {
    const near = await callTool("nearby_places", { near: HERE.name, query: "약국" });
    rs.push(near);
    const n = P.parsePlaces(near.text).slice(0, 2);
    lines.push({ t: "약국 영업정보 조회 실패(공공 API 0건)", tone: "bad" });
    n.forEach(x => lines.push({ t: `${x.name} ${x.km}km · 영업 모름`, tone: "dim" }));
    speech = `${label}문 연 약국 정보가 지금 공공 조회에서 안 나와요. 가까운 약국은 ${n[0]?.name ?? "못 찾았어요"}인데, 열었는지는 전화로 확인하세요.`;
  }
  return { speech, card: { kind: "pharmacy", title: `지금 문 연 약국 (${hhmm()})`, lines, foot: "기관 신고 시간 기준 · 가기 전 전화",
    source: ["국립중앙의료원 약국"], at: hhmm() }, tools: used(rs), raw: rawOf(rs) };
}

async function erOnly(): Promise<Omit<Answer, "intent" | "path">> {
  const er = await callTool("emergency_rooms", { lat: HERE.lat, lng: HERE.lng });
  const ers = P.parseEr(er.text).slice(0, 4);
  const lines: Line[] = ers.map(e => ({ t: `${shortName(e.name)} ${e.km}km · ${e.left === null ? "자리 모름" : e.full ? "꽉 참" : `자리 ${e.left}`}${e.kid === "no" ? " · 소아✕" : e.kid === "limited" ? " · 소아△" : ""}`,
    tone: e.full ? "bad" : e.kid === "no" ? "warn" : undefined }));
  const speech = ers.length ? `가까운 응급실은 ${shortName(ers[0].name)}, ${ers[0].km}킬로, ${ers[0].left === null ? "자리 정보는 없어요" : `자리 ${ers[0].left}개예요`}. 위급하면 119가 먼저예요.`
    : "응급실 정보를 지금 못 받았어요. 위급하면 119에 전화하세요.";
  return { speech, card: { kind: "er", title: `응급실 실시간 (${hhmm()})`, lines: lines.length ? lines : [{ t: "응급실 조회 실패", tone: "bad" }],
    foot: "병원 입력 병상 · 위급하면 119", source: ["국립중앙의료원 응급실"], at: hhmm() }, tools: used([er]), raw: rawOf([er]) };
}

async function clinicOnly(dept: string): Promise<Omit<Answer, "intent" | "path">> {
  const r = await callTool("clinics", dept ? { lat: HERE.lat, lng: HERE.lng, dept } : { lat: HERE.lat, lng: HERE.lng });
  const all = failed(r) ? [] : P.parseDuty(r.text);
  const open = all.filter(c => c.open).slice(0, 3);
  // 진료 시간을 모르는 곳만 있거나 일부 목록을 못 받았으면 「없음」이 아니라 「확인 못 함」
  const unknown = !open.length && (all.some(c => c.unknown) || /받지 못|확인하지 못/.test(r.text));
  const eun = ((what: string) => (((what.charCodeAt(what.length - 1) - 0xac00) % 28) ? "은" : "는"));
  const what = dept || "병의원";
  const lines: Line[] = failed(r) ? [{ t: `${what} 조회 실패`, tone: "bad" }] : open.length ? open.map((c, i) => ({ t: `${i + 1}. ${c.name} ${c.km}km · ${c.status}`, tone: i ? undefined : "big" })) : unknown ? [{ t: `문 연 ${what} 확인 못 함(진료 시간 자료 부족)`, tone: "warn" }] : [{ t: `지금 연 ${what} 없음(신고 기준)`, tone: "dim" }];
  const speech = failed(r) ? `${what} 정보를 지금 못 받았어요.` : unknown ? `지금 문 연 ${what}${eun(what)} 자료가 모자라 확인을 못 했어요. 전화로 확인해 보세요.` : open.length ? `지금 문 연 ${what}${((what.charCodeAt(what.length - 1) - 0xac00) % 28) ? "은" : "는"} ${open[0].name}, ${open[0].km}킬로, ${open[0].status} 해요. 가기 전에 전화해 보세요.` : `지금 문 연 ${what}${((what.charCodeAt(what.length - 1) - 0xac00) % 28) ? "을" : "를"} 못 찾았어요. 급하면 응급실이나 119예요.`;
  return { speech, card: { kind: "clinic", title: `지금 연 ${what} (${hhmm()})`, lines, foot: "기관 신고 시간 기준 · 가기 전 전화", source: ["국립중앙의료원 병의원"], at: hhmm() }, tools: used([r]), raw: rawOf([r]) };
}

async function commute(): Promise<Omit<Answer, "intent" | "path">> {
  const rs = await Promise.all([callTool("weather_now", {}), callTool("weather_forecast", {}), callTool("air_quality", {}), callTool("subway_times", { station: HOME_STATION })]);
  const [now, fc, air, sub] = rs;
  const w = P.parseWeatherNow(now.text), f = P.parseForecastToday(fc.text, mmdd()), a = P.parseAir(air.text), trains = P.parseSubway(sub.text);
  const lines: Line[] = [];
  let speech = "";
  if (w.temp !== null) {
    lines.push({ t: `지금 ${w.temp}℃${f.hi !== null ? ` → 낮 최고 ${f.hi}℃` : ""}${f.sky ? ` · ${f.sky}` : ""}`, tone: "big" });
    speech += `지금 ${Math.round(w.temp)}도${f.hi !== null ? `, 낮에는 ${Math.round(f.hi)}도까지 올라요` : ""}. `;
  } else lines.push({ t: "날씨 조회 실패", tone: "bad" });
  const umbrella = f.pop !== null && (f.pop >= 60 || f.rainHours > 0);
  if (f.found) {
    lines.push(umbrella ? { t: `☂ 우산 챙기기 · ${f.rainFrom === null ? "비 예보" : f.rainFrom === f.rainTo ? `${f.rainFrom}시쯤 비` : `${f.rainFrom}~${f.rainTo}시 비`} (${f.pop}%)`, tone: "warn" } : { t: `우산 필요 없음 (강수 ${f.pop ?? "?"}%)`, tone: "ok" });
    speech += umbrella ? `${f.rainFrom !== null ? `${f.rainFrom}시쯤 비 예보가 있어서` : "비 소식이 있어서"} 우산 챙기세요. ` : "우산은 필요 없어요. ";
  }
  if (a) lines.push({ t: `미세 ${a.g10}(${a.pm10}) · 초미세 ${a.g25}(${a.pm25})`, tone: a.g10 === "나쁨" || a.g25 === "나쁨" ? "warn" : undefined });
  if (a && (a.g10 !== "좋음" || a.g25 !== "좋음")) speech += a.g25 === "나쁨" || a.g10 === "나쁨" ? "미세먼지가 나빠서 마스크 챙기세요. " : "";
  if (trains.length) {
    for (const t of trains.slice(0, 2)) lines.push({ t: `${HOME_STATION}역 ${t.line}호선 ${t.dir}행 ${t.next.length ? `다음 ${t.next.slice(0, 2).map(n => n.t + (n.to ? `(${n.to}행)` : "")).join(", ")}` : `첫차 ${t.first}`}`, tone: undefined });
    const t = trains[0];
    speech += t.next.length ? `${HOME_STATION}역 ${t.dir} 방면 다음 열차는 ${say(t.next[0].t)}${t.next[0].to ? ` ${t.next[0].to}행` : ""}이에요.` : `지하철은 끊겼고, ${HOME_STATION}역 ${t.dir} 방면 첫차가 ${say(t.first)}이에요.`;
  } else lines.push({ t: "지하철 시간표 조회 실패", tone: "bad" });
  return { speech: speech.trim(), card: { kind: "commute", title: `출근 준비 · 대구 (${hhmm()})`, lines, foot: "기상청 · 에어코리아 · 대구교통공사 시간표",
    source: ["기상청", "에어코리아", "대구교통공사"], at: hhmm() }, tools: used(rs), raw: rawOf(rs) };
}

const KTX = /KTX|SRT/;
async function train(from: string, to: string, lead = "", day = "", arrive = false): Promise<Omit<Answer, "intent" | "path">> {
  const plus = day === "1" || day === "2" ? +day : 0;
  const date = plus ? new Date(Date.now() + 9 * 3600e3 + plus * 864e5).toISOString().slice(0, 10).replace(/-/g, "") : "";
  const args = date ? { from, to, date } : { from, to };
  let r = await callTool("trains", args);
  // 국토교통부 API가 가끔 「오류 99」를 낸다: 한 번만 다시 묻는다
  if (failed(r)) { await new Promise(ok => setTimeout(ok, 400)); r = await callTool("trains", args); }
  // 오늘 대구 역으로 오는 구간은 도구가 「아직 도착 안 한 편」으로 거르므로, 이미 출발한 편을 여기서 뺀다
  const list = P.parseTrains(r.text).filter(t => plus || (arrive ? t.arr >= hhmm() : !/^(동대구|서대구|대구)$/.test(to) || t.dep >= hhmm()));
  const when = plus === 2 ? "모레 " : plus === 1 ? "내일 " : "";
  const fast = list.filter(t => KTX.test(t.name));
  const show = (fast.length ? fast : list).slice(0, 4);
  const lines: Line[] = show.map((t, i) => ({ t: `${t.dep} → ${t.arr}  ${t.name.replace(/\(.*?\)/g, "")}`, tone: i ? undefined : "big" }));
  let speech: string;
  if (failed(r)) { speech = "열차 시간표를 지금 못 받았어요."; lines.push({ t: "열차 조회 실패", tone: "bad" }); }
  else if (!show.length) speech = `${when || "오늘 "}${from}에서 ${to} 가는 ${plus ? "" : "남은 "}열차가 없어요.`;
  else speech = `${lead}${when}${from}에서 ${to} 가는 ${plus ? "첫" : "다음"} ${KTX.test(show[0].name) ? "KTX" : "열차"}는 ${say(show[0].dep)} 출발, ${say(show[0].arr)} 도착이에요.` +
    (show[1] ? (arrive ? ` 그다음은 ${say(show[1].arr)} 도착이에요.` : ` 그다음은 ${say(show[1].dep)}이에요.`) : "");
  if (day === "?") { lines.unshift({ t: "날짜는 내일·모레만 알아들어요 · 아래는 오늘", tone: "warn" }); speech = `날짜는 내일이나 모레만 알아들어요. 오늘 기준으로 말할게요. ${speech}`; }
  return { speech, card: { kind: "train", title: `${when}${from} → ${to} ${plus ? "열차" : "다음 열차"}`, lines, foot: "국토교통부 시간표(계획) · 지연 미반영 · 예매는 코레일톡",
    source: ["국토교통부 열차 시간표"], at: hhmm() }, tools: used([r]), raw: rawOf([r]) };
}

async function flight(to: string): Promise<Omit<Answer, "intent" | "path">> {
  const r = await callTool("flights", { direction: "departure" });
  const all = P.parseFlights(r.text);
  const dest = to ? all.filter(f => f.dest.includes(to)) : all;
  // 도구는 30분 전 편까지 주므로: 결항, 이미 출발, 바뀐 시각(없으면 예정 시각)이 지난 편을 뺀다
  const at = (f: ReturnType<typeof P.parseFlights>[number]) => (/(\d\d:\d\d)/.exec(f.change) || [])[1] || f.sched;
  const cancelled = dest.filter(f => /결항/.test(f.status));
  const list = dest.filter(f => !/결항/.test(f.status) && !/^출발/.test(f.status) && (at(f) >= hhmm() || (/지연/.test(f.status) && !/\d\d:\d\d/.test(f.change))));
  const show = list.slice(0, 4);
  const lines: Line[] = show.map((f, i) => ({ t: `${f.sched}${f.change ? `→${f.change}` : ""} ${f.flight.replace(/^트리니티항공/, "트리니티")} ${to ? "" : f.dest}`.trim(), tone: /지연/.test(f.raw) ? "warn" : i ? undefined : "big" }));
  if (cancelled.length) lines.push({ t: `결항 ${cancelled.length}편 (${cancelled.slice(0, 2).map(f => f.sched).join(", ")})`, tone: "bad" });
  let speech: string;
  if (failed(r)) speech = "대구공항 운항 정보를 지금 못 받았어요.";
  else if (!show.length) speech = `오늘 대구공항에서 ${to || ""} 가는 남은 편이 없어요.`;
  else speech = `오늘 대구공항에서 ${to ? `${to} 가는` : "출발하는"} 다음 편은 ${say(show[0].sched)} ${show[0].flight.split(" ")[0]}이에요.` +
    (/지연/.test(show[0].status) ? (/\d\d:\d\d/.test(show[0].change) ? ` ${say(at(show[0]))}으로 늦어졌어요.` : " 지연이라 출발 시각은 아직 안 나왔어요.") : "") +
    (list.length > 1 ? ` 오늘 남은 편은 ${list.length}개예요.` : "") + (cancelled.length ? ` 결항이 ${cancelled.length}편 있어요.` : "");
  return { speech, card: { kind: "flight", title: `대구공항 출발${to ? ` · ${to}` : ""} (남은 ${list.length}편)`, lines: lines.length ? lines : [{ t: "남은 편 없음", tone: "dim" }],
    foot: "한국공항공사 실시간 운항", source: ["한국공항공사"], at: hhmm() }, tools: used([r]), raw: rawOf([r]) };
}

async function drive(dest: string): Promise<Omit<Answer, "intent" | "path">> {
  const target = !dest || dest === "회사" ? WORK : { name: dest, lat: NaN, lng: NaN };
  const r = await callTool("route_time", { origin: HERE.name, destination: target.name });
  const x = P.parseRoute(r.text);
  const lines: Line[] = [];
  let speech: string;
  if (x.min === null) { lines.push({ t: "길찾기 실패", tone: "bad" }); speech = `${target.name}까지 길을 지금 못 찾았어요.`; }
  else {
    lines.push({ t: `${target.name}까지 ${x.min}분 · ${x.km}km`, tone: "big" });
    if (x.jam.length) x.jam.slice(0, 3).forEach(j => lines.push({ t: `· ${j}`, tone: /정체/.test(j) ? "bad" : "warn" }));
    else lines.push({ t: "막히는 구간 없음", tone: "ok" });
    speech = `${target.name}까지 지금 ${x.min}분이에요. ` + (x.jam.length ? `${x.jam[0].replace(/ [\d.]+km$/, "")}이 있어요. ` : "막히는 데 없어요. ") + "안내 띄워 둘게요.";
  }
  // 실기기: 폰의 카카오맵 앱 길찾기 주소(카카오맵 URL Scheme). 시뮬레이터에서는 카드로만 보여 준다
  const hasXY = Number.isFinite(target.lat);
  const link = hasXY ? { label: "카카오맵 길안내 시작(폰)", app: `kakaomap://route?sp=${HERE.lat},${HERE.lng}&ep=${target.lat},${target.lng}&by=CAR`,
    url: `https://map.kakao.com/link/to/${encodeURIComponent(target.name)},${target.lat},${target.lng}` } : undefined;
  return { speech, card: { kind: "drive", title: `차 출발 전 · ${HERE.name} → ${target.name}`, lines, link, foot: "카카오내비 실시간 소요시간",
    source: ["카카오내비"], at: hhmm() }, tools: used([r]), raw: rawOf([r]) };
}

// ---- 바깥에서 부르는 곳 ---------------------------------------------------------------
export async function answer(q: string): Promise<Answer> {
  const fast = fastIntent(q);
  let intent = fast?.intent, slots = fast?.slots || {}, path: Answer["path"] = "fast", llmMs: number | undefined, other = "";
  if (!fast) {
    const r = await route(q);
    llmMs = r.out.totalMs;
    path = "llm";
    intent = r.parsed?.intent || "other";
    slots = { dest: r.parsed?.dest || "", from: r.parsed?.from || "동대구", to: r.parsed?.to || "", dept: r.parsed?.dept || "" };
    other = r.parsed?.reply || (r.parsed ? "" : "잘 못 알아들었어요. 약국, 응급실, 기차, 날씨, 길 막힘을 물어봐 주세요.");
  }
  let a: Omit<Answer, "intent" | "path">;
  switch (intent) {
    case "kid_fever": a = await kidFever(); break;
    case "pharmacy": a = await pharmacyOnly(); break;
    case "er": a = await erOnly(); break;
    case "clinic": a = /소아|아이|아기/.test(slots.dept || "") ? await kidFever() : await clinicOnly(slots.dept || ""); break;
    case "commute": a = await commute(); break;
    case "train": a = await train(slots.from || "동대구", slots.to || "서울", "", slots.day || "", slots.arrive === "1"); break;
    case "flight": a = await flight(slots.to || ""); break;
    case "drive": a = await drive(slots.dest || "회사"); break;
    default:
      a = { speech: other || "그건 제가 아직 못 해요. 약국, 응급실, 기차, 날씨, 길 막힘을 물어봐 주세요.",
        card: { kind: "other", title: "도시 비서", lines: [{ t: other.slice(0, 60) || "약국 · 응급실 · 기차 · 날씨 · 길" }], source: ["Claude(라우터)"], at: hhmm() }, tools: [], raw: {} };
  }
  return { ...a, intent: intent || "other", path, llmMs };
}

// 카메라 사진에서 읽은 글자로 이어 가기
export async function fromPhoto(ocr: string[], ocrFailed = false): Promise<Answer & { seen: string }> {
  const text = ocr.join(" ");
  let a: Omit<Answer, "intent" | "path">, intent: string, seen: string;
  if (/해열|시럽|아세트아미노펜|이부프로펜|처방|정제|캡슐|\d+\s*mg|감기약|약품/i.test(text)) {
    seen = ocr.find(l => /해열|시럽|약/.test(l)) || ocr[0];
    intent = "photo_medicine";
    a = await pharmacyOnly(`${seen}${/[가-힣]$/.test(seen) ? "" : ""}, 약 상자로 보여요. `);
    a.card.title = `사진: ${seen} → 문 연 약국`;
    a.card.foot = "먹는 양은 설명서·약사 확인 · 가기 전 전화";
  } else if (/역|KTX|SRT|타는 ?곳|승차권|Station/i.test(text)) {
    const st = (/([가-힣]{1,6})역/.exec(text) || [])[1] || "동대구";
    seen = `${st}역 표지판`;
    intent = "photo_station";
    a = await train(st, st === "서울" ? "동대구" : "서울", `${st}역이네요. `);
    a.card.title = `사진: ${st}역 → ${st === "서울" ? "동대구" : "서울"} 다음 열차`;
  } else if (ocr.length) {
    seen = ocr.slice().sort((x, y) => y.length - x.length)[0].slice(0, 30);
    intent = "photo_place";
    a = await drive(seen);
    a.card.title = `사진: ${seen} → 가는 시간`;
  } else if (ocrFailed) {
    seen = "글자 읽기 실패";
    intent = "photo_error";
    a = { speech: "사진 글자 읽기 도구가 지금 안 돼요.", card: { kind: "photo", title: "사진: 글자 읽기 실패", lines: [{ t: "글자 읽기 도구 오류(서버)", tone: "bad" }], source: [], at: hhmm() }, tools: [], raw: {} };
  } else {
    seen = "글자 없음";
    intent = "photo_none";
    a = { speech: "사진에서 읽을 글자를 못 찾았어요.", card: { kind: "photo", title: "사진: 읽을 글자 없음", lines: [{ t: "약 상자·표지판·간판을 비춰 주세요", tone: "dim" }], source: ["맥 Vision 글자 읽기"], at: hhmm() }, tools: [], raw: {} };
  }
  a.card.source = ["맥 Vision 글자 읽기(기기 안)", ...a.card.source];
  return { ...a, intent, path: "fast", seen };
}
