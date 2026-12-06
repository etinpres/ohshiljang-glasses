// 두뇌 LLM: 이 맥의 구독 claude CLI를 부른다(새 가입·새 키 없음).
// 두 길을 둔다.
//  - oneShot: 물을 때마다 claude -p를 새로 띄운다(가볍게: 설정·MCP·도구 끔)
//  - warm: claude -p 하나를 stream-json으로 띄워 두고 줄마다 질문을 넣는다(띄우는 시간을 아낌)
import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";
import { LLM_MODEL } from "./config.ts";

const BASE = ["--model", LLM_MODEL, "--setting-sources", "", "--strict-mcp-config", "--tools", "",
  "--output-format", "stream-json", "--include-partial-messages", "--verbose"];

export type LlmOut = { text: string; firstTokenMs: number | null; totalMs: number; mode: string };

function textDelta(ev: any): string {
  const e = ev?.type === "stream_event" ? ev.event : null;
  return e?.type === "content_block_delta" && e.delta?.type === "text_delta" ? e.delta.text : "";
}

export function oneShot(system: string, user: string, onDelta?: (t: string) => void, timeoutMs = 30000): Promise<LlmOut> {
  const t0 = performance.now();
  return new Promise(resolve => {
    const c = spawn("claude", ["-p", "--system-prompt", system, ...BASE], { stdio: ["pipe", "pipe", "ignore"] });
    let text = "", first: number | null = null, done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(t); resolve({ text, firstTokenMs: first, totalMs: Math.round(performance.now() - t0), mode: "oneShot" }); };
    const t = setTimeout(() => { c.kill(); finish(); }, timeoutMs);
    readline.createInterface({ input: c.stdout! }).on("line", line => {
      let ev: any; try { ev = JSON.parse(line); } catch { return; }
      const d = textDelta(ev);
      if (d) { if (first === null) first = Math.round(performance.now() - t0); text += d; onDelta?.(d); }
      if (ev.type === "result") { if (!text && typeof ev.result === "string") text = ev.result; finish(); }
    });
    c.on("exit", finish);
    c.on("error", finish); // claude가 PATH에 없어도 서버는 죽지 않고 빈 답으로 끝낸다
    c.stdin!.on("error", () => {});
    c.stdin!.end(user);
  });
}

// ---- 띄워 둔 프로세스 -------------------------------------------------------------
// 질문이 쌓이면 맥락이 길어지니 몇 번 쓰면 새로 띄운다. 한 번에 한 질문만 넣는다.
class Warm {
  c: ChildProcess | null = null;
  uses = 0;
  queue: Promise<unknown> = Promise.resolve();
  onLine: ((ev: any) => void) | null = null;
  system: string;
  constructor(system: string) { this.system = system; }
  spawn() {
    const c = spawn("claude", ["-p", "--system-prompt", this.system, "--input-format", "stream-json", ...BASE], { stdio: ["pipe", "pipe", "ignore"] });
    readline.createInterface({ input: c.stdout! }).on("line", line => {
      let ev: any; try { ev = JSON.parse(line); } catch { return; }
      this.onLine?.(ev);
    });
    // 예전 프로세스(8번 쓰고 바꾼 것)가 끝날 때 새 질문을 빈 답으로 끝내지 않도록, 지금 프로세스의 끝만 받는다
    const gone = () => { if (this.c !== c) return; this.c = null; this.onLine?.({ type: "result", exited: true }); };
    c.on("exit", gone);
    c.on("error", gone);
    c.stdin!.on("error", () => {});
    this.c = c; this.uses = 0;
  }
  ask(user: string, onDelta?: (t: string) => void, timeoutMs = 30000): Promise<LlmOut> {
    const run = () => new Promise<LlmOut>(resolve => {
      if (!this.c || this.uses >= 8) { this.c?.kill(); this.spawn(); }
      this.uses++;
      const t0 = performance.now();
      let text = "", first: number | null = null, done = false;
      const finish = () => { if (done) return; done = true; clearTimeout(t); this.onLine = null; resolve({ text, firstTokenMs: first, totalMs: Math.round(performance.now() - t0), mode: "warm" }); };
      const t = setTimeout(() => { this.c?.kill(); finish(); }, timeoutMs);
      this.onLine = ev => {
        const d = textDelta(ev);
        if (d) { if (first === null) first = Math.round(performance.now() - t0); text += d; onDelta?.(d); }
        if (ev.type === "result") { if (!text && typeof ev.result === "string") text = ev.result; finish(); }
      };
      this.c!.stdin!.write(JSON.stringify({ type: "user", message: { role: "user", content: user } }) + "\n");
    });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
  // 미리 띄워 두기(첫 질문 전에 프로세스를 데워 둔다)
  prewarm() { if (!this.c) this.spawn(); }
  stop() { this.c?.kill(); this.c = null; }
}

// ---- 말 나누기(라우터) ----------------------------------------------------------------
export const ROUTER_SYSTEM = `너는 스마트 안경의 대구 도시 비서 라우터다. 사용자 말을 보고 JSON 한 줄만 낸다(설명·코드블록 없이).
꼴: {"intent":"kid_fever|pharmacy|er|clinic|commute|train|flight|drive|other","dest":"","from":"","to":"","dept":"","reply":""}
- kid_fever: 아이·아기가 아프거나 열이 남. pharmacy: 약국. er: 응급실. clinic: 병원·의원(dept에 진료과).
- commute: 날씨·우산·미세먼지·지하철·출근. train: 기차·KTX·SRT(from·to 역 이름, 기본 from 동대구). flight: 비행기·공항(to에 도착지).
- drive: 차·길·막힘·네비(dest에 목적지, '회사'면 "회사").
- other: 위에 없음. 이때만 reply에 한국어 한두 문장으로 짧게 답한다(모르는 실시간 정보는 지어내지 말고 할 수 있는 것을 알려 준다).`;

let router: Warm | null = null;
export function routerWarm() { router ??= new Warm(ROUTER_SYSTEM); return router; }
export function stopLlm() { router?.stop(); }

export async function route(user: string): Promise<{ parsed: any; out: LlmOut }> {
  const out = await routerWarm().ask(user);
  const m = out.text.match(/\{[\s\S]*\}/);
  let parsed: any = null;
  try { parsed = m ? JSON.parse(m[0]) : null; } catch { parsed = null; }
  return { parsed, out };
}
export { Warm };
