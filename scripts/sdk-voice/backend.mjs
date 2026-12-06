// 안경 앱(AIUI) 음성 통화용 세션 백엔드 — 공식 agora-aiui-sdk 예제 백엔드의 세션 규약을 그대로 쓰고,
// 에이전트를 띄우는 부분만 우리 것(ARES 한국어 듣기 + 우리 두뇌 llm.url + MiniMax 한국어 목소리 + 말 끝 480ms)으로 바꾼다.
// 예제는 AI Studio의 pipeline_id를 쓰지만, 우리는 /join 에 properties를 직접 넣는다(12-03 브라우저 시험으로 확인한 모양).
//
// 준비(한 번): git clone https://github.com/yodaos-project/agora-aiui-sdk .cache/sdk/agora-aiui-sdk && (cd .cache/sdk/agora-aiui-sdk && npm ci && npm run example:prepare)
// 실행: node scripts/sdk-voice/backend.mjs   (127.0.0.1:18796, 바깥에서는 두뇌 서버가 /voice/ 를 넘겨줌)
// 열쇠: 안경 앱은 두뇌와 같은 열쇠(~/.config/city-glasses/cg-api-key)를 Bearer로 보낸다. Agora 인증서·고객 비밀은 이 맥에만 있다.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { readAgoraEnv, readCgKey, brainProperties } from "../agora-props.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const SDK = path.join(ROOT, ".cache/sdk/agora-aiui-sdk");
if (!fs.existsSync(path.join(SDK, "node_modules"))) { console.error(`SDK가 없어요: ${SDK} (머리말의 준비 줄을 먼저)`); process.exit(1); }
const load = (p) => import(pathToFileURL(path.join(SDK, p)).href);
const { createSessionService } = await load("examples/server/sessions.js");
const { createVoiceHandler, bearerAuthorizer } = await load("examples/server/http.js");
const { historySnapshot } = await load("src/transcripts.js");
const { ConvoAITokenBuilder } = createRequire(path.join(SDK, "package.json"))("agora-token");

const env = readAgoraEnv();
const APP = env.AGORA_APP_ID, CERT = env.AGORA_APP_CERTIFICATE;
const AUTH = "Basic " + Buffer.from(`${env.AGORA_CUSTOMER_ID}:${env.AGORA_CUSTOMER_SECRET}`).toString("base64");
const API = `https://api.agora.io/api/conversational-ai-agent/v2/projects/${APP}`;
const WHIP = process.env.AGORA_WHIP_BASE_URL || "https://ap-webrtc-whip.ap.sd-rtn.com";
const cgKey = readCgKey();
const elKeyFile = (process.env.CG_ELEVENLABS_KEY_FILE || path.join(os.homedir(), ".config/city-glasses/elevenlabs.key"));
const elKey = fs.existsSync(elKeyFile) ? fs.readFileSync(elKeyFile, "utf8").trim() : "";
const hide = (s) => [[APP, "<APP_ID>"], [cgKey, "<KEY>"], [elKey, "<EL_KEY>"]].reduce((t, [k, r]) => k ? t.split(k).join(r) : t, String(s));
const t = () => new Date().toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul", hour12: false });

async function agora(method, p, body) {
  const r = await fetch(`${API}${p}`, { method, headers: { authorization: AUTH, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
  const text = await r.text();
  let json = {}; try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

// 예제 agora.js의 createAgoraAgentFactory와 같은 모양(start/stop/getTranscripts)
function createAgent({ sessionId, channel, uid, botUid, maxDurationSeconds }) {
  const lifetime = Math.min(maxDurationSeconds, 86400);
  let agentId, tried = false;
  return {
    async start() {
      tried = true;
      // 두뇌 공개 주소는 부를 때마다 읽는다(CG_PUBLIC_URL, 없으면 .cache/public-url 한 줄)(예비 터널로 바뀌어도 백엔드를 다시 켜지 않게)
      const pub = (process.env.CG_PUBLIC_URL || fs.readFileSync(path.join(ROOT, ".cache/public-url"), "utf8")).trim();
      const token = ConvoAITokenBuilder.buildToken(APP, CERT, channel, botUid, lifetime, lifetime);
      const t0 = performance.now();
      const client = clientOf.get(sessionId) || "";
      const r = await agora("POST", "/join", {
        name: `cg-${sessionId}`,
        properties: {
          channel, token, agent_rtc_uid: botUid, remote_rtc_uids: [uid], enable_string_uid: true, idle_timeout: 60,
          advanced_features: { enable_rtm: true }, parameters: { data_channel: "rtm" },
          ...brainProperties({ pub, cgKey, client }),
        },
      });
      console.log(`${t()} 에이전트 띄우기 ${r.status} · ${Math.round(performance.now() - t0)}ms · 세션 ${sessionId.slice(0, 8)}${client ? ` · 안경 번호 ${client.slice(0, 4)}…` : " · 안경 번호 없음"}`);
      if (r.status !== 200 || !r.json.agent_id) { console.log(`  답: ${hide(r.text).slice(0, 300)}`); throw new Error("join failed"); }
      agentId = r.json.agent_id;
    },
    async stop() {
      if (!agentId && tried) {
        // 답을 못 받았어도 클라우드에는 떠 있을 수 있다 → 같은 채널 에이전트를 찾아 내린다
        // 목록을 못 읽었거나 내리기가 실패하면 throw → SDK가 정리를 다시 시도한다. 목록이 비면(안 떴거나 이미 내림) 끝
        const l = await agora("GET", `/agents?channel=${encodeURIComponent(channel)}&state=0,1,2,3&limit=20`);
        if (l.status !== 200) throw new Error(`list ${l.status}`);
        for (const a of l.json?.data?.list || []) {
          if (!a.agent_id) continue;
          const r = await agora("POST", `/agents/${a.agent_id}/leave`);
          if (r.status !== 200 && r.status !== 404) throw new Error(`leave ${r.status}`);
        }
        tried = false;
        return;
      }
      clientOf.delete(sessionId);
      if (!agentId) return;
      const r = await agora("POST", `/agents/${agentId}/leave`);
      if (r.status !== 200 && r.status !== 404) throw new Error(`leave ${r.status}`);
      console.log(`${t()} 에이전트 내림 · 세션 ${sessionId.slice(0, 8)}`);
      agentId = null;
    },
    async getTranscripts() {
      if (!agentId) return [];
      const r = await agora("GET", `/agents/${agentId}/history`);
      return r.status === 200 ? historySnapshot(r.json.contents || []) : [];
    },
  };
}

const base = createSessionService({ appId: APP, certificate: CERT, createAgent, baseURL: WHIP, maxSessions: 4 });
// 안경 앱은 켤 때마다 번호를 만들어 X-CG-Client 머리글로 보낸다(SDK에 넘긴 fetch가 모든 세션 요청에 붙임).
// 열쇠가 맞으면 그 번호를 세션 주인(owner)으로 삼아 같은 앱만 그 세션을 다루게 하고, 세션 번호 → 앱 번호를 적어 두었다가
// 에이전트를 띄울 때 llm.params.cg_client로 넣는다(두뇌가 안경마다 대화·찍기 신호를 나눔). 번호가 없으면 예제 그대로(demo-user)
const clientOf = new Map();
const service = Object.create(base, { createSession: { value: (owner, body) => {
  const r = base.createSession(owner, body);
  if (r?.id && owner.startsWith("cg:")) {
    clientOf.set(r.id, owner.slice(3));
    if (clientOf.size > 200) clientOf.delete(clientOf.keys().next().value); // 에이전트를 못 띄운 세션이 쌓이지 않게
  }
  return r;
} } });
const bearer = bearerAuthorizer(cgKey);
const authorize = (req) => {
  const owner = bearer(req);
  if (!owner) return null;
  const c = String(req.headers["x-cg-client"] || "");
  return /^[a-z0-9]{8,32}$/.test(c) ? `cg:${c}` : owner;
};
// 두뇌 서버가 Origin을 떼고 넘기므로 여기서는 Origin 허용 목록이 필요 없다(바로 붙는 로컬 시험만 CG_VOICE_ORIGINS로)
const handler = createVoiceHandler({ service, authorize,
  allowedOrigins: (process.env.CG_VOICE_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean) });
const { createServer } = await import("node:http");
const server = createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  res.on("finish", () => { if (!/\/(renew|token|rtm-token|transcripts)$/.test(p)) console.log(`${t()} ${req.method} ${p.replace(/[\da-f-]{36}/, "<id>")} → ${res.statusCode}`); });
  handler(req, res);
});
server.requestTimeout = 20000;
server.headersTimeout = 10000;
setInterval(() => void service.sweep(), 10000).unref();
const PORT = Number(process.env.CG_VOICE_PORT || 18796);
server.listen(PORT, "127.0.0.1", () => console.log(`${t()} 음성 세션 백엔드: http://127.0.0.1:${PORT} (PID ${process.pid}) · WHIP ${WHIP}`));
for (const sig of ["SIGINT", "SIGTERM"]) process.once(sig, async () => {
  server.close();
  const dead = setTimeout(() => process.exit(1), 20000);
  try { await service.close(); clearTimeout(dead); process.exit(0); }
  catch { console.error("에이전트 정리를 확인 못 했어요. 콘솔에서 남은 에이전트를 확인하세요."); process.exit(1); }
});
