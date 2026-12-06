// 도시 조회 도구가 돌려준 글을 안경 카드에 쓸 조각으로 나눈다.
// 글 꼴이 바뀌면 조각이 비게 되고, 그때 카드는 「읽지 못함」으로 보인다(지어 채우지 않음).

export type Er = { name: string; kind: string; km: number; left: number | null; total: number | null; full: boolean; when: string; tel: string;
  notes: string[]; hidden: number; kid: "no" | "limited" | "ok" | "unknown"; kidNote: string; stale: boolean };
export type Duty = { name: string; kind: string; km: number; open: boolean; unknown: boolean; status: string; tel: string; addr: string };

const num = (s: string) => Number(String(s).replace(/[^\d.]/g, ""));

export function parseEr(text: string): Er[] {
  const out: Er[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.startsWith("- ")) continue;
    const parts = l.slice(2).split(" · ");
    if (parts.length < 3) continue;
    const nm = /^(.*?)(?:\(([^()]*)\))?$/.exec(parts[0])!;
    const seat = parts[2];
    const m = /남은 자리 (\d+)(?:\/(\d+))?/.exec(seat);
    const full = /꽉 참/.test(seat);
    const when = (/\(([^)]*입력[^)]*)\)/.exec(seat) || [])[1] || "";
    const tel = (parts.find(p => /^응급실 \d/.test(p)) || "").replace(/^응급실 /, "");
    let notes: string[] = [], hidden = 0;
    const nx = lines[i + 1] || "";
    if (nx.trim().startsWith("안내:")) {
      const body = nx.trim().replace(/^안내:\s*/, "");
      const h = /\(안내 (\d+)건 더 있음[^)]*\)\s*$/.exec(body);
      hidden = h ? +h[1] : 0;
      notes = body.replace(/\s*\(안내 \d+건 더 있음[^)]*\)\s*$/, "").split(" / ").map(s => s.trim()).filter(Boolean);
    }
    out.push({ name: nm[1].trim(), kind: nm[2] || "", km: num(parts[1]), left: m ? +m[1] : full ? 0 : null, total: m && m[2] ? +m[2] : null,
      full, when, tel, notes, hidden, kid: kidStatus(notes, hidden), kidNote: kidNoteOf(notes), stale: /전이라 지금과 다를 수 있음/.test(seat) });
  }
  return out;
}

// 응급실 안내에서 소아 관련 제한을 읽는다.
// - 소아청소년과 의료진 부재·응급진료 불가 → no
// - 소아 일부 질환만 불가 → limited
// - 보이는 안내에 소아 제한이 없지만 못 본 안내가 남음 → unknown
export function kidStatus(notes: string[], hidden: number): Er["kid"] {
  const kidNotes = notes.filter(n => /소아|영유아|신생아/.test(n) && /불가|불가능|어려|제한|안 ?됨/.test(n));
  // 범위 칸은 「[소아청소년과·소아응급]」처럼 여러 분류를 ·로 묶어 올 수 있다
  const kidScope = (n: string) => ((/^\[([^\]]+)\]/.exec(n) || [])[1] || "").split(/[·,]/).some(x => /^(소아청소년과|소아응급(의학)?(과)?|소아)$/.test(x.trim()));
  // 「전체 불가」는 범위가 소아 일반뿐이고 본문이 특정 연령·질환·처치에 한정되지 않을 때만. 나머지는 「일부 제한」
  const onlyKid = (n: string) => { const sc = ((/^\[([^\]]+)\]/.exec(n) || [])[1] || "").split(/[·,]/).map(x => x.trim()).filter(Boolean); return sc.length > 0 && sc.every(x => /^(소아청소년과|소아응급(의학)?(과)?|소아)$/.test(x)); };
  // 「(신생아 포함)」처럼 대상을 넓히는 괄호는 한정 표현으로 보지 않는다
  const narrow = (n: string) => /(장중첩|경련|정신|중환자|수술|시술|혈관|내시경|미숙아|신생아|영아|투석|화상)/.test(n.replace(/\([^)]*포함[^)]*\)/g, ""));
  if (kidNotes.some(n => kidScope(n) && onlyKid(n) && /(의료진 부재|응급진료 ?불가|진료 ?불가)/.test(n) && !narrow(n))) return "no";
  if (kidNotes.length) return "limited";
  return hidden > 0 ? "unknown" : "ok";
}

// 소아 관련 안내의 범위(대괄호 첫 칸) 한 줄
export function kidNoteOf(notes: string[]) {
  const n = notes.find(n => /소아|영유아|신생아/.test(n) && /불가|불가능|어려|제한/.test(n));
  if (!n) return "";
  const scope = (/^\[([^\]]+)\]/.exec(n) || [])[1] || "";
  const body = n.replace(/^(\[[^\]]+\]\s*)+/, "");
  return (scope && !/^(소아청소년과|소아응급)([·,]|$)/.test(scope) ? scope : body).slice(0, 22);
}

export function parseDuty(text: string): Duty[] {
  return text.split("\n").filter(l => l.startsWith("- ")).map(l => {
    const parts = l.slice(2).split(" · ");
    const nm = /^(.*?)(?:\(([^()]*)\))?$/.exec(parts[0])!;
    const status = parts[2] || "";
    const tel = parts.find(p => /^0\d{1,3}-\d{3,4}-\d{4}$/.test(p.trim())) || "";
    return { name: nm[1].trim(), kind: nm[2] || "", km: num(parts[1] || ""), open: status.startsWith("지금 엶"), unknown: status.startsWith("영업 여부 모름"),
      status: (/\((.*)\)$/.exec(status) || [])[1] || status, tel, addr: parts[parts.length - 1] || "" };
  });
}

export function parsePlaces(text: string) {
  return text.split("\n").filter(l => l.startsWith("- ")).map(l => {
    const p = l.slice(2).split(" · ");
    return { name: p[0], km: num(p[1] || ""), addr: p[2] || "", tel: (p[3] || "").replace(/\s*\(.*$/, "") };
  });
}

export function parseTrains(text: string) {
  return text.split("\n").map(l => /^- (\d\d:\d\d) 출발 → (\d\d:\d\d) 도착 (.+)$/.exec(l)).filter(Boolean)
    .map(m => ({ dep: m![1], arr: m![2], name: m![3].trim() }));
}

export function parseFlights(text: string) {
  return text.split("\n").filter(l => l.startsWith("- ")).map(l => {
    const p = l.slice(2).split(" · ").map(s => s.trim());
    const t = /^(\d\d:\d\d) 예정(?: → (.*))?$/.exec(p[0] || "");
    return { sched: t ? t[1] : p[0], change: t && t[2] && t[2].trim() !== "-" ? t[2].trim() : "", status: t && t[2] ? t[2].replace(/^[\d:\s-]+/, "").trim() : "", flight: p[1] || "", dest: (p[2] || "").replace(/^도착지\s*/, ""), raw: l };
  });
}

export function parseRoute(text: string) {
  const m = /예상 (\d+)분, ([\d.]+)km/.exec(text);
  const jam = (/막히는 곳: (.+)/.exec(text) || [])[1] || "";
  const to = (/→ (.+)\n/.exec(text) || [])[1] || "";
  return { min: m ? +m[1] : null, km: m ? +m[2] : null, jam: jam ? jam.split(", ").map(s => s.trim()) : [], to: to.trim() };
}

export function parseWeatherNow(text: string) {
  const t = /기온 ([-\d.]+)℃/.exec(text);
  const rain = /강수형태 ([^,]+)/.exec(text);
  const next = (/앞으로 6시간: (.+)/.exec(text) || [])[1] || "";
  return { temp: t ? +t[1] : null, rainNow: rain ? rain[1].trim() : "", next };
}

// 단기예보에서 오늘(첫 줄) 하루 요약
export function parseForecastToday(text: string, mmdd: string) {
  const line = text.split("\n").find(l => l.startsWith(`${mmdd}:`)) || "";
  const lo = /최저 ([-\d.]+)℃/.exec(line), hi = /최고 ([-\d.]+)℃/.exec(line);
  const pop = /강수확률 최대 (\d+)%/.exec(line);
  const span = /예보 (\d+)시간\((\d+)시~(\d+)시 사이\)/.exec(line);
  const sky = (/낮 ([^,]+)/.exec(line) || [])[1] || "";
  return { found: !!line, lo: lo ? +lo[1] : null, hi: hi ? +hi[1] : null, pop: pop ? +pop[1] : null,
    rainFrom: span ? +span[2] : null, rainTo: span ? +span[3] : null, rainHours: span ? +span[1] : 0, sky: sky.trim() };
}

export function parseAir(text: string) {
  const m = /평균 미세먼지 (\d+)㎍\/㎥ · 초미세먼지 (\d+)㎍\/㎥/.exec(text);
  if (!m) return null;
  const pm10 = +m[1], pm25 = +m[2];
  // 환경부 예보 등급(좋음·보통·나쁨·매우나쁨)
  const g10 = pm10 <= 30 ? "좋음" : pm10 <= 80 ? "보통" : pm10 <= 150 ? "나쁨" : "매우나쁨";
  const g25 = pm25 <= 15 ? "좋음" : pm25 <= 35 ? "보통" : pm25 <= 75 ? "나쁨" : "매우나쁨";
  return { pm10, pm25, g10, g25 };
}

export function parseSubway(text: string) {
  return text.split("\n").map(l => /^- (\d)호선 (\S+) 방면: 첫차 (\d\d:\d\d), 막차 (\d\d:\d\d)([^·]*)(?:· 다음 열차 (.+))?$/.exec(l)).filter(Boolean)
    .map(m => ({ line: +m![1], dir: m![2], first: m![3], last: m![4], next: m![6] ? m![6].split(", ").map(s => { const x = /^(\d\d:\d\d)(?:\(([^)]*)행\))?/.exec(s.trim()); return { t: x ? x[1] : s.trim(), to: x?.[2] || "" }; }) : [] }));
}
