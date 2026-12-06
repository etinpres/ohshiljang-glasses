// ElevenLabs 한국어 소리 만들기(녹음 예비 길 /api/tts, 시연 영상 다시 입히기). 목소리 기본값은 Agora 통화와 같은 YUNHAE(scripts/agora-props.mjs EL_VOICE)
// 글은 speakable()로 숫자를 한국어 읽기로 바꾼 뒤 보낸다. 결과는 WAV(24kHz 16bit 모노)로 .cache/tts-el 에 남겨 같은 글은 다시 부르지 않는다
// 키는 CG_ELEVENLABS_KEY_FILE(기본 ~/.config/city-glasses/elevenlabs.key) — 출력·로그에 넣지 않는다
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT } from "./config.ts";
import { speakable } from "./speakable.ts";
import { langOf } from "./langs.ts";
import { EL_VOICE } from "../scripts/agora-props.mjs";

const KEY_FILE = (process.env.CG_ELEVENLABS_KEY_FILE || path.join(process.env.HOME || "", ".config/city-glasses/elevenlabs.key"));
const DIR = path.join(ROOT, ".cache", "tts-el");
const RATE = 24000;

function wavFromPcm(pcm: Buffer): Buffer {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

// 돌려주는 것: WAV 파일 경로. 실패하면 throw(부르는 쪽이 맥 say로 물러남)
// seed: 같은 글을 다른 판으로 다시 만들 때(짧은 문장에서 없는 말을 덧붙이는 일이 있어 시연 영상은 Scribe로 맞대 보고 다시 뽑는다)
export async function elSpeak(text: string, opts: { voiceId?: string; modelId?: string; timeoutMs?: number; seed?: number } = {}): Promise<string> {
  const voiceId = opts.voiceId || EL_VOICE.voice_id, modelId = opts.modelId || EL_VOICE.model_id;
  const said = (langOf(text) === "ko" ? speakable(text) : text).slice(0, 600); // 세 언어 판: 숫자 한국어 읽기는 한국어 글에만
  if (!said.trim()) throw new Error("빈 글");
  fs.mkdirSync(DIR, { recursive: true });
  const h = crypto.createHash("sha1").update(`${voiceId}\n${modelId}\n${said}${opts.seed != null ? `\nseed ${opts.seed}` : ""}`).digest("hex").slice(0, 20);
  const out = path.join(DIR, `${h}.wav`);
  if (fs.existsSync(out) && fs.statSync(out).size > 44) return out;
  // 같은 글을 동시에 부르면(녹음 예비 길과 웹 흉내가 같은 답) 합성은 한 번만 하고 결과를 나눠 쓴다(크레딧 두 번 쓰지 않게)
  const running = inFlight.get(out);
  if (running) return running;
  const job = synth(out, said, voiceId, modelId, opts).finally(() => inFlight.delete(out));
  inFlight.set(out, job);
  return job;
}

const inFlight = new Map<string, Promise<string>>();

async function synth(out: string, said: string, voiceId: string, modelId: string, opts: { timeoutMs?: number; seed?: number }): Promise<string> {
  const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}?output_format=pcm_${RATE}`, {
    method: "POST",
    headers: { "xi-api-key": fs.readFileSync(KEY_FILE, "utf8").trim(), "content-type": "application/json" },
    body: JSON.stringify({ text: said, model_id: modelId, language_code: langOf(said), ...(opts.seed != null ? { seed: opts.seed } : {}) }),
    signal: AbortSignal.timeout(opts.timeoutMs || 15000),
  });
  if (!r.ok) throw new Error(`ElevenLabs ${r.status}`);
  const pcm = Buffer.from(await r.arrayBuffer());
  if (pcm.length < 2400) throw new Error("ElevenLabs 소리가 비었어요");
  const tmp = `${out}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, wavFromPcm(pcm));
  fs.renameSync(tmp, out);
  return out;
}
