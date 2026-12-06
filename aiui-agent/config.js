// 두뇌 서버 주소. 안경에서는 127.0.0.1이 맥이 아니므로 대회 날 공개 HTTPS 주소(터널)로 바꾼다.
// 스토어에 올릴 때는 이 도메인을 허용 목록에 등록해야 한다(AIUI 문서).
export const SERVER = 'http://127.0.0.1:18797';
// 서버에 CG_API_KEY를 걸었으면 같은 값을 넣는다(비밀이므로 커밋하지 않는다)
export const API_KEY = '';
// 말로 묻기(Agora 통화) 마이크 방식: 'half-duplex'(에이전트가 말하는 동안 마이크를 닫음, 안경 스피커 소리가 다시 들어가지 않게)
// 또는 'full-duplex'(말 끊기 가능, 반향 제거가 되는 기기에서만)
export const VOICE_MIC = 'half-duplex';
// 답 카드가 저절로 사라지기까지(밀리초). 답 목소리가 끝난 뒤부터 센다(목소리가 없으면 카드가 뜬 뒤부터). 0이면 저절로 지우지 않는다
export const CARD_CLEAR_MS = 30000;
// 폰 앱 열쇠(안경 위 오실장 × 폰, 12-04): 이 앱만 가진 열쇠. 서버는 이 열쇠로 붙은 안경에만 폰 도구·문자·전화 확인을 연다.
// 저장소에는 비워 두고 scripts/aiui-pack.sh가 ~/.config/city-glasses/phone-app.key(만들기: zsh scripts/phone-app-key.sh)를 복사본에만 넣는다. 비면 폰 기능 없음
export const PHONE_KEY = '';
