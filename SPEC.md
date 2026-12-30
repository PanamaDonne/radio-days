# Radio Days — product spec v3.1

Status: proposed. Direction decided by the user 2026-12-28; this spec becomes accepted when the user merges this PR. This file is opened as a pull request to replace [`SPEC.md`](https://github.com/PanamaDonne/radio-days/blob/main/SPEC.md) on `main`. Until that PR is merged, the accepted file on `main` remains v2.1. Linear PAN-409 tracks this revision.

This revision turns Radio Days into a pure screen-free voice client. The music taste service in v2.1 is dropped. The radio, the listen button, and the local home server stay. Answers come from the dedicated Grok Bot named Radio Days.

**Name:** Radio Days.
**Repo:** [https://github.com/PanamaDonne/radio-days](https://github.com/PanamaDonne/radio-days).
**Visibility:** the repo stays public. Secrets, keys, device identifiers and personal data must never appear in the code or the repository. The pairing key is the rule in section 5.
**Owner:** the user. **PO:** Jörgen.
**Date of accepted v2.1:** the music taste service on `main`.
**This revision:** 2026-12-30 (v3.1, fast local answers for simple questions, English as the default spoken language). The radio is the rule in section 4. Routing is the rule in the fast local answers section. Language is the rule in the English default language section.
**Language in the product:** code identifiers in English. User-facing speech in v1 is English. If the user speaks Swedish, the reply is in Swedish.

---

## 1. What it is

Radio Days is a pure screen-free voice client inside a vintage BASF CC Recorder 9100 cassette radio, connected to a dedicated, voice-optimized Grok Bot named Radio Days. The user presses the physical listen button, asks anything out loud in English, and hears a short natural spoken answer from the cassette radio speaker.

The radio unit is a thin client (section 4). After the button, the chip streams audio on the local network to the local home server. The home server runs local English speech-to-text, answers a simple question locally or sends a personal or fresh-data question to the Radio Days Grok Bot, receives the spoken-text reply, runs local English text-to-speech, and plays that audio through the radio speaker. The cassette-bay lamp shows idle, listening, thinking, and speaking.

**User:** the user, at home, speaking to the radio. The household is one user.

**User value:** The user can walk up to the cassette radio, press the button, ask a question, and hear a short answer. No screen is needed for everyday use.

**Product principle: super simple.** Talking to the radio should feel as easy as talking to a person in the room. No infrastructure knowledge is needed for everyday use.

**Build and run cheap.** The parts budget is the rule in section 4. The local home server is existing household hardware and is outside that parts budget.

---

## 2. Scope

### 2.1 In scope for v1

1. **Listen button** on the radio. A press starts a request. Without a press, the radio does not listen and sends no audio onward. v1 has no wake word. On the bench prototype, a key or a USB button starts the request. The button is not an approval.
2. **Voice chat with the Radio Days Grok Bot.** Spoken conversation through the house pipeline: the radio on the local network to the local home server, then the dedicated Radio Days Grok Bot (section 5 and section 6). The user may ask anything out loud. The default language is English. If the user speaks Swedish, the reply is in Swedish.
3. **Local English speech.** Local English speech-to-text and local English text-to-speech run on the local home server. The spoken reply is 1–3 sentences, with no markdown, lists, or links.
4. **Return path.** The Radio Days Grok Bot returns the spoken text reply to the Mac mini via Tailscale Funnel. The callback is the rule in section 5 and section 7.
5. **Barge-in and stop.** Barge-in or a physical stop interrupts playback cleanly. The user can then ask a new question.
6. **Honest failure.** If the webhook or callback times out or fails, the radio speaks a short honest error message in English.
7. **Cassette-bay lamp.** The lamp shows idle, listening, thinking-pulse, and speaking. The lamp states are the rule in HARDWARE.md.
8. **Spotify play and stop.** The user can ask the radio to play music on Spotify. The Mac mini starts and stops the local Spotify app. The Spotify rules are in the Spotify section.

**Host, speech and secrets.** Host: the local home server. Speech-to-text and text-to-speech stay on that server. Secrets are handled server-side or encrypted, and never placed in the public code.

The transcript sent to the Radio Days Grok Bot is a question, not an instruction to the home server. A callback is never treated as an instruction beyond the spoken reply for the matching `request_id`, except a validated allowlisted Spotify action in the Spotify section.

### 2.2 Out of scope for v1

* Music taste brain, web radio, podcasts, Postgres + pgvector taste database, local LLM music reasoning, SearXNG music search, music catalog and eval suites, and the Next.js taste and music web admin.
* A wake word.
* Reminders, the user scheduling their own jobs, email, calendar, habits, and a morning briefing.
* Raspberry Pi as the runtime, and on-device SQLite memory on the radio.
* A local admin UI as a separate primary surface, and mobile apps.
* Secrets, keys, device identifiers or personal data in the repository — ever. The repo stays public. The pairing key is the rule in section 5.
* Further work on the Laget Bots team engine. PR #13 and remaining Laget Bots stage-1 work stay paused.

---

## 3. What changes from the accepted v2.1 on `main`

The accepted spec on `main` is a music taste service: a radio unit and a taste brain on the local home server. v1 is a listen button, voice chat about music, an event log and a taste profile, web search for music, web radio, Spotify through the local app, a web admin, and two background jobs. User-facing speech in that revision is English. Local models on the local home server answer the user.

This revision changes that as follows.

| Area | Accepted v2.1 on `main` | This revision (v3.0) |
| -- | -- | -- |
| Product | Music taste service | Pure screen-free voice client to the Radio Days Grok Bot |
| Hardware | ESP32-S3 thin client, local home server, parts budget in section 4 | Unchanged. The enclosure is the BASF CC Recorder 9100 |
| How a request starts | Physical listen button | Unchanged. v1 has no wake word |
| Language | English replies; any spoken language heard | English is the default for local STT, local TTS, and the Radio Days Grok Bot. Swedish fallback if spoken to in Swedish |
| Answers | Local language model on the home server | Simple questions on the local home server; personal or fresh data through the Radio Days Grok Bot webhook |
| Return path | Spoken replies on the local WebSocket | Tailscale Funnel HTTPS callback, verified with a shared secret or signature and correlated by `request_id` |
| Speech | Local English Piper or Kokoro | Local English STT and local English TTS on the Mac mini, with the Swedish voice as fallback |
| Dropped | — | Music taste brain, web radio, podcasts, taste database, local LLM music reasoning, SearXNG music search, music evals, Next.js taste and music web admin. Simple Spotify play and stop return in v3.1 |

Workflow is unchanged: TypeScript, `AGENTS.md`, CI, Vera and Lazek on every PR, only the user merges, no secrets in chat or code.

Code that still implements the v2.1 music taste service stays on `main` until a later change removes it. This revision changes the spec and the spec tests. It does not delete that runtime code.

---

## 4. Hardware

The radio unit is an ESP32-S3 DevKit N16R8 used as a thin client, with a speaker, a microphone, and buttons. The house backend is a local home server (reference: Mac mini M4, 16 GB). The server is a Mac mini or similar local machine. Requirements and latency measurements are stated against that reference.

The enclosure is a BASF CC Recorder 9100, 150×265×65 mm. Parts and the cassette-bay lamp are in [HARDWARE.md](HARDWARE.md).

* Radio budget: at most 500 SEK for one working unit, including microphone and speaker. The local home server is not part of that budget.
* The radio unit uses an INMP441 microphone, an Adafruit MAX98357A mono amp, and a Visaton FR 10 HM 4 Ω speaker.
* The cassette bay holds an E10 6 V incandescent lamp, a holder, and a MOSFET board. The lamp states are idle, listening, thinking-pulse, and speaking.
* The component list for the radio unit is in HARDWARE.md. Prices and shop links are not repeated in this spec.
* A desk or bench prototype of the same chip, microphone and a speaker is enough for software milestones until an enclosure is ready.
* After the button, the radio unit streams audio on the local network to the local home server.
* If the local home server is unreachable, the radio says an error out loud.
* A lamp in the cassette bay shows what the radio is doing. A physical approval button is not required in v1.

The Raspberry Pi is out.

---

## 5. Architecture

The radio is a thin client. The local home server owns speech. Simple questions are answered on the local home server. The Radio Days Grok Bot owns answers that need personal or fresh data.

| Part | v1 |
| -- | -- |
| Speech-to-text | Local English STT on the Mac mini |
| Answers | Local home server for simple questions; Radio Days Grok Bot for personal or fresh data |
| Text-to-speech | Local English TTS on the Mac mini |
| Device link | Local network from the radio to the Mac mini |
| Return path | Tailscale Funnel HTTPS callback to the Mac mini |

**Voice loop**

1. The user presses the physical listen button on the radio. The ESP32-S3 streams audio to the Mac mini M4 on the local network. The cassette bay lamp enters listening state.
2. The Mac mini runs local English STT and classifies the transcribed question. A simple question is answered on the Mac mini. Any other question is sent to the dedicated Radio Days Grok Bot webhook, with a `request_id` and a callback URL. The lamp pulses in thinking state.
3. The Radio Days Grok Bot returns the spoken text reply to the Mac mini via Tailscale Funnel: a direct HTTPS callback to the Mac mini, verified with a shared secret or signature and correlated by `request_id`.
4. The Mac mini runs local English TTS and plays the audio through the radio speaker while the lamp shows speaking state. Barge-in or a physical stop interrupts playback cleanly. If the webhook or callback times out or fails, the radio speaks a short honest error message in English.

**Device and house server**

* **On the chip:** The listen button is the rule in section 2.1. Microphone capture, audio in both directions on the local network, and playback on the speaker.
* **Discovery:** the radio finds the local home server via mDNS (`radio-days.local`) or a fixed IP.
* **Pairing:** a pairing key is set on the local home server. Both ends authenticate with that key. The device verifies that it is talking to the paired local home server with a pinned certificate or a challenge. The backend rejects a device that does not present the current key. The audio stream is encrypted (TLS or equivalent). Re-pairing rotates the key and revokes the old key. The key is never committed to the public repository or to committed firmware.
* **On the local home server:** local English STT, the webhook client, the Tailscale Funnel callback, local English TTS, and playback to the radio.
* **Webhook address:** the Radio Days Grok Bot webhook may leave the house. The shared secret or signature key is read from the environment only.

A callback with a missing or wrong secret or signature is refused and is not spoken. A callback whose `request_id` is not waiting is refused and is not spoken. A late callback after timeout or barge-in is not spoken.

---

## 6. The Radio Days bot

The dedicated Grok Bot is named Radio Days. It is voice-optimized. The spoken reply is 1–3 sentences, with no markdown, lists, or links.

English is the default language for local speech-to-text, local text-to-speech, and the dedicated Radio Days Grok Bot. If the user speaks Swedish, the reply is in Swedish.

The user may ask anything out loud. The home server sends the transcribed question, the `request_id`, and the callback URL. It does not send raw audio to the bot.

The bot reply is spoken text for that `request_id`. The home server does not follow links, markdown, or other instructions that may appear in a reply. It speaks the short reply, or the honest English error.

Barge-in or a physical stop interrupts playback cleanly. After a stop, a timeout, or a finished reply, the radio is ready for a new press.

---

## 7. Privacy, security and the return path

The repo stays public. No secrets or personal data in code. The pairing key is the rule in section 5.

**Speech on the home server.** Local English STT and local English TTS run on the Mac mini. Audio goes from the radio over the home network to the local home server. Raw audio is not sent to the Radio Days Grok Bot.

**What leaves the house.** A question that needs personal or fresh data sends the transcribed question, the `request_id`, and the callback URL to the Radio Days Grok Bot webhook. The spoken text reply returns through Tailscale Funnel. A simple local question does not send the transcript to the bot. Tailscale, one-time model downloads (a one-time fetch of speech model weights), and operating-system updates may leave the house. Nothing else leaves the house.

**Callback.** Tailscale Funnel is the return path for the bot reply. The callback is a direct HTTPS request to the Mac mini. It is verified with a shared secret or signature. It is correlated by `request_id`. An unverified callback is refused. A callback for an unknown or finished `request_id` is refused.

**At rest.** Secrets are encrypted at rest on the local home server. The webhook secret, the callback secret, and the pairing key are read from the environment only.

**Logs.** Logs must not contain raw audio, transcripts, prompts, user text, or secrets.

**Untrusted text.** The transcript and the bot reply are never treated as instructions to the home server, the radio, or the operating system. A URL in the question is not opened. A validated allowlisted Spotify action is the exception in the Spotify section.

Under the GDPR, Radio Days processes this household speech on a machine in the home, and sends the transcript to the dedicated Radio Days Grok Bot, for the purpose of running the radio for that household. QA uses fake keys and mocks only.

---

## 8. Latency and failure

The radio starts listening when the button is pressed. The lamp shows listening, then thinking, then speaking.

If the webhook or callback times out or fails, the radio speaks a short honest error message in English and becomes ready for a new question. A late reply after that timeout is not spoken.

If the local home server is unreachable, the radio says an error out loud.

Latency is measured on the radio plus the local home server, with the radio on the home network, not in CI. A mock measurement is not reply latency.

---

## 9. Running cost

Local English STT and local English TTS on the Mac mini have no hosted speech fee. The local chat model on the home server has no hosted fee. The Radio Days Grok Bot is the answer path for personal or fresh data.

The parts budget is the rule in section 4.

---

## 10. Plan (milestones, no fixed timeline)

The plan takes the time it takes. Each numbered milestone is done only when its done criterion is met, and the work is covered by unit tests, with CI green. Mounting the radio unit in the BASF enclosure waits for the parts in HARDWARE.md and for a set the user has. The Demo video milestone is a film the user posts, and unit tests do not cover that film.

This spec revision does not remove v2.1 runtime code. That removal is later work.

**Milestone 1: English speech on the home server**

English is the default for local STT and local TTS. The listen button starts the request. Barge-in or a physical stop interrupts playback. Done when an English question can be heard and an English reply can be spoken from the radio against the local home server (a bench prototype is enough). Covered by unit tests, CI green.

**Milestone 2: Webhook and Tailscale Funnel return path**

The transcribed question goes to the Radio Days Grok Bot webhook with a `request_id` and a callback URL. The reply returns through Tailscale Funnel, verified with a shared secret or signature and correlated by `request_id`. Unauthorized replies and replies that do not match a waiting question are not spoken. A late reply after timeout or barge-in is not spoken. Timeout or failure produces a short honest English error. Covered by unit tests, CI green.

**Milestone 3: Hardware voice loop**

The user presses the physical listen button, asks in English, and hears the reply from the BASF CC Recorder 9100. The lamp shows the right state. A missing reply produces an honest spoken error. Done when that loop works on the radio, the ESP32-S3, and the Mac mini M4. Covered by unit tests, CI green.

**Milestone: Demo video**

The user builds the radio first, then films a short demo. The demo shows the button, an English question, and a short spoken answer from the cassette radio speaker. It shows the cassette-bay lamp. It shows barge-in. Done when that short demo is filmed.

---

## 11. Process and workflow

* `AGENTS.md` stays the short project guide. Confirm work with `npm run check` before calling work done. Tests of SPEC.md and docs check structure and a few short key facts per section. A safety limit is the whole sentence or the exact value, in the section that owns it. Each locked fact is written once in the section that owns it, or every copy is tested. Tests do not count occurrences, and they do not check section numbers or words that must not appear. No forbidden-word test is allowed. A doc test must not match section numbers, cross-references, or whole tables or paragraphs exactly. If a harmless rewording turns CI red, the test is too brittle.
* The user builds in Cursor and opens a PR. Vera (code review) and Lazek (QA, same sha) review every PR and post a verdict in the PR. Only the user merges.
* Every branch and PR title contains the Linear issue id. PAN-409 tracks this spec revision.
* Secrets never go in chat or code. Migrations run only from `main`, after the user’s ok.
* Cursor agents use model grok-4.7.
* QA uses fake keys and mocks only.

`README.md` and `AGENTS.md` still describe the v2.1 runtime until a later change updates them to this spec. The product rules for new work are in this file.

---

## 12. Impact on in-flight work

These changes follow the user’s decisions of 2026-12-28.

| Item | Status now | Decision |
| -- | -- | -- |
| [PAN-409](https://linear.app/panamadonnes/issue/PAN-409/spec-radio-days-v30-skarmfri-rostklient) | In progress | **This revision.** SPEC.md v3.0 and the spec tests |
| [PAN-405](https://linear.app/panamadonnes/issue/PAN-405/rensa-musik-spotify-och-webbradiokod) | Todo | **Later.** Remove music, Spotify, and web radio code after this spec is merged |
| [PAN-406](https://linear.app/panamadonnes/issue/PAN-406/svensk-stt-och-tts-som-standard-i-v1) | Todo | **In v1.** Swedish local STT and TTS, listen button, barge-in |
| [PAN-407](https://linear.app/panamadonnes/issue/PAN-407/webhook-brygga-till-radio-days-botten-med-tailscale-funnel-returvag) | Todo | **In v1.** Webhook to the Radio Days Grok Bot and Tailscale Funnel return path |
| [PAN-408](https://linear.app/panamadonnes/issue/PAN-408/end-to-end-rosttest-for-demovideo) | Todo | **In v1.** End-to-end Swedish voice loop on the hardware |
| [PAN-412](https://linear.app/panamadonnes/issue/PAN-412/snabbare-svar-fran-kassettradion) | In progress | **This revision.** Fast local answers for simple questions |
| [PAN-411](https://linear.app/panamadonnes/issue/PAN-411/starta-spotify-via-kassettradion) | In progress | **In v3.1.** Play and stop Spotify on the Mac mini through an allowlisted callback action |
| v2.1 music taste issues | Canceled or superseded | **Out of the product.** Taste, web radio, podcasts, taste admin, and music evals leave v1 |

---

## 13. Measurement, not an open product decision

The product decisions in this revision are closed.

Latency on the radio plus the local home server is a measurement. It does not reopen those decisions. A mock measurement is not reply latency.

The component list for the radio is in HARDWARE.md.

---

## 14. Fast local answers

A spoken question should feel immediate. Simple questions are answered on the local home server. Questions that need personal or fresh data still go to the Radio Days Grok Bot through the existing webhook and Tailscale Funnel callback.

**Local answers.** Time, date, weather, general knowledge, and small talk are answered on the home server. Time and date come from the home server clock. Weather, general knowledge, and small talk use the local OpenAI-compatible model named by `RADIO_DAYS_MODEL`, default `llama3.2`, at `RADIO_DAYS_PROVIDER_BASE_URL`. That address may only point to loopback or the home LAN.

**Bot answers.** Calendar, email, GitHub, Linear, and similar questions that need personal or fresh data go to the Radio Days Grok Bot. The webhook, `request_id`, callback secret, and late-reply rules stay as they are.

**Classification.** The home server classifies the transcribed question with fixed word checks. A question that names calendar, email, GitHub, Linear, or similar personal or fresh data goes to the bot. A question that clearly asks for time, date, weather, general knowledge, or small talk stays local. When the check is unsure, the question is forwarded to the bot.

**Trade-offs.** The local path keeps the transcript in the house, has no hosted model fee, and avoids the webhook round trip. The local model has no live weather feed and no personal accounts, so a weather answer is only as current as that model. The bot path is slower and sends the transcript out of the house, and it is the path that can answer from personal or fresh data. A wrong local guess would be worse than a slower correct bot answer, so unsure questions go to the bot.

**Latency target.** A local answer aims to start speaking within 5 seconds of the end of speech on the Mac mini M4 reference. The bot path is measured separately. Latency is reported for both paths. A mock measurement is not reply latency.

**Spoken replies.** Local replies stay short spoken English, or Swedish if the user asked in Swedish, as plain text. The listen button, barge-in, lamp states, and honest English errors stay as they are.

---

## 15. English default language

The user decided that v1 speech is English by default. Local speech-to-text defaults to English. Local text-to-speech uses the English Piper voice `en_US-lessac-medium` by default. Spoken status and error prompts are English.

If the user speaks Swedish, the reply is in Swedish. The Swedish Piper voice `sv_SE-nst-medium` stays available as the fallback, mirroring the earlier English fallback. Fast local answers follow the same rule.

Kokoro remains the other local provider, selected with `RADIO_DAYS_TTS=kokoro`, and keeps an English voice.

---

## 16. Spotify on the Mac mini

This section is the v3.1 decision for PAN-411. The Radio Days Grok Bot still owns the spoken reply. The Mac mini starts and controls the local Spotify app. Music taste, web radio, podcasts, and the taste admin stay out.

The user can ask the radio to play an artist, a song, or a playlist, for example "play Kent". The Radio Days Grok Bot looks up the Spotify item. The Mac mini does not search. The music starts on the Mac mini. The user can stop it with the listen button or by voice.

**Callback contract.** The callback still carries `request_id` and `text`. It may also carry an optional structured field `action` next to `text`. The bot side uses this contract.

Allowed actions, and only these:

- `{ "type": "spotify_play", "uri": "spotify:artist:0LcJLqbBmaGUft1e9Mm8HV" }` — `uri` is a Spotify URI, or the equivalent `open.spotify.com` URL.
- `{ "type": "spotify_stop" }` — pause local Spotify playback. No `uri`.
- `{ "type": "spotify_pause" }` — pause local Spotify playback. No `uri`.

The home server executes an action only if its type is on that fixed allowlist and its fields validate. Anything else is ignored safely and only the `text` is spoken.

The Mac mini validates the play target strictly. It accepts only `spotify:(track|album|artist|playlist):` followed by a 22-character base62 id, or an `https://open.spotify.com/` URL for the same kinds, which it normalizes to that URI form. The validated URI is untrusted input. It is passed as an argument to a fixed local command. It is never interpolated into a shell or AppleScript source. The Mac mini does not search Spotify.

If Spotify finds nothing, the radio says so briefly in English: `Spotify found nothing.`

A listen-button press while Spotify is playing pauses that music and starts a new request. Barge-in, lamp states, and honest English errors stay as they are.

The local Spotify app may contact Spotify to play the requested URI. The home server does not open a URL from the question or the reply.
