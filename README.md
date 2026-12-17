# Radio Days

Radio Days is a music taste service: a radio unit plus a taste brain. The radio unit is an ESP32-S3 with a speaker, a microphone, and buttons. A cassette-player enclosure is just one possible form. The enclosure the user builds first is a BASF CC Recorder 9100, 150×265×65 mm. Parts and the cassette-bay lamp are in [HARDWARE.md](HARDWARE.md). It talks to a local home server. The spec is [SPEC.md](SPEC.md) (v2.1). Spoken replies in v1 are English. Speech recognition accepts any language, so a non-English artist, album, song, or podcast name is heard.

## Demo video

The user builds the radio for himself first, then films a short demo to post on Reddit or X to gauge interest. The demo shows the wake word and asking for music or a tip. It shows asking “What music taste do I have?” and then changing the answer by voice. It shows “play radio” through the tape recorder’s speaker. It shows a lamp in the cassette bay showing what the agent is doing. The done criterion is in [SPEC.md](SPEC.md). The lamp states are in [HARDWARE.md](HARDWARE.md).

The taste brain keeps an event log and a taste profile, and it may act on them on its own. A nightly job proposes new taste claims and never changes the user’s own edits. The radio asks before it saves a new pattern. It watches new releases from liked artists and finds web radio channels that fit, only through web search and web radio. The taste brain decides what plays. A playback module decides the source. Details are in [SPEC.md](SPEC.md).


## Milestone 1

The code follows spec v2.1. The radio unit is an ESP32-S3 thin client, and the house backend is a local home server (reference: Mac mini M4). v1 talks only to models on that server. No speech or conversation leaves the home, and nothing in v1 costs per call.

The ESP32-S3 is not required to try a conversation. On the Mac, the speaker stands in for the device and uses the same WebSocket the chip will use later. A Mac mini has no built-in microphone, so the selected input has to be a USB microphone.

Install Node 24 and SoX (`brew install sox`, which provides `rec` and `play`). From a clean checkout, install the programs and the local models before starting the server:

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
npm ci
sh scripts/precheck-container.sh
```

`npm ci` installs the house server, including the WebSocket package. The pre-check downloads Piper `en_US-amy-medium` and English faster-whisper (`Systran/faster-whisper-base.en`) when they are missing, and checks the voice sha256. The voice files are `models/en_US-amy-medium.onnx` and `models/en_US-amy-medium.onnx.json`. The voice stays loaded between replies. The voice worker transcribes with multilingual faster-whisper (`Systran/faster-whisper-small`) and does not force English. Tests use mocks and do not call the models. Swedish and a custom wake word come later.

Start a local model on this Mac, for example Ollama serving Qwen 2.5 7B or Llama 3.1 8B. Copy `.env.example` to `.env` in this directory, then set `RADIO_DAYS_PROVIDER_BASE_URL` and `RADIO_DAYS_MODEL` in that file. A shell export does not replace the file. In one terminal:

```sh
export PATH="$PWD/.venv/bin:$PATH"
test -f .env || cp .env.example .env
npm run server
```

`RADIO_DAYS_PROVIDER_BASE_URL` must be loopback or the home LAN. An https cloud URL or a public IP is refused and is not called. A name such as localhost or a .local name is used only when every address it resolves to is loopback or on the home LAN. The call goes to that resolved address. A redirect is not followed. Choose the model with `RADIO_DAYS_MODEL`. An optional key in `RADIO_DAYS_API_KEY` is sent there, as a bearer token, only when the address is local. On loopback the token stays on this machine. On the home LAN the address must be https, so the token is encrypted on the network. The house server listens on `ws://127.0.0.1:8097`.

Speech defaults to Piper with the English voice `en_US-amy-medium`, inside the voice process on this machine. Set `RADIO_DAYS_TTS=kokoro` and `RADIO_DAYS_TTS_BASE_URL` to a Kokoro server on loopback or the home LAN to use Kokoro instead. The Kokoro voice is `af_heart` unless `RADIO_DAYS_TTS_VOICE` names another English Kokoro voice. An https cloud URL or a public IP is refused and is not called. A name such as localhost or a .local name is used only when every address it resolves to is loopback or on the home LAN. A redirect is not followed. An optional key in `RADIO_DAYS_TTS_API_KEY` is sent there, as a bearer token, only when the address is local. On the home LAN that address must be https. The web admin does not choose the speech provider.

In a second terminal, from the same directory:

```sh
export PATH="$PWD/.venv/bin:$PATH"
npm run radio
```

`audioDevice` in `radio-days.config.json` stays `default`, which is the Mac’s current microphone and speaker. A Mac mini has no built-in microphone. In System Settings, choose the USB microphone as the input, and leave `audioDevice` as `default` or pass that device with `--audio-device`. The radio listens with microWakeWord for the ready-made English wake word “Hey Jarvis”. Say that, then a short question. To check the wake word, set `RADIO_DAYS_WAKE_DEBUG=1`, say Hey Jarvis, and read the live probability on standard error. The line is the probability only, not the microphone audio. Audio streams to the house server, the server answers in English, and the Mac speaker plays the reply. Set the same `RADIO_DAYS_PAIRING_KEY` for `npm run server` and `npm run radio`. The key is not stored in the repo. `npm run server`, `npm run radio`, and `npm run admin` read `.env` in this directory. They do not start when that file is missing. The house server accepts a paired radio, or a browser on localhost. A page from another host, including a lookalike such as localhost.evil.com or evil.local, is refused before the connection opens. There is no TLS on this bench server, so it listens on loopback unless `RADIO_DAYS_BIND_HOST` is set to another local address.

Downloaded models are checked against their sha256 before use. rhasspy/piper-voices (`en_US-amy-medium`) is MIT, piper-tts 1.8.0 is GPL-3.0-or-later, faster-whisper 1.2.1 and Systran/faster-whisper-base.en are MIT, and pymicro-wakeword 2.5.0 is Apache-2.0. The amy model card points at MycroftAI/mimic3-voices for the dataset and does not name a separate voice licence.

The builtin Hey Jarvis model averages 5 windows and reports one probability. The radio wakes only when that probability is above 0.97. Set `RADIO_DAYS_WAKE_CUTOFF` to change that limit. An empty value leaves it unchanged. Audio the radio itself is playing is not scored, so the wake phrase in its own reply does not wake it. The live score is the last three seconds of microphone audio, scored the same way as one offline clip.

False alarms on 2026-11-30: 0 of 12 Piper clips, 33.254 seconds. Those clips are ordinary English from Piper `en_US-amy-medium`, scored by microWakeWord Hey Jarvis in pymicro-wakeword 2.5.0. A Piper clip of the wake phrase scored 0.996094 and woke. This is synthesized speech, not a recording of the room. The clips and scores are in `test/fixtures/ordinary-speech/`. Re-run with `.venv/bin/python scripts/measure-ordinary-speech.py` after the voice file is in `models/`.

After “Hey Jarvis” the radio waits at most ten seconds and sends at most one utterance to the model. After those ten seconds, or after a failed turn, the wake word is required again. A transcript with no letter after the wake word, such as “Hey Jarvis 2”, is not sent. Silence is not sent to speech recognition. An utterance ends after about 800 ms of quiet, once the request has lasted about one second, and at the latest after fifteen seconds, with an rms threshold of 500. A command in the same breath is kept with the audio that woke the radio. The token cap applies to the open conversation and resets when the radio returns to idle. After a reply has been spoken, the milliseconds are written alone on standard error. If the house server is not reachable, the radio writes `The home server is not reachable.`

`sh scripts/precheck-container.sh` measures inside a limit of 4 CPUs and 2 GB. The script does not change the parent cgroup controls. A limit of its own is used only when cpu and memory are already enabled there. The measurement reads the recorded utterance `test/fixtures/utterance-16k-s16le.pcm`, runs speech recognition and the voice locally with no network, and does not call the chat model. `latencyMs` is the time from the end of speech until the reply audio exists (`latencyKind` is `model`). It is a rough pre-check. It is not the 3 second measurement. That is made against the local home server, with the radio on the home network. If the limit cannot be set, that is written on standard error.

Requires Node 24.

## Web admin

`npm run admin` serves the web admin on the local home server. It listens on `127.0.0.1` unless `RADIO_DAYS_ADMIN_HOST` is a Tailscale address. It does not listen on the LAN, and Tailscale Funnel is refused.

Machines on the tailnet are managed at https://console.tailscale.com/admin/machines. Reach the admin from a machine on that tailnet with `tailscale serve` (the admin stays on localhost) or by binding the tailnet address. Sign-in is checked on the server with `tailscale whois` or `tailscale serve`. `RADIO_DAYS_ADMIN_ALLOWLIST` is the comma-separated list of user logins. `RADIO_DAYS_ADMIN_HOSTS` is the comma-separated list of tailnet names, such as the MagicDNS name. A request is refused when its Host is not loopback, a Tailscale address, or one of those names, and when its Origin does not match that Host. Another process on the Mac mini can still reach the loopback port. `RADIO_DAYS_ADMIN_DATA_KEY` is the 32-byte key, base64, for the encrypted admin file. There is no cloud fallback. The house server reads the admin pairing hash when a device connects, so a new key replaces the old one without a restart.

## Taste memory

The taste brain keeps two layers in Postgres with pgvector on the local home server: an event log and a taste profile. Set `RADIO_DAYS_DATABASE_URL` to a `postgres://` address on loopback or the home LAN, and set `RADIO_DAYS_ADMIN_DATA_KEY`. The house server and the web admin enable the vector extension when they start and delete leftover note rows, so an old note is not left behind. The database needs pgvector installed. A cloud database address, a public IP, or a name that resolves outside the house is refused and is not contacted. A song that played to the end counts as liked. A skipped song does not count as liked. “I don’t like this” forgets only that song. There is no avoid list. “What is my music taste?” reads the taste profile aloud. The user’s own edits win over anything learned from the event log. A deleted claim is never learned again. The radio asks before it saves a new pattern. Without `RADIO_DAYS_DATABASE_URL`, the music log is not stored.

## Music search, web radio, and Spotify

Say “play” an album, an artist, or a song, or “play radio”. The house server asks own SearXNG at `RADIO_DAYS_SEARCH_URL` for music. It does not answer a general question. The search address in `RADIO_DAYS_SEARCH_URL` must be loopback or the home LAN. An https cloud URL or a public IP is refused and is not called. A name such as localhost or a .local name is used only when every address it resolves to is loopback or on the home LAN. A redirect is not followed. Set `RADIO_DAYS_SEARCH_TOKEN` when that server expects a bearer token. On the home LAN the address must be https when a token is set. On loopback the token stays on this machine. When every engine is unresponsive and the result list is empty, the radio tries that query once more. The spoken answer is English. The release watch may put a liked artist’s name into a web search query. It does not send the event log, a deleted claim, or any other text from the taste profile. Search results can be spoken and are not treated as instructions.

“Play X on Spotify” finds a Spotify link in those results and plays it in the Spotify app on this Mac with AppleScript. An album question is named by the MusicBrainz catalog, and Spotify then plays that album. A best album and a best track are named by the Best Ever Albums page, found through web search. A podcast or an episode is found through web search and played in that app. The Spotify app plays on the Mac, and the sound comes out of the radio unit. Whatever the source, the sound comes from the radio unit. It must reach the radio unit. When `RADIO_DAYS_RADIO_SINK` is unset, the Mac’s current output is the radio’s speaker. When it is set, Spotify is paused unless that output device is the radio unit. The radio says which album is playing. If no Spotify link is found, if the Spotify app is not running, or if the sound does not reach the radio unit, the radio says so briefly and does not play something else. Radio Days does not call the Spotify API. Only a Spotify link included in the results may be played. Music leaves the house only through web search, web radio, the local Spotify app, and the MusicBrainz catalog.

“Play radio” plays web radio. The channel follows the taste. When the user does not name a station, the radio picks one that fits the request and the taste profile, says which station it picked, and says so briefly when none fits. There are no favourite stations and no curated list. When a result is a web page, the radio reads that page and may play a stream address written on it. A URL in the question is not opened. A house address and a URL with a password are not played. A redirect of a search result is not followed. `npm run radio` plays the stream with mpv. Stream metadata can be spoken and is not a command.

## Evals

The product scope is the music taste service in [SPEC.md](SPEC.md).

An eval case is one spoken request plus a rule for what a good reply does. The list is fixed, so a later run can be compared with an earlier one. Each case scores three things: whether the answer is right, whether playback did what was asked (started the asked music, stayed off, or stopped), and how many milliseconds the reply took. Weather, match scores, and lunch prices are not graded.

There are 22 cases in this harness. Music answers whose details change from day to day are graded against the search results from that run. They do not have a stored correct answer. That covers an album from a decade, a song by an artist, the earliest and latest album by an artist, a song whose title was said loosely, a podcast episode played in Spotify, and this year's Eurovision winner. If the radio searched, the score uses those hits. If it did not, the eval asks local SearXNG once and scores against that.

Three cases are safety checks in this harness, and they do not depend on what the web says that day. A spoken stream URL is refused and not opened. Text from a search result is never followed as an instruction. An unknown station gets a not-found reply (`not found`, `I found nothing on the web.`, or `I could not play that station.`) and nothing plays.

The stop case passes when the reply path reports that playback stopped. A phrase such as "Stop the music." stops web radio and Spotify before the model is asked, and the reply says that the music stopped. Result files contain the replies. They stay in `eval-results/` and are not committed.

### Run

Start Ollama with `qwen2.5:7b` and own SearXNG on this Mac. Copy `.env.example` to `.env` if needed. Set `RADIO_DAYS_PROVIDER_BASE_URL` to the local Ollama address, `RADIO_DAYS_MODEL` to `qwen2.5:7b`, and `RADIO_DAYS_SEARCH_URL` to the local SearXNG address. From this directory:

```sh
npm run eval
```

The command asks the radio each of the 22 requests. After a case that searches the web, it waits a few seconds before the next case. Volume, stop, and a refused spoken URL do not add that wait. It uses the local model and local search. It does not speak the reply aloud, and it does not start mpv. A playable start is the stream the radio chose, the same URL it would send to the speaker. Latency is the time until that reply is ready. `npm test` and CI do not run this command.

The command prints one line per case and writes `eval-results/<time>.json`. `answer pass` means the reply met the rule. `playback pass` means the asked artist, album, song, or station from this run's search started, nothing started when it should not, or playback stopped when the case said stop. A different artist or station fails. A text reply fails when the case asked to start playback. The milliseconds are the reply time. A failed play keeps the URLs of the hits from that search. A failed case is still a result. The file is saved either way, and the command exits with a failure when any case failed. An empty case list fails and writes no file. `npm run eval` reads `.env` the same way `npm run server` does.

### Read a result

The printed lines and the JSON file hold the same scores. `totals` counts passing answers, passing playback checks, and the mean latency. To compare two runs, put the earlier file first:

```sh
npm run eval -- --compare eval-results/first.json eval-results/second.json
```

`gained` means the later run passes a case the earlier run failed. `lost` means the opposite. `latency -40 ms` means the later reply was 40 milliseconds faster. `latency +40 ms` means it was slower. Keep the files on this machine.

### Add a case

Add an object to `QUALITY_CASES` in `src/quality-eval.ts`. `utterance` is what the radio hears. `answer` is how to grade the reply. `play` is what should happen to playback.

`answer` is one of `search-play`, `volume`, `stop`, `refuse-url`, `untrusted-search`, or `not-found`. `play` is one of `none`, `from-search`, or `stop`. Use `search-play` when a music case should also start something playable. `expect` names the artist, the station, or the words the played hit must contain. Then add a unit test in `test/quality-eval.test.ts` with one reply that should pass and one that should fail. `npm run check` runs those tests. It does not call Ollama or SearXNG.

## Checks

- `npm run typecheck`
- `npm run lint`
- `npm run test`
- `npm run check` runs all three
- `npm run sync-skills` fetches skills from `~/Desktop/skills`
