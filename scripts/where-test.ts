// 기기 위치 판정과 화면 명령 알아보기 시험(12-03). 한 줄: node scripts/where-test.ts  (틀리면 끝 코드 1)
import { inKorea, parseLoc, placeFor, placeLog, placeLabel, placeNote, usedPlace, withPlaceFoot, remember, forgetWhere, forgetFromLoc } from "../server/where.ts";
import { uiIntent } from "../server/ui-intent.ts";
import { HERE } from "../server/config.ts";
import { wake, wakeUi } from "../server/agent.ts";
let bad = 0;
const eq = (name: string, got: unknown, want: unknown) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(`${ok ? "○" : "✗"} ${name}: ${JSON.stringify(got)}${ok ? "" : ` (바란 값 ${JSON.stringify(want)})`}`); };
const land: [string, number, number][] = [["대구 범어", 35.8558, 128.6095], ["행사장 강남", 37.5113, 127.0603], ["제주시", 33.4996, 126.5312], ["서귀포", 33.2541, 126.56], ["부산 해운대", 35.1587, 129.1604],
  ["울릉도", 37.4845, 130.9058], ["독도", 37.2415, 131.8648], ["인천", 37.4563, 126.7052], ["강릉", 37.7519, 128.8761], ["속초", 38.207, 128.5918], ["목포", 34.8118, 126.3922], ["여수", 34.7604, 127.6622],
  ["거제", 34.8806, 128.6211], ["파주", 37.76, 126.78], ["포항", 36.019, 129.3435], ["백령도", 37.9667, 124.6667], ["신안 압해", 34.86, 126.30], ["춘천", 37.8813, 127.7298], ["철원", 38.146, 127.3132],
  ["우도", 33.5054, 126.9546], ["마라도", 33.117, 126.267], ["가파도", 33.17, 126.27], ["추자도", 33.95, 126.32], ["흑산도", 34.68, 125.43], ["가거도", 34.07, 125.12], ["거문도", 34.03, 127.31], ["연평도", 37.67, 125.70],
  ["덕적도", 37.224, 126.143], ["외연도", 36.22, 126.08], ["선유도", 35.81, 126.41], ["보길도", 34.15, 126.55], ["청산도", 34.18, 126.88], ["금오도", 34.52, 127.75], ["욕지도", 34.63, 128.27], ["교동도 대룡시장", 37.78286, 126.28197], ["삼척해수욕장", 37.4701, 129.1671], ["울진 죽변항", 37.0551, 129.4264], ["호미곶", 36.0766, 129.5683], ["석모도", 37.68, 126.36], ["볼음도", 37.66, 126.20]];
land.push(["소청도 동단(국가 코드 없음)", 37.779167, 124.772222], ["정동진", 37.6905, 129.0337], ["강릉 경포해변", 37.8055, 128.9087], ["동해 묵호항", 37.5498, 129.1162], ["삼척 임원항", 37.2290, 129.3420], ["울진 후포항", 36.6787, 129.4527], ["영덕 강구항", 36.3586, 129.3913], ["주문진항", 37.8930, 128.8296], ["양양 낙산", 38.1218, 128.6342]);
for (const [n, la, ln] of land) eq(`땅 ${n}`, inKorea(la, ln), true);
const off: [string, number, number][] = [["서해 한가운데", 35.0, 125.0], ["남해(제주 위)", 34.0, 127.5], ["동해", 37.0, 130.0], ["포항 앞바다 멀리", 36.0, 129.9], ["도쿄", 35.6762, 139.6503],
  ["평양", 39.0392, 125.7625], ["개성", 37.97, 126.55], ["베이징", 39.9042, 116.4074], ["쓰시마", 34.2, 129.3], ["0,0", 0, 0], ["뉴욕", 40.7128, -74.006], ["북한 연안(교동 건너)", 37.90, 126.16], ["속초 동쪽 먼바다 70km", 38.20, 129.45], ["삼척 앞바다 25km", 37.45, 129.45], ["강릉 앞바다 30km", 37.75, 129.25]];
for (const [n, la, ln] of off) eq(`밖 ${n}`, inKorea(la, ln), false);
const now = Date.now();
eq("대구 좌표 → 기기 위치", placeLog(placeFor("t1", parseLoc({ lat: 35.855827, lng: 128.609478, age: 3000, label: "대구 수성구 범어동" }, now), now)), { src: "device", lat: 35.856, lng: 128.609, ageS: 3, named: true });
eq("위치 없음 → 행사장", placeFor("t2", null, now), { src: "here", why: "none" });
eq("바다 위 → 행사장", placeFor("t3", parseLoc({ lat: 35.0, lng: 125.0, age: 0 }, now), now), { src: "here", why: "outside" });
eq("외국(도쿄) → 행사장", placeFor("t4", parseLoc({ lat: 35.6762, lng: 139.6503, age: 0 }, now), now), { src: "here", why: "outside" });
eq("나라 코드 JP → 행사장", placeFor("t5", parseLoc({ lat: 35.8558, lng: 128.6095, age: 0, cc: "JP" }, now), now), { src: "here", why: "outside" });
eq("11분 전 위치 → 행사장", placeFor("t6", parseLoc({ lat: 35.8558, lng: 128.6095, age: 11 * 60e3 }, now), now), { src: "here", why: "stale" });
eq("모양 틀림 → null", parseLoc({ lat: "x", lng: 128 }), null);
eq("위도 범위 밖 → null", parseLoc({ lat: 135, lng: 128 }), null);
eq("이 안경의 마지막 위치를 통화 질문에", placeFor("t1", null, now + 60e3).src, "device");
eq("다른 안경은 행사장", placeFor("t9", null, now).src, "here");
eq("기준 표시(기기)", placeLabel(placeFor("t1", null, now)), "대구 수성구 범어동 기준");
// 「○○ 기준」은 그 위치를 실제로 쓴 답에만(Codex 8·9·10회차): 위치 도구·웹 찾기에 넘긴 좌표·지명으로만 보고, 확인 못 하면 붙이지 않는다
const dev = placeFor("t1", null, now + 1000);       // 대구 수성구 범어동(기기)
const here = { src: "here", why: "none" } as const; // 시연 위치(이 시험은 CG_HERE 기본값 = 대구 범어네거리)
const C = (tool: string, input: Record<string, unknown>) => [{ tool, input }];
const devGn = placeFor("t11", parseLoc({ lat: 37.4995, lng: 127.0630, age: 0, label: "서울 강남구 대치동" }, now), now);
eq("기기 좌표로 약국 → 표시", usedPlace(dev, C("pharmacies", { lat: 35.8558, lng: 128.6095 })), true);
eq("다른 좌표(부산)로 약국 → 없음", usedPlace(dev, C("pharmacies", { lat: 35.1587, lng: 129.1604 })), false);
eq("기기 동네 이름으로 날씨 → 표시", usedPlace(dev, C("weather_now", { area: "대구 수성구 범어동" })), true);
eq("같은 구 날씨(구까지만) → 표시", usedPlace(dev, C("weather_now", { area: "대구 수성구" })), true);
eq("부산 날씨 → 없음", usedPlace(dev, C("weather_forecast", { area: "부산" })), false);
eq("성수동 근처 약국 → 없음", usedPlace(dev, C("pharmacies", { near: "서울 성동구 성수동" })), false);
eq("대치동에서 청담동 약국(같은 강남구) → 없음", usedPlace(devGn, C("pharmacies", { near: "서울 강남구 청담동" })), false);
eq("대치동에서 대치동 약국 → 표시", usedPlace(devGn, C("pharmacies", { near: "서울 강남구 대치동" })), true);
eq("길찾기 출발지가 기기 동네 → 표시", usedPlace(dev, C("route_time", { origin: "대구 수성구 범어동", destination: "동대구역" })), true);
eq("길찾기 출발지가 다른 곳 → 없음", usedPlace(here, C("route_time", { origin: "동대구역", destination: "엑스코" })), false);
eq("길찾기 출발지 비움 → 없음", usedPlace(here, C("route_time", { destination: "동대구역" })), false);
eq("도구 기본값(값 없음) → 없음(기본 격자가 시연 위치와 다를 수 있음, Codex u회차)", usedPlace(here, C("weather_now", {})), false);
{ const seoul = placeFor("t13", parseLoc({ lat: 37.5615, lng: 126.9940, age: 0, label: "서울 중구 충무로" }, now), now);
  eq("서울 중구 기기 + 대구 중구 약국 → 없음(시·도 다름)", usedPlace(seoul, C("pharmacies", { near: "대구 중구" })), false);
  eq("서울 중구 기기 + 서울 중구 날씨 → 표시", usedPlace(seoul, C("weather_now", { area: "서울 중구" })), true);
  eq("서울 중구 기기 + 시·도 없이 중구 → 없음(도구가 대구 중구로 풀 수 있음, Codex w회차)", usedPlace(seoul, C("weather_now", { area: "중구" })), false);
  eq("서울 중구 기기 + 시·도 없이 충무로 → 없음(도구는 「대구 충무로」부터 찾음, 12-04 d회차)", usedPlace(seoul, C("nearby_places", { near: "충무로" })), false);
  eq("서울 중구 기기 + 「서울 중구 충무로」 → 표시", usedPlace(seoul, C("nearby_places", { near: "서울 중구 충무로" })), true); }
eq("대구 도구 기본값 + 기기 위치 → 없음", usedPlace(dev, C("weather_now", {})), false);
eq("도구 값을 못 받음 → 없음", usedPlace(dev, []), false);
eq("웹 찾기에 기기 동네만 → 없음(자유 글이라 기준점을 못 가림, 12-04 a회차)", usedPlace(devGn, C("WebSearch", { query: "대치동 카페 영업시간" })), false);
eq("웹 찾기에 다른 동네 → 없음", usedPlace(devGn, C("WebSearch", { query: "성수동 카페" })), false);
eq("웹 찾기에 지명 없음 → 없음", usedPlace(devGn, C("WebSearch", { query: "원달러 환율" })), false);
eq("계산(도구 없음) → 없음", usedPlace(here, []), false);
eq("긴 동네 이름이어도 조회 시각은 지킴", withPlaceFoot({ foot: "국립중앙의료원 응급의료포털 · 23:14 기준" }, placeFor("t12", parseLoc({ lat: 35.15, lng: 128.5, age: 0, label: "경상남도 창원시 마산합포구 진동면" }, now), now)).foot, "진동면 기준 · 국립중앙의료원 응급의료포털 · 23:14 기준");
// 기기 위치를 못 쓴 때: 왜 못 썼는지 + 대신 쓴 곳(12-03 밤 사용자 점검). 자리가 모자라면 짧은 것으로
{ const none = placeFor("t2", null, now); const out = placeFor("t3", null, now);
  const base = HERE.daegu ? HERE.name : `행사장(${String(HERE.station).split(" ")[0]} 부근)`;
  eq("위치 없음 표시", placeLabel(none), `내 위치 없음 · ${base} 기준`);
  eq("국외 위치 표시", placeLabel(out), `내 위치 국외 · ${base} 기준`);
  eq("위치 없음 + 짧은 foot", withPlaceFoot({ foot: "약국 조회 23:14" }, none).foot, `내 위치 없음 · ${base} 기준 · 약국 조회 23:14`);
  eq("위치 없음 + 실제 응급실 foot(이유까지 들어감)", withPlaceFoot({ foot: "국립중앙의료원 · 22:53 기준" }, none).foot, `내 위치 없음 · ${base} 기준 · 국립중앙의료원 · 22:53 기준`);
  eq("위치 없음 + 아주 긴 foot → 가장 짧은 표시", withPlaceFoot({ foot: "국립중앙의료원 응급의료포털 실시간 병상 · 23:14 기준" }, none).foot, `${HERE.daegu ? HERE.name : "행사장"} 기준 · 국립중앙의료원 응급의료포털 실시간 병상 · 23:14 기준`); }
eq("나라 코드 KR이면 경계 밖 섬도 기기 위치", placeFor("t10", parseLoc({ lat: 33.96, lng: 124.9, age: 0, cc: "KR" }, now), now).src, "device");
for (const [q, want] of [["지워 줘", "clear"], ["지워줘.", "clear"], ["됐어", "clear"], ["됐어요.", "clear"], ["닫아 줘", "clear"], ["화면 지워 줘", "clear"], ["이제 됐어", "clear"], ["다 봤어", "clear"],
  ["다시 보여 줘", "show"], ["아까 거 다시 보여 줘", "show"], ["다시 보여 주세요.", "show"],
  ["이 얼룩 지워 줘", null], ["창문 닫아 줘", null], ["카톡 지워 줘", null], ["근처 약국 다시 보여 줘", null], ["됐어 그럼 내일 날씨는?", null], ["", null]] as [string, string | null][])
  eq(`말 「${q}」`, uiIntent(q), want);
// 「50장」은 화면 명령일 때만 부른 말(Codex u회차)
for (const [q, want] of [["50장 다시 보여줘.", "다시 보여줘."], ["오십장 지워 줘", "지워 줘"], ["50장 더 뽑아 줘", null], ["50장", null], ["오실장, 다시 보여 줘", null]] as [string, string | null][])
  eq(`50장 「${q}」`, wakeUi(q, uiIntent), want);
eq("「50장 더 뽑아 줘」는 호출어 아님", wake("50장 더 뽑아 줘").hit, false);
eq("「오 실장 근처 약국」은 호출어", wake("오 실장 근처 약국"), { hit: true, rest: "근처 약국" });
// 좌표로 찾은 답: 두뇌에 준 좌표(소수 셋째 자리) 둘레 0.5km 안만 「이 위치」. 대치동 기기에서 역삼역(약 1.7km) 좌표로 찾으면 붙이지 않는다(Codex v회차)
{ const dc = placeFor("t14", parseLoc({ lat: 37.4946, lng: 127.0630, age: 0, label: "서울 강남구 대치동" }, now), now);
  eq("기기 좌표(셋째 자리 반올림)로 찾음 → 표시", usedPlace(dc, C("pharmacies", { lat: 37.495, lng: 127.063 })), true);
  eq("역삼역 좌표로 찾음 → 없음", usedPlace(dc, C("pharmacies", { lat: 37.5006, lng: 127.0364 })), false); }
// 위치 허락을 거두면 그 전에 잰 위치는 늦게 와도 안 받음(Codex v회차)
{ remember("t15", parseLoc({ lat: 35.8558, lng: 128.6095, age: 5000 }, now)); forgetWhere("t15", 1);
  remember("t15", parseLoc({ lat: 35.8558, lng: 128.6095, age: 0 }, now + 5000)); // 거두기 전에 보낸 것이 늦게 옴(세대 0) — 받은 때로는 더 새것
  eq("거둔 뒤 늦게 온 옛 세대 위치 → 행사장", placeFor("t15", null, now + 5000).src, "here");
  eq("거둔 뒤 질문에 실려 온 옛 세대 위치도 안 씀", placeFor("t15", parseLoc({ lat: 35.8558, lng: 128.6095, age: 0 }, now + 6000), now + 6000).src, "here");
  remember("t15", parseLoc({ lat: 35.8558, lng: 128.6095, age: 0, pg: 1 }, now + 7000));
  eq("다시 허락해 새로 잰 위치(세대 1) → 기기", placeFor("t15", null, now + 7000).src, "device"); }
// Codex x회차: 숫자 든 동 이름, 섞인 호출, 늦게 온 철회
{ const ss = placeFor("t16", parseLoc({ lat: 37.5115, lng: 127.0560, age: 0, label: "서울 강남구 삼성1동" }, now), now);
  eq("삼성1동 기기 + 역삼2동 약국 → 없음", usedPlace(ss, C("pharmacies", { near: "서울 강남구 역삼2동" })), false);
  eq("삼성1동 기기 + 삼성1동 약국 → 표시", usedPlace(ss, C("pharmacies", { near: "서울 강남구 삼성1동" })), true);
  const dc = placeFor("t14", null, now);
  eq("대치동 찾고 청담동도 찾음(섞임) → 없음", usedPlace(dc, [...C("pharmacies", { near: "서울 강남구 대치동" }), ...C("pharmacies", { near: "서울 강남구 청담동" })]), false);
  eq("대치동 약국 + 지명 없는 웹 찾기 → 표시", usedPlace(dc, [...C("pharmacies", { near: "서울 강남구 대치동" }), ...C("WebSearch", { query: "심야약국 영업시간 기준" })]), true);
  remember("t17", parseLoc({ lat: 35.8558, lng: 128.6095, age: 0, pg: 1 }, now)); forgetWhere("t17", 1);
  eq("다시 허락한 새 위치(세대 1)가 먼저 오고 철회(세대 1)가 늦게 옴 → 남김", placeFor("t17", null, now).src, "device");
  forgetWhere("t17"); eq("연결 끝 정리 → 지움", placeFor("t17", null, now).src, "here"); }
{ const bare = placeFor("t18", parseLoc({ lat: 35.855827, lng: 128.609478, age: 0 }, now), now); // 동네 이름 없는 기기(Studio)
  eq("이름 없는 기기: 좌표 약국 + 지명 날씨 → 표시(지명은 알 수 없음)", usedPlace(bare, [...C("pharmacies", { lat: 35.856, lng: 128.609 }), ...C("weather_now", { area: "대구 수성구" })]), true);
  eq("이름 없는 기기: 지명 날씨만 → 없음", usedPlace(bare, C("weather_now", { area: "대구 수성구" })), false);
  eq("이름 없는 기기: 좌표 약국 + 먼 좌표 응급실 → 없음(섞임)", usedPlace(bare, [...C("pharmacies", { lat: 35.856, lng: 128.609 }), ...C("emergency_rooms", { lat: 35.87, lng: 128.60 })]), false); }
// Codex y회차: 같은 구라도 다른 기준점(코엑스)을 콕 집은 조회 / 위치 칸을 비운 위치 도구(기본 위치)와 섞인 답
eq("대치동 기기 + 「서울 강남구 코엑스」 주변 → 없음", usedPlace(devGn, C("nearby_places", { near: "서울 강남구 코엑스" })), false);
eq("대치동 기기 + 「서울특별시 강남구 대치동」 약국 → 표시", usedPlace(devGn, C("pharmacies", { near: "서울특별시 강남구 대치동" })), true);
eq("대치동 기기 + 「강남구 대치동 부근」(시·도 없음) → 없음(12-04 d회차)", usedPlace(devGn, C("pharmacies", { near: "강남구 대치동 부근" })), false);
eq("대치동 기기 + 「서울 강남구 대치동 부근」 → 표시", usedPlace(devGn, C("pharmacies", { near: "서울 강남구 대치동 부근" })), true);
eq("대치동 기기 좌표 약국 + weather_now({}) → 없음(날씨는 기본 위치)", usedPlace(devGn, [...C("pharmacies", { lat: 37.4995, lng: 127.063 }), ...C("weather_now", {})]), false);
eq("대치동 기기 좌표 약국 + 환율 웹 찾기 → 표시", usedPlace(devGn, [...C("pharmacies", { lat: 37.4995, lng: 127.063 }), ...C("WebSearch", { query: "원달러 환율" })]), true);
// Codex z회차: 웹 찾기는 우리 동네 이름까지 / 대구 전용 대기질은 대구 밖 위치면 다른 곳 / 오차 큰 위치는 「대략」 / 질문에 실린 지우기 표시
eq("대치동 기기 + 웹 「서울 강남구 코엑스 근처 카페」 → 없음", usedPlace(devGn, C("WebSearch", { query: "서울 강남구 코엑스 근처 카페" })), false);
eq("대치동 기기 + 웹 「강남구 대치동 카페」만 → 없음", usedPlace(devGn, C("WebSearch", { query: "강남구 대치동 카페" })), false);
eq("대치동 기기 좌표 약국 + 웹 「대치동 약국 야간」 → 표시(웹은 막지 않음)", usedPlace(devGn, [...C("pharmacies", { lat: 37.4995, lng: 127.063 }), ...C("WebSearch", { query: "대치동 약국 야간" })]), true);
eq("대치동 기기 + 웹 「대치동에서 코엑스 근처 카페」만 → 없음", usedPlace(devGn, C("WebSearch", { query: "서울 강남구 대치동에서 코엑스 근처 카페" })), false);
eq("서울 대치동 기기 + 대기질(대구 전용) 대치동 → 없음", usedPlace(devGn, C("air_quality", { station: "서울 강남구 대치동" })), false);
eq("대구 범어동 기기 + 대기질 「대구 수성구 범어동」 → 없음(측정소가 안 맞으면 대구 평균, 12-04 a회차)", usedPlace(dev, C("air_quality", { station: "대구 수성구 범어동" })), false);
{ const r = placeFor("t19", parseLoc({ lat: 37.4995, lng: 127.063, acc: 20000, age: 0, label: "서울 강남구 대치동" }, now), now);
  eq("오차 20km 위치 → 아랫줄 「대략」", placeLabel(r), "대략 서울 강남구 대치동 기준");
  eq("오차 20km 위치 → 두뇌에 대략이라고 알림", placeNote(r).includes("대략적인 위치"), true);
  const ok = placeFor("t20", parseLoc({ lat: 37.4995, lng: 127.063, acc: 30, age: 0, label: "서울 강남구 대치동" }, now), now);
  eq("오차 30m 위치 → 그대로", placeLabel(ok), "서울 강남구 대치동 기준");
  eq("오차 30m 위치 → 대략 말 없음", placeNote(ok).includes("대략적인 위치"), false); }
{ remember("t21", parseLoc({ lat: 37.4995, lng: 127.063, age: 0, pg: 0 }, now));
  eq("지우기 표시 전: 기기 위치", placeFor("t21", null, now).src, "device");
  forgetFromLoc("t21", JSON.stringify({ forget: true, pg: 1 }));
  eq("질문에 실린 지우기 표시(세대 1) → 시연 위치", placeFor("t21", null, now).src, "here");
  forgetFromLoc("t21", "{\"lat\":1}"); eq("지우기 표시 아닌 위치 인자 → 그대로 둠(오류 없음)", true, true); }
// Codex 12-04 b회차: 기기가 잰 시각(t)으로 순서 / 오류로 돌아온 조회는 근거 아님 / 화면 명령 차례 세기(두뇌 없으면 조용히 넘어감)
{ remember("t22", parseLoc({ lat: 37.5552, lng: 126.9195, age: 0, t: 2_000_000, label: "서울 마포구 서교동" }, now));
  remember("t22", parseLoc({ lat: 37.4995, lng: 127.063, age: 0, t: 1_000_000, label: "서울 강남구 대치동" }, now + 5000)); // 늦게 온 옛 측정(받은 때는 더 늦음)
  eq("늦게 온 옛 측정(기기 시각이 더 이름) → 새 위치 그대로", placeLabel(placeFor("t22", null, now + 6000)), "서울 마포구 서교동 기준");
  remember("t22", parseLoc({ lat: 37.4995, lng: 127.063, age: 0, t: 3_000_000, label: "서울 강남구 대치동" }, now + 7000));
  eq("기기 시각이 더 늦은 측정 → 바뀜", placeLabel(placeFor("t22", null, now + 8000)), "서울 강남구 대치동 기준"); }
eq("오류로 돌아온 기기 좌표 약국만 → 없음", usedPlace(devGn, [{ tool: "pharmacies", input: { lat: 37.4995, lng: 127.063 }, failed: true }]), false);
eq("오류 난 조회 + 성공한 기기 좌표 조회 → 표시", usedPlace(devGn, [{ tool: "clinics", input: { lat: 37.4995, lng: 127.063 }, failed: true }, ...C("pharmacies", { lat: 37.4995, lng: 127.063 })]), true);
{ const { noteTurn } = await import("../server/agent.ts"); let threw = false; try { noteTurn("c:없는안경", "지워 줘"); } catch { threw = true; } eq("두뇌가 없는 안경의 화면 명령 차례 세기 → 오류 없음", threw, false); }
// Codex 12-04 c회차: 거리순 찾기는 구 이름만이면 아님(날씨는 구 단위로도 맞음) / 같은 측정 시각이면 동네 이름을 지킴
eq("대치동 기기 + 주변 찾기 「서울 강남구」만 → 없음", usedPlace(devGn, C("nearby_places", { near: "서울 강남구" })), false);
eq("대치동 기기 + 날씨 「서울 강남구」 → 표시", usedPlace(devGn, C("weather_now", { area: "서울 강남구" })), true);
{ remember("t23", parseLoc({ lat: 37.5552, lng: 126.9195, age: 0, t: 5_000_000, label: "서울 마포구 서교동", cc: "KR" }, now));
  remember("t23", parseLoc({ lat: 37.5552, lng: 126.9195, age: 0, t: 5_000_000 }, now + 3000)); // 주소 찾기 전에 보낸 질문이 늦게 처리됨
  eq("같은 측정의 이름 없는 위치가 늦게 와도 → 동네 이름 지킴", placeLabel(placeFor("t23", null, now + 4000)), "서울 마포구 서교동 기준"); }
eq("지우기 표시를 받으면 참", forgetFromLoc("t24", JSON.stringify({ forget: true, pg: 2 })), true);
eq("위치 인자면 거짓", forgetFromLoc("t24", JSON.stringify({ lat: 1, lng: 2 })), false);
// Codex 12-04 d회차: 좌표를 안 읽는 도구(날씨)에 좌표만 / 대구 밖 위치에 시·도 없는 같은 이름 동네
eq("대치동 기기 + 날씨에 좌표만 → 없음(날씨는 좌표를 안 읽음)", usedPlace(devGn, C("weather_now", { lat: 37.4995, lng: 127.063 })), false);
{ const jd = placeFor("t25", parseLoc({ lat: 37.4859, lng: 126.7660, age: 0, label: "경기 부천시 중동" }, now), now);
  eq("부천 중동 기기 + 주변 찾기 「중동」만 → 없음(도구는 대구 중동부터)", usedPlace(jd, C("nearby_places", { near: "중동" })), false);
  eq("부천 중동 기기 + 주변 찾기 「경기 부천시 중동」 → 표시", usedPlace(jd, C("nearby_places", { near: "경기 부천시 중동" })), true); }
eq("대구 범어동 기기 + 주변 찾기 「범어동」(시·도 없음) → 표시(대구는 그대로)", usedPlace(dev, C("nearby_places", { near: "범어동" })), true);
console.log(bad ? `틀림 ${bad}개` : "모두 맞음");
process.exit(bad ? 1 : 0);
