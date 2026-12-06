// 두뇌(claude -p)의 바깥 연결 관문. claude를 HTTPS_PROXY=이 관문으로 띄워, WebFetch가 실제로 붙는 주소를 연결할 때 검사한다.
// 까닭(Codex 12-03 2회차): WebFetch 앞 훅은 따로 DNS를 풀어 보므로, 이름이 훅 때는 공개 IP로, WebFetch 때는 127.0.0.1로 풀리면(DNS 재바인딩) 막지 못한다.
// 여기서는 이름을 한 번 풀어 모든 주소가 공개 주소일 때만, 그 검사한 IP로 직접 붙는다(다시 풀지 않음). 443(CONNECT)만 열고 평문 HTTP 전달은 하지 않는다.
// Anthropic API 연결도 이 관문을 지난다(공개 주소라 통과). 대구 조회 MCP(Node fetch)는 HTTPS_PROXY를 따르지 않아 그대로 나간다.
import http from "node:http";
import net from "node:net";
import dns from "node:dns/promises";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.ts";
import { privateIp, internalName } from "./net-guard.mjs";

const LOG = path.join(ROOT, ".cache", "agent-guard.log");
const say = (row: object) => { try { fs.appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), proxy: true, ...row }) + "\n", { mode: 0o600 }); } catch {} };

function hostPort(target: string): { host: string; port: number } | null {
  const m = /^\[([^\]]+)\]:(\d+)$/.exec(target) || /^([^:]+):(\d+)$/.exec(target);
  return m ? { host: m[1].toLowerCase().replace(/\.$/, ""), port: Number(m[2]) } : null;
}

// 검사한 주소로만 붙는다. 앞 주소가 안 붙으면 다음 주소(모두 공개 주소로 확인된 것)
function connectAny(addrs: string[], port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    let i = 0;
    const next = (err?: Error) => {
      if (i >= addrs.length) return reject(err || new Error("연결 실패"));
      const s = net.connect({ host: addrs[i++], port });
      s.setTimeout(8000, () => s.destroy(new Error("연결 시간 초과")));
      s.once("connect", () => { s.setTimeout(0); s.removeAllListeners("error"); resolve(s); });
      s.once("error", e => next(e));
    };
    next();
  });
}

export function startEgressProxy(): Promise<number> {
  const server = http.createServer((_req, res) => { res.writeHead(403); res.end(); }); // 평문 HTTP 전달은 하지 않는다(WebFetch는 https로 올려 읽음)
  server.on("connect", async (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    client.on("error", () => {});
    const deny = (code: number, why: string, host = "") => {
      if (host) say({ blocked: true, host, why });
      try { client.end(`HTTP/1.1 ${code} ${code === 403 ? "Forbidden" : "Bad Gateway"}\r\ncontent-length: 0\r\n\r\n`); } catch {}
    };
    const t = hostPort(String(req.url || ""));
    if (!t) return deny(403, "꼴이 아님");
    if (t.port !== 443) return deny(403, "443만 열어요", t.host);
    if (internalName(t.host)) return deny(403, "내부 이름", t.host);
    let addrs: string[];
    if (net.isIP(t.host)) addrs = [t.host];
    else {
      try { addrs = (await dns.lookup(t.host, { all: true })).map(a => a.address); }
      catch { return deny(502, "이름을 못 풂", t.host); }
    }
    if (!addrs.length) return deny(502, "이름을 못 풂", t.host);
    if (addrs.some(a => privateIp(a))) return deny(403, "이 맥 안·내부망 주소", t.host);
    let up: net.Socket;
    try { up = await connectAny(addrs, t.port); } catch (e: any) { return deny(502, `연결 실패 ${String(e?.code || e?.message || "").slice(0, 40)}`, t.host); }
    say({ allowed: true, host: t.host }); // 이름만(쪽 주소·내용은 TLS 안이라 보지도 않음)
    up.on("error", () => client.destroy());
    client.on("error", () => up.destroy());
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head?.length) up.write(head);
    up.pipe(client); client.pipe(up);
    client.on("close", () => up.destroy());
    up.on("close", () => client.destroy());
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => { server.unref(); resolve((server.address() as net.AddressInfo).port); });
  });
}
