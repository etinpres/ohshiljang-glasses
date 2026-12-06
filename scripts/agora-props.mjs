// Agora ConvoAI /join 의 properties 가운데 「우리 것」(듣기·두뇌·목소리·말 끝)을 한곳에 둔다.
// scripts/agora-llm-test.mjs(브라우저 시험)와 scripts/sdk-voice/backend.mjs(AIUI SDK 백엔드)가 같이 쓴다.
// 고른 값: 목소리 ElevenLabs eleven_flash_v2_5 · YUNHAE(12-03 고름) · 말 끝 480ms(기본 640보다 약 0.2~0.4초 빠름)
// ElevenLabs 키는 CG_ELEVENLABS_KEY_FILE(기본 ~/.config/city-glasses/elevenlabs.key)을 Agora join 본문에만 넣는다(출력·로그 금지). MiniMax(Agora 대행, 키 없음)는 CG_TTS=minimax로 예비
// 공식 문서: https://docs.agora.io/en/api-reference/api-ref/conversational-ai/join , https://docs.agora.io/en/ai/build/custom-model-integration/custom-llm
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 비서 목소리(12-03 고름). Agora 통화·/api/tts(녹음 예비 길)·시연 영상이 모두 이 값을 쓴다
export const EL_VOICE = { model_id: "eleven_flash_v2_5", voice_id: "KskNcZKER6u1MvrjKobp" }; // YUNHAE - Natural & Clear Female

export function readAgoraEnv() {
  return Object.fromEntries(fs.readFileSync(path.join(os.homedir(), ".config/city-glasses/agora.env"), "utf8")
    .split("\n").map(l => /^\s*(AGORA_[A-Z_]+)\s*=\s*(.*?)\s*$/.exec(l)).filter(Boolean).map(m => [m[1], m[2]]));
}

export function readCgKey() {
  return fs.readFileSync(path.join(os.homedir(), ".config/city-glasses/cg-api-key"), "utf8").trim();
}

// pub: 두뇌 서버 공개 주소(https://…:10000), cgKey: 두뇌 열쇠. 환경 변수 CG_TTS·CG_MODEL·CG_VOICE·CG_SILENCE·CG_LANG_BOOST로 바꿔 시험할 수 있다.
// client: 안경 앱이 켤 때 만든 번호(X-CG-Client). 두뇌가 이 번호로 안경마다 대화·찍기 신호를 나눈다(llm.params.cg_client로 매 질문에 붙어 옴)
export function brainProperties({ pub, cgKey, client = "", e = process.env }) {
  const kind = e.CG_TTS || "elevenlabs";
  const tts = kind === "elevenlabs"
    ? { vendor: "elevenlabs", params: { base_url: "wss://api.elevenlabs.io/v1", key: fs.readFileSync((process.env.CG_ELEVENLABS_KEY_FILE || path.join(os.homedir(), ".config/city-glasses/elevenlabs.key")), "utf8").trim(),
        model_id: e.CG_MODEL || EL_VOICE.model_id, // 12-03 시험: YUNHAE 1.60·1.65초, Yooni(n2fbxG88jqAoaVPUy3IG) 1.55·1.80초, Harin(h60uRiovOfOUs3Gzp1qq) 1.90·2.15초
        voice_id: e.CG_VOICE || EL_VOICE.voice_id, sample_rate: 24000,
        // auto_mode: ElevenLabs가 짧은 글(「잠깐만요, 찾아볼게요.」)을 모아 두지 않고 바로 읽게 한다. Agora는 모르는 params를 ElevenLabs에 그대로 넘긴다(Agora ElevenLabs 문서).
        // 12-04 웹 SDK 시험(같은 질문 「오실장, 오늘 날씨 어때?」): 없으면 말 끝→첫소리 6.5초(첫마디가 답과 함께 나옴), 넣으면 1.80·1.85초, MiniMax 2.65초
        auto_mode: true,
        // 시험용: CG_EL_EXTRA='{"auto_mode":false}'처럼 JSON으로 ElevenLabs params를 덮어쓴다
        ...(e.CG_EL_EXTRA ? JSON.parse(e.CG_EL_EXTRA) : {}) } }
    // 한국어 목소리 이름은 Agora 문서에 없다(https://docs.agora.io/en/ai/models/tts/minimax). 12-03 시험: Korean_CalmLady·SweetGirl·FriendlyBigSister 모두 됨
    : { vendor: "minimax", credential_mode: "managed", params: { url: "wss://api.minimax.io/ws/v1/t2a_v2", model: e.CG_MODEL || "speech-2.8-turbo",
        voice_setting: { voice_id: e.CG_VOICE || "Korean_CalmLady", speed: 1.0 }, audio_setting: { sample_rate: 44100 },
        ...(e.CG_LANG_BOOST ? { language_boost: e.CG_LANG_BOOST } : {}) } };
  const silence = Number(e.CG_SILENCE || 480);
  // 세 언어 판(CG_LANGS=ko,en,zh, server/langs.ts와 같은 값): ARES에 여러 언어를 쉼표로 넘긴다(https://docs.agora.io/en/ai/models/asr/ares).
  // 끄면 옛 판 그대로 ko-KR 하나. 값 검사는 서버(langs.ts)와 같게: ko,en,zh 가운데서, ko 포함
  const langs = String(e.CG_LANGS || "ko").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
  if (langs.some(l => !["ko", "en", "zh"].includes(l)) || !langs.includes("ko")) throw new Error(`CG_LANGS 값이 틀려요(${e.CG_LANGS})`);
  const multi = new Set(langs).size > 1;
  const ares = ["ko", "en", "zh"].filter(l => langs.includes(l)).map(l => ({ ko: "ko-KR", en: "en-US", zh: "zh-CN" })[l]).join(",");
  return {
    llm: { url: `${pub}/v1/chat/completions`, api_key: cgKey, vendor: "custom", style: "openai",
      system_messages: [{ role: "system", content: multi ? "City assistant on Rokid glasses. Answer in the user's language (Korean, English or Simplified Chinese), one or two sentences." : "대구 도시 비서. 한국어 한두 문장." }], max_history: 6,
      params: { model: "city-glasses", cg_speak: true, ...(client ? { cg_client: client } : {}) }, failure_message: multi ? "지금 두뇌 서버에 닿지 않아요. The server is not reachable. 服务器连接不上。" : "지금 두뇌 서버에 닿지 않아요." },
    asr: { vendor: "ares", language: multi ? ares : "ko-KR", params: {} },
    tts,
    turn_detection: { mode: "default", config: { end_of_speech: { mode: "vad", vad_config: { silence_duration_ms: silence } } } },
    // 끼어들기 끄기(12-06 실기기: 답을 찾는 중에 옆 사람 말이 들리면 Agora가 앞 답을 끊어 「묻던 연결이 끊겼어요」·gone).
    // CG_INTERRUPT=append|ignore (.cache/voice.env 한 줄). 없으면 옛 판 그대로(Agora 기본 = 끼어들기 켬).
    // 공식 join 문서 properties.interruption: enable false = "the agent cannot be interrupted mid-response",
    // disabled_config.strategy append = "Human voice does not interrupt the agent. The agent processes the human voice input after the current interaction ends.",
    // ignore = 그 말을 버림(맥락에도 안 넣음). https://docs.agora.io/en/api-reference/api-ref/conversational-ai/join
    ...interruption(e.CG_INTERRUPT),
  };
}

function interruption(v) {
  if (!v) return {};
  if (!["append", "ignore"].includes(v)) throw new Error(`CG_INTERRUPT 값이 틀려요(${v}). append 또는 ignore`);
  return { interruption: { enable: false, disabled_config: { strategy: v } } };
}
