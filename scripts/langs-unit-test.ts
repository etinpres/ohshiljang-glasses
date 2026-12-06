// 세 언어 판 단위 시험(두뇌·네트워크 없이). 스위치를 켠 채와 끈 채 둘 다 돈다:
//   CG_LANGS=ko,en,zh node scripts/langs-unit-test.ts   /   node scripts/langs-unit-test.ts
// 받아쓰기 글은 12-06 Agora ARES 실통화에서 실제로 찍힌 것(docs/langs.md)
const { MULTI, langOf, say, fromLastWake } = await import("../server/langs.ts");
const { wake, wantsPhoto, parseCard } = await import("../server/agent.ts");
// 12-06 시험에서 실제로 나온 괄호 틀린 카드 꼴(글은 바꿈): lines 뒤에 「}」 하나가 더 붙음
const BAD_CARD = '{"title":"지금 문 연 약국","lines":[{"t":"가 약국 0.6km ~23:00","tone":"big"},{"t":"가기 전 전화로 확인","tone":"warn"}]},"foot":"국립중앙의료원 · 12:07 기준"}';
const FIX_ON = MULTI || process.env.CG_CARD_FIX === "1";
const { uiIntent } = await import("../server/ui-intent.ts");
let bad = 0, n = 0;
const ok = (c: boolean, m: string) => { n++; if (!c) { bad++; console.log("틀림:", m); } };
const tail = (s: string) => fromLastWake(s, (x) => wake(x).hit);
if (MULTI) {
  for (const [s, rest] of [
    ["Hey Oseul Jang, what is the weather like today?", "what is the weather like today?"],
    ["Oseul-jung, how do you say thank you in Korean?", "how do you say thank you in Korean?"],
    ["Hey Orcil Zhang, what is the weather like today?", "what is the weather like today?"],
    ["Orcil Zheng, how do you say thank you in Korean?", "how do you say thank you in Korean?"],
    ["Oseul Jang, 今天天气怎么样？", "今天天气怎么样？"],
    ["欧世成，谢谢用韩语怎么说。", "谢谢用韩语怎么说。"],
    ["欧世强，今天天气怎么样？", "今天天气怎么样？"],
    ["我是张， 오늘 날씨 어때?", "오늘 날씨 어때?"],
    ["我是Jang， 오늘 날씨 어때?", "오늘 날씨 어때?"],
    ["오실짱, 근처 문연약국 있어?", "근처 문연약국 있어?"],
    ["오실 장, 근처 문연 약국 있어?", "근처 문연 약국 있어?"],
  ]) { const w = wake(tail(s)); ok(w.hit && w.rest === rest, `부름말 ${s} → ${w.hit} 「${w.rest}」`); }
  for (const s of ["what is the weather like today?", "今天天气怎么样？", "Oh, she'll change it", "Oh, she changed the plan", "or she'll join later", "Oh, Seojun, how do you say thank you in Korean?", "Or Seojun can read this sign.", "점심은 뭐 먹을까요?"]) ok(!wake(tail(s)).hit, `부르지 않은 말 ${s}`);
  ok(wake(tail("점심은 뭐 먹을까요?  오 실장, 근처 문연 약국 있어?")).rest === "근처 문연 약국 있어?", "옆 사람 말 뒤 부른 말");
  ok(wake(tail("오실장.  애가 열이 39도인데.")).rest === "애가 열이 39도인데.", "한 질문 안의 쉼(두 칸)");
  for (const [s, l] of [["what is the weather", "en"], ["今天天气怎么样？", "zh"], ["오늘 날씨 어때?", "ko"], ["근처 약국 open now?", "ko"], ["“谢谢”用韩语说是“감사합니다”", "zh"]] as const) ok(langOf(s) === l, `언어 ${s} → ${langOf(s)}`);
  ok(say("filler", "en") === "One moment, let me check." && say("filler", "zh") === "请稍等，我查一下。" && say("filler", "ko") === "잠깐만요, 찾아볼게요.", "채움말");
  for (const [s, a] of [["clear", "clear"], ["Clear the screen.", "clear"], ["I'm done", "clear"], ["show it again", "show"], ["清除屏幕。", "clear"], ["好了", "clear"], ["再显示一次", "show"], ["지워 줘", "clear"], ["다시 보여 줘", "show"]] as const) ok(uiIntent(s) === a, `화면 명령 ${s} → ${uiIntent(s)}`);
  ok(uiIntent("clear the table for me") === null, "화면 명령 아닌 영어");
  const { stripTags } = await import("../server/speakable.ts");
  ok(stripTags("请稍等。 </thinking_mode> 韩语说") === "请稍等。 韩语说" && stripTags("a <br> b") === "a b", "두뇌 말에 섞인 꼬리표 지우기");
  { const c = parseCard(BAD_CARD, "말", []); ok(c.title === "지금 문 연 약국" && c.lines.length === 2 && c.foot === "국립중앙의료원 · 12:07 기준", `괄호 틀린 카드 고쳐 읽기 → ${c.title}`); }
  { const c = parseCard('{"title":"Weather","lines":[{"t":"Now 11C","tone":"big"}', "It is 11C.", []); ok(c.title === "Weather" && c.lines[0]?.t === "Now 11C", "덜 닫힌 카드 고쳐 읽기"); }
  { const c = parseCard('{"title":"Weather","lines":[{"t":"Now 11C","tone":"big"}],"foot":"KMA 11:00"', "It is 11C.", []); ok(c.foot === "KMA 11:00", "끝 괄호 빠진 카드의 foot 남김"); }
  { const { cardJsonAt } = await import("../server/agent.ts");
    ok(cardJsonAt('Open now. {"title":"T","lines":[{"t":"a"}]},"foot":"f"}') === 10, "표시 없는 괄호 틀린 카드 자리"); }
  { const I = await import("../aiui-agent/i18n.js");
    ok(I.trData({ title: "듣고 있어요", status: "듣고 있어요" }, "en", ["title"]).title === "듣고 있어요" && I.trData({ status: "듣고 있어요" }, "en", ["title"]).status === "Listening", "서버 카드 글은 앱이 옮기지 않음");
    ok(!/中文/.test(JSON.stringify(I.txFor("ko", true, ["ko", "en"]))) && /English/.test(JSON.stringify(I.txFor("ko", true, ["ko", "en"]))), "켠 언어만 첫 화면 안내");
    ok(I.langFor({ lang: "en", q: "오늘" }) === "en" && I.langOf("When does 삼성약국 close?") === "en", "앱 언어 판정 = 서버"); }
  // Codex 12-06a 지적 확인
  for (const s of ["我是长沙人，来这里开会。", "欧式长桌多少钱", "我是张三的朋友", ""]) ok(!wake(s).hit, `보통 중국어·빈 말은 부름말 아님 「${s}」`);
  ok(wake("오실장，今天天气怎么样？").rest === "今天天气怎么样？", "한국어 부름말 + 전각 쉼표");
  for (const [s, l] of [["When does 삼성약국 close?", "en"], ["What does “谢谢” mean?", "en"], ["Samsung Electronics 주가 알려줘", "ko"], ["Meet at 삼성역 at 12:30.", "en"]] as const) ok(langOf(s) === l, `언어(뼈대) ${s} → ${langOf(s)}`);
  for (const [s, p] of [["what does this sign say?", true], ["这个招牌上写了什么？", true], ["how is the weather this afternoon?", false], ["is there a pharmacy open near here?", false], ["What's “thank you” in Korean?", false]] as const) ok(wantsPhoto(s) === p, `사진 ${s} → ${wantsPhoto(s)}`);
} else {
  ok(langOf("what is the weather") === "ko" && say("filler", "en") === "잠깐만요, 찾아볼게요.", "끈 판: 늘 한국어");
  ok(!wake("Hey Oseul Jang, what is the weather like today?").hit && !wake("欧世成，谢谢").hit && !wake("我是张， 오늘 날씨 어때?").hit, "끈 판: 영어·중국어 부름말 안 받음");
  ok(uiIntent("clear") === null && uiIntent("清除") === null && uiIntent("지워 줘") === "clear", "끈 판: 화면 명령 한국어만");
  ok(!wantsPhoto("what does this sign say?") && wantsPhoto("이거 뭐라고 써 있어?") && !wake("").hit, "끈 판: 사진은 한국어만, 빈 말은 부름말 아님");
  { const c = parseCard(BAD_CARD, "말 한 줄.", []); ok(FIX_ON ? c.title === "지금 문 연 약국" : (c.title === "오실장" && c.lines[0]?.t === "말 한 줄."), `끈 판: 괄호 틀린 카드는 CG_CARD_FIX만 따름 → ${c.title}`); }
  ok(tail("점심은 뭐 먹을까요?  오 실장, 근처 문연 약국 있어?") === (process.env.CG_WAKE_TAIL === "1" ? "오 실장, 근처 문연 약국 있어?" : "점심은 뭐 먹을까요?  오 실장, 근처 문연 약국 있어?"), "끈 판: 이어 붙은 말(CG_WAKE_TAIL만 따름)");
}
console.log(`${MULTI ? "세 언어 판" : "끈 판"}${process.env.CG_WAKE_TAIL === "1" ? "+WAKE_TAIL" : ""}: ${bad ? `틀림 ${bad}/${n}` : `모두 맞음 ${n}/${n}`}`);
process.exit(bad ? 1 : 0);
