// 시험판 설정. 시연 위치는 대구 시내 공공장소(범어네거리)이고, 개인 주소는 쓰지 않는다.
import path from "node:path";

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
export const HOST = "127.0.0.1"; // 밖으로 열지 않는다(대회 날 공개 주소는 터널로 따로)
export const PORT = Number(process.env.PORT || 18797);

// 「지금 위치」 흉내(안경이 아직 폰 위치를 넘기지 않는다). 공공장소만 쓰고 개인 주소는 쓰지 않는다.
// - 기본 beomeo: 대구 범어네거리. 대구 전용 도시 도구(미세먼지·도시철도·도로 소통 등)까지 쓴다
// - CG_HERE=venue: 해커톤 행사장(12-06, 서울 강남구 역삼로 557 제니스타워 4층). 대구 전용 도구는 두뇌에게서 숨긴다(tools.ts DAEGU_ONLY).
//   좌표는 짐작하지 않고 주소(near)로 넘긴다. 도시 도구가 주소를 카카오로 풀어 쓴다(12-03 약국·병원·응급실·날씨로 확인)
//   대회 날 켜는 법: CG_HERE=venue 로 서버를 켠다
export type Place = { id: string; name: string; city: string; near: string; area: string; station?: string; lat?: number; lng?: number; daegu: boolean };
const PLACES: Record<string, Place> = {
  beomeo: { id: "beomeo", name: "범어네거리", city: "대구", near: "범어네거리", area: "대구 수성구", lat: 35.8583, lng: 128.6261, daegu: true },
  // 가까운 역은 카카오 장소 검색(nearby_places 「지하철역」)으로 본 값(12-03)
  venue: { id: "venue", name: "해커톤 행사장(제니스타워)", city: "서울", near: "서울 강남구 역삼로 557", area: "서울 강남구 대치동", station: "삼성역 2호선(약 400m)", daegu: false },
};
const hereId = process.env.CG_HERE || "beomeo";
if (!Object.hasOwn(PLACES, hereId)) throw new Error(`CG_HERE는 ${Object.keys(PLACES).join(" 또는 ")}만 돼요(받은 값: ${hereId})`);
export const HERE: Place = PLACES[hereId];
// 「회사」·「집 앞 역」 흉내는 대구 위치에서만 쓴다(행사장에서는 두뇌에게 알려 주지 않음). 좌표는 길 안내 링크에만 쓴다(대략값)
export const WORK = { name: "엑스코", lat: 35.9067, lng: 128.6133 };
export const HOME_STATION = "범어";

// 두뇌 LLM: 이 맥의 구독 claude CLI(새 키 없음). 애매한 말만 넘긴다
export const LLM_MODEL = process.env.CG_LLM_MODEL || "claude-haiku-5-5";
// 안경 위 오실장 두뇌(server/agent.ts): 도구를 연 claude -p. 모델은 첫소리 시간과 답 품질을 재서 고른다
export const AGENT_MODEL = process.env.CG_AGENT_MODEL || "claude-opus-5-5";
export const AGENT_EFFORT = process.env.CG_AGENT_EFFORT ?? "low";
