// 소리로 내보낼 글만 숫자를 한국어 읽기로 바꾼다(카드·화면 글은 그대로).
// 까닭(12-03 시험): ElevenLabs eleven_flash_v2_5(공용 YUNHAE)가 숫자를 그대로 받으면 「119」를 「에밀리」처럼 읽었다.
// 한글로 풀어 쓰면(「일일구」 「다섯 시」 「일곱 개」) 바르게 읽었다(Scribe 받아쓰기로 확인). Agora 통화·/api/tts·시연 영상이 모두 이것을 쓴다.

const SINO = ["영", "일", "이", "삼", "사", "오", "육", "칠", "팔", "구"];
const NATIVE_ONES = ["", "한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉"];
const NATIVE_TENS = ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"];

// 한자어 수(0 ~ 9999억): 1은 십·백·천·만 앞에서 뺀다(십이, 백, 만)
export function sino(n: number): string {
  if (!Number.isFinite(n) || n < 0) return String(n);
  n = Math.floor(n);
  if (n === 0) return "영";
  const four = (x: number) => {
    let s = "";
    const units = ["천", "백", "십", ""];
    const ds = String(x).padStart(4, "0").split("").map(Number);
    ds.forEach((d, i) => {
      if (!d) return;
      s += (d === 1 && units[i] ? "" : SINO[d]) + units[i];
    });
    return s;
  };
  const groups = [["억", Math.floor(n / 1e8) % 1e4], ["만", Math.floor(n / 1e4) % 1e4], ["", n % 1e4]] as const;
  let out = "";
  for (const [u, g] of groups) {
    if (!g) continue;
    out += (u === "만" && g === 1 && !out ? "" : four(g)) + u;
  }
  return out;
}

// 고유어 수(1 ~ 99, 단위 앞 꼴: 한·두·세·네·스무). 100 넘으면 한자어로
export function native(n: number): string {
  if (n <= 0 || n >= 100) return sino(n);
  const t = Math.floor(n / 10), o = n % 10;
  if (t === 2 && o === 0) return "스무";
  return NATIVE_TENS[t] + NATIVE_ONES[o];
}

// 전화번호·긴급 번호처럼 한 자리씩 읽는 수(0은 「공」)
function digits(s: string): string {
  return s.replace(/\D/g, "").split("").map(d => (d === "0" ? "공" : SINO[Number(d)])).join("");
}

function decimal(s: string): string {
  const [a, b = ""] = s.split(".");
  return sino(Number(a)) + (b ? " 점 " + b.split("").map(d => SINO[Number(d)]).join("") : "");
}

export function speakable(text: string): string {
  // 두뇌가 가끔 말 앞에 HTML 줄바꿈(<br>)을 쓴다(12-03 「테헤란로 막혀?」) → 소리로 읽지 않게 지운다
  let t = stripTags(String(text || ""));
  // 전화번호(053-252-2401) → 한 자리씩, 묶음 사이는 쉼표로 쉼
  t = t.replace(/\b(\d{2,4})-(\d{3,4})-(\d{4})\b/g, (_, a, b, c) => `${digits(a)}, ${digits(b)}, ${digits(c)}`);
  // 대표전화(1588-1234, 1644-…): 15xx~19xx로 시작하는 4자리-4자리
  t = t.replace(/(?<![\d-])(1[5-9]\d{2})-(\d{4})(?![\d-])/g, (_, a, b) => `${digits(a)}, ${digits(b)}`);
  // 긴급·안내 번호는 한 자리씩(일일구)
  // 문장 끝 마침표는 괜찮고(「위급하면 119.」), 단위가 붙은 수(120분·112개)는 일반 수로 둔다
  // 「119번으로 전화」처럼 번 뒤가 전화·신고 안내면 긴급 번호로 읽고, 「112번 버스」처럼 그 밖의 「번」은 일반 수로 둔다
  // (사이에 「바로」 같은 말 한 마디가 끼어도: 「119번으로 바로 신고하세요」)
  t = t.replace(/(?<!\d|\d[.,])(119|112|1339)(?=번(?:으로|에|로)?\s*(?:[가-힣]+\s+)?(?:전화|신고|연락|부르))/g, m => digits(m));
  t = t.replace(/(?<!\d|\d[.,])(119|112|1339)(?!\d|[.,]\d|\s*(?:분|초|개|도|원|명|번|층|호|년|월|일|시|편|대|건|회|차|장|석|곳|칸|줄|km|킬로|퍼센트|%|℃))/g, m => digits(m));
  // 천 단위 쉼표(1,234) 지우기
  t = t.replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  // 시각 5:57 → 다섯 시 오십칠 분
  t = t.replace(/(?<![\d.])(\d{1,2}):(\d{2})(?![\d])/g, (_, h, m) => `${Number(h)}시 ${Number(m)}분`);
  // 범위 5~10 → 5에서 10
  t = t.replace(/(\d)\s*[~∼]\s*(?=\d)/g, "$1에서 ");
  // 단위 글자
  t = t.replace(/(\d)\s*℃/g, "$1도").replace(/(\d)\s*%/g, "$1퍼센트").replace(/(\d)\s*km\b/gi, "$1킬로미터");
  // 시(시각·시간): 1~12는 고유어(다섯 시, 두 시간, 정각 「5시예요」도), 13 넘으면 한자어(십삼 시)
  t = t.replace(/(?<![\d.])(\d{1,2})\s*시(?=[\s간쯤까부반에예이정가를도라면엔와랑,.)]|$)/g, (_, h) => {
    const n = Number(h);
    return (n >= 1 && n <= 12 ? native(n) : sino(n)) + " 시";
  });
  // 고유어로 세는 단위(일곱 개, 열다섯 편, 세 곳)
  t = t.replace(/(?<![\d.])(\d{1,2})\s*(개|명|곳|군데|편|마리|살)/g, (_, n, u) => `${native(Number(n))} ${u}`);
  // 소수(0.4) → 영 점 사
  t = t.replace(/(?<![\d.])(\d+\.\d+)/g, m => decimal(m));
  // 남은 정수 → 한자어(십이 분, 삼십구 도, 이 호선)
  // (조 단위 이상은 sino가 다루지 않으므로 원문 숫자 그대로 둔다)
  t = t.replace(/\d+/g, m => (Number(m) < 1e12 ? sino(Number(m)) : m));
  return t.replace(/[ \t]{2,}/g, " ");
}

// HTML 꼬리표(<br>, <b>, </p>, 꼬리표 안 줄바꿈 <br\n/> 등)만 지운다. 「3 < 5」 같은 글은 그대로 둔다
// dropTags: 꼬리표를 빈칸 하나로만 바꾼다(앞부분 길이가 늘 같아서, 흘려보내는 말의 「어디까지 보냈나」가 어긋나지 않음)
// 이름에 밑줄·붙임표가 든 꼬리표(「</thinking_mode>」, 12-06 세 언어 시험에서 두뇌 말에 한 번 섞임)도 지운다
export const dropTags = (s: string) => s.replace(/<\/?[a-z][a-z0-9_-]*(?:\s[^<>]*)?\/?>/gi, " ");
export const stripTags = (s: string) => dropTags(s).replace(/[ \t]{2,}/g, " ").trim();
