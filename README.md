# Osiljang (오실장): a voice assistant on Rokid AI glasses

Built for **Physical AI Hackathon Korea 2026** (Agora × Rokid, Seoul, Dec 6 2026). Slides: [docs/slides.pdf](docs/slides.pdf). Demo video recorded on the glasses (2 min 18 s, waits shortened): [demo.mp4](https://github.com/etinpres/ohshiljang-glasses/releases/download/demo/demo.mp4).

Osiljang is a voice assistant that runs on Rokid AI glasses.
To ask it something, start the sentence with its name: "오실장" in Korean, "Hey Osiljang" in English or "欧实长" in Chinese. You can ask about open pharmacies, the nearest ER, weather, trains, directions or anything on the web.
It answers out loud in the language of the question and shows a short card on the glasses' 480×352 green display.
Say "이거" ("this") or "여기" ("here") and the glasses take a photo, so it can read a sign, a medicine box or a menu in front of you.
It does not make up answers. If a lookup fails, the card says it failed.

**Architecture:** Rokid Glasses AIUI app → **Agora Conversational AI** (speech recognition, turn-taking, text-to-speech, real-time audio) → our server as the **custom LLM**.
During a call, Agora transcribes the speech and sends the text to our server. The server streams the reply text back and Agora speaks it.

## Verified on the device (2026-12-06)

On Rokid Glasses at the venue, with the app installed with `aix-cli` and launched over wireless ADB (no cable), these worked:

- **Photo questions:** reading a sign, asking about a medicine box, and reading a Japanese menu
- **Nearest ER** from where you are standing; the glasses report their own location
- **Train timetable** (Seoul Station → Dongdaegu)
- **Directions:** the route opens in Kakao Map on the paired phone
- **Weather** in Korean and in English

Chinese is server-tested, not verified on device.

Timing from the server log, measured from the transcribed question reaching the server to the complete answer text:

| Question | Time |
|---|---|
| Voice | 7–12 s |
| Photo | 11–23 s |

## How it works

```
Rokid Glasses (aiui-agent, AIUI Ink app)
   │  live voice: official agora-aiui-sdk (WHIP)            fallback: press-and-speak recording
   ▼                                                         │
Agora Conversational AI  (ARES speech recognition           │
   │   ko-KR / en-US / zh-CN, turn-taking, ElevenLabs TTS)   │
   │  custom LLM: POST /v1/chat/completions                  ▼
   └──────────────► server (Node, TypeScript) ◄──── POST /api/listen, /api/camera-raw
                      │  wake-word filter, photo signal, device location, cards (GET /hud/events)
                      ▼
                    brain: `claude -p` with only WebSearch, WebFetch and an external MCP tool server
                      │  WebFetch guard + egress proxy block localhost, private and tailnet addresses
                      ▼
                    Korean public data (external MCP stdio tool server, not included) + the web
```

- `aiui-agent/`: the glasses app (Rokid AIUI Ink).
  - It joins the Agora call as soon as it opens, shows answer cards and takes a photo when the server asks for one.
  - When the network drops, it plays a built-in notice.
  - Screen text and notices follow the language of the last question (`i18n.js`).
  - Without live voice it falls back to press-and-speak recording.
- `server/`: the brain server. Node ≥ 24 runs the TypeScript directly, with no build step.
  - `main.ts`: the HTTP server. It provides the custom LLM endpoint for Agora (OpenAI Chat Completions shape, SSE streaming), the glasses card stream, the photo and recording paths, `/status` and `/api/health`.
  - `agent.ts`: the brain, one long-lived `claude -p` (stream-json) per glasses device. It can use only WebSearch, WebFetch and the city tools, and it answers only when a sentence starts with the wake word.
  - `langs.ts`: the language switch (`CG_LANGS`), language detection, the English and Chinese wake words, and the server's own short replies in three languages.
  - `where.ts`: device location from the glasses (`navigator.geolocation`), with a fallback place set by `CG_HERE`.
  - `fetch-guard.mjs`, `net-guard.mjs` and `egress-proxy.ts` keep the brain from reaching this machine, private networks or tailnet addresses.
  - `venue.mjs` and `venue-mcp.mjs`: an optional tool that opens venue-only websites through a relay (`scripts/venue-relay/relay.mjs`). Sending a form needs the user's spoken consent in the next turn.
  - `phone-bridge.mjs`, `phone-mcp.mjs` and `phone-act.ts`: an optional phone bridge that goes through a companion phone service (not included).
    - Only a glasses app packed with the phone app key (`scripts/phone-app-key.sh`) gets phone tools such as maps, alarms and contact lookup.
    - Sending a text or placing a call never happens from speech alone. The glasses show a confirmation card and the user has to press the temple.
- `scripts/sdk-voice/backend.mjs`: the session backend for agora-aiui-sdk. It starts an Agora Conversational AI agent with this server as the LLM. The voice settings are in `scripts/agora-props.mjs`.
- `scripts/aiui-pack.sh`: packs the glasses app (`.aix`) with your public server URL and key.

## External tool server required

The Korean public-data tools come from a separate MCP stdio server that is **not included** in this repository. They cover pharmacies, clinics, ER beds, weather, trains, route time, nearby places and similar lookups.
Set `CG_TOOL_SERVER=/path/to/tool-server.mjs`. Without it, the brain still answers using web search and web reading, and city lookups return "tool server not configured".

## Run

Requirements:

- Node ≥ 24
- Claude Code CLI, signed in (the brain runs `claude -p`)
- an Agora project with Conversational AI
- an ElevenLabs key for the voice
- the Rokid AIUI tools (`npx @yodaos-pkg/aix-cli`)

Keys and settings (names only, no values in this repository):

| Name | Meaning |
|---|---|
| `CG_API_KEY_FILE` | file with the API key the glasses send (mode 600) |
| `~/.config/city-glasses/agora.env` | `AGORA_APP_ID`, `AGORA_APP_CERTIFICATE`, `AGORA_CUSTOMER_ID`, `AGORA_CUSTOMER_SECRET` |
| `CG_ELEVENLABS_KEY_FILE` | ElevenLabs key file (default `~/.config/city-glasses/elevenlabs.key`) |
| `~/.config/city-glasses/phone-app.key` | optional: phone app key packed into the glasses app |
| `PORT` | server port (default 18797, listens on 127.0.0.1) |
| `CG_PUBLIC_URL` | public HTTPS URL of the server, used by the voice backend |
| `CG_HERE` | fallback "here": `beomeo` (Daegu) or `venue` (hackathon venue, Seoul) |
| `CG_TOOL_SERVER` | path to the external MCP tool server |
| `CG_LANGS` | `ko` (default) or `ko,en,zh` for Korean, English and Chinese; set the same value for the server and the voice backend |
| `CG_INTERRUPT` | voice backend: `append` keeps an answer playing when someone else speaks, and the new speech is handled after it; unset uses Agora's default interruption |

```sh
CG_API_KEY_FILE=~/.config/city-glasses/cg-api-key CG_HERE=venue CG_LANGS=ko,en,zh CG_TOOL_SERVER=/path/to/tool-server.mjs node server/main.ts
CG_LANGS=ko,en,zh CG_INTERRUPT=append node scripts/sdk-voice/backend.mjs   # needs the SDK in .cache/sdk/agora-aiui-sdk (see the file header)
zsh scripts/aiui-pack.sh https://your-public-url                           # builds .cache/city-glasses-public.aix
npx -y @yodaos-pkg/aix-cli@0.13.0 install .cache/city-glasses-public.aix   # glasses connected over ADB
```

Expose the server through any HTTPS tunnel. Keep the API key on: the LLM endpoint (`/v1`), the app API (`/api`), the card stream (`/hud`) and the voice path (`/voice`) all need it.

## Tests

```sh
CG_LANGS=ko,en,zh node scripts/langs-unit-test.ts   # three languages: language detection, wake words, cards
node scripts/langs-unit-test.ts                     # Korean only: unchanged behavior
node scripts/where-test.ts                          # device location and "near me" labels
CG_HERE=venue node scripts/where-test.ts
node scripts/venue-consent-test.mjs                 # spoken consent before sending a venue form
node scripts/net-off-test.mjs                       # glasses app: no internet / server unreachable notices
```

## Not in this repository

- deployment scripts (tunnel, watchdog)
- internal notes and logs
- demo media
- the public-data tool server
- the companion phone service
- all keys
