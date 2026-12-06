// 도시 조회 도구(카톡 봇 오실장의 MCP stdio 서버)를 자식 프로세스로 띄워 부른다.
// - 그 저장소 파일은 고치지 않고, 키 파일도 그 서버가 스스로 읽게 둔다(이 저장소로 옮기지 않음).
// - 캐시는 DAEGU_TOOLS_CACHE로 이 저장소 안 폴더를 써서 운영 캐시를 건드리지 않는다.
// - 같은 질문은 짧게 기억해 공공 API를 아낀다.
import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import readline from "node:readline";
import { ROOT } from "./config.ts";

// 한국 공공 데이터 도구 서버(MCP stdio, 이 저장소에 없음). 경로는 CG_TOOL_SERVER로 준다. 없으면 도시 조회는 「설정 안 됨」 실패로 돌려준다
export const TOOL_SERVER = process.env.CG_TOOL_SERVER || "";
// 돈이 들거나 막힐 위험이 있는 도구는 부르지 않는다(지시문)
export const ALLOWED = new Set([
  "pharmacies", "clinics", "emergency_rooms", "trains", "train_arrivals", "flights", "subway_times",
  "weather_now", "weather_forecast", "air_quality", "route_time", "traffic_roads", "nearby_places",
  // 12-03 안경 위 오실장(도구를 연 에이전트): 공공 데이터라 막힘·요금 위험이 낮은 것만 더 연다(행사 일정, 기상특보).
  // ev_chargers는 12-03 시험에서 20초 넘게 답이 없어 뺐다
  "culture_events", "weather_warnings",
]);
// 대구 자료만 있는 도구. 지금 위치가 대구 밖(CG_HERE=venue)이면 두뇌에게서 숨겨 웹 찾기로 넘어가게 한다.
// 12-03 행사장 위치로 불러 보니 air_quality는 「강남구」를 줘도 대구 측정값을 주고, subway_times·traffic_roads는 「대구에서 못 찾음」을 줬다
export const DAEGU_ONLY = ["air_quality", "subway_times", "traffic_roads", "train_arrivals", "flights", "culture_events", "weather_warnings"];
// 도구 서버에 있지만 부르지 않는 것(유료·막힘 위험·UTIC 계열·개인 단톡 자료 등). 에이전트에게는 아예 안 보이게 막는다
export const BLOCKED = ["coupang_search", "traffic_incidents", "highway_toll", "route_compare", "speed_cameras", "cctv_photo",
  "driver_reports", "crowd_now", "parking", "lpg_prices", "ev_chargers"];
// 도구별 기억 시간(밀리초). 응급실 병상은 자주 바뀌니 짧게
// 「다음 열차」「지금 엶」처럼 시각에 따라 바뀌는 판정이 담긴 것은 1분만 둔다
const TTL: Record<string, number> = { emergency_rooms: 60e3, trains: 60e3, train_arrivals: 60e3, subway_times: 60e3, pharmacies: 60e3, clinics: 60e3, flights: 60e3, route_time: 120e3, traffic_roads: 120e3 };
const DEFAULT_TTL = 5 * 60e3;

export type ToolResult = { tool: string; args: object; ok: boolean; text: string; ms: number; cached: boolean };

let child: ChildProcess | null = null;
let nextId = 1;
const waiting = new Map<number, (m: any) => void>();
const memo = new Map<string, { at: number; r: ToolResult }>();

function start() {
  const c = spawn(process.execPath, [TOOL_SERVER], {
    cwd: path.dirname(TOOL_SERVER),
    env: { ...process.env, DAEGU_TOOLS_CACHE: path.join(ROOT, ".cache", "daegu") },
    stdio: ["pipe", "pipe", "pipe"],
  });
  readline.createInterface({ input: c.stdout! }).on("line", line => {
    let m: any;
    try { m = JSON.parse(line); } catch { return; }
    const w = waiting.get(m.id);
    if (w) { waiting.delete(m.id); w(m); }
  });
  // 도구 서버의 오류 글은 키를 가린 채로 나오지만, 그래도 이 서버 기록에는 첫 줄만 남긴다
  c.stderr!.on("data", d => process.stderr.write(`[도구] ${String(d).split("\n")[0].slice(0, 200)}\n`));
  const gone = (why: string) => {
    process.stderr.write(`[도구] 서버가 끝났어요(${why}). 다음 부를 때 다시 띄워요\n`);
    if (child === c) child = null;
    for (const [id, w] of waiting) { waiting.delete(id); w({ error: { message: "도구 서버가 끝났어요" } }); }
  };
  c.on("exit", code => gone(String(code)));
  // 띄우기 자체가 실패해도(경로 없음 등) HTTP 서버는 살아 있고, 그 조회만 실패로 돌아간다
  c.on("error", e => gone(e.message.slice(0, 80)));
  c.stdin!.on("error", () => {});
  return c;
}

function rpc(method: string, params: object, timeoutMs = 20000): Promise<any> {
  if (!child) child = start();
  const id = nextId++;
  return new Promise(resolve => {
    const t = setTimeout(() => { waiting.delete(id); resolve({ error: { message: `${Math.round(timeoutMs / 1000)}초 안에 답이 없어요` } }); }, timeoutMs);
    waiting.set(id, m => { clearTimeout(t); resolve(m); });
    child!.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

export async function callTool(tool: string, args: object = {}): Promise<ToolResult> {
  if (!TOOL_SERVER) return { tool, args, ok: false, text: "조회 실패: 도구 서버가 설정되지 않았어요(CG_TOOL_SERVER)", ms: 0, cached: false };
  if (!ALLOWED.has(tool)) return { tool, args, ok: false, text: `쓰지 않기로 한 도구예요: ${tool}`, ms: 0, cached: false };
  const key = `${tool} ${JSON.stringify(args)}`;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < (TTL[tool] ?? DEFAULT_TTL)) return { ...hit.r, cached: true, ms: 0 };
  const t0 = performance.now();
  const m = await rpc("tools/call", { name: tool, arguments: args });
  const ms = Math.round(performance.now() - t0);
  const text: string = m.error ? `조회 실패: ${m.error.message}` : (m.result?.content?.[0]?.text ?? "");
  const ok = !m.error && !m.result?.isError;
  const r = { tool, args, ok, text, ms, cached: false };
  if (ok) memo.set(key, { at: Date.now(), r });
  return r;
}

export function stopTools() { child?.kill(); child = null; }
