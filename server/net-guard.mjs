// 두뇌(claude -p)가 읽으면 안 되는 주소 판정. WebFetch 앞 훅(server/fetch-guard.mjs)과 바깥 연결 관문(server/egress-proxy.ts)이 같이 쓴다.
// 이 맥 안(127.0.0.1)·사설망·tailnet(100.64/10, *.ts.net)·링크 로컬·IPv4를 품은 IPv6 꼴은 모두 「안」으로 본다
import net from "node:net";

export function privateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const x = ip.toLowerCase();
  // IPv4를 품은 IPv6 꼴(매핑 ::ffff:…, 호환 ::a.b.c.d·::7f00:1, NAT64 64:ff9b::)은 URL 파서가 16진수로 바꿔 놓아 IPv4 규칙을 비켜 갈 수 있다 → 통째로 막는다(공개 웹에 쓸 일이 없음)
  if (x.startsWith("::ffff:") || x.startsWith("64:ff9b:") || /^::[0-9a-f]{1,4}(:[0-9a-f]{1,4})?$/.test(x) || /^::\d+\.\d+\.\d+\.\d+$/.test(x)) return true;
  return x === "::" || x === "::1" || x.startsWith("fc") || x.startsWith("fd") || x.startsWith("fe8") || x.startsWith("fe9") || x.startsWith("fea") || x.startsWith("feb") || x.startsWith("fec") || x.startsWith("ff") || x.startsWith("2001:db8") || x.startsWith("100:");
}

// 이름만 보고 막는 것(DNS 없이): localhost, 내부 이름, tailnet 이름, 점 없는 이름
export function internalName(host) {
  const h = String(host || "").replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  return !h || h === "localhost" || /\.(localhost|local|internal|lan|home|ts\.net|beta\.tailscale\.net)$/.test(h) || (!h.includes(".") && !net.isIP(h));
}
