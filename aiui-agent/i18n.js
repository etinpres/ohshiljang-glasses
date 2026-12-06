// 세 언어 판 앱 글(12-06 현장): 한국어 · English · 简体中文
// 고른 방식: 「마지막에 물은 언어를 따라간다」. 안경 화면(480×352)에 세 언어를 늘 함께 적으면 줄이 세 배라 카드 자리가 없고,
// 설정값은 안경에서 바꿀 길이 없어서다. 질문 전 첫 화면만(서버가 세 언어 판일 때) 세 언어 부르는 법을 함께 적는다.
// 옛 서버(한국어만)와 붙으면 질문·카드가 모두 한국어라 늘 한국어로 남는다(옛 판과 같음).
// 한국어 글은 앱 코드(index.ink)에 그대로 있고, 여기서는 영어·중국어로 옮길 것만 둔다(모르는 글은 그대로 둠 = 한국어로 보임)

const count = (s, re) => (String(s || '').match(re) || []).length;
// 서버 server/langs.ts langOf와 같은 판정(따옴표 안은 빼고, 한자는 글자 수, 영어는 낱말 수로). 서버가 소식에 lang을 실어 보내면 그것을 먼저 쓴다
export function langOf(s) {
  const raw = String(s || '');
  const unq = raw.replace(/["“”「」『』][^"“”「」『』]*["“”「」『』]/g, ' ');
  const t = /[가-힣\u4e00-\u9fffA-Za-z]/.test(unq) ? unq : raw;
  const ko = count(t, /[가-힣]/g), zh = count(t, /[\u4e00-\u9fff]/g);
  const words = t.split(/\s+/).filter(Boolean);
  const en = words.filter((w) => /[A-Za-z]/.test(w) && !/[가-힣\u4e00-\u9fff]/.test(w)).length;
  const kw = words.filter((w) => /[가-힣]/.test(w)).length;
  if (zh > ko && zh >= en) return 'zh';
  if (kw > 0 && kw >= en) return 'ko';
  if (en > 0) return 'en';
  if (zh > 0) return 'zh';
  return 'ko';
}
const LANG_OK = { ko: 1, en: 1, zh: 1 };
// 소식(카드·찍기 신호)의 언어: 서버가 정한 lang이 있으면 그것, 없으면 질문 글로 판정
export function langFor(m) {
  if (m && typeof m.lang === 'string' && LANG_OK[m.lang]) return m.lang;
  return m && (m.q || m.heard) ? langOf(String(m.q || m.heard)) : '';
}

// 화면 틀(템플릿)의 고정 글
export const TX = {
  ko: { brand: '오실장 · ', wipe: ' · 밀면 지우기', home1call: '「이거 보고…」라고 하면 사진도 봐요 · 누르면 지금 찍기', home1rec: '「이거 보고…」라고 하면 사진도 봐요',
    home2: '예: 근처 약국 · 내일 날씨 · 일본어로 뭐라고 해', home3: '「오실장」 없이 바로 말해도 돼요', listen1: '듣는 중', listen2: '말이 끝나면 한 번 누르세요',
    loading: '찾는 중', again: '누르면 다시 말해요 · 밀면 지우기', off1: '돌아오면 저절로 다시 이어요', off2: '누르면 바로 다시 확인', fail: 'X 실패' },
  en: { brand: 'Osiljang · ', wipe: ' · swipe to clear', home1call: 'Say "this…" and I look too · press for a photo', home1rec: 'Say "this…" and I look at a photo too',
    home2: 'e.g. pharmacy nearby · weather tomorrow', home3: 'Just speak, no need to say "Osiljang"', listen1: 'Listening', listen2: 'Press once when you finish',
    loading: 'Searching', again: 'Press to speak again · swipe to clear', off1: 'Reconnects by itself when back', off2: 'Press to check now', fail: 'X Failed' },
  zh: { brand: '欧实长 · ', wipe: ' · 滑动清除', home1call: '说"这个…"也会看照片 · 按一下拍照', home1rec: '说"这个…"也会看照片',
    home2: '例：附近药店 · 明天天气', home3: '不用说"欧实长"，直接说', listen1: '正在听', listen2: '说完请按一下',
    loading: '正在查', again: '按一下重新说 · 滑动清除', off1: '恢复后会自动重连', off2: '按一下马上检查', fail: 'X 失败' },
};
// 질문 전 첫 화면(서버가 세 언어 판일 때): 한국어 안내 아래에 영어·중국어 부르는 법
export const TX_MULTI_IDLE = { home1call: 'English: "Hey Osiljang, …"', home1rec: 'English: "Hey Osiljang, …"', home2: '中文：说"欧实长，…"' };

// 상태 줄·안내·로컬 카드 글(한국어 원문 → 영어·중국어)
const EXACT = {
  '연결 중': ['Connecting', '连接中'],
  '듣고 있어요': ['Listening', '正在听'],
  '말하는 중': ['Speaking', '正在说'],
  '말씀하세요': ['Go ahead', '请说'],
  '알아듣는 중': ['Understanding', '正在识别'],
  '끝내는 중': ['Finishing', '正在结束'],
  '잠깐만요': ['One moment', '请稍等'],
  '답을 찾고 있어요': ['Looking for the answer', '正在查找答案'],
  '사진 찍는 중': ['Taking a photo', '正在拍照'],
  '사진 보는 중': ['Looking at the photo', '正在看照片'],
  '사진 보내는 중': ['Sending the photo', '正在发送照片'],
  '보내는 중': ['Sending', '正在发送'],
  '거는 중': ['Calling', '正在拨打'],
  '다시 잇는 중': ['Reconnecting', '正在重连'],
  '녹음으로 물어요': ['Ask by recording', '用录音提问'],
  '「오실장, …」 하고 물어보세요': ['Say "Hey Osiljang, …"', '请说"欧实长，…"'],
  '「오실장」 하고 불러 주세요': ['Call me "Osiljang"', '请叫"欧实长"'],
  '누르고 말한 뒤 한 번 더 눌러요': ['Press, speak, then press again', '按一下说话，说完再按一下'],
  '3초 뒤 끝나요': ['Ends in 3 s', '3秒后结束'],
  '누르면 다시 연결': ['press to reconnect', '按一下重连'],
  '밀면 다시 연결': ['swipe to reconnect', '滑动重连'],
  '한 번 누르면 통화를 다시 이어요': ['Press once to reconnect the call', '按一下重新连接通话'],
  '! 소리를 켜려면 한 번 누르세요': ['! Press once to turn on sound', '! 按一下打开声音'],
  '! 소리 멈춤 · 누르면 다시': ['! Sound paused · press to resume', '! 声音暂停 · 按一下恢复'],
  '! 서버 답을 못 받았어요': ['! No reply from the server', '! 没有收到服务器回复'],
  '이 화면은 소리가 안 나요 · 답은 글로': ['No sound on this screen · answers as text', '此画面没有声音 · 用文字回答'],
  '통화 연결 실패 (AUDIO)': ['Call failed (AUDIO)', '通话连接失败 (AUDIO)'],
  'X 음성 연결 실패': ['X Voice connection failed', 'X 语音连接失败'],
  '지금 인터넷이 안 돼요': ['No internet right now', '现在没有网络'],
  '오실장 서버에 닿지 않아요': ["Can't reach the Osiljang server", '连不上欧实长服务器'],
  '카메라를 쓸 수 없어요': ["Can't use the camera", '无法使用摄像头'],
  'X 카메라를 쓸 수 없어요': ["X Can't use the camera", 'X 无法使用摄像头'],
  '사진기가 아직 바빠요 · 잠시 뒤 다시 말해요': ['Camera is busy · try again soon', '摄像头还在忙 · 稍后再说'],
  '마이크를 쓸 수 없어요': ["Can't use the microphone", '无法使用麦克风'],
  '이 기기에서 녹음을 쓸 수 없어요': ["Recording isn't available on this device", '此设备不能录音'],
  '녹음을 시작하지 못했어요': ["Couldn't start recording", '没能开始录音'],
  '녹음 중 오류가 났어요': ['Recording error', '录音出错'],
  '말을 알아듣지 못했어요': ["I didn't catch that", '没听清'],
  '알 수 없는 오류': ['Unknown error', '未知错误'],
  '카드 모양이 아니에요': ['Not a card', '不是卡片格式'],
  '다시 보여 줄 답이 없어요': ['No answer to show again', '没有可以再显示的答案'],
  '조금만 더 기다려 주세요 · 누르면 그만둬요': ['Just a little longer · press to stop', '请再稍等 · 按一下停止'],
  '더 찾아보는 중 · 누르면 그만둬요': ['Still searching · press to stop', '还在查 · 按一下停止'],
  '그만뒀어요': ['Stopped', '已停止'],
  '취소했어요': ['Cancelled', '已取消'],
  '밀어서 취소했어요': ['Cancelled by swipe', '已滑动取消'],
  '새 말이 들려서 취소했어요': ['Cancelled: new speech heard', '听到新的话，已取消'],
  '전화를 걸지 않았어요': ['No call was made', '没有拨打电话'],
  '문자를 보내지 않았어요': ['No text was sent', '没有发送短信'],
  '인터넷이 끊겨 취소했어요': ['Cancelled: internet dropped', '网络断了，已取消'],
  '통화를 잇는 중이라 확인을 못 받았어요': ["Couldn't confirm while connecting", '正在连接，无法确认'],
  '보냈는지 확인 못 했어요': ["Couldn't confirm it was sent", '无法确认是否已发送'],
  '걸렸는지 확인 못 했어요': ["Couldn't confirm the call went through", '无法确认是否已拨通'],
  '폰에서 확인해 주세요 · 다시 보내지 마세요': ["Check on the phone · don't send again", '请在手机上确认 · 不要重复发送'],
  '누르면 다시 말해요 · 밀면 지우기': ['Press to speak again · swipe to clear', '按一下重新说 · 滑动清除'],
  ' · 누르면 보내기 · 밀면 취소': [' · press to send · swipe to cancel', ' · 按一下发送 · 滑动取消'],
  ' · 누르면 걸기 · 밀면 취소': [' · press to call · swipe to cancel', ' · 按一下拨打 · 滑动取消'],
};
// 숫자·까닭이 들어가는 글
const RULES = [
  [/^통화가 끊겼어요(.*)$/, ['Call dropped$1', '通话断了$1']],
  [/^통화 연결 실패(.*)$/, ['Call failed$1', '通话连接失败$1']],
  [/^안 누르면 (\d+)초까지 들어요$/, ['Listens up to $1 s unless you press', '不按的话最多听$1秒']],
  [/^서버 응답 (.*)$/, ['Server replied $1', '服务器返回 $1']],
  [/^X 사진 실패: (.*)$/, ['X Photo failed: $1', 'X 拍照失败：$1']],
  [/^(\d+)초까지만 들었어요 · $/, ['Heard only $1 s · ', '只听了$1秒 · ']],
  [/^(\d+)초 동안 누르지 않았어요$/, ['Not pressed for $1 s', '$1秒内没有按']],
  [/^ (\d+)번째$/, [' try $1', ' 第$1次']],
  [/^찍은 사진으로 · ([\s\S]*)$/, ['From the photo · $1', '根据照片 · $1']],
];

export function tr(s, lang) {
  if (lang !== 'en' && lang !== 'zh' || typeof s !== 'string' || !s) return s;
  const i = lang === 'en' ? 0 : 1;
  if (Object.prototype.hasOwnProperty.call(EXACT, s)) return EXACT[s][i];
  for (const [re, out] of RULES) if (re.test(s)) return s.replace(re, out[i]);
  return s;
}

// setData에 넘기는 값 가운데 화면 글 칸만 옮긴다(카드 줄은 앱이 만든 줄만 맞을 것이고, 서버 카드 글은 이미 그 언어라 그대로 남는다)
const KEYS = ['status', 'act', 'hint', 'heard', 'error', 'wait', 'listenSub', 'actHint', 'loadTitle', 'cut', 'title'];
export const TR_KEYS = [...KEYS, 'lines'];
// 화면 틀 글: 세 언어 판 서버에서 한국어일 때는 첫 화면 아래 두 줄을 영어·중국어 부르는 법으로
// langs: 서버가 켠 언어(/api/health). 켠 언어의 부르는 법만 첫 화면에 적는다(Codex 12-06c P2: ko,en 판에 중국어 안내가 뜸)
export function txFor(lang, multi, langs) {
  if (lang === 'en' || lang === 'zh') return TX[lang];
  if (!multi) return TX.ko;
  const on = Array.isArray(langs) ? langs : ['ko', 'en', 'zh'];
  return { ...TX.ko, ...(on.indexOf('en') >= 0 ? { home1call: TX_MULTI_IDLE.home1call, home1rec: TX_MULTI_IDLE.home1rec } : {}), ...(on.indexOf('zh') >= 0 ? { home2: TX_MULTI_IDLE.home2 } : {}) };
}
// skip: 옮기지 않을 칸(서버가 보낸 카드의 제목·줄·들은 말 — 「듣고 있어요」를 한국어로 묻는 답이 「Listening」으로 바뀌지 않게, Codex 12-06c P2)
export function trData(o, lang, skip) {
  if (lang !== 'en' && lang !== 'zh' || !o || typeof o !== 'object') return o;
  const out = { ...o };
  const no = (k) => !!skip && skip.indexOf(k) >= 0;
  for (const k of KEYS) if (typeof out[k] === 'string' && !no(k)) out[k] = tr(out[k], lang);
  if (Array.isArray(out.lines) && !no('lines')) out.lines = out.lines.map((l) => (l && typeof l.text === 'string' ? { ...l, text: tr(l.text, lang) } : l));
  return out;
}

// 앱에 넣은 안내 소리: 영어·중국어 판(assets/<이름>-en.wav, -zh.wav)
export function soundFor(p, lang) {
  return (lang === 'en' || lang === 'zh') && typeof p === 'string' && /\.wav$/.test(p) ? p.replace(/\.wav$/, `-${lang}.wav`) : p;
}
