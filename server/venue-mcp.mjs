// 두뇌(claude -p)에 붙이는 MCP 서버(stdio, 한 줄에 JSON-RPC 하나): 도구 venue_site 하나. server/venue.mjs로 현장 노트북 중계만 부른다.
// server/agent.ts가 중계 설정이 있을 때만 --mcp-config에 넣고 mcp__venue__venue_site를 허락한다.
import readline from "node:readline";
import { venueSite } from "./venue.mjs";

const TOOL = {
  name: "venue_site",
  description: "행사장 안에서만 열리는 사이트(주최 측 미션·일정·안내·제출 사이트, 행사장 내부 주소)를 행사장에 있는 노트북(중계)이 대신 열어 준다. 정해 둔 주소 목록 안에서만 열린다. url을 비우고 부르면 열 수 있는 사이트 목록을 준다. HTML은 글로, JSON API는 그대로 온다. 일반 웹사이트는 이 도구가 아니라 WebFetch로 읽는다.",
  inputSchema: {
    type: "object",
    properties: {
      url: { type: "string", description: "열 주소(http://… 또는 https://…). 비우면 열 수 있는 사이트 목록" },
      method: { type: "string", enum: ["GET", "POST"], description: "기본 GET. POST는 사용자가 무엇을 보내 달라고 분명히 말하고 내용을 확인했을 때만" },
      json: { type: "object", description: "POST로 보낼 JSON(객체)" },
    },
  },
};

const send = m => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
readline.createInterface({ input: process.stdin }).on("line", async line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (!m || typeof m !== "object" || m.id === undefined || m.id === null) return; // 알림(initialized 등)은 답하지 않는다
  try {
    if (m.method === "initialize") return send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "venue", version: "1.0.0" } } });
    if (m.method === "ping") return send({ id: m.id, result: {} });
    if (m.method === "tools/list") return send({ id: m.id, result: { tools: [TOOL] } });
    if (m.method === "tools/call") {
      if (m.params?.name !== TOOL.name) return send({ id: m.id, error: { code: -32602, message: "없는 도구" } });
      const a = m.params?.arguments || {};
      const r = await venueSite({ url: typeof a.url === "string" ? a.url.trim() : "", method: a.method, json: a.json });
      return send({ id: m.id, result: { content: [{ type: "text", text: r.text }], ...(r.isError ? { isError: true } : {}) } });
    }
    return send({ id: m.id, error: { code: -32601, message: "없는 방법" } });
  } catch (e) {
    return send({ id: m.id, error: { code: -32603, message: String(e?.message || e).slice(0, 200) } });
  }
});
