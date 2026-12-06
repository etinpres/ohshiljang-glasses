#!/bin/zsh
# 안경 앱(AIUI)을 공개 주소로 부르게 묶는다. 한 줄: zsh scripts/aiui-pack.sh [주소]
#  - 주소를 안 주면 .cache/public-url(공개 주소 한 줄)을 쓴다.
#  - 저장소의 aiui-agent/config.js는 그대로 두고(127.0.0.1), 복사본 .cache/aiui-public/에서 주소·열쇠를 넣어 묶는다.
#    열쇠가 든 파일은 .cache 안에만 있다(git에 안 들어감). 결과: .cache/city-glasses-public.aix
#  - Studio에서는 이 .aix를 「.aix Import」로, 또는 .cache/aiui-public 폴더를 「Local import」로 가져온다.
set -eu -o pipefail
umask 077   # 열쇠가 들어가는 복사본은 처음부터 나만 읽게
ROOT=${0:A:h:h}
cd "$ROOT"
URL=${1:-$(<.cache/public-url)}
while [[ $URL == */ ]]; do URL=${URL%/}; done   # 끝 슬래시를 뗀다(앱이 /api/ask를 그대로 이어 붙임)
[[ $URL == https://* ]] || { print "주소가 https://로 시작해야 해요: $URL"; exit 1; }
KEY=$HOME/.config/city-glasses/cg-api-key
[[ -s $KEY ]] || { print "열쇠 파일이 없어요: $KEY (예: openssl rand -hex 24 > 이 파일, 권한 600)"; exit 1; }
OUT=.cache/aiui-public
rm -rf $OUT && mkdir -p $OUT && chmod 700 $OUT
# 앱 번호 aiui-agent/.aix/agent-id는 함께 넣는다. 빠지면 aix pack이 판마다 새 번호를 만들어, 다시 묶어 넣은 판이 안경에 다른 앱(「오실장」 둘)으로 깔린다
# ('*.aix'가 .aix 폴더까지 걸러 12-05 전 판은 모두 번호가 달랐다. 공식 안내 rokid-agora-seoul-guide ef644f2 「Keep the glasses app identity across recipe builds」)
# 번호 파일이 없는 새 받기(제출 저장소 등)면 aix pack이 만든 번호를 aiui-agent/.aix/agent-id에 남겨 다음 판부터 같은 번호를 쓴다(아래 pack 뒤)
# 빈 번호 파일은 aix-cli가 거부하므로 없는 것과 같이 다룬다(이미 깐 앱을 이어 고치려면 그 .aix의 META-INF/aix/manifest.json agent_id를 이 파일에 넣고 묶기)
[[ -e aiui-agent/.aix/agent-id && ! -s aiui-agent/.aix/agent-id ]] && { rm -f aiui-agent/.aix/agent-id; print "빈 앱 번호 파일을 지웠어요(새 번호를 만들어요)"; }
rsync -rlt --chmod=Du=rwx,Dgo=,Fu=rw,Fgo= --include '/.aix/***' --exclude .agents --exclude node_modules --exclude '*.aix' aiui-agent/ $OUT/
[[ -s aiui-agent/.aix/agent-id && ! -s $OUT/.aix/agent-id ]] && { print "앱 번호(.aix/agent-id)가 묶음에 안 들어갔어요"; exit 1; }
# 주소·열쇠는 파이썬이 파일에서 읽어 넣는다(명령줄에 열쇠가 안 보이게)
python3 -I - "$OUT/config.js" "$URL" "$KEY" <<'EOF'
import json, re, sys
p, url, keyf = sys.argv[1:4]
s = open(p, encoding="utf-8").read()
key = open(keyf, encoding="utf-8").read().strip()
s2 = re.sub(r"export const SERVER = '[^']*';", "export const SERVER = " + json.dumps(url).replace('"', "'") + ";", s)
s2 = re.sub(r"export const API_KEY = '[^']*';", "export const API_KEY = '" + key + "';", s2)
assert s2.count(url) == 1 and s2.count(key) == 1, "config.js 꼴이 달라요"
# 폰 앱 열쇠(안경 위 오실장 × 폰): 있으면 넣고, 없으면 비워 둔다(폰 기능 없이 묶임)
import os
pkf = os.path.expanduser("~/.config/city-glasses/phone-app.key")
pk = open(pkf, encoding="utf-8").read().strip() if os.path.exists(pkf) else ""
if pk:
    s3 = re.sub(r"export const PHONE_KEY = '[^']*';", "export const PHONE_KEY = '" + pk + "';", s2)
    assert s3.count(pk) == 1, "config.js의 PHONE_KEY 줄이 달라요"
    s2 = s3
print("폰 앱 열쇠: " + ("넣음" if pk else "없음(폰 기능 없이 묶음)"))
open(p, "w", encoding="utf-8").write(s2)
EOF
chmod 600 $OUT/config.js
# 말로 묻기(Agora 통화)에 쓰는 공식 SDK를 복사본의 node_modules에 넣는다(npm에 아직 없음 → 받아 둔 저장소에서)
# 준비: git clone https://github.com/yodaos-project/agora-aiui-sdk .cache/sdk/agora-aiui-sdk (12-03 시험 판 9f9e300)
SDK=.cache/sdk/agora-aiui-sdk
[[ -f $SDK/src/voice.js ]] || { print "SDK가 없어요: $SDK (위 준비 줄)"; exit 1; }
# package.json에 고정한 판(9f9e300)만 넣는다. 다른 판이면 확인 안 된 SDK가 안경에 들어가므로 멈춘다
SDK_REV=$(git -C $SDK rev-parse HEAD 2>/dev/null)
[[ $SDK_REV == 9f9e300* && -z $(git -C $SDK status --porcelain -- src package.json 2>/dev/null) ]] || { print "SDK 판이 9f9e300이 아니거나 고쳐져 있어요($SDK_REV). git -C $SDK checkout 9f9e300 뒤 다시"; exit 1; }
DEST=$OUT/node_modules/@yodaos-pkg/agora-aiui-sdk
mkdir -p $DEST/src
cp $SDK/package.json $SDK/LICENSE $DEST/
# 실시간 자막(RTM) 묶음 rtm-vendor.js(1.4MB)는 voice 입구가 쓰지 않아 뺀다
rsync -rlt --chmod=Du=rwx,Dgo=,Fu=rw,Fgo= --exclude rtm-vendor.js $SDK/src/ $DEST/src/
aix() { npx -y @yodaos-pkg/aix-cli@0.13.0 "$@"; }
(cd $OUT && aix check .) | tail -3
aix pack $OUT -o .cache/city-glasses-public.aix | tail -2
chmod 600 .cache/city-glasses-public.aix
if [[ ! -s aiui-agent/.aix/agent-id ]]; then
  [[ -s $OUT/.aix/agent-id ]] || { print "aix pack이 앱 번호를 만들지 않았어요($OUT/.aix/agent-id)"; exit 1; }
  mkdir -p aiui-agent/.aix && cp $OUT/.aix/agent-id aiui-agent/.aix/agent-id
  print "앱 번호를 새로 만들어 aiui-agent/.aix/agent-id에 남겼어요(다음 판도 같은 번호로 묶여요)"
fi
# 공식 Studio(웹 시뮬레이터)용 폴더: Studio는 node_modules를 묶음에 넣지 않아(12-03 Studio 1.4.0, SDK import에서 QuickJS 오류)
# SDK를 vendor/agora-aiui-sdk/로 옮기고 index.ink의 import만 상대 경로로 바꾼다. 저장소와 .aix는 그대로.
# Studio에서는 「New Agent ▾ → Import from local folder」로 이 폴더를 가져온다
ST=.cache/aiui-studio
rm -rf $ST && mkdir -p $ST/vendor/agora-aiui-sdk && chmod 700 $ST
# AGENTS.md·worker.js는 넣지 않는다(공식 서울 안내 예제처럼: AGENTS.md는 묶음에서 빼고, worker.js는 voice 입구가 안 쓰며 뺀 rtm-vendor.js를 import함)
rsync -rlt --chmod=Du=rwx,Dgo=,Fu=rw,Fgo= --exclude node_modules --exclude .aix --exclude AGENTS.md $OUT/ $ST/
cp $OUT/node_modules/@yodaos-pkg/agora-aiui-sdk/src/*.js $ST/vendor/agora-aiui-sdk/
rm -f $ST/vendor/agora-aiui-sdk/worker.js
cp $OUT/node_modules/@yodaos-pkg/agora-aiui-sdk/LICENSE $ST/vendor/agora-aiui-sdk/
python3 -I - "$ST/pages/index/index.ink" <<'EOF2'
import sys
p = sys.argv[1]; s = open(p, encoding="utf-8").read()
a = "from '@yodaos-pkg/agora-aiui-sdk/voice'"
assert s.count(a) == 1, "index.ink의 SDK import 줄이 달라요"
open(p, "w", encoding="utf-8").write(s.replace(a, "from '../../vendor/agora-aiui-sdk/voice.js'"))
EOF2
chmod -R go-rwx $ST
# 임시 zip을 다 만든 뒤 바꿔 넣는다(zip이 실패하면 set -e로 멈추고 앞 zip은 남는다)
rm -f .cache/city-glasses-studio.tmp.zip
(cd .cache && zip -qr -X city-glasses-studio.tmp.zip aiui-studio)
chmod 600 .cache/city-glasses-studio.tmp.zip
mv -f .cache/city-glasses-studio.tmp.zip .cache/city-glasses-studio.zip
print "Studio용 폴더: $ROOT/$ST (zip: .cache/city-glasses-studio.zip, 열쇠 들어 있음)"
# Studio 「Upload AIX package」로 올릴 묶음(12-06 실기기 길: 공식 README 「Upload the AIX to your agent and build the test version」)
# - node_modules·.d.ts가 들면 Studio가 「Invalid JS/TS: Expected `from` but found `string`」으로 받지 않는다 → Studio용 폴더(vendor/, .js만)를 그대로 묶는다
#   (공식 예제 prepare-agent.js: "Studio retains app-local modules when rebuilding the glasses package.")
# - 앱 번호는 Studio 에이전트의 Agent ID(~/.config/city-glasses/studio-agent-id 한 줄). 파일이 없으면 이 묶음은 만들지 않는다
SAID=$HOME/.config/city-glasses/studio-agent-id
if [[ -s $SAID ]]; then
  UP=.cache/aiui-upload
  rm -rf $UP && cp -Rp $ST $UP && mkdir -p $UP/.aix && cp aiui-agent/.aixignore $UP/.aixignore
  tr -d ' \n' < $SAID > $UP/.aix/agent-id
  (cd $UP && aix check .) | tail -1
  aix pack $UP -o .cache/city-glasses-studio-upload.aix | tail -1
  chmod 600 .cache/city-glasses-studio-upload.aix
  print "Studio 올릴 묶음: $ROOT/.cache/city-glasses-studio-upload.aix (앱 번호 = Studio Agent ID, 열쇠 들어 있음)"
fi
print "묶음: $ROOT/.cache/city-glasses-public.aix (주소 $URL, 열쇠 들어 있음 — 저장소·채팅에 올리지 않기)"
