// 두뇌(server/agent.ts의 claude -p) WebFetch 앞 관문(PreToolUse 훅). 이 맥 안·사설망·tailnet 주소는 읽지 못하게 막는다.
// 까닭: 공개 주소로 들어온 말과 웹에서 읽은 글(남이 심어 둔 지시)이 그대로 두뇌에 들어간다. WebFetch는 이 맥에서 직접 주소를 읽으므로
// 127.0.0.1·*.ts.net(이 맥의 tailnet 전용 서비스)·사설 IP를 열면 바깥에서 이 맥 안 서비스를 들여다볼 수 있다.
// 이 훅은 모델에게 까닭을 알려 주는 첫 관문이다. 실제로 붙는 주소는 server/egress-proxy.ts가 연결할 때 다시 본다(DNS가 훅 때와 다르게 풀려도 막힘)
// 훅 입력(stdin JSON): { tool_name, tool_input: { url, prompt } }. 막을 때는 종료 코드 2와 stderr 까닭(모델이 읽음)
import dns from "node:dns/promises";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import { privateIp, internalName } from "./net-guard.mjs";

const LOG = path.join(path.dirname(new URL(import.meta.url).pathname), "..", ".cache", "agent-guard.log");
const say = (row) => { try { fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...row }) + "\n", { mode: 0o600 }); } catch {} };

async function check(raw) {
  let u;
  try { u = new URL(String(raw || "")); } catch { return "주소 꼴이 아니에요"; }
  if (!/^https?:$/.test(u.protocol)) return "http·https 주소만 읽어요";
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (internalName(host)) return "이 맥 안·내부망 주소는 읽지 않아요";
  if (net.isIP(host)) return privateIp(host) ? "이 맥 안·내부망 주소는 읽지 않아요" : "";
  let addrs = [];
  // 이름을 못 풀면 막는다(확인 못 한 주소는 열지 않음)
  try { addrs = await dns.lookup(host, { all: true }); } catch { return "주소를 확인할 수 없어요"; }
  if (!addrs.length) return "주소를 확인할 수 없어요";
  return addrs.some(a => privateIp(a.address)) ? "이 맥 안·내부망으로 풀리는 주소는 읽지 않아요" : "";
}

let input = "";
process.stdin.on("data", d => { input += d; });
process.stdin.on("end", async () => {
  let j = {};
  try { j = JSON.parse(input); } catch {}
  const url = j?.tool_input?.url;
  const why = await check(url);
  if (why) {
    say({ blocked: true, tool: j?.tool_name, host: (() => { try { return new URL(url).hostname; } catch { return ""; } })(), why });
    process.stderr.write(`막음: ${why}. 공개 웹 주소만 읽을 수 있어요.`);
    process.exit(2);
  }
  // 통과한 것도 이름만 남긴다(훅이 실제로 불리는지 보는 증거, 쪽 주소·질문은 남기지 않음)
  say({ allowed: true, tool: j?.tool_name, host: (() => { try { return new URL(url).hostname; } catch { return ""; } })() });
  process.exit(0);
});
