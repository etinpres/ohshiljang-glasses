#!/usr/bin/env node
// 행사장 내부 사이트 중계 — 대회 날 현장 노트북에서 돈다(12-03, 「망 막힘 대비 2번」).
// 까닭: 주최 측 미션·일정 사이트가 행사장 내부망에서만 열리면, 서버 맥의 두뇌는 그 주소에 닿지 못한다
//       (지난 대회에서 실제로 있었던 일). 행사장 와이파이에 붙은 현장 노트북가 정해 둔 주소만 대신 열어 준다.
// 지키는 것
// - 테일넷 주소(100.64/10)에서만 듣는다. 행사장 와이파이·바깥에서는 이 중계가 보이지 않는다. 테일넷에서 온 요청만 받는다
// - 열쇠(~/.config/city-glasses/relay-key, 서버 맥과 같은 파일)가 맞아야 받는다
// - 허용 목록(~/.config/city-glasses/venue-allow.txt)에 있는 주소만 연다. 목록이 비면 아무것도 안 연다(기본). 요청마다 다시 읽는다
// - 이 맥 안(127/8)·링크로컬(169.254)·테일넷(100.64/10)·멀티캐스트 주소는 목록에 있어도 열지 않는다
// - 이름은 한 번 풀어 검사한 그 IP로 붙는다(다시 풀지 않음). 리디렉트는 3번까지, 목록 안으로만 따라간다
//   보내기(POST)가 다른 origin으로 넘기라는 답(307·308)을 받으면 따라가지 않는다(그쪽에 보내기로 확인받은 적이 없어서)
// - 경로까지 정한 항목(/schedule 등)은 상류(nginx 등)가 풀어 읽을 수 있는 인코딩(%2e·%2f·%5c·%25·;)이 든 경로를 열지 않는다
// - 한 요청(리디렉트 포함)은 11초 안에 끝낸다(서버 맥 두뇌의 도구 제한 15초보다 먼저 답하게)
// - HTML은 글로 바꿔(제목·본문·목록 안 링크), JSON은 그대로 준다. POST는 JSON만(64KB까지). 화면을 JS로 그리는 쪽은 jsOnly로 알린다
//   (두뇌가 「그 화면을 안경으로 찍어 주세요」로 넘어간다). 브라우저는 넣지 않는다
//   보내기는 서버 맥 쪽(server/venue.mjs)이 사용자의 다음 말로 확인받은 뒤에만 이 중계로 보낸다
// - 로그(~/.cache/city-glasses-relay/relay.log)에는 주소·상태만 남기고 내용은 남기지 않는다
// 쓰는 법(현장 노트북 터미널)
//   node relay.mjs serve                        중계 켜기(포트 18785, 이 맥의 테일넷 주소)
//   node relay.mjs allow <주소> [이름]           목록에 넣기. 예) node relay.mjs allow http://10.0.0.5:8080/ 행사 사이트
//                                               (?day=2 같은 뒤 글은 두뇌에게 보여 줄 주소로 남고, 열 수 있는 범위는 주소의 경로까지로 본다)
//   node relay.mjs allow <주소> insecure [이름]  https인데 자체 서명 인증서일 때만
//   node relay.mjs list | remove <주소> | clear  목록 보기·빼기·비우기
//   node relay.mjs check <주소>                  현장 노트북에서 그 주소가 열리는지 바로 보기(중계·목록을 거치지 않음)
// 시험할 때만: CG_VENUE_DIR(설정 폴더), CG_RELAY_PORT
import http from "node:http";
import https from "node:https";
import net from "node:net";
import dns from "node:dns/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DIR = process.env.CG_VENUE_DIR || path.join(os.homedir(), ".config", "city-glasses");
const KEY_FILE = path.join(DIR, "relay-key");
const ALLOW_FILE = path.join(DIR, "venue-allow.txt");
const LOG_DIR = process.env.CG_VENUE_DIR ? path.join(DIR, "log") : path.join(os.homedir(), ".cache", "city-glasses-relay");
const PORT = Number(process.env.CG_RELAY_PORT || 18785);
// IDLE_MS: 한 번 붙어서 아무 답이 없을 때, TOTAL_MS: 리디렉트까지 한 요청 전체(서버 맥 venue.mjs 13초, 두뇌 도구 제한 15초보다 짧게)
const MAX_BYTES = 3 * 1024 * 1024, MAX_POST = 64 * 1024, MAX_TEXT = 20000, MAX_HOPS = 3, IDLE_MS = 8000, TOTAL_MS = 11000, PER_MIN = 60;

class RelayError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

// ── 주소 검사 ──
function v4Blocked(ip) {
  const [a, b] = ip.split(".").map(Number);
  if (a === 127 || a === 0) return "이 맥 안 주소";
  if (a >= 224) return "멀티캐스트·특수 주소";
  if (a === 169 && b === 254) return "링크로컬 주소";
  if (a === 100 && b >= 64 && b <= 127) return "테일넷 주소";
  return "";
}
export function blockedIp(ip) {
  if (net.isIPv4(ip)) return v4Blocked(ip);
  const v = ip.toLowerCase().replace(/%.*$/, "");
  if (!net.isIPv6(v)) return "주소 꼴이 아님";
  if (v === "::1" || v === "::") return "이 맥 안 주소";
  if (/^fe[89ab]/.test(v)) return "링크로컬 주소";
  if (v.startsWith("ff")) return "멀티캐스트 주소";
  if (v.startsWith("fd7a:115c:a1e0")) return "테일넷 주소";
  // IPv4를 품은 꼴(::ffff:127.0.0.1, ::ffff:7f00:1, ::127.0.0.1)
  const dotted = /(?:^|:)(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (dotted) return v4Blocked(dotted[1]);
  const hex = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v);
  if (hex) { const n = parseInt(hex[1], 16) * 65536 + parseInt(hex[2], 16); return v4Blocked([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".")); }
  return "";
}
const isTailnet = ip => (net.isIPv4(ip) && v4Blocked(ip) === "테일넷 주소") || /^(::ffff:)?100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip) || ip.toLowerCase().startsWith("fd7a:115c:a1e0");
const bare = host => host.replace(/^\[|\]$/g, "");

// ── 허용 목록 ──
// origin·path: 열 수 있는 범위를 맞춰 보는 열쇠. url: 두뇌에게 보여 줄 주소(?day=2 같은 뒤 글을 남김, #은 뺌)
function entryOf(u) {
  let x; try { x = new URL(u); } catch { return null; }
  if (!/^https?:$/.test(x.protocol) || x.username || x.password || !x.hostname) return null;
  return { origin: x.origin, path: x.pathname || "/", url: x.origin + (x.pathname || "/") + x.search };
}
export function readAllow() {
  let txt = ""; try { txt = fs.readFileSync(ALLOW_FILE, "utf8"); } catch { return []; }
  const out = [];
  for (const line of txt.split("\n")) {
    const s = line.trim(); if (!s || s.startsWith("#")) continue;
    const [u, ...rest] = s.split(/\s+/);
    const e = entryOf(u); if (!e) continue;
    const insecure = rest[0] === "insecure";
    out.push({ ...e, insecure, name: (insecure ? rest.slice(1) : rest).join(" ") });
  }
  return out;
}
// 주소 앞부분이 같은 항목: 같은 origin이고, 경로가 항목 경로와 같거나 그 아래(/schedule은 /schedule, /schedule/…만, /schedule2는 아님)
// 경로까지 정한 항목은 상류가 풀어서 다른 경로로 읽을 수 있는 꼴(%2e·%2f·%5c·%25·;)을 받지 않는다(/schedule/..%2fadmin → nginx는 /admin)
const RISKY_PATH = /%2e|%2f|%5c|%25|%3b|;/i;
export function allowedBy(list, u) {
  return list.find(e => e.origin === u.origin && (e.path === "/" ||
    (!RISKY_PATH.test(u.pathname) && (u.pathname === e.path || u.pathname.startsWith(e.path.endsWith("/") ? e.path : e.path + "/")))));
}

// ── 가져오기 ──
// 한 요청 전체 기한(deadline) 안에 끝나지 않으면 기다리지 않는다
function within(p, deadline) {
  let t; const late = new Promise((_, rej) => { t = setTimeout(() => rej(new RelayError(504, `${TOTAL_MS / 1000}초 안에 다 받지 못했어요`)), Math.max(1, deadline - Date.now())); });
  return Promise.race([p, late]).finally(() => clearTimeout(t));
}
async function resolveSafe(host, deadline) {
  const h = bare(host);
  let addrs;
  if (net.isIP(h)) addrs = [{ address: h, family: net.isIP(h) }];
  else { try { addrs = await within(dns.lookup(h, { all: true }), deadline); } catch (e) { if (e instanceof RelayError) throw e; throw new RelayError(502, "이름을 못 풀었어요(행사장 와이파이에 붙어 있는지 보세요)"); } }
  if (!addrs.length) throw new RelayError(502, "이름을 못 풀었어요");
  for (const a of addrs) { const why = blockedIp(a.address); if (why) throw new RelayError(403, `열지 않는 주소예요(${why})`); }
  return addrs[0];
}

function charsetOf(ct, buf) {
  const m = /charset=([\w-]+)/i.exec(ct) || /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.subarray(0, 2048).toString("latin1"));
  return m ? m[1].toLowerCase() : "utf-8";
}
function decodeBody(buf, ct) {
  try { return new TextDecoder(charsetOf(ct, buf)).decode(buf); } catch { return new TextDecoder("utf-8").decode(buf); }
}

function once(u, { method, body, insecure }, addr, deadline) {
  return new Promise((resolve, reject) => {
    const tls = u.protocol === "https:";
    const headers = { "user-agent": "city-glasses-venue-relay/1", accept: "text/html,application/json;q=0.9,*/*;q=0.5", "accept-encoding": "identity" };
    if (body) { headers["content-type"] = "application/json"; headers["content-length"] = Buffer.byteLength(body); }
    const req = (tls ? https : http).request({
      hostname: bare(u.hostname), port: u.port || (tls ? 443 : 80), path: u.pathname + u.search, method, headers,
      // 검사한 그 IP로만 붙는다(이름을 다시 풀지 않음)
      lookup: (_h, opts, cb) => opts && opts.all ? cb(null, [{ address: addr.address, family: addr.family }]) : cb(null, addr.address, addr.family),
      ...(tls ? { servername: net.isIP(bare(u.hostname)) ? undefined : bare(u.hostname), rejectUnauthorized: !insecure } : {}),
      timeout: IDLE_MS,
    }, res => {
      const chunks = []; let size = 0;
      res.on("data", c => { size += c.length; if (size > MAX_BYTES) { req.destroy(new RelayError(413, "응답이 너무 커요(3MB 넘음)")); return; } chunks.push(c); });
      res.on("end", () => resolve({ status: res.statusCode || 0, headers: res.headers, buf: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("timeout", () => req.destroy(new RelayError(504, `${IDLE_MS / 1000}초 동안 답이 없어요`)));
    // 조금씩 흘려보내 오래 붙잡는 곳도 끊는다(리디렉트까지 한 요청 전체 기한)
    const all = setTimeout(() => req.destroy(new RelayError(504, `${TOTAL_MS / 1000}초 안에 다 받지 못했어요`)), Math.max(1, deadline - Date.now()));
    req.on("close", () => clearTimeout(all));
    req.on("error", e => reject(e instanceof RelayError ? e : new RelayError(502, `연결 실패(${e.code || e.message})`)));
    if (body) req.write(body);
    req.end();
  });
}

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEnt = s => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
  if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch { return m; } }
  return ENT[e.toLowerCase()] ?? m;
});
export function htmlToText(html, base, list) {
  const title = decodeEnt((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || "").replace(/\s+/g, " ").trim());
  let s = html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, " ");
  const links = [];
  s.replace(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi, (_m, a, b, c, inner) => {
    let abs; try { abs = new URL(decodeEnt(a ?? b ?? c), base); } catch { return ""; }
    if (!/^https?:$/.test(abs.protocol) || links.length >= 40 || !allowedBy(list, abs)) return "";
    links.push({ text: decodeEnt(inner.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 60), url: abs.href });
    return "";
  });
  s = s.replace(/<(br|hr)\b[^>]*>/gi, "\n").replace(/<\/(p|div|section|article|header|footer|main|li|tr|h[1-6]|table|ul|ol|dt|dd|caption)\s*>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ").replace(/<(td|th)\b[^>]*>/gi, " | ").replace(/<[^>]+>/g, " ");
  s = decodeEnt(s).replace(/[ \t ]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const scripts = (html.match(/<script\b/gi) || []).length;
  const shell = scripts > 0 || /<div[^>]+id=["'](root|app|__next|__nuxt)["'][^>]*>\s*<\/div>/i.test(html);
  // jsOnly: 읽을 본문이 없을 때만(비었거나 「불러오는 중…」·Loading뿐). 짧아도 글이 있으면 그 글을 주고 thin으로 알린다(짧은 일정 안내를 버리지 않게)
  const jsOnly = shell && !s.replace(/loading|로딩\s*중|불러오는\s*중|잠시만\s*기다려\s*주세요|[.…·\s]/gi, "");
  const thin = shell && !jsOnly && s.length < 200;
  return { title, text: s.slice(0, MAX_TEXT), truncated: s.length > MAX_TEXT, links, jsOnly, ...(thin ? { thin } : {}) };
}

// 목록을 지키며 가져온다. check(목록 무시)는 현장 노트북에서 사람이 직접 칠 때만
export async function relayFetch({ url, method = "GET", json }, { list = readAllow(), check = false } = {}) {
  method = String(method || "GET").toUpperCase();
  if (method !== "GET" && method !== "POST") throw new RelayError(400, "GET·POST만 돼요");
  let body = null;
  if (method === "POST") {
    if (json === undefined || json === null || typeof json !== "object") throw new RelayError(400, "POST는 JSON(객체)만 보내요");
    body = JSON.stringify(json);
    if (Buffer.byteLength(body) > MAX_POST) throw new RelayError(413, "보낼 JSON이 64KB를 넘어요");
  }
  let u; try { u = new URL(String(url || "")); } catch { throw new RelayError(400, "주소 꼴이 아니에요"); }
  if (!/^https?:$/.test(u.protocol)) throw new RelayError(400, "http·https 주소만 돼요");
  if (u.username || u.password) throw new RelayError(400, "주소에 사용자 이름·암호를 넣을 수 없어요");
  const deadline = Date.now() + TOTAL_MS;
  for (let hop = 0; ; hop++) {
    const entry = allowedBy(list, u);
    if (!entry && !check) throw new RelayError(403, hop ? `목록 밖 주소로 넘기려 해서 막았어요(${u.origin})` : `목록에 없는 주소예요(${u.origin}${u.pathname})`);
    if (Date.now() >= deadline) throw new RelayError(504, `${TOTAL_MS / 1000}초 안에 다 받지 못했어요`);
    const addr = await resolveSafe(u.hostname, deadline);
    const r = await once(u, { method, body, insecure: !!entry?.insecure }, addr, deadline);
    if (r.status >= 300 && r.status < 400 && r.headers.location) {
      if (hop >= MAX_HOPS) throw new RelayError(508, "넘기기(리디렉트)가 너무 많아요");
      let next; try { next = new URL(String(r.headers.location), u); } catch { throw new RelayError(502, "넘기는 주소가 꼴이 아니에요"); }
      if (!/^https?:$/.test(next.protocol)) throw new RelayError(403, "http·https가 아닌 곳으로 넘기려 해서 막았어요");
      if (r.status === 307 || r.status === 308) {
        // 보내기를 다른 origin으로 다시 보내라는 답은 따르지 않는다(사용자는 처음 주소로 보내기로만 확인했다)
        if (body && next.origin !== u.origin) throw new RelayError(403, `보낼 곳(${u.origin})이 다른 곳(${next.origin})으로 넘기려 해서 그쪽으로는 보내지 않았어요`);
      } else { method = "GET"; body = null; }
      u = next; continue;
    }
    const ct = String(r.headers["content-type"] || "").toLowerCase();
    const out = { ok: r.status < 400, status: r.status, url: u.href, contentType: ct.split(";")[0] };
    const text = () => decodeBody(r.buf, ct);
    if (/json/.test(ct)) { const t = text(); try { return { ...out, kind: "json", json: JSON.parse(t) }; } catch { return { ...out, kind: "text", text: t.slice(0, MAX_TEXT), truncated: t.length > MAX_TEXT }; } }
    if (/html|xml/.test(ct) || (!ct && /^\s*</.test(r.buf.subarray(0, 200).toString("latin1")))) return { ...out, kind: "html", ...htmlToText(text(), u, check ? [{ origin: u.origin, path: "/" }] : list) };
    if (/^text\//.test(ct) || !ct) { const t = text(); return { ...out, kind: "text", text: t.slice(0, MAX_TEXT), truncated: t.length > MAX_TEXT }; }
    return { ...out, kind: "binary", bytes: r.buf.length };
  }
}

// ── 중계 서버 ──
function readKey() { try { const k = fs.readFileSync(KEY_FILE, "utf8").trim(); return k.length >= 32 ? k : ""; } catch { return ""; } }
const digest = s => crypto.createHash("sha256").update(s).digest();
function tailnetIp() {
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === "IPv4" && isTailnet(a.address)) return a.address;
  return "";
}
function log(row) {
  try { fs.mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 }); fs.appendFileSync(path.join(LOG_DIR, "relay.log"), JSON.stringify({ at: new Date().toISOString(), ...row }) + "\n", { mode: 0o600 }); } catch {}
}
const where = u => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return String(u || "").slice(0, 80); } };

function serve() {
  const key = readKey();
  if (!key) die(`열쇠 파일이 없거나 짧아요: ${KEY_FILE}(서버 맥에서 보낸 relay-key를 여기에 두세요)`);
  const host = process.env.CG_RELAY_HOST || tailnetIp();
  if (!host || !isTailnet(host)) die("테일넷 주소(100.x)를 못 찾았어요. Tailscale을 켜고 로그인한 뒤 다시 켜요");
  const hits = [];
  const server = http.createServer((req, res) => {
    // 어떤 요청이 도중에 끊기거나(본문을 보내다 끊음 등) 예외가 나도 중계는 계속 돈다
    handle(req, res).catch(() => { try { if (!res.headersSent) { res.writeHead(500); res.end(); } else res.end(); } catch {} });
  });
  const handle = async (req, res) => {
    const send = (code, obj) => { if (res.headersSent || res.destroyed) return; res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }); res.end(JSON.stringify(obj)); };
    const peer = req.socket.remoteAddress || "";
    if (!isTailnet(peer)) return send(403, { error: "테일넷에서만 받아요" });
    const got = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization || ""))?.[1] || "";
    if (!crypto.timingSafeEqual(digest(got), digest(key))) { log({ denied: "열쇠", peer }); return send(401, { error: "열쇠가 맞지 않아요" }); }
    const now = Date.now(); while (hits.length && now - hits[0] > 60e3) hits.shift();
    if (hits.length >= PER_MIN) return send(429, { error: "1분에 60번까지만 받아요" });
    hits.push(now);
    const url = new URL(req.url || "/", "http://relay");
    if (req.method === "GET" && url.pathname === "/health") return send(200, { ok: true, sites: readAllow().length });
    if (req.method === "GET" && url.pathname === "/sites") return send(200, { sites: readAllow().map(e => ({ url: e.url, name: e.name })) });
    if (req.method !== "POST" || url.pathname !== "/fetch") return send(404, { error: "없는 길이에요" });
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_POST + 4096) return send(413, { error: "요청이 너무 커요" }); chunks.push(c); }
    let ask; try { ask = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { return send(400, { error: "JSON이 아니에요" }); }
    const t0 = performance.now();
    try {
      const out = await relayFetch({ url: ask?.url, method: ask?.method, json: ask?.json });
      log({ method: String(ask?.method || "GET").toUpperCase(), to: where(out.url), status: out.status, kind: out.kind, jsOnly: out.jsOnly || undefined, ms: Math.round(performance.now() - t0) });
      return send(200, out);
    } catch (e) {
      const code = e instanceof RelayError ? e.code : 500;
      log({ method: String(ask?.method || "GET").toUpperCase(), to: where(ask?.url), blocked: code, why: String(e.message).slice(0, 80), ms: Math.round(performance.now() - t0) });
      return send(code, { error: String(e.message || e) });
    }
  };
  server.listen(PORT, host, () => console.log(`행사장 중계 켜짐: http://${host}:${PORT}  (목록 ${readAllow().length}곳, 목록: ${ALLOW_FILE})`));
}

// ── 목록 명령 ──
function writeAllow(lines) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(ALLOW_FILE, lines.length ? lines.join("\n") + "\n" : "", { mode: 0o600 });
}
function rawLines() { try { return fs.readFileSync(ALLOW_FILE, "utf8").split("\n").filter(l => l.trim() && !l.trim().startsWith("#")); } catch { return []; } }
async function allow(u, rest) {
  const e = entryOf(u); if (!e) die(`http:// 또는 https://로 시작하는 주소를 넣어요: ${u}`);
  const host = bare(new URL(u).hostname);
  try { const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }); for (const a of addrs) { const why = blockedIp(a.address); if (why) die(`이 주소는 넣어도 열지 않아요(${why}): ${u}`); } }
  catch (err) { if (err?.code) console.log(`(지금은 이름이 안 풀려요: ${host}. 행사장 와이파이에서는 풀릴 수 있어 그대로 넣어요)`); }
  const url = e.url;
  const lines = rawLines().filter(l => entryOf(l.trim().split(/\s+/)[0])?.url !== url);
  lines.push([url, ...rest].join(" "));
  writeAllow(lines);
  console.log(`넣었어요: ${url}${rest.length ? "  " + rest.join(" ") : ""}  (목록 ${lines.length}곳)`);
}
function list() {
  const l = readAllow();
  if (!l.length) return console.log("목록이 비어 있어요(아무 주소도 안 열어요)");
  for (const e of l) console.log(`${e.url}${e.insecure ? "  [인증서 무시]" : ""}${e.name ? "  " + e.name : ""}`);
}
function remove(u) {
  const e = entryOf(u); if (!e) die("주소 꼴이 아니에요");
  const before = rawLines(); const after = before.filter(l => entryOf(l.trim().split(/\s+/)[0])?.url !== e.url);
  writeAllow(after); console.log(before.length === after.length ? "목록에 없던 주소예요" : `뺐어요(목록 ${after.length}곳)`);
}
async function check(u) {
  try {
    const out = await relayFetch({ url: u }, { list: [], check: true });
    console.log(`${out.status} ${out.contentType || ""} ${out.kind}${out.jsOnly ? " (JS로 그리는 쪽 같아요 — 글이 비어요)" : ""}`);
    if (out.title) console.log(`제목: ${out.title}`);
    console.log(String(out.text ?? JSON.stringify(out.json ?? "")).slice(0, 400));
  } catch (e) { console.log(`안 열려요: ${e.message}`); process.exitCode = 1; }
}
function die(msg) { console.error(msg); process.exit(1); }

// 폴더 이름에 빈칸·한글이 있거나 바로가기(/tmp → /private/tmp)를 거쳐도 맞게: 파일 URL을 OS 경로로 바꾸고 실제 경로끼리 비교
const realOf = p => { try { return fs.realpathSync(p).normalize("NFC"); } catch { return path.resolve(p).normalize("NFC"); } };
const isMain = !!process.argv[1] && realOf(process.argv[1]) === realOf(fileURLToPath(import.meta.url));
if (isMain) {
  const [cmd, a1, ...rest] = process.argv.slice(2);
  if (cmd === "serve") serve();
  else if (cmd === "allow" && a1) await allow(a1, rest);
  else if (cmd === "list") list();
  else if (cmd === "remove" && a1) remove(a1);
  else if (cmd === "clear") { writeAllow([]); console.log("목록을 비웠어요(아무 주소도 안 열어요)"); }
  else if (cmd === "check" && a1) await check(a1);
  else die("쓰는 법: node relay.mjs serve | allow <주소> [insecure] [이름] | list | remove <주소> | clear | check <주소>");
}
