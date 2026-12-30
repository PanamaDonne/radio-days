# Radio Days

Radio Days is a pure screen-free voice client. The radio unit is an ESP32-S3 with a speaker, a microphone, and buttons. The enclosure is a BASF CC Recorder 9100, 150×265×65 mm. Parts and the cassette-bay lamp are in [HARDWARE.md](HARDWARE.md). It talks to a local home server. The spec is [SPEC.md](SPEC.md) (v3.1). The product language in v1 is English. If the user speaks Swedish, the reply is in Swedish. A simple question is answered on the local home server. A question that needs personal or fresh data goes to the Radio Days Grok Bot webhook. The spoken reply returns through Tailscale Funnel.

## Demo video

The user builds the radio first, then films a short demo. The demo shows the button, a question, and a short spoken answer from the cassette radio speaker. It shows the cassette-bay lamp. The done criterion is in [SPEC.md](SPEC.md). The lamp states are in [HARDWARE.md](HARDWARE.md).

## Run on the Mac mini

The code follows spec v3.1 for the remaining voice client. The radio unit is an ESP32-S3 thin client, and the house backend is a local home server (reference: Mac mini M4). Speech stays on that server.

The ESP32-S3 is not required to try a conversation. On the Mac, the speaker stands in for the device and uses the same WebSocket the chip will use later. A Mac mini has no built-in microphone, so the selected input has to be a USB microphone.

Install Node 24 and SoX (`brew install sox`, which provides `rec` and `play`). From a clean checkout, install the programs and the local models before starting the server:

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
npm ci
sh scripts/precheck-container.sh
```

`npm ci` installs the house server, including the WebSocket package. The pre-check downloads Piper `en_US-lessac-medium`, the Swedish fallback voice `sv_SE-nst-medium`, and multilingual faster-whisper (`Systran/faster-whisper-small`) when they are missing, and checks the voice sha256. The voice files are `models/en_US-lessac-medium.onnx`, `models/en_US-lessac-medium.onnx.json`, `models/sv_SE-nst-medium.onnx`, and `models/sv_SE-nst-medium.onnx.json`. The voices stay loaded between replies. The voice worker transcribes English by default, and Swedish when the user speaks Swedish. Tests use mocks and do not call the models.

Copy `.env.example` to `.env` in this directory. Set `RADIO_DAYS_WEBHOOK_URL` to the Radio Days Grok Bot webhook, `RADIO_DAYS_WEBHOOK_SECRET` to the webhook key, `RADIO_DAYS_CALLBACK_URL` to the Tailscale Funnel HTTPS address of this Mac, and `RADIO_DAYS_CALLBACK_SECRET` to the callback shared secret. `RADIO_DAYS_WEBHOOK_TIMEOUT_MS` is how long the radio waits for the callback. `RADIO_DAYS_CALLBACK_PORT` is the local callback port, default 8098. Tailscale Funnel forwards that HTTPS callback to the Mac mini. A shell export does not replace the file. In one terminal:

```sh
export PATH="$PWD/.venv/bin:$PATH"
test -f .env || cp .env.example .env
npm run server
```

The webhook URL may leave the house. The webhook secret is sent there as a bearer token. A redirect is not followed. The callback URL must be https. The callback is refused when the shared secret is missing or wrong, and when the `request_id` is not waiting. The callback may include an optional `action` next to `text`. The allowlisted types are `spotify_play` with a Spotify `uri`, and `spotify_stop` or `spotify_pause` with no uri. The Radio Days Grok Bot looks up the item. The Mac mini validates the URI and tells the local Spotify app to play it. It does not search. Any other action is ignored and only `text` is spoken. If Spotify finds nothing, the radio says `Spotify found nothing.` A listen-button press while Spotify is playing pauses that music. The house server listens on `ws://127.0.0.1:8097`. The callback listens on `127.0.0.1` and the configured callback port. If the webhook or the callback times out or fails, the radio says a short English error and is ready for a new question. A late callback after timeout or barge-in is not spoken. Kokoro speech still uses `RADIO_DAYS_TTS_BASE_URL`. That address must be loopback or the home LAN. An https cloud URL or a public IP is refused and is not called. A name such as localhost or a .local name is used only when every address it resolves to is loopback or on the home LAN. The call goes to that resolved address. A redirect is not followed. On the home LAN the address must be https, so the token is encrypted on the network.

Speech defaults to Piper with the English voice `en_US-lessac-medium`, inside the voice process on this machine. The Swedish voice `sv_SE-nst-medium` is used when the user speaks Swedish. Set `RADIO_DAYS_TTS=kokoro` and `RADIO_DAYS_TTS_BASE_URL` to a Kokoro server on loopback or the home LAN to use Kokoro instead. The Kokoro voice is `af_heart` unless `RADIO_DAYS_TTS_VOICE` names another English Kokoro voice. An https cloud URL or a public IP is refused and is not called. A name such as localhost or a .local name is used only when every address it resolves to is loopback or on the home LAN. A redirect is not followed. An optional key in `RADIO_DAYS_TTS_API_KEY` is sent there, as a bearer token, only when the address is local. On the home LAN that address must be https. Spoken replies are plain text: markdown, lists, and links are not read aloud. A press while the radio is speaking stops playback, and the next question can start.

In a second terminal, from the same directory:

```sh
export PATH="$PWD/.venv/bin:$PATH"
npm run radio
```

`audioDevice` in `radio-days.config.json` stays `default`, which is the Mac’s current microphone and speaker. A Mac mini has no built-in microphone. In System Settings, choose the USB microphone as the input, and leave `audioDevice` as `default` or pass that device with `--audio-device`. The radio does not listen until the user presses the button. On this bench, `npm run radio` in the foreground treats a key, or a USB button that types a key, as that button. Press it, then ask. The radio writes `Listening.` Without a press, it sends no audio. Audio streams to the house server, the server answers, and the Mac speaker plays the reply. Set the same `RADIO_DAYS_PAIRING_KEY` for `npm run server` and `npm run radio`. The key is not stored in the repo. `npm run server` and `npm run radio` read `.env` in this directory. They do not start when that file is missing. The house server accepts a paired radio, or a browser on localhost. A page from another host, including a lookalike such as localhost.evil.com or evil.local, is refused before the connection opens. There is no TLS on this bench server, so it listens on loopback unless `RADIO_DAYS_BIND_HOST` is set to another local address.

Downloaded models are checked against their sha256 before use. rhasspy/piper-voices (`en_US-lessac-medium` and `sv_SE-nst-medium`) is MIT, piper-tts 1.8.0 is GPL-3.0-or-later, and faster-whisper 1.2.1 and Systran/faster-whisper-small are MIT. The nst model card names the NST dataset as CC0.

After the button the radio waits at most ten seconds and sends at most one utterance to the model. After those ten seconds, or after a failed turn, the button is required again. A transcript with no letter is not sent. Silence is not sent to speech recognition. An utterance ends after about 800 ms of quiet, once the request has lasted about one second, and at the latest after fifteen seconds, with an rms threshold of 500. The token cap applies to the open conversation and resets when the radio returns to idle. After a reply has been spoken, the milliseconds are written alone on standard error. The house server also writes the answer path and those milliseconds, as `local` or `bot`, without the transcript. If the house server is not reachable, the radio writes `The home server cannot be reached.`

`sh scripts/precheck-container.sh` measures inside a limit of 4 CPUs and 2 GB. The script does not change the parent cgroup controls. A limit of its own is used only when cpu and memory are already enabled there. The measurement reads the recorded utterance `test/fixtures/utterance-16k-s16le.pcm`, runs speech recognition and the voice locally with no network, and does not call the chat model. `latencyMs` is the time from the end of speech until the reply audio exists (`latencyKind` is `model`). It is a rough pre-check. It is not the latency measurement. That is made against the local home server, with the radio on the home network. If the limit cannot be set, that is written on standard error.

Requires Node 24.

## Checks

- `npm run typecheck`
- `npm run lint`
- `npm run test`
- `npm run check` runs all three
- `npm run sync-skills` fetches skills from `~/Desktop/skills`
