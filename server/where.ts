// 안경 기기 위치(12-03 밤, 사용자 의견: 「시뮬레이터에서 현재 위치를 적용했는데도 행사장 근처를 찾는 것 같은데?」)
// - 안경 앱이 기기 위치(위도·경도·정확도·잰 지 몇 초, 기기가 찾아 준 동네 이름)를 질문과 함께 보내고, 바뀔 때마다 /api/where로도 보낸다(앱 번호 cid마다).
//   통화(Agora) 질문은 위치를 실어 오지 못하니 cid로 마지막 위치를 찾는다.
// - 한국 땅 안이고 10분 안에 잰 위치만 「여기·근처」로 쓴다. 없거나 오래됐거나 바다 위·외국이면 CG_HERE(행사장·범어네거리)로 돌아간다.
// - 도구 묶음(행사장 모드에서 대구 전용 도구 숨김)은 CG_HERE 그대로 두고 좌표만 바꾼다(12-03).
// - 운영 기록에는 좌표를 소수 셋째 자리(약 100m)까지만 남긴다(사용자 위치라서). 두뇌·도구에는 넷째 자리까지 넘긴다.
import { MULTI, type Lang } from "./langs.ts";
import { HERE } from "./config.ts";

// pg: 앱의 위치 허락 세대(허락을 거둘 때마다 1씩). 거둔 세대보다 앞의 위치는 늦게 와도 쓰지 않는다
// t: 기기가 잰 시각(기기 시계, 같은 안경끼리만 견줌). 늦게 도착한 옛 위치가 새 위치를 덮지 않게 이것으로 순서를 본다(Codex 12-04 b회차)
export type Where = { lat: number; lng: number; acc?: number; label?: string; cc?: string; pg?: number; t?: number; takenAt: number };
export type Place =
  | { src: "device"; lat: number; lng: number; acc?: number; label: string; ageS: number }
  | { src: "here"; why: "none" | "stale" | "outside" | "bad" };

export const FRESH_MS = 10 * 60e3;
const store = new Map<string, Where>();

// 남한 땅(대략, 해안선을 조금 바깥으로 둘러 그린 다각형 + 제주·울릉·독도·백령 둘레 상자). [경도, 위도]
// 바다 한가운데·북한·일본·중국은 밖으로 나오게 그렸다. 해안 몇 km는 땅으로 볼 수 있다(근처 찾기에는 상관없음)
const MAINLAND: [number, number][] = [
  [126.40, 37.80], [126.70, 37.95], [127.10, 38.30], [127.80, 38.33], [128.35, 38.62],
  [128.95, 37.75], [129.12, 37.50], [129.20, 37.20], [129.45, 36.90], [129.45, 36.40], [129.62, 36.08],
  [129.52, 35.70], [129.47, 35.45], [129.20, 35.08], [128.70, 34.72], [127.90, 34.66], [127.75, 34.50],
  [127.40, 34.40], [126.75, 34.22], [126.45, 34.25], [126.05, 34.30], [126.00, 34.80], [126.25, 35.30],
  [126.40, 35.95], [126.40, 36.35], [126.05, 36.70], [126.30, 37.05], [126.40, 37.40], [126.10, 37.70],
];
const JEJU: [number, number][] = [[126.12, 33.20], [126.30, 33.13], [126.88, 33.24], [127.00, 33.45], [126.75, 33.60], [126.32, 33.50], [126.12, 33.36]];
const BOXES = [
  { lng: [130.76, 130.96], lat: [37.42, 37.57] }, // 울릉도
  { lng: [131.84, 131.89], lat: [37.22, 37.26] }, // 독도
  { lng: [124.58, 124.78], lat: [37.84, 38.02] }, // 백령·대청
  { lng: [124.70, 124.80], lat: [37.74, 37.80] }, // 소청도(Codex 12-04 d회차: 동단 37.779, 124.772가 밖으로)
  { lng: [125.90, 126.40], lat: [34.40, 35.10] }, // 신안 섬들
  { lng: [125.05, 125.50], lat: [34.00, 34.75] }, // 흑산·홍도·가거도
  { lng: [126.92, 126.99], lat: [33.48, 33.53] }, // 우도
  { lng: [126.14, 126.29], lat: [33.10, 33.18] }, // 가파도·마라도
  { lng: [126.27, 126.38], lat: [33.92, 33.98] }, // 추자도
  { lng: [127.28, 127.34], lat: [34.00, 34.05] }, // 거문도
  { lng: [125.62, 125.75], lat: [37.62, 37.70] }, // 연평도
  { lng: [125.95, 126.45], lat: [37.05, 37.45] }, // 덕적·자월·영흥(옹진)
  { lng: [126.00, 126.45], lat: [36.10, 36.45] }, // 외연도·삽시도(보령)
  { lng: [126.30, 126.55], lat: [35.75, 35.90] }, // 고군산(선유도)
  { lng: [126.40, 127.10], lat: [34.05, 34.32] }, // 보길·청산·노화(완도)
  { lng: [127.20, 127.95], lat: [34.20, 34.55] }, // 금오·손죽(여수·고흥)
  { lng: [127.90, 128.75], lat: [34.50, 34.75] }, // 욕지·사량·매물(통영)
  // 동해안(Codex w회차: 삼척해수욕장·울진 죽변항이 본토 경계 밖). 해안선이 북쪽으로 갈수록 서쪽으로 휘어서 위도마다 바닷가 몇 km만(Codex y회차: 한 띠로 그리면 속초 동쪽 70km 바다도 땅)
  { lng: [128.88, 129.08], lat: [37.60, 37.85] }, // 강릉 경포~정동진
  { lng: [129.00, 129.25], lat: [37.30, 37.60] }, // 동해·삼척
  { lng: [129.15, 129.48], lat: [36.90, 37.30] }, // 삼척 임원~울진 죽변
  { lng: [129.30, 129.50], lat: [36.40, 36.90] }, // 울진 후포~영덕
  { lng: [129.30, 129.60], lat: [35.95, 36.12] }, // 호미곶·구룡포(포항)
  // 강화 서쪽 섬(Codex v회차: 교동도 대룡시장이 국외로). 북쪽은 한강 하구 건너 북한 연백이라 37.805에서 끊는다
  { lng: [126.18, 126.34], lat: [37.74, 37.805] }, // 교동도
  { lng: [126.30, 126.42], lat: [37.62, 37.73] }, // 석모도
  { lng: [126.17, 126.30], lat: [37.59, 37.70] }, // 볼음·주문·아차도
];
function inPoly(lng: number, lat: number, poly: [number, number][]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function inKorea(lat: number, lng: number) {
  return inPoly(lng, lat, MAINLAND) || inPoly(lng, lat, JEJU) || BOXES.some(b => lng >= b.lng[0] && lng <= b.lng[1] && lat >= b.lat[0] && lat <= b.lat[1]);
}

// 앱이 보낸 위치(쿼리 loc= JSON이나 /api/where 본문). 모양이 틀리면 null
// age: 기기가 위치를 잰 뒤 지난 밀리초(앱 시계와 서버 시계가 달라도 되게 시각 대신 나이로 받는다)
// 녹음·사진 질문에 실려 온 위치 지우기 표시({"forget":true,"pg":N}): 앱의 지우기 요청이 실패했어도 질문이 오면 먼저 지운다(Codex z회차)
export function forgetFromLoc(cid: string, raw: unknown): boolean {
  if (!cid || typeof raw !== "string" || !raw.includes("forget")) return false;
  let o: any; try { o = JSON.parse(raw); } catch { return false; }
  const pg = Number(o?.pg);
  if (o?.forget !== true || !Number.isInteger(pg) || pg <= 0) return false;
  forgetWhere(cid, pg);
  return true;
}
export function parseLoc(raw: unknown, now = Date.now()): Where | null {
  let o: any = raw;
  if (typeof raw === "string") { try { o = JSON.parse(raw); } catch { return null; } }
  if (!o || typeof o !== "object") return null;
  const lat = Number(o.lat), lng = Number(o.lng), age = Number(o.age ?? 0);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (!Number.isFinite(age) || age < 0 || age > 7 * 24 * 3600e3) return null;
  const acc = Number(o.acc);
  // 동네 이름은 안경 글꼴·두뇌 지시에 넣을 것이라 한글·영문·숫자·빈칸·가운뎃점만, 30자까지
  const label = typeof o.label === "string" ? o.label.replace(/[^\p{L}\p{N} ·-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 30) : "";
  const cc = typeof o.cc === "string" && /^[A-Za-z]{2}$/.test(o.cc) ? o.cc.toUpperCase() : undefined;
  const pg = Number(o.pg), t = Number(o.t);
  return { lat, lng, ...(Number.isFinite(acc) && acc >= 0 ? { acc: Math.round(acc) } : {}), ...(label ? { label } : {}), ...(cc ? { cc } : {}), ...(Number.isInteger(pg) && pg >= 0 ? { pg } : {}), ...(Number.isFinite(t) && t > 0 ? { t } : {}), takenAt: now - age };
}

// 위치 허락을 거둔 안경: 거둔 세대(pg)보다 앞의 위치는 늦게 와도(도착 순서와 상관없이) 받지도 쓰지도 않는다(Codex v·w회차)
const revokedPg = new Map<string, number>();
const revoked = (cid: string, w: Where) => (w.pg ?? 0) < (revokedPg.get(cid) || 0);
export function remember(cid: string, w: Where | null) {
  if (!cid || !w) return;
  if (revoked(cid, w)) return;
  if (store.size > 50) { const cut = Date.now() - 3 * FRESH_MS; for (const [k, v] of store) if (v.takenAt < cut) store.delete(k); }
  const old = store.get(cid);
  // 둘 다 기기가 잰 시각이 있으면 그것으로(받은 때 - 나이는 전송이 늦으면 옛 위치가 더 새것처럼 보임), 없으면 받은 때 기준
  const newer = old && old.t != null && w.t != null ? w.t >= old.t : !old || w.takenAt >= old.takenAt;
  // 같은 측정이면 먼저 온 동네 이름·나라 코드를 지키고 합친다(주소 찾기 전에 보낸 질문이 늦게 처리돼 이름을 지우지 않게, Codex 12-04 c회차)
  const same = !!old && old.t != null && old.t === w.t;
  if (newer) store.set(cid, same ? { ...w, ...(w.label || old!.label ? { label: w.label || old!.label } : {}), ...(w.cc || old!.cc ? { cc: w.cc || old!.cc } : {}) } : w);
}
// pg 0 = 안경 연결이 끝나 정리(무조건 지움). pg > 0 = 위치 허락 거둠: 그 세대보다 앞의 위치만 지운다(다시 허락한 뒤의 새 위치가 먼저 와 있으면 남김, Codex x회차)
export function forgetWhere(cid: string, pg = 0) {
  const w = store.get(cid);
  if (!pg || (w && (w.pg ?? 0) < pg)) store.delete(cid);
  if (pg > (revokedPg.get(cid) || 0)) { revokedPg.set(cid, pg); if (revokedPg.size > 200) revokedPg.delete(revokedPg.keys().next().value as string); }
}

// 이번 질문의 「여기」: 질문에 실려 온 위치(fresh) → 그 안경의 마지막 위치 → CG_HERE
export function placeFor(cid: string, fresh: Where | null = null, now = Date.now()): Place {
  if (fresh) remember(cid, fresh);
  const w = (cid && store.get(cid)) || (fresh && !(cid && revoked(cid, fresh)) ? fresh : null);
  if (!w) return { src: "here", why: "none" };
  if (now - w.takenAt > FRESH_MS) return { src: "here", why: "stale" };
  // 기기 주소 찾기가 준 나라 코드가 있으면 그것을 믿는다(작은 섬까지 경계로 다 그릴 수 없어서). 없을 때만 경계로 본다
  if (w.cc ? w.cc !== "KR" : !inKorea(w.lat, w.lng)) return { src: "here", why: "outside" };
  return { src: "device", lat: w.lat, lng: w.lng, ...(w.acc != null ? { acc: w.acc } : {}), label: w.label || "", ageS: Math.round((now - w.takenAt) / 1000) };
}

// 두뇌에게 이번 질문의 위치를 알린다(기기 위치일 때만. 아니면 지침의 시연 위치 그대로)
// 오차가 이보다 크면 「대략적인 위치」(와이파이·기지국 위치는 수 km). 약국 도구는 좌표 둘레 10km를 찾아서 「가까운 순」이 틀릴 수 있다(Codex z회차)
export const ROUGH_M = 1500;
const rough = (p: Place) => p.src === "device" && (p.acc ?? 0) > ROUGH_M;
export function placeNote(p: Place): string {
  if (p.src !== "device") return "";
  const where = p.label ? `${p.label} 부근 ` : "";
  const approx = rough(p) ? ` 기기가 알려 준 오차가 약 ${Math.round((p.acc ?? 0) / 100) / 10}km라 대략적인 위치다. 거리·「가장 가까운」을 단정하지 말고, 답에 「대략적인 위치 기준」이라고 밝힌다.` : "";
  return `[지금 위치: 안경 기기 위치 ${where}(위도 ${p.lat.toFixed(3)}, 경도 ${p.lng.toFixed(3)}).${approx} 이번 질문의 「여기·근처·지금 있는 곳」은 지침의 시연 위치가 아니라 이 위치다. 약국·병의원·응급실은 lat·lng를 넣어 찾고, 주변 장소·날씨·길찾기는 ${p.label ? `"${p.label}"을 near·area·origin으로 쓴다` : "위도·경도로 동네 이름을 먼저 알아낸 뒤 쓴다(모르면 WebSearch)"}.]`;
}

// 카드 아랫줄에 붙일 「어느 위치 기준」(위치를 쓴 답에만). 긴 것부터, 자리가 모자라면 다음 것
// 기기 위치를 못 쓴 때는 왜 못 썼는지와 대신 쓴 곳을 함께(12-03 밤 사용자 점검: 「행사장 기준」만으로는 어디인지, 왜 그 둘레가 나오는지 모름)
export function placeLabels(p: Place, lang: Lang = "ko"): string[] {
  if (MULTI && lang !== "ko") return placeLabelsX(p, lang);
  if (p.src === "device") {
    if (rough(p)) return p.label ? [`대략 ${p.label} 기준`, `대략 ${p.label.split(" ").pop()} 기준`, "대략적인 내 위치 기준"] : ["대략적인 내 위치 기준"];
    return p.label ? [`${p.label} 기준`, `${p.label.split(" ").pop()} 기준`] : ["내 위치 기준"];
  }
  const why = p.why === "outside" ? "내 위치 국외" : "내 위치 없음";
  const base = HERE.daegu || !HERE.station ? (HERE.daegu ? HERE.name : "행사장") : `행사장(${HERE.station.split(" ")[0]} 부근)`;
  return [`${why} · ${base} 기준`, `${base} 기준`, HERE.daegu ? `${HERE.name} 기준` : "행사장 기준"];
}
export function placeLabel(p: Place): string { return placeLabels(p)[0]; }
// 세 언어 판: 영어·중국어 질문의 카드 아랫줄. 동네 이름(기기 위치)은 받은 한국어 그대로 둔다
const STATION_X: Record<string, { en: string; zh: string }> = { "삼성역": { en: "Samseong Stn", zh: "三成站" } };
function placeLabelsX(p: Place, lang: Lang): string[] {
  const en = lang === "en";
  if (p.src === "device") {
    // 주소가 길어 카드 아랫줄에 안 들어가면 짧은 말로(Codex 12-06a P3)
    if (rough(p)) return en ? [p.label ? `Approx. near ${p.label}` : "Approx. my location", "Approx. location"] : [p.label ? `大致以${p.label}为准` : "以大致位置为准", "大致位置"];
    return en ? [p.label ? `Near ${p.label}` : "Near my location", "My location"] : [p.label ? `以${p.label}为准` : "以我的位置为准", "我的位置"];
  }
  const st = HERE.station ? HERE.station.split(" ")[0] : "";
  const stx = STATION_X[st]?.[lang as "en" | "zh"] || st;
  if (HERE.daegu) return en ? [`No GPS · near ${HERE.name}`, `Near ${HERE.name}`] : [`无定位 · 以${HERE.name}为准`, `以${HERE.name}为准`];
  const why = en ? (p.why === "outside" ? "GPS outside Korea" : "No GPS") : (p.why === "outside" ? "定位在国外" : "无定位");
  return en ? [`${why} · near venue${stx ? ` (${stx})` : ""}`, `Near venue${stx ? ` (${stx})` : ""}`, "Near venue"]
            : [`${why} · 以会场${stx ? `(${stx}附近)` : ""}为准`, `以会场${stx ? `(${stx}附近)` : ""}为准`, "以会场为准"];
}
// 두뇌가 도구에 넘긴 「어디」(도구 정의: pharmacies·clinics·emergency_rooms near·lat·lng, nearby_places near, weather area, air_quality station, route_time origin, 웹 찾기 query)
const WHERE_KEYS = ["near", "area", "origin", "station", "location", "address"];
// 숫자만 든 낱말(번지·「557」)은 버리고, 숫자가 이름의 일부인 동·가(삼성1동·종로3가)는 남긴다(Codex x회차: 삼성1동과 역삼2동을 버려 같은 강남구로 봄)
const tokensOf = (...xs: (string | undefined)[]) => xs.join(" ").split(/[\s,·()（）]+/).map(t => t.replace(/[^가-힣A-Za-z0-9]/g, "")).filter(t => t.length >= 2 && (!/\d/.test(t) || /[가-힣]\d*(?:동|가)$/.test(t) && /[가-힣]/.test(t[0])) && !/^(?:서울|대구|부산|근처|부근|인근|일대|약|해커톤|행사장|주변|약국|병원|날씨|카페|맛집)$/.test(t));
// 동·길·역처럼 좁은 곳 이름과 구·시처럼 넓은 곳 이름. 좁은 곳이 다르면 넓은 곳(같은 구)이 같아도 다른 곳으로 본다(Codex 10회차: 대치동 ≠ 청담동)
const NARROW = /(?:동|로|길|역|읍|면|리|네거리|타워|빌딩|센터|\d가)$/;
const BROAD = /(?:구|군|시|도)$/;
function ourTokens(p: Place) {
  const t = p.src === "device" ? tokensOf(p.label) : tokensOf(HERE.near, HERE.area, HERE.name, HERE.station);
  return { narrow: t.filter(x => !BROAD.test(x) || NARROW.test(x)), broad: t.filter(x => BROAD.test(x) && !NARROW.test(x)) };
}
// 시·도: 구 이름은 도시마다 겹친다(중구·동구·남구…). 둘 다 시·도가 적혀 있는데 다르면 다른 곳(Codex u회차: 서울 중구 ≠ 대구 중구)
const CITY = /(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|제주|충청북|충청남|충북|충남|전라북|전라남|전북|전남|경상북|경상남|경북|경남)/;
const CITY_SHORT: Record<string, string> = { 충청북: "충북", 충청남: "충남", 전라북: "전북", 전라남: "전남", 경상북: "경북", 경상남: "경남" };
const cityOf = (s?: string) => { const m = CITY.exec(s || ""); return m ? CITY_SHORT[m[1]] || m[1] : ""; };
// 여러 도시에 있는 구·군 이름. 시·도 없이 이것만 넘기면 도구가 다른 도시로 풀 수 있다(날씨 도구는 「중구」를 대구 중구로, Codex w회차)
const SHARED = /^(?:중구|동구|서구|남구|북구|강서구|고성군)$/;
function wordHits(p: Place, w: string) {
  const oc = p.src === "device" ? cityOf(p.label) : cityOf(`${HERE.near} ${HERE.area}`), wc = cityOf(w);
  if (oc && wc && oc !== wc) return false;
  const ours = ourTokens(p);
  const wt = tokensOf(w);
  if (wt.some(t => NARROW.test(t) && !ours.narrow.includes(t))) return false; // 다른 동네·길·역을 콕 집음
  if (wt.some(t => ours.narrow.includes(t))) return true;
  return wt.some(t => ours.broad.includes(t) && (!SHARED.test(t) || (!!wc && wc === oc)));
}
// 도구에 넘긴 「어디」 칸(near·area·origin…)의 낱말이 모두 이 위치 이름(또는 시·도)인가. 「서울 강남구 코엑스」처럼 다른 곳을 콕 집은 낱말이 끼면 같은 구라도 다른 기준점(Codex y회차)
function allOurs(p: Place, w: string) {
  const ours = ourTokens(p);
  return tokensOf(w).every(t => ours.narrow.includes(t) || ours.broad.includes(t) || CITY_WORD.test(t));
}
const CITY_WORD = /^(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|제주|충청북|충청남|충북|충남|전라북|전라남|전북|전남|경상북|경상남|경북|경남)(?:특별시|광역시|특별자치시|특별자치도|도|시)?$/;
function kmBetween(a1: number, o1: number, a2: number, o2: number) {
  const r = Math.PI / 180, x = (o2 - o1) * r * Math.cos(((a1 + a2) / 2) * r), y = (a2 - a1) * r;
  return Math.sqrt(x * x + y * y) * 6371;
}
// 지명다운 낱말(동·길·역 / 구·시 / 시·도)이 있는가: 없는 웹 찾기(「원달러 환율」)는 위치와 상관없는 호출
const placeish = (s: string) => !!cityOf(s) || tokensOf(s).some(t => NARROW.test(t) || BROAD.test(t));
// 호출 하나가 이 위치를 썼는지: "hit" 썼음 / "miss" 다른 곳 / "none" 위치와 상관없거나 알 수 없음
function verdict(p: Place, c: { tool: string; input: Record<string, unknown> }): "hit" | "miss" | "none" {
  const input = c.input || {};
  // 동네 이름 없는 기기 좌표(Studio처럼 주소 찾기가 없음)는 지명으로 맞는지 가릴 수 없다 → 지명 호출은 「알 수 없음」(좌표로 찾은 호출만 판정)
  const ours = ourTokens(p), named = ours.narrow.length + ours.broad.length > 0;
  // 웹 찾기는 자유 글이라 기준점을 가릴 수 없다(「대치동에서 코엑스 근처 카페」, Codex 12-04 a회차) → 맞음으로는 치지 않는다.
  // 다른 곳 이름이 든 찾기(우리 동네 이름이 없거나 구 이름만 같음, Codex z회차: 「서울 강남구 코엑스 근처 카페」)만 「다른 곳」으로 본다
  if (c.tool === "WebSearch") {
    if (typeof input.query !== "string" || !placeish(input.query) || !named) return "none";
    const narrowOk = !ours.narrow.length || tokensOf(input.query).some(t => ours.narrow.includes(t));
    return wordHits(p, input.query) && narrowOk ? "none" : "miss";
  }
  // 대기질은 대구 전용이고, 측정소 이름이 안 맞으면 대구 전체 평균을 준다. 어느 측정소 값인지 서버가 모르니 동네 기준을 붙이지 않는다(Codex z·12-04 a회차)
  if (c.tool === "air_quality") return "miss";
  if (hits(p, c)) return "hit";
  const lat = Number(input.lat), lng = Number(input.lng);
  const coords = Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0);
  // 위치 칸을 비운 위치 도구는 도구 기본 위치(대구 시내 등)를 찾은 것 → 이 위치가 아닌 조회(Codex y회차: 서울 기기 약국 + weather_now({})에 서울 기준)
  if (!hasWhere(input)) return "miss";
  return coords || named ? "miss" : "none";
}
function hasWhere(input: Record<string, unknown>) {
  const lat = Number(input.lat), lng = Number(input.lng);
  return (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) || WHERE_KEYS.some(k => typeof input[k] === "string" && !!(input[k] as string).trim());
}
function hits(p: Place, c: { tool: string; input: Record<string, unknown> }): boolean {
  const input = c.input || {};
  if (c.tool === "WebSearch") return typeof input.query === "string" && wordHits(p, input.query);
  const lat = Number(input.lat), lng = Number(input.lng);
  if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
    // 좌표는 좌표를 읽는 도구(약국·병의원·응급실)만. 날씨 등은 좌표를 버리고 기본 위치(대구)를 찾는다(Codex 12-04 d회차)
    if (!COORD_TOOLS.has(c.tool)) return false;
    const ref = p.src === "device" ? p : (HERE.lat != null && HERE.lng != null ? { lat: HERE.lat, lng: HERE.lng } : null);
    // 두뇌에 준 좌표는 소수 셋째 자리(약 100m)라 0.5km 안이면 이 위치를 넘긴 것. 3km로 두면 「역삼역 근처」를 대치동 기준으로 봄(Codex v회차)
    return !!ref && kmBetween(ref.lat, ref.lng, lat, lng) <= 0.5;
  }
  const words = WHERE_KEYS.map(k => input[k]).filter((v): v is string => typeof v === "string" && !!v.trim());
  // 어디를 안 넘겼으면 도구 기본 위치를 쓴 것인데, 그 기본값은 시연 위치와 다를 수 있다(날씨 기본은 대구 중구 격자, Codex u회차) → 붙이지 않는다
  if (!words.length) return false;
  // 도구는 시·도 없는 지명을 대구에서 먼저 찾는다(「중동」 → 대구 중동). 이 위치가 대구 밖이면 시·도가 적힌 지명만 맞음(Codex 12-04 d회차)
  const oc = p.src === "device" ? cityOf(p.label) : cityOf(`${HERE.near} ${HERE.area}`);
  if (oc && oc !== "대구" && words.some(w => !cityOf(w))) return false;
  // 거리순 찾기·길찾기는 기준점이 결과를 바꾼다 → 동네 이름이 있으면 그 이름(또는 좌표)으로 찾았을 때만. 구 이름만이면 아님(Codex 12-04 c회차). 날씨는 구 단위로도 맞음
  const ours = ourTokens(p), needNarrow = NEAR_TOOLS.has(c.tool) && ours.narrow.length > 0;
  return words.every(w => wordHits(p, w) && allOurs(p, w) && (!needNarrow || tokensOf(w).some(t => ours.narrow.includes(t))));
}
// 이 답이 그 위치를 실제로 썼는지(Codex 8·9·10회차). 위치 도구·웹 찾기에 넘긴 좌표·지명으로만 본다. 확인할 수 없으면(도구 없이 답함, 값을 못 받음) 붙이지 않는다
const COORD_TOOLS = new Set(["pharmacies", "clinics", "emergency_rooms"]);
const NEAR_TOOLS = new Set(["pharmacies", "clinics", "emergency_rooms", "nearby_places", "route_time"]);
const PLACE_TOOLS = new Set(["pharmacies", "clinics", "emergency_rooms", "nearby_places", "route_time", "weather_now", "weather_forecast", "air_quality"]);
// 맞는 호출이 하나라도 있고, 다른 곳을 찾은 호출은 없을 때만(섞였으면 어느 위치 답인지 모름 — 대치동 실패 뒤 청담동으로 다시 찾은 답, Codex x회차)
// 오류로 돌아온 조회(failed)는 근거로 쓰지 않는다(Codex 12-04 b회차: 기기 좌표 소아과 조회가 실패하고 다른 곳 웹 글로 답해도 「내 위치 기준」)
export function usedPlace(p: Place, calls: { tool: string; input: Record<string, unknown>; failed?: boolean }[]) {
  const v = calls.filter(c => !c.failed && (PLACE_TOOLS.has(c.tool) || c.tool === "WebSearch")).map(c => verdict(p, c));
  return v.includes("hit") && !v.includes("miss");
}
// 아랫줄(11px 한 줄, 넘치면 끝이 잘림) 폭 어림: 한글·한자 1, 그 밖 0.55. 화면 폭 448px에 한글 약 44자라 38이면 여유가 있다(12-03 밤 Ink 0.20.1 화면에서 잼)
export const footWidth = (s: string) => [...s].reduce((n, ch) => n + (/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af\u4e00-\u9fff]/.test(ch) ? 1 : 0.55), 0);
const FOOT_MAX = 38;
// 카드 foot 앞에 「○○ 기준 · 」을 붙인다. 출처·조회 시각은 지키고, 자리가 모자라면 위치 표시를 줄이거나 뺀다(Codex 10회차)
export function withPlaceFoot<T extends { foot?: string }>(card: T, p: Place, lang: Lang = "ko"): T {
  const foot = card.foot || "";
  const tag = placeLabels(p, lang).find(t => footWidth(foot ? `${t} · ${foot}` : t) <= FOOT_MAX);
  if (!tag) return card;
  return { ...card, foot: foot ? `${tag} · ${foot}` : tag };
}

// 운영 기록용(좌표는 소수 셋째 자리까지)
const r3 = (x: number) => Math.round(x * 1000) / 1000;
export function placeLog(p: Place) {
  return p.src === "device" ? { src: "device", lat: r3(p.lat), lng: r3(p.lng), ageS: p.ageS, ...(p.acc != null ? { acc: p.acc } : {}), named: !!p.label } : { src: HERE.id, why: p.why };
}
