# Radio Days

Radio Days is a voice agent in an old cassette player. An ESP32-S3 talks to a local home server. The spec is [SPEC.md](SPEC.md) (v2.1). v1 is English.

The radio learns the user’s habits and may act on them on its own. Habit data stays on the local home server. The user can turn that autonomy off, and can correct or delete a habit. A goal that takes several steps is planned on the home server. A tool that affects the outside world runs only after a spoken yes. Which tools are on is set in the web admin. Details are in [SPEC.md](SPEC.md).

The Laget Bots team engine is shut down. The repo keeps TypeScript, CI, secret scanning, the licence, and skill sync.

## Milestone 1

The code follows spec v2.1. The radio is an ESP32-S3 thin client, and the house backend is a local home server (reference: Mac mini M4). v1 talks only to models on that server. No speech or conversation leaves the home, and nothing in v1 costs per call.

`npm run radio` listens for “Kör Radio” and answers. The audio device is `audioDevice` in `radio-days.config.json`. Chat goes to a local model server. Set the address with `RADIO_DAYS_PROVIDER_BASE_URL`. It must be loopback or the home LAN, for example `http://127.0.0.1:11434/v1`. An https cloud URL or a public IP is refused and is not called. Choose the model with `RADIO_DAYS_MODEL`. An optional key in `RADIO_DAYS_API_KEY` is sent there, as a bearer token, only when the address is local.

Local speech-to-text is KB-Whisper base (`KBLab/kb-whisper-base`). The voice is Piper `sv_SE-nst-medium` and stays loaded between replies. Install the packages with `pip install -r requirements.txt`. The first run downloads the model weights into `models/`. The voice file `models/sv_SE-nst-medium.onnx` must be in place. The tests use mocks and do not call the models.

After “Kör Radio” the radio waits at most ten seconds and sends at most one utterance to the model. After those ten seconds, or after a failed turn, the wake phrase is required again. Text with no letter after the wake phrase, such as “kör radio 2”, “-”, or “0”, is not sent. Silence is not sent to speech recognition. An utterance ends at the first quiet stretch after about one second, and at the latest after fifteen seconds, with an rms threshold of 500. A command in the same breath is not cut at two seconds. That threshold may need a change after a real trial, because a short pause can cut the sentence. Speech recognition that hears the wake phrase slightly wrong, such as “Kör radig”, still counts. “Kör, radio!” does too. “Kör radion”, “Kör radios”, “Kör radiot”, “Kör radie”, “kör radio-appen”, and “kör radi0” do not. Audio the radio itself is playing is not sent to speech recognition. The token cap applies to the open conversation and resets when the radio returns to idle. After a reply has been spoken, the milliseconds are written alone on standard error.

`sh scripts/precheck-container.sh` downloads KB-Whisper base and the Piper voice if they are missing, checks the voice file sha256, and measures inside a limit of 4 CPUs and 2 GB. The script does not change the parent cgroup controls. A limit of its own is used only when cpu and memory are already enabled there. The measurement reads the recorded utterance `test/fixtures/utterance-16k-s16le.pcm`, runs speech recognition and the voice locally with no network, requires that the transcript wakes, and does not call the chat model. `latencyMs` is the time from the end of speech until the reply audio exists (`latencyKind` is `model`). It is a rough pre-check. It is not the 3 second measurement. That is made against the local home server, with the radio on the home network. If the limit cannot be set, that is written on standard error.

Requires Node 24.

## Checks

- `npm run typecheck`
- `npm run lint`
- `npm run test`
- `npm run check` runs all three
- `npm run sync-skills` fetches skills from `~/Desktop/skills`
