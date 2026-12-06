// 세 언어 판(12-06 현장, 「한국어·영어·중국어」): CG_LANGS=ko,en,zh 를 켜고 서버·음성 백엔드를 다시 켜면
// - Agora 받아쓰기(ARES)가 세 언어를 받고(scripts/agora-props.mjs), 묻는 말의 언어로 목소리·카드가 나온다(두뇌 지침 agent.ts LANG_RULE)
// - 서버가 직접 하는 말(채움말·사진 안내·호출어 답)도 묻는 말의 언어로 고른다(아래 say)
// 끄면(값 없음 = ko) 모든 함수가 한국어 판과 똑같이 돈다: langOf는 늘 "ko", say는 늘 한국어 글
export type Lang = "ko" | "en" | "zh";
const ALL: Lang[] = ["ko", "en", "zh"];

function parse(v: string | undefined): Lang[] {
  const xs = String(v || "ko").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
  const bad = xs.filter(x => !ALL.includes(x as Lang));
  if (bad.length || !xs.includes("ko")) throw new Error(`CG_LANGS 값이 틀려요(${v}). ko,en,zh 가운데서, ko는 꼭 넣어요`);
  return ALL.filter(l => xs.includes(l));
}
export const LANGS: Lang[] = parse(process.env.CG_LANGS);
export const MULTI = LANGS.length > 1;
// Agora ARES 언어 코드(https://docs.agora.io/en/ai/models/asr/ares — 여러 언어는 쉼표로)
export const ARES_CODE: Record<Lang, string> = { ko: "ko-KR", en: "en-US", zh: "zh-CN" };

const count = (s: string, re: RegExp) => (s.match(re) || []).length;
// 글의 언어: 문장 뼈대의 언어를 고른다(Codex 12-06a P2: 「When does 삼성약국 close?」가 한국어로, 「What does “谢谢” mean?」이 중국어로 잡혔음)
// - 따옴표 안의 말(번역할 낱말·인용)은 빼고 본다
// - 한자는 한글보다 많을 때 중국어(띄어 쓰지 않으니 글자로 센다), 영어는 띄어 쓴 낱말 수가 한글 낱말 수보다 많을 때 영어(지명 하나만 한글이어도 영어 문장)
// 판단할 글자가 없으면 한국어. 끈 판은 늘 한국어
export function langOf(s: string): Lang {
  if (!MULTI) return "ko";
  const raw = String(s || "");
  const unq = raw.replace(/["“”「」『』][^"“”「」『』]*["“”「」『』]/g, " ");
  const t = /[가-힣\u4e00-\u9fffA-Za-z]/.test(unq) ? unq : raw;
  const ko = count(t, /[가-힣]/g), zh = count(t, /[\u4e00-\u9fff]/g);
  const words = t.split(/\s+/).filter(Boolean);
  const en = words.filter(w => /[A-Za-z]/.test(w) && !/[가-힣\u4e00-\u9fff]/.test(w)).length;
  const kw = words.filter(w => /[가-힣]/.test(w)).length;
  if (zh > ko && zh >= en && LANGS.includes("zh")) return "zh";
  if (kw > 0 && kw >= en) return "ko";
  if (en > 0 && LANGS.includes("en")) return "en";
  if (zh > 0 && LANGS.includes("zh")) return "zh";
  return "ko";
}

// 서버가 직접 하는 말. 한국어 글은 옛 판과 한 글자도 다르지 않게 둔다
const MSG = {
  filler: { ko: "잠깐만요, 찾아볼게요.", en: "One moment, let me check.", zh: "请稍等，我查一下。" },
  filler2: { ko: "조금만 더 기다려 주세요.", en: "Just a little longer, please.", zh: "请再稍等一下。" },
  photo: { ko: "사진 찍을게요, 잠깐만요.", en: "Taking a photo, one moment.", zh: "我拍张照片，请稍等。" },
  noPhoto: { ko: "사진을 못 받았어요. 사진 없이 찾아볼게요.", en: "I didn't get the photo. I'll answer without it.", zh: "没有收到照片，我先不看照片回答。" },
  noCam: { ko: "안경 카메라에 닿지 않아요. 사진 없이 찾아볼게요.", en: "I can't reach the glasses camera. I'll answer without a photo.", zh: "连不上眼镜的摄像头，我先不看照片回答。" },
  wakeOnly: { ko: "네, 말씀하세요.", en: "Yes, go ahead.", zh: "在，请说。" },
  uiOk: { ko: "네.", en: "Okay.", zh: "好的。" },
  noQ: { ko: "질문을 못 받았어요.", en: "I didn't catch the question.", zh: "我没听到问题。" },
  failMid: { ko: "답을 끝까지 찾지 못했어요. 잠시 뒤 다시 물어봐 주세요.", en: "I couldn't finish the answer. Please ask again in a moment.", zh: "没能查完，请稍后再问一次。" },
  failNone: { ko: "지금 답을 찾지 못했어요. 잠시 뒤 다시 물어봐 주세요.", en: "I couldn't find an answer right now. Please ask again in a moment.", zh: "现在没有查到答案，请稍后再问一次。" },
} as const;
export type MsgKey = keyof typeof MSG;
export function say(key: MsgKey, lang: Lang = "ko"): string {
  return MSG[key][MULTI && LANGS.includes(lang) ? lang : "ko"];
}

// 영어·중국어 부름말. 한국어 「오실장」(agent.ts WAKE)은 그대로 두고, 세 언어 판에서만 더한다.
// 꼴은 12-06 11:23 Agora ARES 실측(ko-KR,en-US,zh-CN 한 통화)에서 실제로 찍힌 글로 정했다(docs/langs.md):
//   영어 "Hey Osiljang" → 「Hey Oseul Jang」, "Osiljang" → 「Oseul Jang」·「Oseul-jung」 / 중국어 「欧实长」 → 「欧世成」, 중국어 목소리의 "Osiljang" → 「欧世强」·「오실장」 / 한국어 「오실장」 → 「我是Jang」·「오실짱」(짱은 agent.ts WAKE가 받음)
// 영어·중국어 부름말은 켠 언어(CG_LANGS)일 때만 받는다(Codex 12-06a P3)
// 12-06 12:0x Ink 0.20.1 실통화에서 「Hey Orcil Zhang」·「Orcil Zheng」으로도 찍혀(건너뜀) 그 꼴만 따로 더했다.
// 「Oh, Seojun」(같은 실측)은 사람 이름으로 부르는 말과 같아 받지 않는다(옆 사람 말에 사진까지 찍힐 수 있어서, Codex 12-06b P1)
const EN_RE = /^\s*(?:(?:hey|hi|hello|okay|ok)[\s,.!]*)?(?:(?:oh?|o)[\s-]*(?:seul|sul|seol|sel|seal|sil|sill|shil|shill|shi|she|si|cil)[\s-]*(?:jang|chang|jong|zhang|jung|jan|jhang)|orcil[\s-]*(?:zhang|zheng|jang|chang))\b[\s,.!?~]*/i;
// 중국어는 부름말 뒤에 쉼표·마침표·띄어쓰기(또는 글 끝)가 와야 받는다: 「我是长沙人…」「欧式长桌」 같은 보통 말의 앞 글자를 부름말로 떼지 않게(Codex 12-06a P1).
// 「我是…」는 실측 꼴(我是张·我是Jang)만 받는다. 실측 네 번 모두 부름말 뒤에 「，」가 찍혔다
const ZH_END = "(?=[\\s,，。.!！?？~、]|$)[\\s,，。.!！?？~、]*";
const ZH_RE = new RegExp("^\\s*(?:(?:嘿|你好|哈喽|喂)[\\s,，。.!！]*)?(?:(?:欧|哦|噢|奥|偶|鸥|呕|殴|喔)\\s*(?:实|时|石|十|是|使|式|世|师|诗|西|希|系|事|市)\\s*(?:长|章|张|江|将|奖|掌|账|仗|场|唱|藏|涨|成|城|程|诚|承|称|乘|晨|陈|臣|强|墙|刚|钢|康|昌|jang|zhang|chang)|我是\\s*(?:张|章|jang|zhang))" + ZH_END, "i");
const NEVER = /(?!)/; // 어떤 글에도(빈 글에도) 맞지 않음
export const WAKE_EN = MULTI && LANGS.includes("en") ? EN_RE : NEVER;
export const WAKE_ZH = MULTI && LANGS.includes("zh") ? ZH_RE : NEVER;

// Agora는 답하지 않은 말(호출어 없는 말)을 다음 말 앞에 두 칸 띄어 이어 붙여 보낸다(12-06 실측: 일곱 질문이 한 글로 쌓임).
// 세 언어 판에서는 이어 붙은 조각 가운데 마지막으로 부름말이 나온 조각부터 읽는다(「오실장.  애가 …」처럼 한 질문 안의 쉼도 두 칸이라 부름말 조각을 남긴다)
// 12-06 한국어만 설정(=운영 판)에서도 실측: 「점심은 뭐 먹을까요?」 뒤의 「오 실장, 근처 문연 약국 있어?」가 이어 붙어 건너뜀 → 운영 버그.
// 그래서 언어 스위치와 따로 CG_WAKE_TAIL=1 로도 켤 수 있게 둔다(세 언어 판은 늘 켬). 둘 다 끄면 옛 판 그대로
export const WAKE_TAIL = MULTI || process.env.CG_WAKE_TAIL === "1";
export function fromLastWake(s: string, isWake: (x: string) => boolean): string {
  if (!WAKE_TAIL) return s;
  const parts = s.split(/\s{2,}/);
  if (parts.length < 2) return s;
  for (let i = parts.length - 1; i >= 0; i--) if (isWake(parts[i])) return parts.slice(i).join("  ");
  return s;
}
