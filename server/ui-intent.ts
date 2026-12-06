// 안경 화면만 바꾸는 말(12-03 밤, 사용자 의견: 「답을 보고 나서 화면의 글을 지우고 싶을 땐 어떻게 하지?」)
// - 「(오실장,) 지워 줘」「됐어」「닫아 줘」 → 카드 지우기(앱은 닫지 않음). 「다시 보여 줘」 → 마지막 카드 다시
// - 말 전체가 이 말일 때만 알아본다(「이 얼룩 지워 줘」 「창문 닫아 줘」 같은 질문을 화면 명령으로 먹지 않게). 두뇌에는 묻지 않는다
import { MULTI, LANGS } from "./langs.ts";
const norm = (s: string) => String(s || "").toLowerCase().replace(/[\s.,!?~…·"'「」，。！？、’]/g, "");
const CLEAR = new Set([
  "지워", "지워줘", "지워주세요", "지워줄래", "지워요", "화면지워", "화면지워줘", "화면지워주세요", "카드지워", "카드지워줘", "글지워줘", "글자지워줘",
  "치워", "치워줘", "치워주세요", "화면치워줘", "비워줘", "화면비워", "화면비워줘",
  "닫아", "닫아줘", "닫아주세요", "닫아요", "화면닫아", "화면닫아줘", "카드닫아줘",
  "됐어", "됐어요", "이제됐어", "이제됐어요", "다봤어", "다봤어요", "알겠어이제됐어", "됐어고마워", "고마워이제됐어", "고마워됐어",
]);
const SHOW = new Set([
  "다시보여줘", "다시보여주세요", "다시보여", "다시띄워줘", "다시띄워", "카드다시보여줘", "화면다시보여줘",
  "아까거다시보여줘", "방금거다시보여줘", "아까거보여줘", "방금거보여줘", "아까카드보여줘", "마지막카드보여줘",
]);
// 세 언어 판(CG_LANGS)에서만: 영어·중국어(간체) 화면 명령. 끄면 위 한국어만 본다
const CLEAR_X = new Set([
  "clear", "clearit", "clearthat", "clearthis", "clearscreen", "clearthescreen", "clearthecard", "close", "closeit", "closethat", "closethecard",
  "dismiss", "dismissit", "done", "imdone", "iamdone", "alldone", "thatsall", "thatsit", "okthanks", "okaythanks", "gotitthanks", "thanksimdone",
  "清除", "清除屏幕", "清屏", "清掉", "擦掉", "关掉", "关闭", "关了吧", "关掉吧", "好了", "可以了", "知道了", "看完了", "好了谢谢", "谢谢可以了",
]);
const SHOW_X = new Set([
  "showagain", "showitagain", "showthatagain", "showmeagain", "showmethatagain", "showthecardagain", "showthelastcard", "showlastcard", "showmethelastcard",
  "再显示一次", "再显示一下", "再给我看看", "再看一次", "再看一下", "重新显示", "再显示", "刚才的再显示一次",
]);
export type UiAction = "clear" | "show";
export function uiIntent(q: string): UiAction | null {
  const n = norm(q);
  if (!n) return null;
  if (CLEAR.has(n)) return "clear";
  if (SHOW.has(n)) return "show";
  // 켠 언어의 명령만(Codex 12-06a P3: ko,en 판에서 중국어 명령이 안경을 움직였음). 영어는 로마자, 중국어는 한자로 가른다
  if (MULTI && (LANGS.includes(/[\u4e00-\u9fff]/.test(n) ? "zh" : "en"))) return CLEAR_X.has(n) ? "clear" : SHOW_X.has(n) ? "show" : null;
  return null;
}
