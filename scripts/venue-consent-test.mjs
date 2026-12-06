// 행사장 보내기(POST) 승낙 판정 시험: server/venue.mjs saysSend. 한 줄: node scripts/venue-consent-test.mjs (틀리면 끝 코드 1)
// 12-03 Codex 6·7회차와 검토 지적(「어」·「웅」 혼자는 승낙 아님)을 모은 것. 판정을 바꾸면 여기에 사례를 더한다
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { saysSend, sendGate } from "../server/venue.mjs";
const yes = ["응", "네", "예", "보내", "보내세요", "오실장, 보내", "응 그대로 보내 줘", "오실장, 응 보내", "네, 보내 주세요", "좋아", "그래 제출해", "보내 줘", "그대로 해", "응, 보내도 돼", "맞아", "예 그렇게 해 주세요", "어 보내", "어, 응", "웅 보내 줘", "오케이"];
const no = ["어", "어…", "웅", "어 어", "어...", "웅 웅", "어, 오늘 일정표 열어 줘", "응 근데 팀 이름 바꿔", "네 오늘 일정 알려줘", "언제 보내면 돼요?", "언제 보내면 돼요", "보내도 될까", "보낼 내용이 뭐야", "어떻게 보내", "팀 이름 맞아?", "현장 노트북 켜 줘", "보내지 마", "잠깐만", "다음에 해", "나중에 보내", "해", "", "오늘 일정 다시 알려줘"];
const bad = [...yes.filter(x => !saysSend(x)).map(x => `승낙이어야 함: 「${x}」`), ...no.filter(x => saysSend(x)).map(x => `아님이어야 함: 「${x}」`)];
console.log(`승낙 ${yes.length}가지 · 아님 ${no.length}가지 → ${bad.length ? "틀림\n" + bad.join("\n") : "모두 맞음"}`);

// 차례 흐름(sendGate): 두뇌가 부름 → 사용자 말 → 다시 부름. 사이에 낀 말이 거절이면 다음 「네」는 승낙이 아니다(Codex 12-04 제출 저장소 검토 P1)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cg-turn-"));
process.env.CG_VENUE_TURN_DIR = dir;
const say = (n, text, prev = "") => fs.writeFileSync(path.join(dir, `${process.ppid}.json`), JSON.stringify({ n, text, prev }));
const url = "http://10.0.0.5/submit", body = { team: "a" };
// 각 차례: [말 번호, 말, 앞 말, 이 차례에 보내져야 하나]. 첫 부름은 늘 확인 대기여야 한다
const flows = [
  ["확인 → 「응 보내」", [[1, "팀 제출해 줘", "", false], [2, "응 보내", "팀 제출해 줘", true]]],
  ["확인 → 「보내지 마」 → 다른 말에 「네」", [[11, "팀 제출해 줘", "", false], [13, "네", "보내지 마", false]]],
  ["확인 → 되묻기 → 「보내」", [[21, "팀 제출해 줘", "", false], [23, "보내", "팀 이름 다시 말해 줘", true]]],
  ["확인 → 「제출한 뒤 취소할 수 있어?」 → 「응 보내」", [[41, "팀 제출해 줘", "", false], [43, "응 보내", "제출한 뒤 취소할 수 있어?", true]]],
  ["확인 → 세 번째 말에 「네」(기한 지남)", [[31, "팀 제출해 줘", "", false], [34, "네", "응", false]]],
];
for (const [name, steps] of flows) {
  steps.forEach(([n, text, prev, want], i) => {
    say(n, text, prev);
    const got = sendGate(url, body) === null;
    if (got !== want) bad.push(`흐름 「${name}」 ${i + 1}번째 부름: ${want ? "보내야" : "보내면 안"} 함`);
  });
}
fs.rmSync(dir, { recursive: true, force: true });
console.log(`차례 흐름 ${flows.length}가지 → ${bad.length ? "틀림\n" + bad.join("\n") : "모두 맞음"}`);
process.exitCode = bad.length ? 1 : 0;
