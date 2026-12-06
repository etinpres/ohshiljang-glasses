<script def>
{
  "navigationBarTitleText": "오실장"
}
</script>

<script setup>
// 안경 위 오실장(음성 비서). 메뉴 없음: 켜면 바로 Agora 통화로 들어가 계속 듣고, 「오실장, …」으로 시작하는 말에만 답한다(호출어는 두뇌 서버가 거른다).
// 「이거·여기서」처럼 눈앞을 가리키면 두뇌가 /hud/events로 찍으라는 신호(capture)를 보내고, 이 앱이 찍어 올린다.
// 안경다리 누르기 = 지금 찍기(말이 잘 안 잡힐 때). 통화가 안 되는 기기면 녹음 예비 길: 누르면 듣기 시작 → 서버 받아쓰기 → 두뇌.
// 문자 보내기·전화 걸기(12-04): 두뇌가 확인 카드를 보내면 그 카드가 떠 있는 동안만 누르기 = 보내기(승낙), 밀기 = 취소, 20초 지나면 취소.
// 말(「응」「보내」)로는 승낙되지 않는다(서버도 새 말이 오면 취소한다). 카드가 없을 때 누르기는 그대로 지금 찍기·녹음
import wx from 'wx';
// 서버가 만든 한국어 소리(녹음 예비 길·지금 찍기 답) 재생은 Ink AudioPlayer(문서 apis/media.md). 이벤트는 onPlay·onEnded·onError(웹의 addEventListener 아님)
import { AudioPlayer } from 'audio';
import { SERVER, API_KEY, VOICE_MIC, CARD_CLEAR_MS, PHONE_KEY } from '../../config.js';
// 세 언어 판(12-06): 화면 글·안내 소리를 마지막에 물은 언어(한국어·English·简体中文)로. 옛 서버(/api/health에 langs 없음)와 붙으면 늘 한국어
import { langFor, txFor, TR_KEYS, trData, soundFor } from '../../i18n.js';
// Agora 음성 통화(공식 agora-aiui-sdk, WHIP). 묶을 때 scripts/aiui-pack.sh가 node_modules에 넣는다(Studio용 복사본은 vendor/)
import { createAgoraVoiceSession, createHttpVoiceBackend } from '@yodaos-pkg/agora-aiui-sdk/voice';

const TIMEOUT_MS = 15000;
const HINT_CALL = '「오실장, …」 하고 물어보세요';
// 녹음 길은 말 끝을 알아채지 못해서(VAD는 대회 뒤) 다 말하면 한 번 눌러야 바로 찾는다. 안 누르면 12초를 다 기다린다(12-04 결정: 12초 그대로 + 안내)
const HINT_RECORD = '누르고 말한 뒤 한 번 더 눌러요';
// 답 카드가 저절로 사라지는 시간(config.js 한 곳, 바꿀 수 있음). 0이면 저절로 지우지 않는다
const CLEAR_MS = Number(CARD_CLEAR_MS) >= 0 ? Number(CARD_CLEAR_MS) : 30000;
// 통화 시작 때 소리 켜기를 이만큼 넘게 기다리면 「한 번 누르세요」(사용자 동작이 있어야 소리를 켜는 기기)
const AUDIO_WAIT_MS = 2000;
// 서버 목소리가 안 나올 때 앱에 넣은 짧은 안내(YUNHAE 목소리, scripts/make-net-sounds.sh가 만듦). 내장 목소리로는 한국어를 읽지 않는다
const SEE_SCREEN = '/assets/see-screen.wav';
// 소리를 못 내는 화면(Studio 시뮬레이터)에서 상태 줄에 띄우는 말
const NO_SOUND = '이 화면은 소리가 안 나요 · 답은 글로';
const targetBlocked = (e) => /InkView target/.test(String((e && e.message) || ''));
// 재생을 부른 뒤 이만큼 안에 시작(onPlay)이 안 오면 그 길은 안 되는 것으로 본다(12-03: 사용자 동작이 없으면 오류 없이 조용히 안 남)
const VOICE_START_MS = 6000;
// 녹음 길 한 번에 듣는 가장 긴 시간(12-03 밤 사용자 점검: 10초 질문이 6초에서 알림 없이 잘림). 받아쓰기는 서버가 10초 안에 끝낸다
const REC_MAX_MS = 12000;

// ---- 인터넷이 안 될 때(행사장 망 막힘·폰 인터넷 끊김, 12-03 「망 막힘 대비 3번」) ----
// 멈춘 채 「연결 중」·「찾는 중」에 머물지 않고 바로 화면과 말로 알린다. 말은 인터넷 없이도 나오게 앱에 넣은 YUNHAE 목소리 파일
// (assets/, scripts/make-net-sounds.sh가 서버 /api/tts로 미리 만듦)을 튼다. 안경 내장 목소리에는 한국어가 없다
// 우리 서버가 안 될 때 인터넷 자체가 되는지도 따로 봐서, 인터넷은 되는데 서버만 안 되면(행사장 허용 목록 망, 서버 맥 꺼짐) 그렇게 알린다
const NET_OFF = { title: '지금 인터넷이 안 돼요', sound: '/assets/net-off.wav' };
const NET_NOSERVER = { title: '오실장 서버에 닿지 않아요', sound: '/assets/net-noserver.wav' };
const PROBE_MS = 4000;    // 닿는지 볼 때 기다리는 시간
const RECHECK_MS = 5000;  // 끊긴 동안 다시 보는 간격(돌아오면 저절로 다시 잇는다)
// 인터넷 자체가 되는지 가려 보는 곳 두 군데(답 내용은 보지 않고 닿는지만, 사용자 정보는 보내지 않음).
// 하나라도 닿으면 「서버에 닿지 않아요」 — 허용 목록 망에서 한 곳만 막혀도 「인터넷이 안 돼요」로 잘못 말하지 않게(Codex 6회차)
const PUBLIC_PROBES = ['https://www.gstatic.com/generate_204', 'https://www.naver.com/robots.txt'];

function headers(type) {
  const h = { 'content-type': type };
  if (API_KEY) h.authorization = `Bearer ${API_KEY}`;
  return h;
}

// 앱을 켤 때마다 만드는 번호(소문자·숫자 16자). 두뇌가 이 번호로 안경마다 대화·찍기 신호를 나눈다(다른 안경·다음 사람과 섞이지 않게)
function newClientId() {
  let s = '';
  while (s.length < 16) s += Math.random().toString(36).slice(2);
  return s.slice(0, 16);
}
// 문자·전화 승낙 열쇠(켤 때마다, 소문자·숫자 32자): 소식 연결에 실어 서버가 이 안경 번호에 묶고, 누르기 승낙·밀기 취소에만 싣는다.
// 번호(cid)는 통화 설정(Agora)에도 가지만 이 열쇠는 이 앱과 서버만 안다 → 안경다리 누르기만 승낙이 된다(Codex 12-04 1회차 P1)
function newSecret() {
  let s = '';
  try {
    if (typeof crypto !== 'undefined' && crypto && typeof crypto.getRandomValues === 'function') {
      const b = new Uint8Array(32);
      crypto.getRandomValues(b);
      for (let i = 0; i < b.length; i++) s += (b[i] % 36).toString(36);
    }
  } catch (e) { s = ''; }
  while (s.length < 32) s += Math.random().toString(36).slice(2);
  return s.slice(0, 32);
}

// 시간 제한이 있는 fetch(약한 네트워크에서 화면이 계속 「찾는 중」에 머물지 않게). 202(통화 중 사진 넘김)는 카드 없이 돌려준다
// outer: 앱을 닫을 때 올리던 것을 끊는 AbortSignal(공식 apis/web.md: options.signal)
async function fetchJson(path, init, timeoutMs, outer) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || TIMEOUT_MS) : null;
  const stop = () => { if (ctrl) ctrl.abort(); };
  if (outer) { if (outer.aborted) stop(); else outer.addEventListener('abort', stop); }
  try {
    // AIUI fetch는 요청마다 options.timeout(밀리초)을 따른다(공식 apis/web.md). 안 주면 Studio 시뮬레이터에서 5초에 끊겼다(12-03: 「Request timeout after 5000ms」)
    const res = await fetch(`${SERVER}${path}`, { ...init, timeout: timeoutMs || TIMEOUT_MS, ...(ctrl ? { signal: ctrl.signal } : {}) });
    if (!res.ok) {
      let msg = '';
      try { msg = (await res.json()).error || ''; } catch (e) {}
      const err = new Error(msg || `서버 응답 ${res.status}`); err.status = res.status; throw err;
    }
    const j = await res.json();
    if (res.status === 202 || (j && (j.needPhoto || j.ui))) return j;
    if (!j || !j.card || !Array.isArray(j.card.lines)) throw new Error('카드 모양이 아니에요');
    return j;
  } finally {
    if (timer) clearTimeout(timer);
    if (outer) outer.removeEventListener('abort', stop);
  }
}

// 닿는지만 본다: 어떤 HTTP 답이든 오면 그 상태 번호, 답 없이 끊기면(이름 풀기·연결 실패·시간 넘김) 0
async function reach(url, ms, init) {
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
  try {
    const r = await fetch(url, { method: 'GET', ...(init || {}), timeout: ms, ...(ctrl ? { signal: ctrl.signal } : {}) });
    return (r && r.status) || 1;
  } catch (e) {
    return 0;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
// 서버 답이 왔으면(열쇠가 틀린 401도 닿은 것) 네트워크는 된다. 5xx(서버 맥은 켜져 있는데 서버가 꺼짐)는 서버가 안 되는 것으로 본다
const serverOk = (st) => st >= 200 && st < 500;

// 통화 상태를 안경 한 줄로(SDK 상태: lifecycle·media·audio)
function callLabel(st, speaking, audioWait) {
  if (!st) return '';
  // 소리 켜기(AudioContext)가 사용자 동작을 기다리는 기기: SDK는 이 단계에서 시간 초과(45초)까지 멈춘다 → 누르면 resumeAudio로 바로 이어진다(12-04 맥 브라우저에서 확인)
  if (st.lifecycle === 'starting' && audioWait) return '! 소리를 켜려면 한 번 누르세요';
  if (st.lifecycle === 'starting') return '연결 중';
  if (st.lifecycle === 'stopping' || st.lifecycle === 'stopped') return '끝내는 중';
  if (st.lifecycle === 'failed') return 'X 음성 연결 실패';
  if (st.audio === 'suspended') return '! 소리 멈춤 · 누르면 다시';
  if (st.media !== 'connected') return '다시 잇는 중';
  if (speaking) return '말하는 중';
  // 반이중: 답하는 동안·답 끝나고 잠깐은 SDK가 마이크를 막는다 → 그때 「듣고 있어요」를 띄우면 첫 말이 잘림
  if (st.microphoneSuppressed) return '잠깐만요';
  return '듣고 있어요';
}

function toneClass(t) {
  return t === 'big' ? 'l big' : t === 'warn' ? 'l warn' : t === 'bad' ? 'l bad' : t === 'ok' ? 'l ok' : t === 'dim' ? 'l dim' : 'l';
}
// 상태는 밝기만이 아니라 글자 표시로도 알린다(디자인 규격: 색·밝기만으로 구분하지 않음)
function mark(t) {
  return t === 'warn' ? '! ' : t === 'bad' ? 'X ' : t === 'ok' ? '+ ' : '';
}

// 두 위치 사이 거리(미터, 가까운 거리용 근사)
function distM(a, b) {
  const k = 111320, x = (a.lng - b.lng) * k * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180), y = (a.lat - b.lat) * k;
  return Math.sqrt(x * x + y * y);
}
// 기기 주소 찾기(Geocoder) 결과를 「대구 수성구 범어동」처럼 짧게
function placeName(a) {
  if (!a) return '';
  const short = (v) => String(v || '').replace(/(특별자치시|특별자치도|특별시|광역시)$/, '').trim();
  const parts = [];
  for (const v of [a.region, a.city, a.district]) { const t = short(v); if (t && parts.indexOf(t) < 0) parts.push(t); }
  return parts.join(' ').slice(0, 24);
}

export default {
  data: {
    mode: 'call', // call(Agora 통화로 계속 듣기) | record(누르고 말하기)
    view: 'home', // home(듣기·마지막 카드) | listening | loading | retry | error | offline(인터넷·서버에 닿지 않음)
    status: '연결 중',
    act: '', // 상태 줄 뒤에 붙는 조작 안내(누르면·밀면 다시 연결). 카드가 떠 있으면 대신 「밀면 지우기」
    hint: HINT_CALL,
    heard: '',
    title: '',
    lines: [],
    foot: '',
    link: '',
    error: '',
    wait: '', // 찾는 중 화면의 기다림 안내(waitHints)
    cut: '', // 녹음이 끝까지 차서 끊겼으면 카드의 들은 말 뒤에 붙는 안내
    listenSub: `안 누르면 ${REC_MAX_MS / 1000}초까지 들어요`, // 고정 글은 전체 한도로만. 남은 초는 「3초 뒤 끝나요」(recSoon)만 말한다(Codex 12-04 f회차)
    actHint: '', // 문자·전화 확인 카드가 떠 있으면 상태 줄 뒤 조작 안내(누르면 보내기 · 밀면 취소)
    loadTitle: '', // 기다리는 화면 제목(비면 「찾는 중」). 승낙을 보내는 동안만 「잠깐만요」
    lang: 'ko', // 세 언어 판: 마지막에 물은 언어(서버 카드·찍기 신호의 q로 정함)
    multi: false, // 서버가 세 언어 판인가(/api/health langs). 아니면 lang은 늘 ko
    tx: txFor('ko', false, null), // 화면 틀의 고정 글(i18n.js TX)
  },

  onLoad() {
    this.begin();
  },

  // ---- 세 언어 판 ----------------------------------------------------------------------------
  // 화면 글 칸은 한국어로 넣고 지금 언어로 옮겨 그린다. 한국어 원문은 따로 두어 언어가 바뀌면 다시 옮긴다
  // server = true: 서버가 보낸 카드(제목·줄·들은 말)는 옮기지 않는다. 그 칸에 앱 글이 다시 들어오면 다시 옮긴다
  sd(o, server) {
    if (!o) return;
    if (!this._raw) this._raw = { listenSub: this.data.listenSub }; // 처음 data에만 있는 글(녹음 제한 안내)도 언어가 바뀌면 옮긴다(Codex 12-06b P3)
    if (!this._keep) this._keep = [];
    for (const k of TR_KEYS) if (Object.prototype.hasOwnProperty.call(o, k)) {
      this._raw[k] = o[k];
      const i = this._keep.indexOf(k);
      if (server && (k === 'title' || k === 'lines' || k === 'heard')) { if (i < 0) this._keep.push(k); } else if (i >= 0) this._keep.splice(i, 1);
    }
    this.setData(this.data.lang === 'ko' ? o : trData(o, this.data.lang, this._keep));
  },
  setLang(l) {
    if (!this.data.multi || !l || l === this.data.lang) return;
    if (this.langsOn && this.langsOn.indexOf(l) < 0) return; // 서버가 켜지 않은 언어로는 바꾸지 않는다
    this.setData({ lang: l, tx: txFor(l, true, this.langsOn), ...trData(this._raw || {}, l, this._keep || []) });
  },
  // 서버가 세 언어 판인지 묻는다(옛 서버는 {ok:true}만 → 한국어 그대로). 켤 때와 소식 연결을 (다시) 열 때마다 묻는다:
  // 끊긴 채 켰다가 돌아온 경우에도 알게, 한국어만 서버로 바뀌었으면 세 언어 상태를 푼다(Codex 12-06b P2). 답을 못 받으면 그대로 둔다
  async loadLangs() {
    if (this.langsBusy) return;
    this.langsBusy = true;
    try {
      const r = await fetch(`${SERVER}/api/health`, { method: 'GET', headers: headers('application/json'), timeout: PROBE_MS });
      const j = r && r.ok ? await r.json() : null;
      if (!j || this.hidden) return;
      const multi = Array.isArray(j.langs) && j.langs.length > 1;
      const on = multi ? j.langs.filter((x) => x === 'ko' || x === 'en' || x === 'zh') : ['ko'];
      if (multi !== this.data.multi || String(on) !== String(this.langsOn || '')) {
        this.langsOn = on;
        const l = multi && on.indexOf(this.data.lang) >= 0 ? this.data.lang : 'ko';
        this.setData({ multi, lang: l, tx: txFor(l, multi, on), ...(l === this.data.lang ? {} : trData(this._raw || {}, l, this._keep || [])) });
      }
    } catch (e) {} finally { this.langsBusy = false; }
  },

  // 화면이 숨겨지면 통화·녹음을 끝내고, 다시 보이면 새로 시작한다
  onHide() {
    this.stopAll();
    this.hidden = true;
  },
  onShow() {
    if (this.hidden) { this.hidden = false; this.begin(); }
  },

  onUnload() {
    this.stopAll();
    this.hidden = true; // 닫힌 뒤 늦게 온 망 확인 결과가 화면을 바꾸지 않게
  },

  // 안경 네트워크가 끊기거나 돌아올 때(공식 events.md Network Status). 끊김은 바로 알리고, 돌아오면 서버까지 닿는지 본 뒤 다시 잇는다
  // 폰 블루투스로 이어진 안경은 폰 인터넷이 끊겨도 「온라인」으로 남을 수 있어, 실패가 나면 따로 확인한다(checkNet)
  onNetworkStatus(event) {
    if (this.hidden) return;
    if (event && event.online === false) { this.goOffline(NET_OFF); return; }
    if (this.offline) this.recheckNet();
  },

  begin() {
    this.loadLangs();
    this.cid = newClientId(); // 켤 때마다 새 번호 = 새 대화
    this.ak = newSecret(); // 문자·전화 승낙 열쇠(이 앱만)
    this.noSound = null; // 소리를 낼 수 있는 화면인지 새로 잰다(soundBlocked)
    this.callRetry = false;
    this.callStarted = false;
    this.callTries = 0;
    this.offline = null;
    this.lastNetAt = 0;
    this.resetNet();
    this.lastCard = null;
    this.disarmClear();
    this.dropAct();
    this.startWhere();
    // 새 대화이니 앞 질문·카드도 지운다(숨겼다 다시 열면 옛 카드가 남지 않게)
    this.sd({ view: 'home', heard: '', title: '', lines: [], foot: '', link: '', error: '' });
    this.inflight = typeof AbortController === 'function' ? new AbortController() : null;
    // 켤 때 이미 네트워크가 없으면 통화를 붙잡고 기다리지 않고 바로 알린다
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { this.goOffline(NET_OFF); return; }
    this.openEvents();
    this.startVoiceOrRecord();
    // 통화를 잇는 동안 서버까지 닿는지 함께 본다(통화가 45초 기다린 뒤 실패하기 전에 알 수 있게)
    this.checkNet();
  },

  startVoiceOrRecord() {
    // 소리를 못 내는 화면(Studio 시뮬레이터 = InkView target _current)이면 통화(소리 켜기에서 반드시 실패)를 건너뛰고 바로 녹음 길로
    if (this.soundBlocked()) { this.uiLog('voice', { ev: 'blocked', why: 'target' }); this.toRecordMode(NO_SOUND); return; }
    if (API_KEY && typeof createAgoraVoiceSession === 'function') this.startCall();
    else this.toRecordMode('');
  },

  // 이 화면에서 앱 소리를 낼 수 있는지(12-03 밤 확인): Studio 시뮬레이터는 앱을 hostOptions 없이 열어 InkView target이 _current(대화 흐름 카드)가 되고,
  // 그때 Ink가 AudioPlayer.play()·Sound.play()와 통화의 소리 켜기(AudioContext)를 막는다(InvalidStateError: … unavailable while InkView target is _current).
  // 안경에서 앱을 전체 화면(_blank)으로 열면 막히지 않는다(로컬 Ink 0.20.1에서 _blank는 재생, hostOptions 없이 열면 같은 오류 재현).
  // 켤 때 한 번, 데이터 없는 흘려 틀기 플레이어로 play()를 불러 본다: 막혔으면 곧바로 그 오류, 아니면 소리 없이 끝난다. 결과는 켜 있는 동안 기억한다
  soundBlocked() {
    if (this.noSound != null) return this.noSound;
    this.noSound = false;
    if (typeof AudioPlayer !== 'function') return false;
    let p = null;
    try { p = new AudioPlayer({ format: 'pcm', sampleRate: 24000, channels: 1, sampleFormat: 's16' }); p.finish(); p.play(); }
    catch (e) { this.noSound = targetBlocked(e); }
    try { if (p && typeof p.stop === 'function') p.stop(); } catch (e) {}
    try { if (p && typeof p.destroy === 'function') p.destroy(); } catch (e) {}
    return this.noSound;
  },

  // 서버 주소에 이 앱 번호를 붙인다
  withCid(path) {
    return `${path}${path.indexOf('?') >= 0 ? '&' : '?'}cid=${encodeURIComponent(this.cid || '')}`;
  },

  stopAll() {
    // 떠 있던 문자·전화 확인은 취소한다(앱을 닫은 뒤 누르기가 남지 않게. 서버도 20초면 취소)
    if (this.pendAct && !this.pendAct.busy) this.postCancel(this.pendAct.id, 'hide');
    this.dropAct();
    this.seq = (this.seq || 0) + 1;
    // 올리던 사진·녹음은 끊는다(앱을 닫은 뒤 서버로 가지 않게)
    if (this.inflight) { try { this.inflight.abort(); } catch (e) {} this.inflight = null; }
    this.endCall();
    this.stopRecord();
    this.stopVoice();
    this.disarmClear();
    this.stopWhere();
    if (this.events) { try { this.events.close(); } catch (e) {} this.events = null; }
    this.resetNet();
  },

  // ---- 인터넷·서버 확인 ----------------------------------------------------------------------
  // 망 확인 상태를 새로(앱을 닫거나 새로 켤 때). 돌던 확인은 세대 번호(netGen)가 바뀌어 결과를 버린다
  resetNet() {
    this.netGen = (this.netGen || 0) + 1;
    this.netBusy = false;
    this.netAgain = false;
    this.netChecking = false;
    if (this.netTimer) { clearInterval(this.netTimer); this.netTimer = null; }
    if (this.netLater) { clearTimeout(this.netLater); this.netLater = null; }
  },

  // 서버(/api/health)와 바깥 두 곳(PUBLIC_PROBES)을 함께 시작한다. 서버가 되면 바깥 답은 기다리지 않고 null(아무것도 안 함).
  // 서버가 HTTP로 답은 했으면(5xx, 터널은 닿음) 인터넷은 되는 것 → NET_NOSERVER. 서버에 아예 안 닿으면 바깥이 한 곳이라도 닿을 때 NET_NOSERVER, 다 안 닿으면 NET_OFF
  async probe() {
    const pubs = PUBLIC_PROBES.map((u) => reach(u, PROBE_MS)); // 함께 시작해 두고 필요할 때만 기다린다
    const srv = await reach(`${SERVER}/api/health`, PROBE_MS, { headers: headers('application/json') });
    if (serverOk(srv)) return null;
    if (srv > 0) return NET_NOSERVER;
    const st = await Promise.all(pubs);
    return st.some((x) => x > 0) ? NET_NOSERVER : NET_OFF;
  },

  checkNet() {
    if (this.offline || this.hidden) return;
    // 돌던 확인이 있으면 끝난 뒤 한 번 더 본다(그 확인이 실패 전에 시작했을 수 있어서, 그 사이 실패를 버리지 않게)
    if (this.netBusy) { this.netAgain = true; return; }
    this.lastNetAt = Date.now();
    // 확인하는 사이 누르기·녹음은 그대로 두고(seq는 보지 않음), 앱을 닫았거나 새로 켰을 때(netGen)만 버린다
    const gen = this.netGen;
    this.netBusy = true;
    const done = (bad) => {
      if (gen !== this.netGen) return;
      this.netBusy = false;
      if (this.hidden) return;
      if (bad) { this.netAgain = false; this.goOffline(bad); return; }
      if (this.netAgain) { this.netAgain = false; this.netSoon(); }
    };
    this.probe().then(done, () => done(null));
  },

  // 실패가 날 때마다 부르는 것. 확인은 3초에 한 번까지만 하고, 그 사이 들어온 실패는 버리지 않고 3초가 차면 확인한다
  netSoon() {
    if (this.offline || this.hidden) return;
    const wait = 3000 - (Date.now() - (this.lastNetAt || 0));
    if (wait <= 0) { this.checkNet(); return; }
    if (!this.netLater) this.netLater = setTimeout(() => { this.netLater = null; this.checkNet(); }, wait);
  },

  goOffline(kind) {
    if (this.hidden) return;
    const changed = !this.offline || this.offline.title !== kind.title;
    this.offline = kind;
    // 통화·녹음·올리던 것을 멈춘다(없는 인터넷을 붙잡고 기다리지 않게). 카드·찍기 신호 연결도 닫는다(돌아오면 다시 연다)
    this.seq = (this.seq || 0) + 1;
    if (this.inflight) { try { this.inflight.abort(); } catch (e) {} }
    this.inflight = typeof AbortController === 'function' ? new AbortController() : null;
    this.endCall();
    this.stopRecord();
    if (this.events) { try { this.events.close(); } catch (e) {} this.events = null; }
    this.photoBusy = false;
    if (this.netLater) { clearTimeout(this.netLater); this.netLater = null; }
    // 끊긴 동안은 승낙을 보낼 수 없다(서버는 20초면 취소). 확인 카드 글도 취소로 바꾼다: 돌아왔을 때 「누르면 보내요」가 남아
    // 누르기가 사진 찍기로 가지 않게(Codex 12-04 1회차 P2)
    if (this.pendAct && !this.pendAct.busy) {
      const op = this.pendAct.op;
      this.dropAct();
      this.disarmClear();
      this.sd({ title: '취소했어요', lines: [{ key: 0, cls: 'l', text: op === 'call' ? '전화를 걸지 않았어요' : '문자를 보내지 않았어요' }, { key: 1, cls: 'l dim', text: '인터넷이 끊겨 취소했어요' }], foot: '', link: '', cut: '' });
    }
    this.sd({ view: 'offline', error: kind.title });
    // 말은 끊길 때(또는 끊긴 까닭이 바뀔 때) 한 번만
    if (changed) this.playLocal(soundFor(kind.sound, this.data.lang));
    if (!this.netTimer) this.netTimer = setInterval(() => this.recheckNet(), RECHECK_MS);
  },

  // 끊긴 동안: 다시 보고, 서버까지 닿으면 통화를 다시 잇는다(대화 번호는 그대로)
  async recheckNet() {
    if (!this.offline || this.netChecking || this.hidden) return;
    const gen = this.netGen;
    this.netChecking = true;
    const bad = await this.probe();
    if (gen !== this.netGen) return; // 그사이 앱을 닫았거나 새로 켬
    this.netChecking = false;
    if (!this.offline || this.hidden) return;
    if (bad) { this.goOffline(bad); return; }
    if (this.netTimer) { clearInterval(this.netTimer); this.netTimer = null; }
    this.offline = null;
    this.lastNetAt = Date.now();
    this.postWhere(); // 끊긴 동안 못 보낸 위치를 다시(통화 질문은 서버가 기억한 위치를 쓴다)
    this.callStarted = false; // 저절로 다시 잇는 것(사용자 누르기가 아님)
    this.callTries = 0;
    this.sd({ view: 'home', status: '다시 잇는 중', error: '' });
    this.openEvents();
    this.startVoiceOrRecord();
  },

  // 앱에 넣은 소리 파일 틀기(인터넷 없이)
  playLocal(src) {
    this.stopVoice();
    try {
      const p = new AudioPlayer();
      p.src = src;
      this.player = p;
      p.play();
    } catch (e) { this.player = null; }
  },

  // 안경다리: 누르기 = 통화 중이면 지금 찍기(소리가 멈췄으면 다시 켜기), 녹음 길이면 듣기 시작·끝.
  // 두 번 누르기(Backspace)는 막지 않는다 → 플랫폼 기본 동작으로 앱을 닫는다(다시 열기: 앱 목록 「오실장」)
  // GlobalHook은 실행으로 보지 않는다: 공식 Studio 시뮬레이터(12-03 확인)는 안경다리를 만질 때마다 GlobalHook을 먼저 보내고 그다음 Enter·Backspace·화살표를 보낸다
  onKeyDown(event) {
    const code = event && event.code;
    if (['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft'].includes(code)) {
      event.preventDefault();
      if (this.offline) { this.recheckNet(); return; } // 끊긴 화면에서 밀기 = 바로 다시 확인
      // 문자·전화 확인 카드가 떠 있으면 밀기 = 취소(보내는 중이면 아무것도 안 함)
      if (this.pendAct) { this.cancelActBySwipe(); return; }
      // 카드·오류가 떠 있으면 밀기 = 화면만 비우기(통화·대화는 그대로, 12-03 밤)
      if (this.clearCard('swipe')) return;
      // 녹음 길에서 밀기 = 통화 다시 연결(사용자 동작이라 소리 켜기 허락을 받을 수 있음)
      if (this.data.mode === 'record' && this.data.view !== 'listening' && this.data.view !== 'loading' && !this.voice) this.startCall();
      return;
    }
    if (code !== 'Enter') return;
    event.preventDefault();
    this.onTap();
  },

  onKeyUp(event) {
    const code = event && event.code;
    if (['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Enter'].includes(code)) event.preventDefault();
  },

  // 안경 기본 호출어(「Hi Rokid」·「乐奇」)나 터치 깨우기(공식 events.md onVoiceWakeup). 우리 앱이 떠 있을 때만 온다.
  // 시스템 비서 대신 우리 것이 듣는다: 통화 중이면 다음 한 말을 「오실장」 없이 받게 서버에 알리고, 녹음 길이면 바로 듣기 시작
  onVoiceWakeup(event) {
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (this.data.mode === 'call' && this.voice) {
      // 서버가 호출어 창을 연 것을 확인한 뒤에 「말씀하세요」(먼저 띄우면 첫 말이 창보다 먼저 닿아 버려질 수 있음). 안 되면 「오실장」으로 부르게
      // 통화 상태 줄(200ms마다 고침)이 이 안내를 바로 덮지 않게 몇 초 붙잡아 둔다
      const my = this.seq;
      const hold = (text, ms) => { this.holdUntil = Date.now() + ms; this.sd({ status: text }); };
      hold('잠깐만요', 8000);
      fetch(`${SERVER}${this.withCid('/api/wake')}`, { method: 'POST', headers: headers('application/json'), body: '{}', timeout: 8000 })
        .then((r) => { if (my === this.seq && this.voice) hold(r && r.ok ? '말씀하세요' : '「오실장」 하고 불러 주세요', 4000); })
        .catch(() => { if (my === this.seq && this.voice) { hold('「오실장」 하고 불러 주세요', 4000); this.netSoon(); } });
      return;
    }
    if (this.offline) { this.recheckNet(); return; }
    if (this.data.view !== 'listening' && this.data.view !== 'loading') this.startRecord('');
  },

  onTap() {
    if (this.offline) { this.recheckNet(); return; } // 끊긴 화면에서 누르기 = 바로 다시 확인
    if (this.data.mode === 'call' && this.voice) {
      const st = this.voice.getState();
      // 잇는 중에 소리 켜기가 사용자 동작을 기다리고 있으면 이 누르기로 켠다(SDK resumeAudio → 멈춰 있던 시작이 이어짐)
      if (st && st.lifecycle === 'starting' && st.audio === 'suspended') { this.uiLog('voice', { ev: 'audio-tap' }); this.voice.resumeAudio().catch(() => {}); return; }
      if (st && st.lifecycle === 'starting') return; // 잇는 중에는 찍지 않는다
      if (st && st.audio === 'suspended') { this.voice.resumeAudio().catch(() => {}); return; }
      // 문자·전화 확인 카드가 떠 있으면 누르기 = 승낙. 소리 켜기·잇는 중 처리 뒤, 지금 찍기 앞(12-04 검토: 잇는 중 누르기가 승낙으로 먹히면 소리 켜기를 놓쳐 45초 TIMEOUT)
      if (this.pendAct) { this.confirmAct(); return; }
      this.takePhoto('');
      return;
    }
    // 녹음 길: 확인 카드가 떠 있으면 누르기 = 승낙(통화 다시 잇기·녹음 시작·그만두기보다 앞. 이 길에는 잇는 중인 통화가 없다)
    if (this.pendAct) { this.confirmAct(); return; }
    // 켜자마자 통화가 소리(AUDIO) 단계에서 막혔으면 첫 누르기로 한 번 다시 잇는다(소리 켜기에 사용자 동작이 필요한 기기). 또 안 되면 그다음부터 녹음
    if (this.callRetry && !this.voice && this.data.view !== 'listening' && this.data.view !== 'loading') { this.callRetry = false; this.startCall(); return; }
    if (this.data.view === 'listening' && this.recorder) { this.stopRecord(); return; } // 다 말했어요
    // 녹음이 막 끝난 직후의 누르기는 「다 말했어요」로 본다(그만두기 아님). 12초에 저절로 끝난 바로 뒤에 누른 것은 특히(12-03 밤 2차 점검: 질문이 사라짐)
    if (this.data.view === 'loading') { if (Date.now() - (this.stopAt || 0) < (this.stopGrace || 0)) return; this.cancelAsk(); return; }
    this.startRecord('');
  },

  // 찾는 중에 누르기 = 그만두기(12-03 밤 사용자 점검: 18초를 기다리는 동안 할 수 있는 게 없었음). 늦게 온 답은 버리고(seq) 서버 일도 끊는다
  cancelAsk() {
    this.seq = (this.seq || 0) + 1;
    if (this.inflight) { try { this.inflight.abort(); } catch (e) {} }
    this.inflight = typeof AbortController === 'function' ? new AbortController() : null;
    this.sd({ view: 'retry', error: '그만뒀어요', wait: '' });
    this.armClear();
    this.uiLog('ui', { ev: 'cancel' });
  },

  // ---- 두뇌 서버 소식(SSE): 카드·찍기 신호 -------------------------------------------------
  openEvents() {
    this.loadLangs(); // 세 언어 판: 소식 연결을 (다시) 열 때 서버 언어도 다시 묻는다
    if (this.events || typeof EventSource === 'undefined') return;
    try {
      // 폰 앱 열쇠(PHONE_KEY)는 이 앱 묶음에만 있다(통화 설정에는 안 감). 서버는 이것과 함께 온 승낙 열쇠(ak)만 이 안경 번호에 묶고, 그 번호에만 폰 기능을 연다
      const es = new EventSource(`${SERVER}${this.withCid('/hud/events?plain=1')}&ak=${encodeURIComponent(this.ak || '')}${PHONE_KEY ? `&pk=${encodeURIComponent(PHONE_KEY)}` : ''}${API_KEY ? `&key=${encodeURIComponent(API_KEY)}` : ''}`);
      this.events = es;
      es.onmessage = (e) => {
        if (this.events !== es) return;
        let m = null;
        try { m = JSON.parse(e.data); } catch (err) { return; }
        if (!m) return;
        // 이 안경 것만(서버는 찍기 신호를 이 번호에만 보내지만, 카드는 웹 흉내도 보게 모두에게 보낸다)
        if (m.cid !== this.cid) return;
        // 통화 중 「이거 보고…」: 두뇌가 사진을 기다린다 → 바로 찍어 그 질문 번호로 올린다
        if (m.event === 'capture') this.setLang(langFor(m));
        if (m.event === 'capture' && this.data.mode === 'call' && this.voice) { this.takePhoto(String(m.id || ''), String(m.q || '')); return; }
        // 통화로 「지워 줘」「다시 보여 줘」(서버 server/ui-intent.ts가 알아봄). 찍기·듣기·찾는 중에는 무시
        if (m.event === 'ui') { if (!this.busyNow() && !this.offline) this.applyUi(String(m.action || '')); return; }
        // 서버가 문자·전화 확인을 끝냄(20초·새 말·새 확인): 그 확인이 아직 떠 있으면 내리고 「취소했어요」
        if (m.event === 'act') { if (this.pendAct && !this.pendAct.busy && String(m.id || '') === this.pendAct.id) { const { op, ttl } = this.pendAct; this.dropAct(); this.showActEnd(op, m.why === 'timeout' ? `${Math.round(ttl / 1000)}초 동안 누르지 않았어요` : '새 말이 들려서 취소했어요'); } return; }
        // 통화(Agora → 두뇌)에서 나온 카드만(via:"call"). 녹음 길·지금 찍기 카드는 응답으로 받아 그린다
        if (m.event === 'card' && m.via === 'call' && m.card && Array.isArray(m.card.lines) && this.data.mode === 'call') this.showCard(m, true);
      };
      // 소식 연결이 끊기면(EventSource는 저절로 다시 붙으려 한다) 인터넷·서버가 되는지 본다
      es.onerror = () => { if (this.events === es) this.netSoon(); };
      // 다시 붙으면 위치를 다시 보낸다: 60초 넘게 끊기면 서버가 이 안경 위치를 지운다(Codex 12-04 b회차)
      // 세 언어 판: EventSource가 저절로 다시 붙을 때도 서버 언어를 다시 묻는다(서버가 한국어만으로 바뀌었을 수 있음, Codex 12-06c P2)
      es.onopen = () => { if (this.events === es) this.loadLangs(); if (this.events === es && this.where) { this.wherePostedAt = 0; this.postWhere(); } };
    } catch (e) { this.events = null; } // 소식이 안 와도 목소리 통화는 이어 간다(카드·사진 신호만 못 받음)
  },

  showCard(j, silent) {
    if (j) this.setLang(langFor(j)); // 세 언어 판: 물은 말의 언어(서버가 정한 lang)로 화면을 바꾼다
    this.cardSeq = (this.cardSeq || 0) + 1; // 보내는 중이던 승낙의 늦은 결과가 이 카드를 덮지 않게(confirmAct)
    let c = j.card;
    const conf = c && c.kind === 'confirm' && c.confirm && c.confirm.id ? c.confirm : null;
    // 새 카드가 오면 앞 확인은 끝(서버도 새 말·새 확인에서 취소한다).
    // 보내는 중인 승낙은 결과를 기다리는 confirmAct가 따로 마무리한다(카드 번호가 바뀌어 새 카드를 덮지 않음) → 손에서 놓아 새 카드의 밀기·누르기를 막지 않게(Codex 12-04 안경 3회차 P3)
    if (this.pendAct && (!conf || String(conf.id) !== this.pendAct.id)) { if (this.pendAct.busy) this.pendAct = null; else this.dropAct(); }
    if (conf && this.connecting()) {
      // 통화를 잇는 중(소리 켜기 기다림 포함)에는 누르기가 소리 켜기로 가서 승낙을 받을 수 없다 → 확인으로 띄우지 않고 취소(12-04 검토)
      this.postCancel(String(conf.id), 'connecting');
      this.showActEnd(conf.op, '통화를 잇는 중이라 확인을 못 받았어요');
      return;
    }
    // 확인 카드는 「다시 보여 줘」 대상이 아니다(지난 확인 번호로 다시 승낙하지 않게)
    if (j.ok !== false && !conf) this.lastCard = j; // 「다시 보여 줘」(답을 못 찾은 카드로 앞 답을 덮지 않는다, 12-03 밤 사용자 점검)
    this.sd({
      view: 'home',
      loadTitle: '', // 승낙을 보내는 중에 다른 카드가 오면 다음 「찾는 중」 화면 제목이 「잠깐만요」로 남지 않게
      // 확인 카드에는 들은 말을 보이지 않는다(불러 준 전화번호가 통째로 보이지 않게. 카드 본문은 끝 네 자리만, Codex 12-04 2회차)
      heard: conf ? '' : String(j.q || j.heard || ''),
      title: String(c.title || ''),
      lines: c.lines.slice(0, 6).map((l, i) => ({ key: i, cls: toneClass(l.tone), text: mark(l.tone) + String(l.t || '') })),
      foot: String(c.foot || ''),
      cut: j.cut ? `${REC_MAX_MS / 1000}초까지만 들었어요 · ` : '',
      // 폰 카카오맵·누리집으로 넘기는 길이 아직 없어 링크 줄은 보이지 않는다(12-03 밤 사용자 점검: 「(준비 중)」 줄이 무슨 뜻인지 모르고 한 줄을 차지함)
      link: '',
    }, true);
    // 저절로 지우기: 카드가 뜬 때부터 센다. 서버 목소리가 시작되면 멈췄다가 끝난 뒤부터 다시 센다(통화 목소리는 말하는 동안 미룬다)
    // 확인 카드는 저절로 지우지 않고 자기 시간(20초)으로 끝낸다
    if (conf) this.armAct(conf); else this.armClear();
    if (!silent) this.playServerVoice(j.speech);
  },

  // ---- 문자·전화 확인(12-04): 누르기 = 승낙, 밀기 = 취소, 20초 = 취소 ------------------------------
  connecting() {
    if (this.data.mode !== 'call' || !this.voice) return false;
    const st = this.voice.getState();
    return !!st && st.lifecycle === 'starting';
  },
  armAct(conf) {
    this.dropAct();
    this.disarmClear();
    const ttl = Math.max(3000, Math.min(60000, Number(conf.ttl) || 20000));
    const act = { id: String(conf.id), op: conf.op === 'call' ? 'call' : 'sms', busy: false, ttl };
    this.pendAct = act;
    this.actTimer = setTimeout(() => this.expireAct(act), ttl);
    this.sd({ actHint: act.op === 'call' ? ' · 누르면 걸기 · 밀면 취소' : ' · 누르면 보내기 · 밀면 취소' });
    this.uiLog('ui', { ev: 'act-open', name: act.op });
  },
  dropAct() {
    if (this.actTimer) { clearTimeout(this.actTimer); this.actTimer = null; }
    this.pendAct = null;
    if (this.data.actHint) this.sd({ actHint: '' });
  },
  expireAct(act) {
    this.actTimer = null;
    if (this.pendAct !== act || act.busy || this.hidden) return;
    this.dropAct();
    this.postCancel(act.id, 'timeout');
    this.showActEnd(act.op, `${Math.round(act.ttl / 1000)}초 동안 누르지 않았어요`);
    this.uiLog('ui', { ev: 'act-timeout', name: act.op });
  },
  cancelActBySwipe() {
    const act = this.pendAct;
    if (!act || act.busy) return; // 보내는 중에는 취소할 수 없다(이미 폰에 넘겼을 수 있음)
    this.dropAct();
    this.postCancel(act.id, 'swipe');
    this.showActEnd(act.op, '밀어서 취소했어요');
    this.uiLog('ui', { ev: 'act-swipe', name: act.op });
  },
  // 확인이 끝난 화면(보내지 않음). 앞 카드를 덮어 그 확인 카드가 남지 않게
  showActEnd(op, why) {
    this.sd({ view: 'home', heard: '', title: '취소했어요', lines: [{ key: 0, cls: 'l', text: op === 'call' ? '전화를 걸지 않았어요' : '문자를 보내지 않았어요' }, { key: 1, cls: 'l dim', text: why }], foot: '', link: '', cut: '' });
    this.armClear();
  },
  postCancel(id, why) {
    try { fetch(`${SERVER}${this.withCid('/api/phone/cancel')}`, { method: 'POST', headers: headers('application/json'), body: JSON.stringify({ id, why, ak: this.ak }), timeout: 8000 }).catch(() => {}); } catch (e) {}
  },
  // 안경다리 누르기 승낙: 서버 → 오실장 서버 → 폰. 결과(보냈어요·못 보냈어요·확인 못 함)는 서버가 폰 답으로 만든 카드 그대로
  async confirmAct() {
    const act = this.pendAct;
    if (!act || act.busy) return; // 보내는 중 누르기는 무시(두 번 보내지 않게)
    act.busy = true;
    if (this.actTimer) { clearTimeout(this.actTimer); this.actTimer = null; } // 넘긴 뒤에는 저절로 취소하지 않는다
    this.uiLog('ui', { ev: 'act-press', name: act.op });
    this.sd({ view: 'loading', loadTitle: '잠깐만요', heard: act.op === 'call' ? '거는 중' : '보내는 중', wait: '', actHint: '' });
    let j = null, err = null;
    const cid = this.cid;
    const seq = this.cardSeq || 0;
    try {
      j = await fetchJson(this.withCid('/api/phone/confirm'), { method: 'POST', headers: headers('application/json'), body: JSON.stringify({ id: act.id, ak: this.ak }) }, 80000);
    } catch (e) { err = e; }
    // 기다리는 사이 다른 카드(새 확인·그 결과·새 답)가 떴으면 늦게 온 결과로 덮지 않는다. 앱을 새로 켰으면(번호가 바뀜) 버린다(Codex 12-04 1·2회차 P2)
    const stale = (this.cardSeq || 0) !== seq || (this.pendAct && this.pendAct !== act) || this.cid !== cid;
    if (this.pendAct === act) this.pendAct = null;
    if (this.data.loadTitle) this.sd({ loadTitle: '' });
    if (this.hidden) return;
    if (stale) { this.uiLog('ui', { ev: 'act-late', name: act.op }); return; }
    if (j && j.card) { this.showCard(j, this.data.mode === 'call'); return; }
    // 답을 못 받았으면 보냈는지 모른다(서버·폰은 보냈을 수 있음) → 「못 보냈어요」라고 하지 않는다
    this.sd({ view: 'home', heard: '', title: act.op === 'call' ? '걸렸는지 확인 못 했어요' : '보냈는지 확인 못 했어요', lines: [{ key: 0, cls: 'l warn', text: '! 서버 답을 못 받았어요' }, { key: 1, cls: 'l', text: '폰에서 확인해 주세요 · 다시 보내지 마세요' }], foot: String((err && err.message) || ''), link: '', cut: '' });
    this.armClear();
    if (!(err && err.status) || err.status >= 500) this.netSoon();
  },

  fail(e) {
    this.sd({ view: 'error', error: String((e && e.message) || e || '알 수 없는 오류') });
    this.armClear();
  },

  // ---- 카드 지우기(12-03 밤): 밀기, 말(「지워 줘」「됐어」「닫아 줘」), 저절로(목소리 끝나고 CLEAR_MS) ----
  // 찍기·듣기·찾는 중에는 지우지 않는다. 인터넷 끊김 화면은 지우지 않는다(돌아오면 저절로 사라짐)
  hasCard() { const v = this.data.view; return (v === 'home' && !!this.data.title) || v === 'error' || v === 'retry'; },
  busyNow() { const v = this.data.view; return !!this.photoBusy || v === 'listening' || v === 'loading'; },
  speakingNow() { return !!this.voicePlaying || Date.now() < (this.speakingUntil || 0); },
  clearCard(why) {
    if (this.offline || this.busyNow() || !this.hasCard()) return false;
    this.disarmClear();
    this.sd({ view: 'home', heard: '', title: '', lines: [], foot: '', link: '', error: '' });
    this.uiLog('ui', { ev: 'clear', why });
    return true;
  },
  // 말로 한 화면 명령: clear = 비우기, show = 마지막 카드 다시(소리 없이)
  applyUi(action) {
    if (this.pendAct && !this.pendAct.busy) this.dropAct(); // 말로 한 화면 명령은 새 말이다(서버가 이미 취소함)
    if (action === 'show') {
      if (this.lastCard) { this.showCard(this.lastCard, true); this.uiLog('ui', { ev: 'show' }); }
      else { this.sd({ view: 'retry', error: '다시 보여 줄 답이 없어요' }); this.armClear(); this.uiLog('ui', { ev: 'show', why: 'none' }); } // 아무 반응이 없으면 못 알아들은 줄 안다(12-03 밤 시험)
      return;
    }
    this.disarmClear();
    this.sd({ view: 'home', heard: '', title: '', lines: [], foot: '', link: '', error: '' });
    this.uiLog('ui', { ev: 'clear', why: 'voice' });
  },
  armClear(ms) {
    this.disarmClear();
    if (!(CLEAR_MS > 0)) return;
    this.clearTimer = setTimeout(() => this.autoClear(), ms || CLEAR_MS);
  },
  disarmClear() { if (this.clearTimer) { clearTimeout(this.clearTimer); this.clearTimer = null; } },
  autoClear() {
    this.clearTimer = null;
    if (this.hidden) return;
    if (this.pendAct) return; // 문자·전화 확인 카드는 자기 시간(20초)으로만 끝낸다
    // 끊긴 화면은 그대로 두고, 그 밑의 카드만 비운다(다시 이어진 뒤 오래된 약국·병상 답이 다시 뜨지 않게)
    if (this.offline) {
      if (this.data.title) { this.sd({ heard: '', title: '', lines: [], foot: '', link: '' }); this.uiLog('ui', { ev: 'clear', why: 'auto-offline' }); }
      return;
    }
    // 찍기·듣기·찾는 중이면 타이머를 버리지 않고 조금 뒤 다시 본다(그사이 끊겼다 이어져도 옛 카드가 타이머 없이 남지 않게, Codex 10회차)
    if (this.busyNow()) { if (this.data.title) this.armClear(5000); return; }
    if (!this.hasCard()) return;
    // 아직 말하는 중이면 끝날 때까지 1초마다 보고, 통화 목소리는 끝난 때부터 CLEAR_MS를 다시 센다(녹음 길 목소리는 끝 이벤트에서 다시 셈)
    if (this.speakingNow()) { this.armClear(1000); return; }
    const quiet = Date.now() - (this.speakingUntil || 0);
    if (quiet < CLEAR_MS) { this.armClear(CLEAR_MS - quiet); return; }
    this.clearCard('auto');
  },

  // ---- Agora 통화: 켜면 바로 들어가 계속 듣는다 ------------------------------------------------
  // 안경 마이크 → WHIP → Agora(한국어 듣기) → 우리 두뇌(호출어 거름·도구) → ElevenLabs YUNHAE 목소리
  async startCall() {
    if (this.voice) return;
    // 소리를 못 내는 화면이면 통화는 소리 켜기(AUDIO)에서 반드시 실패한다 → 잇지 않고 녹음 길 안내만(밀기로 다시 이을 때도)
    if (this.soundBlocked()) { this.callRetry = false; this.toRecordMode(NO_SOUND); return; }
    // 켤 때 자동으로 부른 것이 아니면(누르기·밀기) 사용자 동작으로 본다
    this.triedByUser = !!this.callStarted;
    this.callStarted = true;
    const my = this.seq = (this.seq || 0) + 1;
    this.sd({ mode: 'call', view: this.hasCard() ? this.data.view : 'home', status: '연결 중', act: '', hint: HINT_CALL });
    // 세션 요청마다 이 앱 번호를 머리글로 붙인다(음성 백엔드가 Agora 두뇌 매개변수 cg_client로 넘김 → 두뇌가 이 안경의 대화·찍기 신호를 고름)
    const cid = this.cid;
    const backend = createHttpVoiceBackend({ baseURL: SERVER, authorization: `Bearer ${API_KEY}`,
      fetch: (u, init) => fetch(u, { ...init, headers: { ...((init && init.headers) || {}), 'X-CG-Client': cid }, timeout: 20000 }) });
    const voice = createAgoraVoiceSession({ backend, timeout: 45000, audioProfile: 'low-bandwidth', microphoneMode: VOICE_MIC || 'half-duplex' });
    this.voice = voice;
    this.speakingUntil = 0;
    let started = false;
    const t0 = Date.now();
    this.audioWaitLogged = false;
    // 소리 켜기가 2초 넘게 안 끝나면(사용자 동작이 필요한 기기) 누르라고 알린다. 보통은 수십 ms 안에 끝나 이 글이 안 뜬다
    const audioWait = (st) => st.lifecycle === 'starting' && st.audio === 'suspended' && Date.now() - t0 >= AUDIO_WAIT_MS;
    const update = () => {
      if (this.voice !== voice || my !== this.seq) return;
      const st = voice.getState();
      if (audioWait(st) && !this.audioWaitLogged) { this.audioWaitLogged = true; this.uiLog('voice', { ev: 'audio-wait' }); }
      // 연결된 뒤 SDK가 최종 실패(와이파이 바뀜 등)에 들어가면 정리하고 녹음 길로 넘어간다(start() 중 실패는 아래 catch가 맡음)
      if (started && st.lifecycle === 'failed') {
        this.endCall();
        this.toRecordMode(`통화가 끊겼어요${st.error && st.error.code ? ' (' + st.error.code + ')' : ''}`, '', '밀면 다시 연결');
        this.netSoon();
        return;
      }
      // 통화 중 소리 길이 끊겨 SDK가 다시 잇는 동안에도 인터넷·서버가 되는지 본다(안 되면 바로 알림)
      if (started && st.lifecycle !== 'starting' && st.media !== 'connected') this.netSoon();
      // 소리 켜기 안내는 붙잡아 둔 글(깨우기의 「말씀하세요」 등)보다 앞선다: 누르지 않으면 마이크가 안 열린 채 45초를 기다리므로(Codex 12-04 k회차)
      const wait = audioWait(st);
      if (!this.photoBusy && (wait || Date.now() >= (this.holdUntil || 0))) this.sd({ status: callLabel(st, Date.now() < this.speakingUntil, wait) });
    };
    voice.addEventListener('statechange', update);
    // 잇는 동안에는 상태가 안 바뀌면 화면을 고칠 일이 없다 → 소리 켜기를 기다리는지 1초마다 본다(붙잡아 둔 글이 끝난 뒤에도 다시 띄우게)
    const waitTimer = setInterval(update, 1000);
    try {
      await voice.start();
      clearInterval(waitTimer);
      if (this.voice !== voice) return;
      started = true;
      // 에이전트 소리 크기로 「말하는 중」 표시(예제와 같은 기준 -46 dBFS)
      this.levelTimer = setInterval(() => {
        const st = voice.getState();
        if (st.audio === 'running' && st.media === 'connected' && voice.getAudioLevels().remote > -46) this.speakingUntil = Date.now() + 450;
        update();
      }, 200);
    } catch (e) {
      clearInterval(waitTimer);
      if (this.voice !== voice) return;
      // Agora 통화가 안 되면(예: 이 기기에 WHIP이 없음, 시뮬레이터의 AUDIO 단계) 녹음 → 우리 서버 받아쓰기 길로 넘어간다
      this.endCall();
      const code = (e && e.code) || '';
      // 소리 켜기(AUDIO)에서 막힌 것은 사용자 동작이 있으면 풀릴 수 있다 → 첫 누르기로 한 번 다시 잇는다(밀기로는 언제든 다시)
      // 사용자 동작(누르기·밀기)으로 다시 이은 것이 또 막히면 그다음 누르기부터는 녹음
      // 다시 이은 횟수를 붙여, 누르기·밀기로 다시 시도한 것이 화면에서 보이게 한다
      this.callTries = (this.callTries || 0) + 1;
      const tries = this.callTries > 1 ? ` ${this.callTries}번째` : '';
      if (code === 'AUDIO' && !this.triedByUser) { this.callRetry = true; this.toRecordMode('통화 연결 실패 (AUDIO)', '한 번 누르면 통화를 다시 이어요', '누르면 다시 연결'); }
      else this.toRecordMode(`통화 연결 실패${code ? ' (' + code + tries + ')' : tries}`, '', '밀면 다시 연결');
      if (code !== 'AUDIO') this.netSoon();
    }
  },

  endCall() {
    if (this.levelTimer) { clearInterval(this.levelTimer); this.levelTimer = null; }
    const v = this.voice;
    this.voice = null;
    if (v) v.stop().catch(() => {});
  },

  // act: 상태 줄 뒤 조작 안내(카드가 떠 있으면 화면에는 대신 「밀면 지우기」가 나온다). 떠 있던 카드·오류는 그대로 둔다
  toRecordMode(why, hint, act) {
    this.sd({ mode: 'record', view: this.hasCard() ? this.data.view : 'home', status: why || '녹음으로 물어요', act: act || '', hint: hint || HINT_RECORD });
  },

  // ---- 사진: 신호를 받았거나(capture) 안경다리로 「지금 찍기」 -----------------------------------
  // capture 번호가 있으면 두뇌가 기다리던 질문에 붙고(202, 답은 통화 목소리·카드로), 없으면 q(없으면 서버가 방금 질문)로 묻고 말·카드를 받는다
  async takePhoto(capture, q, cut) {
    const cam = wx.media && typeof wx.media.createCameraContext === 'function' ? wx.media.createCameraContext() : undefined;
    if (!cam) {
      // 녹음 길(「이거 보고…」)에서는 화면이 「찾는 중」에 멈추지 않게 실패 화면으로(누르면 다시 말하기)
      if (this.data.mode === 'call') this.sd({ status: 'X 카메라를 쓸 수 없어요' });
      else this.fail('카메라를 쓸 수 없어요');
      return;
    }
    const inCall = this.data.mode === 'call';
    if (this.photoBusy) {
      if (inCall || !this.photoDone) return;
      // 녹음 길에서 그만둔 앞 사진이 아직 찍히는 중이면 끝나기를 기다렸다가 찍는다(10초까지, Codex u회차: 조용히 건너뛰면 「찾는 중」에 남음)
      const my0 = this.seq;
      this.sd({ view: 'loading', heard: '사진 찍는 중', wait: '' });
      await Promise.race([this.photoDone, new Promise((r) => setTimeout(r, 10000))]);
      if (my0 !== this.seq) return;
      if (this.photoBusy) { this.fail('사진기가 아직 바빠요 · 잠시 뒤 다시 말해요'); return; }
    }
    this.photoBusy = true;
    let photoDone = null;
    this.photoDone = new Promise((r) => { photoDone = r; });
    const my = this.seq;
    if (inCall) this.sd({ status: '사진 찍는 중' });
    else { this.sd({ view: 'loading', heard: '사진 찍는 중', wait: '' }); this.waitHints(my); } // 찍었다는 표시(12-03 밤 사용자 점검: 카드의 「(사진)」만으로는 몰랐음)
    try {
      const photo = await cam.takePhoto({ quality: 'high' });
      // 찍는 사이 앱을 닫았거나 다른 일로 넘어갔으면 올리지 않는다
      if (my !== this.seq) return;
      const type = (photo && photo.mimeType) || 'image/jpeg';
      const qs = capture ? `capture=${encodeURIComponent(capture)}` : `q=${encodeURIComponent(q || '')}`;
      if (inCall) this.sd({ status: capture ? '사진 보는 중' : '사진 보내는 중' });
      else if (this.data.view === 'loading') this.sd({ heard: q ? `찍은 사진으로 · ${q}` : '찍은 사진을 보는 중' });
      const j = await fetchJson(this.withCid(`/api/camera-raw?${qs}`) + this.locParam(), { method: 'POST', headers: headers(type), body: photo.data }, 40000, this.inflight && this.inflight.signal);
      if (my !== this.seq) return;
      if (j && j.card) this.showCard(cut ? { ...j, cut: true } : j, false);
    } catch (e) {
      if (my !== this.seq) return;
      if (inCall) this.sd({ status: `X 사진 실패: ${String((e && e.message) || e)}` });
      else this.fail(e);
      if (!(e && e.status) || e.status >= 500) this.netSoon(); // 서버 답 없이 실패(네트워크)나 5xx(터널은 열렸는데 서버가 꺼짐) → 인터넷·서버 확인
    } finally {
      this.photoBusy = false;
      if (photoDone) photoDone();
    }
  },

  // ---- 녹음 예비 길: 누르면 최대 6초 녹음(다시 누르면 바로 끝) → /api/listen(받아쓰기 → 두뇌) → 카드 + 한국어 소리 ----
  async startRecord(note) {
    // 새로 말하기 시작하면 떠 있던 문자·전화 확인은 취소한다(서버도 받아쓴 말이 오면 취소)
    if (this.pendAct && !this.pendAct.busy) { this.postCancel(this.pendAct.id, 'say'); this.dropAct(); }
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices) { this.fail('이 기기에서 녹음을 쓸 수 없어요'); return; }
    const my = this.seq = (this.seq || 0) + 1;
    this.stopVoice();
    // ogg/opus가 훨씬 작다(6초 WAV는 약 1MB). 둘 다 ElevenLabs 받아쓰기가 읽는다
    const type = MediaRecorder.isTypeSupported('audio/ogg;codecs=opus') ? 'audio/ogg;codecs=opus' : 'audio/wav';
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { microphoneMode: 'wearer' } });
    } catch (e) { if (my === this.seq) this.fail('마이크를 쓸 수 없어요'); return; }
    const release = () => { try { stream.getTracks().forEach((t) => t.stop()); } catch (e) {} };
    // 허가를 기다리는 동안 다른 일로 넘어갔으면 늦게 온 마이크를 바로 놓는다
    if (my !== this.seq) { release(); return; }
    const parts = [];
    let cut = false; // 가장 긴 시간이 차서 끊었는가
    let rec;
    try {
      rec = new MediaRecorder(stream, { mimeType: type });
    } catch (e) { release(); this.fail('녹음을 시작하지 못했어요'); return; }
    this.recorder = rec;
    rec.onerror = () => {
      release();
      // 앞 녹음의 늦은 오류가 새 녹음의 12초·3초 전 타이머를 지우지 않게(Codex 12-04 a회차)
      const mine = !this.recorder || this.recorder === rec;
      if (this.recorder === rec) this.recorder = null;
      if (mine) this.clearRecTimers();
      if (my === this.seq) { this.seq = my + 1; this.fail('녹음 중 오류가 났어요'); }
    };
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) parts.push(ev.data); };
    rec.onstop = async () => {
      release();
      if (this.recorder === rec) this.recorder = null;
      if (my !== this.seq) return;
      this.sd({ view: 'loading', heard: '알아듣는 중', wait: '' });
      this.waitHints(my, true);
      try {
        // 이 질문의 끊기 신호는 소리를 묶기 전에 잡는다(묶는 사이 그만두면 cancelAsk가 새 신호로 바꿔서, 그만둔 녹음이 올라가 버림 — Codex u회차)
        const sig = this.inflight && this.inflight.signal;
        const body = await new Blob(parts, { type }).arrayBuffer();
        if (my !== this.seq) return;
        const res = await fetchJson(this.withCid('/api/listen') + this.locParam(), { method: 'POST', headers: headers(type.split(';')[0]), body }, 40000, sig); // 올리기 + 받아쓰기(서버 10초 제한) + 두뇌
        if (my !== this.seq) return;
        // 「지워 줘」「다시 보여 줘」: 화면만 바꾼다(소리 없음)
        if (res.ui) { this.applyUi(String(res.ui)); return; }
        // 「이거 보고…」: 서버가 사진을 달라고 하면 찍어서 그 말과 함께 보낸다
        // 끊겼다는 안내는 말이 끝까지 이어졌을 때만(마지막 낱말이 끝나기 1.5초 전보다 일찍 끝났으면 잘린 데가 없다)
        const reallyCut = cut && !(typeof res.speechEnd === 'number' && res.speechEnd < REC_MAX_MS / 1000 - 1.5);
        if (res.needPhoto) { this.setLang(langFor(res)); this.takePhoto('', String(res.heard || ''), reallyCut); return; } // 세 언어 판: 찍기 전에 물은 말의 언어로(Codex 12-06c P3) // 사진 답에도 끊김 안내(Codex v회차)
        this.showCard(reallyCut ? { ...res, cut: true } : res, false);
      } catch (e) {
        if (my !== this.seq) return;
        // 422 = 받아쓰기가 빈 글(조용했거나 말이 짧음)이거나 호출어만 들림. 실패 화면 대신 다시 말하게 한다
        if (e && e.status === 422) { this.sd({ view: 'retry', error: String(e.message || '말을 알아듣지 못했어요') }); this.armClear(); }
        else this.fail(e);
        if (!(e && e.status) || e.status >= 500) this.netSoon();
      }
    };
    // 조각(timeslice) 없이 멈출 때 한 덩이로 받는다(Ink는 조각마다 WAV 머리를 붙여서 이어 붙이면 0.25초만 읽힘)
    try {
      rec.start();
    } catch (e) { this.recorder = null; release(); this.fail('녹음을 시작하지 못했어요'); return; }
    this.recTimer = setTimeout(() => { cut = true; this.stopRecord(true); }, REC_MAX_MS);
    this.recSoon = setTimeout(() => { if (my === this.seq && this.data.view === 'listening') this.sd({ heard: '3초 뒤 끝나요' }); }, REC_MAX_MS - 3000);
    this.sd({ view: 'listening', heard: note || '' });
  },

  // 녹음 길에는 채움말(목소리)이 없어서, 오래 걸리면 「찾는 중」 화면 글로 알린다(12-03 밤 사용자 점검: 웹 질문 10~18초)
  // 녹음 길은 받아쓰기와 두뇌를 한 요청으로 해서 언제 알아들었는지 모른다 → 받아쓰기가 보통 1초 안에 끝나니 2.5초에 「답을 찾고 있어요」로 바꾼다
  waitHints(my, listen) {
    // 단계(받아쓰기 → 사진)가 바뀌면 앞 단계 안내는 거둔다(Codex z회차: 2.5초 「답을 찾고 있어요」가 「사진 찍는 중」을 덮음)
    const hg = this.hintGen = (this.hintGen || 0) + 1;
    const at = (ms, o) => setTimeout(() => { if (my === this.seq && hg === this.hintGen && this.data.view === 'loading') this.sd(o); }, ms);
    if (listen) at(2500, { heard: '답을 찾고 있어요' });
    at(6000, { wait: '더 찾아보는 중 · 누르면 그만둬요' });
    at(14000, { wait: '조금만 더 기다려 주세요 · 누르면 그만둬요' });
  },

  clearRecTimers() {
    if (this.recTimer) { clearTimeout(this.recTimer); this.recTimer = null; }
    if (this.recSoon) { clearTimeout(this.recSoon); this.recSoon = null; }
  },

  stopRecord(auto) {
    this.clearRecTimers();
    if (this.recorder && this.recorder.state === 'recording') { this.stopAt = Date.now(); this.stopGrace = auto ? 4000 : 800; }
    if (this.recorder && this.recorder.state === 'recording') this.recorder.stop();
  },

  // ---- 목소리: 서버가 만든 한국어 소리(YUNHAE)를 튼다 ------------------------------------------------
  // 안경 내장 목소리(speechSynthesis)는 쓰지 않는다: 한국어가 없고(Rokid 문서: 중국어·영어), 12-03 Studio 시뮬레이터에서
  // 내장 목소리로 넘기자 자막은 한글인데 소리는 영어 남자 목소리가 숫자만 읽었다(Studio가 브라우저 en-US 목소리로 읽음).
  // 길: ① 소리 바이트를 받아 흘려 틀기(PCM) → ② 주소로 틀기 → ③ 앱에 넣은 「화면을 봐 주세요」 → ④ 조용히(카드만)
  // 길마다 결과(시작·끝·오류 이름·단계·걸린 시간)를 서버 운영 기록(kind:"client", what:"voice")에 남긴다. 말 내용은 보내지 않는다
  playServerVoice(text) {
    const t = String(text || '').trim();
    this.stopVoice();
    if (!t) return;
    const vid = this.voiceSeq;
    const t0 = Date.now();
    const log = (ev, o) => this.uiLog('voice', { vid, ev, ms: Date.now() - t0, chars: t.length, ...(o || {}) });
    // 소리를 못 내는 화면이면 목소리를 받지도 않는다(ElevenLabs 낭비·기다림 없음). 카드만 보이고 기록에 남긴다
    if (this.soundBlocked()) { log('silent', { why: 'target' }); this.armClear(); return; }
    const q = `text=${encodeURIComponent(t.slice(0, 300))}`;
    const PATHS = ['pcm', 'url', 'local'];
    const next = (i, last) => {
      if (vid !== this.voiceSeq) return;
      if (i >= PATHS.length) { log('silent', { why: last }); this.armClear(); return; }
      const path = PATHS[i];
      let step = 'new';
      let over = false;
      const fail = (where, e) => {
        if (over || vid !== this.voiceSeq) return;
        over = true;
        log('fail', { path, step: where, name: (e && (e.name || e.code)) || String(e || ''), msg: (e && e.message) || '' });
        this.dropPlayer();
        // 화면 종류 때문에 막힌 것이면 다른 길도 똑같이 막힌다 → 바로 조용히
        if (targetBlocked(e)) { this.noSound = true; log('silent', { why: 'target' }); this.armClear(); return; }
        next(i + 1, path);
      };
      const begin = (p) => {
        this.player = p;
        this.watchPlayer(p, vid, () => { if (!over) log('start', { path }); }, () => { if (!over) { over = true; log('end', { path }); } }, (e) => fail('error', e));
        // 오류 없이 시작도 안 하는 경우(사용자 동작이 없을 때 브라우저가 막음)도 실패로 본다
        this.voiceWait = setTimeout(() => { if (!this.voicePlaying) fail('noStart', { name: 'NoStart' }); }, VOICE_START_MS);
      };
      try {
        if (path === 'pcm') {
          step = 'fetch';
          fetch(`${SERVER}${this.withCid(`/api/tts?format=pcm&${q}`)}`, { headers: headers('application/json'), timeout: 15000 })
            .then((r) => {
              if (!r || !r.ok) { const e = new Error(`서버 응답 ${r && r.status}`); e.name = 'HttpError'; throw e; }
              const rate = Number(r.headers && typeof r.headers.get === 'function' && r.headers.get('x-pcm-rate')) || 24000;
              return r.arrayBuffer().then((b) => ({ b, rate }));
            })
            .then(({ b, rate }) => {
              if (vid !== this.voiceSeq || over) return;
              try {
                step = 'new';
                const p = new AudioPlayer({ format: 'pcm', sampleRate: rate, channels: 1, sampleFormat: 's16' });
                begin(p);
                step = 'append'; p.append(b);
                step = 'finish'; p.finish();
                step = 'play'; p.play();
                log('play', { path, bytes: b.byteLength, rate });
              } catch (e) { fail(step, e); }
            }, (e) => fail('fetch', e));
        } else {
          step = 'new';
          const p = new AudioPlayer();
          begin(p);
          step = 'src';
          p.src = path === 'url' ? `${SERVER}${this.withCid(`/api/tts?key=${encodeURIComponent(API_KEY)}&${q}`)}` : soundFor(SEE_SCREEN, this.data.lang);
          step = 'play'; p.play();
          log('play', { path });
        }
      } catch (e) { fail(step, e); }
    };
    next(0, '');
  },

  // AudioPlayer 이벤트(Studio·안경 Ink: onPlay·onEnded·onError 함수로 등록). 다른 판(addEventListener)도 받는다
  watchPlayer(p, vid, onStart, onEnd, onError) {
    const on = (name, fn) => {
      const wx = `on${name[0].toUpperCase()}${name.slice(1)}`;
      try { if (typeof p[wx] === 'function') { p[wx](fn); return; } } catch (e) {}
      try { if (typeof p.addEventListener === 'function') p.addEventListener(name, fn); } catch (e) {}
    };
    on('play', () => {
      if (vid !== this.voiceSeq || this.player !== p) return;
      this.voicePlaying = true;
      if (this.voiceWait) { clearTimeout(this.voiceWait); this.voiceWait = null; }
      this.disarmClear();
      // 끝 이벤트가 안 와도 카드가 영영 안 지워지지 않게 90초면 끝난 것으로 본다
      if (!this.voiceCap) this.voiceCap = setTimeout(() => { this.voiceCap = null; if (this.player === p && this.voicePlaying) { this.voicePlaying = false; this.armClear(); } }, 90000);
      onStart();
    });
    on('ended', () => { if (vid !== this.voiceSeq || this.player !== p) return; this.voicePlaying = false; onEnd(); this.armClear(); });
    on('error', (e) => { if (vid !== this.voiceSeq || this.player !== p) return; this.voicePlaying = false; onError(e || { name: 'PlayerError' }); });
  },

  dropPlayer() {
    const p = this.player;
    const wasPlaying = !!this.voicePlaying;
    this.player = null;
    this.voicePlaying = false;
    // 말하던 중에 끊기면(인터넷 끊김 안내 소리·새 답) 재생 시작 때 풀었던 카드 지우기 시간을 다시 건다(Codex 9회차). 새 답이면 showCard가 다시 건다
    if (wasPlaying) this.armClear();
    if (this.voiceWait) { clearTimeout(this.voiceWait); this.voiceWait = null; }
    if (this.voiceCap) { clearTimeout(this.voiceCap); this.voiceCap = null; }
    if (p) {
      try { if (typeof p.stop === 'function') p.stop(); else p.pause(); } catch (e) {}
      try { if (typeof p.destroy === 'function') p.destroy(); } catch (e) {}
    }
  },

  stopVoice() {
    this.voiceSeq = (this.voiceSeq || 0) + 1; // 받던 소리·다음 길은 버린다
    this.dropPlayer();
  },

  // 서버 운영 기록으로 짧게 보낸다(재생 결과·위치 받기·화면 지우기). 실패해도 앱은 그대로
  uiLog(kind, o) {
    try {
      fetch(`${SERVER}${this.withCid('/api/client-log')}`, { method: 'POST', headers: headers('application/json'), body: JSON.stringify({ kind, ...(o || {}) }), timeout: 5000 }).catch(() => {});
    } catch (e) {}
  },

  // ---- 기기 위치(12-03 밤): 질문과 함께 서버로 보낸다 ------------------------------------------------
  // 서버(server/where.ts)가 한국 땅 안이고 10분 안에 잰 위치만 「여기·근처」로 쓰고, 아니면 행사장(CG_HERE)으로 돌아간다.
  // 통화(Agora) 질문은 위치를 실어 보낼 수 없어 바뀔 때마다 /api/where로도 보낸다. 동네 이름은 기기 주소 찾기(Geocoder)가 되면 붙인다
  startWhere() {
    this.stopWhere();
    this.where = null;
    this.wherePostedAt = 0;
    this.wherePosting = false; // 앞 세션에서 보내던 것은 세션 번호가 달라 결과를 버린다
    this.whereAgain = false;
    const geo = typeof navigator !== 'undefined' ? navigator.geolocation : null;
    if (!geo || typeof geo.watchPosition !== 'function') { this.uiLog('loc', { ev: 'none' }); return; }
    // 앱을 닫거나 새로 켠 뒤 늦게 도착한 위치(이미 요청해 둔 getCurrentPosition)는 버린다(새 앱 번호로 옛 위치가 가지 않게)
    const gen = this.whereGen;
    const ok = (pos) => { if (gen === this.whereGen && !this.hidden) this.gotWhere(pos); };
    const bad = (err) => {
      if (gen !== this.whereGen || this.hidden) return;
      this.uiLog('loc', { ev: 'error', name: String((err && err.code) || (err && err.name) || ''), msg: String((err && err.message) || '') });
      if (err && Number(err.code) === 1) this.dropWhere(); // 허락을 거둠(1). 잠깐 못 잰 것(2·3)은 그대로(서버가 10분 지나면 안 씀)
    };
    try { this.whereId = geo.watchPosition(ok, bad, { enableHighAccuracy: false, timeout: 15000, maximumAge: 60000 }); }
    catch (e) { this.uiLog('loc', { ev: 'threw', name: (e && e.name) || '', msg: String((e && e.message) || e) }); return; }
    // 켜자마자 한 번 잰다(watch가 바로 안 부르는 환경이 있어서)
    // 한 번 재기·1분마다 재기에서도 허락 거둠(1)은 놓치지 않는다(Codex w회차). 잠깐 못 잰 것은 기록 없이 넘긴다(1분마다 쌓이지 않게)
    const denied = (err) => { if (err && Number(err.code) === 1) bad(err); };
    // 허락 상태가 바뀌면 바로 본다(Codex 12-04 a회차: 호스트가 감시에 오류 없이 멈추기만 하면 다음 1분 재기까지 옛 좌표가 실림). 측정 오류 처리는 보조 길
    try {
      const perms = navigator.permissions;
      if (perms && typeof perms.query === 'function') perms.query({ name: 'geolocation' }).then((st) => {
        if (!st || gen !== this.whereGen) return;
        // 허락 상태를 벗어나면(denied·prompt) 좌표가 아직 없어도 버린다: 그 전에 요청해 둔 측정이 늦게 와도 쓰지 않게(Codex 12-04 b회차)
        const onChange = () => { if (gen === this.whereGen && !this.hidden && st.state !== 'granted') { this.uiLog('loc', { ev: 'permLost', state: String(st.state || '') }); this.dropWhere(); } };
        st.addEventListener('change', onChange);
        this.permOff = () => { try { st.removeEventListener('change', onChange); } catch (e) {} };
        if (st.state === 'denied') onChange(); // 조회가 끝난 때 이미 거둬져 있으면 바로(Codex 12-04 d회차). 처음 켤 때의 prompt는 그대로 둔다
      }, () => {});
    } catch (e) {}
    try { geo.getCurrentPosition(ok, denied, { timeout: 15000, maximumAge: 60000 }); } catch (e) {}
    // 가만히 있으면 watch가 다시 안 부를 수 있다 → 1분마다 한 번 새로 잰다(서버가 오래된 위치로 보지 않게)
    this.whereTimer = setInterval(() => { try { geo.getCurrentPosition(ok, denied, { timeout: 15000, maximumAge: 60000 }); } catch (e) {} }, 60000);
  },
  stopWhere() {
    this.whereGen = (this.whereGen || 0) + 1;
    if (this.permOff) { this.permOff(); this.permOff = null; }
    if (this.whereId != null) { try { navigator.geolocation.clearWatch(this.whereId); } catch (e) {} this.whereId = null; }
    if (this.whereTimer) { clearInterval(this.whereTimer); this.whereTimer = null; }
  },
  gotWhere(pos) {
    const c = pos && pos.coords;
    const lat = c && Number(c.latitude), lng = c && Number(c.longitude);
    if (!c || !Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const now = Date.now();
    // 기기 시각이 이상하면(미래·하루 넘게 전) 받은 때로
    let at = Number(pos.timestamp);
    if (!Number.isFinite(at) || at > now + 60000 || at < now - 86400000) at = now;
    // 허락을 거둔 뒤 늦게 도착한, 거두기 전에 잰 위치는 버린다(Codex x회차)
    if (this.revokedAt && at <= this.revokedAt) return;
    const prev = this.where;
    // 늦게 도착한 더 오래된 측정(캐시된 getCurrentPosition)은 버린다(Codex 10회차). 도착 순서가 아니라 잰 시각으로 본다
    if (prev && at < prev.at) return;
    // 이동은 동네 이름을 찾은 지점(base)부터 잰다(조금씩 여러 번 움직여 멀어져도 옛 동네 이름이 남지 않게, Codex 9회차)
    const moved = !prev || distM(prev.base, { lat, lng }) > 300;
    if (moved) { this.where = { lat, lng, acc: Number(c.accuracy) || 0, at, label: '', cc: '', base: { lat, lng } }; this.nameWhere(this.where); }
    else {
      Object.assign(prev, { lat, lng, acc: Number(c.accuracy) || 0, at }); // 같은 곳: 같은 객체를 고쳐 써서 진행 중인 동네 이름 찾기가 이어지게
      // 동네 이름 찾기가 실패했으면 같은 자리에서도 1분 뒤 다시(Codex y회차: 첫 실패 뒤 300m 움직이기 전까지 이름 없이 머묾)
      if (!prev.label && !prev.naming && now - (prev.namedAt || 0) > 60000) this.nameWhere(prev);
    }
    // 옮긴 뒤 보내기가 실패했으면(whereDirty) 2분 제한과 따로 다음 측정 때 다시(Codex 12-04 c회차: 통화 질문은 서버에 보낸 위치만 씀)
    if (moved) this.whereDirty = true;
    if (moved || this.whereDirty || now - (this.wherePostedAt || 0) > 120000) this.postWhere();
  },
  nameWhere(w) {
    if (typeof Geocoder !== 'function') return;
    const gen = this.whereGen;
    w.namedAt = Date.now(); w.naming = true;
    try {
      new Geocoder({ level: 'district', acceptLanguages: ['ko-KR', 'ko'], timeout: 3000 }).getFromLocation(w.lat, w.lng).then((a) => {
        w.naming = false;
        if (gen !== this.whereGen || this.hidden || this.where !== w || !a) return;
        w.label = placeName(a);
        w.cc = String(a.countryCode || '');
        this.postWhere();
      }, (e) => { w.naming = false; this.uiLog('loc', { ev: 'geocodeFail', name: String((e && (e.code || e.name)) || '') }); });
    } catch (e) { w.naming = false; this.uiLog('loc', { ev: 'geocodeThrew', name: (e && e.name) || '' }); }
  },
  // 위치 허락을 거두면 가진 위치를 버리고 서버에도 잊게 한다(Codex v회차: 거둔 뒤에도 옛 좌표가 질문에 실림)
  // 허락 세대(pg)를 올려 보낸다: 서버는 이 세대보다 앞의 위치를 도착 순서와 상관없이 버린다. 지우기가 실패하면 다음 위치 보내기·다시 잇기 때 다시 보낸다(Codex w회차)
  dropWhere() {
    this.revokedAt = Date.now(); // 거두기 전에 잰 위치는 늦게 와도 버린다(첫 측정 전에 거둬도, Codex 12-04 b회차)
    if (!this.where && !this.forgetPending) return;
    this.where = null;
    this.permGen = (this.permGen || 0) + 1;
    this.forgetPending = true;
    this.uiLog('loc', { ev: 'forget' });
    this.sendForget();
  },
  sendForget() {
    if (!this.forgetPending || this.forgetSending) return;
    this.forgetSending = true;
    const pg = this.permGen || 0;
    // 실패하면 3초 뒤 다시(Codex z회차: 지우기만 실패하면 서버가 옛 좌표를 계속 씀). 녹음·사진 질문에도 지우기 표시를 실어 보낸다(locParam)
    const done = (ok) => {
      this.forgetSending = false;
      if (ok && pg === (this.permGen || 0)) this.forgetPending = false;
      if (this.forgetPending && !this.hidden && !this.forgetRetry) this.forgetRetry = setTimeout(() => { this.forgetRetry = null; if (!this.hidden) this.sendForget(); }, 3000);
    };
    try { fetch(`${SERVER}${this.withCid('/api/where')}`, { method: 'POST', headers: headers('application/json'), body: JSON.stringify({ forget: true, pg }), timeout: 8000 }).then((r) => done(!!(r && r.ok)), () => done(false)); }
    catch (e) { done(false); }
  },
  whereJson() {
    const w = this.where;
    if (!w) return '';
    return JSON.stringify({ lat: Math.round(w.lat * 1e6) / 1e6, lng: Math.round(w.lng * 1e6) / 1e6, acc: Math.round(w.acc || 0), age: Math.max(0, Date.now() - w.at), t: w.at, pg: this.permGen || 0, ...(w.label ? { label: w.label } : {}), ...(w.cc ? { cc: w.cc } : {}) });
  },
  locParam() { const j = this.whereJson() || (this.forgetPending ? JSON.stringify({ forget: true, pg: this.permGen || 0 }) : ''); return j ? `&loc=${encodeURIComponent(j)}` : ''; },
  // 성공한 보내기만 2분 제한에 넣는다(끊긴 동안 실패한 것은 다시 이어질 때 recheckNet이 다시 보냄)
  postWhere() {
    if (this.forgetPending) this.sendForget();
    const j = this.whereJson();
    if (!j) return;
    if (this.wherePosting) { this.whereAgain = true; return; } // 보내는 중에 바뀌면 끝난 뒤 최신 것을 한 번 더(Codex 9회차)
    this.wherePosting = true;
    this.whereAgain = false;
    const gen = this.whereGen;
    const done = (ok) => {
      if (gen !== this.whereGen) return;
      this.wherePosting = false;
      if (ok) { this.wherePostedAt = Date.now(); if (!this.whereAgain) this.whereDirty = false; }
      if (this.whereAgain && !this.hidden) { this.whereAgain = false; this.postWhere(); }
    };
    try { fetch(`${SERVER}${this.withCid('/api/where')}`, { method: 'POST', headers: headers('application/json'), body: j, timeout: 8000 }).then((r) => done(!!(r && r.ok)), () => done(false)); }
    catch (e) { done(false); }
  },
};
</script>

<page>
  <view class="page">
    <view ink:if="{{ view === 'home' }}" class="card">
      <text class="status">{{ mode === 'call' ? tx.brand : '' }}{{ status }}{{ title ? (actHint || tx.wipe) : (act ? ' · ' + act : '') }}</text>
      <text ink:if="{{ !title }}" class="hint">{{ hint }}</text>
      <text ink:if="{{ !title }}" class="sub center-text">{{ mode === 'call' ? tx.home1call : tx.home1rec }}</text>
      <text ink:if="{{ !title }}" class="sub center-text">{{ tx.home2 }}</text>
      <text ink:if="{{ !title && mode !== 'call' }}" class="sub center-text">{{ tx.home3 }}</text>
      <text ink:if="{{ title && heard }}" class="sub one-line">{{ cut }}「{{ heard }}」</text>
      <text ink:if="{{ title }}" class="title">{{ title }}</text>
      <view ink:if="{{ title }}" class="rule"></view>
      <text ink:for="{{ lines }}" ink:key="key" class="{{ item.cls }}">{{ item.text }}</text>
      <text ink:if="{{ link }}" class="link">{{ link }}</text>
      <text ink:if="{{ foot }}" class="foot">{{ foot }}</text>
    </view>

    <view ink:if="{{ view === 'listening' }}" class="center">
      <text class="title center-text">{{ tx.listen1 }}</text>
      <text class="title center-text">{{ tx.listen2 }}</text>
      <text class="sub">{{ listenSub }}</text>
      <text ink:if="{{ heard }}" class="sub">{{ heard }}</text>
    </view>

    <view ink:if="{{ view === 'loading' }}" class="center">
      <text class="title center-text">{{ loadTitle || tx.loading }}</text>
      <text class="sub">{{ heard }}</text>
      <text ink:if="{{ wait }}" class="sub">{{ wait }}</text>
    </view>

    <view ink:if="{{ view === 'retry' }}" class="center">
      <text class="title center-text">{{ error }}</text>
      <text class="sub">{{ tx.again }}</text>
    </view>

    <view ink:if="{{ view === 'offline' }}" class="center">
      <text class="title center-text">X {{ error }}</text>
      <text class="sub">{{ tx.off1 }}</text>
      <text class="sub">{{ tx.off2 }}</text>
    </view>

    <view ink:if="{{ view === 'error' }}" class="center">
      <text class="title center-text">{{ tx.fail }}</text>
      <text class="sub">{{ error }}</text>
      <text class="sub">{{ tx.again }}</text>
    </view>
  </view>
</page>

<style>
/* Rokid 녹색 단색 규격: 480×352, #40ff5e 한 가지, 본문 72%, 핵심 값만 100%, 굵기 500 이하, 1px 선 */
.page {
  width: 100%;
  height: 100%;
  padding: 12px 16px;
  box-sizing: border-box;
  color: rgba(64, 255, 94, 0.72);
  font-family: sans-serif;
}
.menu, .card, .center {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.center {
  height: 100%;
  align-items: center;
  justify-content: center;
}
.title {
  font-size: 20px;
  font-weight: 500;
  color: #40ff5e;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  width: 100%;
}
.status {
  font-size: 13px;
  color: rgba(64, 255, 94, 0.48);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  width: 100%;
}
.hint {
  font-size: 20px;
  font-weight: 500;
  color: #40ff5e;
  margin-top: 60px;
  text-align: center;
  width: 100%;
}
.center-text {
  text-align: center;
  width: 100%;
}
.sub {
  font-size: 14px;
  color: rgba(64, 255, 94, 0.48);
}
/* 카드의 들은 말: 긴 질문이 두세 줄을 차지해 본문을 밀지 않게 한 줄(12-03 밤 2차 점검). 끊김 안내는 앞에 둬서 잘리지 않게 */
.one-line {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  width: 100%;
}
.rule {
  height: 1px;
  width: 100%;
  background-color: rgba(64, 255, 94, 0.24);
  margin: 2px 0 4px;
}
.item {
  font-size: 15px;
  line-height: 24px;
  padding: 2px 8px;
  color: rgba(64, 255, 94, 0.72);
  border: 1px solid rgba(64, 255, 94, 0.24);
  border-radius: 6px;
  text-align: left;
}
.item:focus, .focused {
  color: #40ff5e;
  border: 1px solid #40ff5e;
  background-color: rgba(64, 255, 94, 0.12);
}
.row {
  display: flex;
  flex-direction: row;
  gap: 6px;
}
.half {
  flex: 1;
}
.l {
  font-size: 14px;
  line-height: 21px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  width: 100%;
}
.big {
  font-size: 17px;
  font-weight: 500;
  color: #40ff5e;
}
.bad {
  color: #40ff5e;
}
.dim {
  color: rgba(64, 255, 94, 0.48);
}
.link {
  font-size: 12px;
  color: rgba(64, 255, 94, 0.48);
  margin-top: 4px;
}
.foot {
  font-size: 11px;
  color: rgba(64, 255, 94, 0.48);
  margin-top: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  width: 100%;
}
</style>
