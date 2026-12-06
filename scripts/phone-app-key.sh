#!/bin/zsh
# 폰 앱 열쇠 만들기(안경 위 오실장 × 폰, 12-04): ~/.config/city-glasses/phone-app.key(권한 600)가 없으면 만든다. 값은 찍지 않는다.
# 서버(server/phone-bridge.mjs phoneAppKey)는 이 열쇠로 붙은 안경 앱에만 폰 도구·문자·전화 확인을 연다. 안경 앱에는 scripts/aiui-pack.sh가 넣는다.
# 바꾸려면 파일을 지우고 다시 → 앱을 다시 묶어 안경·Studio에 올려야 해요(옛 앱은 폰 기능이 꺼짐)
set -eu -o pipefail
umask 077
F=$HOME/.config/city-glasses/phone-app.key
mkdir -p ${F:h}
if [[ -s $F ]]; then print "이미 있어요: $F"; exit 0; fi
python3 -I -c 'import secrets,sys; open(sys.argv[1],"w").write(secrets.token_hex(24))' $F
chmod 600 $F
print "만들었어요: $F (값은 찍지 않아요)"
