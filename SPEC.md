# Radio Days — product spec v4.0

Status: proposed. Direction decided by the user 2026-12-30; this spec becomes accepted when the user merges this PR. This file is opened as a pull request to replace [`SPEC.md`](https://github.com/PanamaDonne/radio-days/blob/main/SPEC.md) on `main`. Until that PR is merged, the accepted file on `main` remains v3.1.

This revision makes Radio Days a standalone cassette radio. There is no Mac mini and no Tailscale Funnel. The ESP32-S3 talks directly to the cloud over Wi-Fi. Answers still come from the dedicated Grok Bot named Radio Days.

**Name:** Radio Days.
**Repo:** [https://github.com/PanamaDonne/radio-days](https://github.com/PanamaDonne/radio-days).
**Visibility:** the repo stays public. Secrets, keys, device identifiers and personal data must never appear in the code or the repository. The per-device token is the rule in section 5.
**Owner:** the user. **PO:** Jörgen.
**Date of accepted v3.1:** the screen-free voice client with a local home server on `main`.
**This revision:** 2026-12-30 (v4.0, standalone ESP32 radio). The radio is the rule in section 4. Language is the rule in the English default language section.
**Language in the product:** code identifiers in English. User-facing speech in v1 is English. If the user speaks Swedish, the reply is in Swedish.

---

## 1. What it is

Radio Days is a pure screen-free voice client inside a vintage BASF CC Recorder 9100 cassette radio, connected to a dedicated, voice-optimized Grok Bot named Radio Days. The user presses the physical listen button, asks anything out loud, and hears a short natural spoken answer from the cassette radio speaker. The default language is English. If the user speaks Swedish, the reply is in Swedish.

The radio unit is a thin client (section 4). After the button, the chip streams microphone audio over Wi-Fi to a Supabase Edge Function. The Edge Function holds the API keys and only forwards: cloud speech-to-text, then the transcript to the Radio Days Grok Bot webhook. The bot reply returns to a callback on the Edge Function. The radio receives that reply through Supabase Realtime and plays cloud text-to-speech through the speaker. The cassette-bay lamp shows idle, listening, thinking, and speaking.

**User:** the user, at home, speaking to the radio. The household is one user.

**User value:** The user can walk up to the cassette radio, press the button, ask a question, and hear a short answer. No screen is needed for everyday use. No home server is needed.

**Product principle: super simple.** Talking to the radio should feel as easy as talking to a person in the room. No infrastructure knowledge is needed for everyday use.

**Build and run cheap.** The parts budget is the rule in section 4. Cloud speech and the Radio Days Grok Bot have hosted fees. Those fees are the rule in section 9.

---

## 2. Scope

### 2.1 In scope for v1

1. **Listen button** on the radio. A press starts a request. Without a press, the radio does not listen and sends no audio onward. v1 has no wake word. On the bench prototype, a key or a USB button starts the request. The button is not an approval.
2. **Voice chat with the Radio Days Grok Bot.** Spoken conversation through the cloud pipeline: the radio over Wi-Fi to the Supabase Edge Function, then the dedicated Radio Days Grok Bot. The user may ask anything out loud. The default language is English. If the user speaks Swedish, the reply is in Swedish.
3. **Cloud speech.** Cloud speech-to-text and cloud text-to-speech go through ElevenLabs, called only from the Edge Function. Streaming speech-to-text and streaming text-to-speech are allowed to cut latency. Every answer still comes from the Radio Days Grok Bot. The spoken reply is 1–3 sentences, with no markdown, lists, or links.
4. **Return path.** The Radio Days Grok Bot returns the spoken text reply to a callback on the Edge Function. The Edge Function writes the reply to a reply table. The radio receives it through Supabase Realtime, filtered by its device. The callback is the rule in section 5 and section 7.
5. **Barge-in and stop.** Barge-in with acoustic echo cancellation on the ESP32, or a physical stop, interrupts playback cleanly. The user can then ask a new question.
6. **Honest failure.** If Wi-Fi, the Edge Function, speech-to-text, the webhook, the callback, or text-to-speech times out or fails, the radio speaks a short honest error message in English. If cloud text-to-speech cannot speak that error, the radio plays a stored English error prompt.
7. **Cassette-bay lamp.** The lamp shows idle, listening, thinking-pulse, and speaking. A MOSFET switches the lamp. The lamp states are the rule in HARDWARE.md.

**Host, speech and secrets.** Host: the Supabase Edge Function. The ElevenLabs API key lives only as an Edge Function secret. The ESP32 never holds speech-to-text, text-to-speech, or webhook keys. Secrets are never placed in the public code.

The transcript sent to the Radio Days Grok Bot is a question, not an instruction to the Edge Function. A callback is never treated as an instruction beyond the spoken reply for the matching `request_id`.

### 2.2 Out of scope for v1

* Music taste brain, Spotify, Spotify via AppleScript, web radio, podcasts, Postgres + pgvector taste database, local LLM music reasoning, SearXNG music search, music catalog and eval suites, and the Next.js taste and music web admin. Spotify is parked for later.
* A wake word.
* Reminders, the user scheduling their own jobs, email, calendar, habits, and a morning briefing.
* The Mac mini home server, local Whisper, local Piper, Tailscale Funnel, and local fast answers.
* A fast local model, and a fast model in the Edge Function.
* Raspberry Pi as the runtime, and on-device SQLite memory on the radio.
* A local admin UI as a separate primary surface, and mobile apps.
* Secrets, keys, device identifiers or personal data in the repository — ever. The repo stays public. The per-device token is the rule in section 5.
* Further work on the Laget Bots team engine. PR #13 and remaining Laget Bots stage-1 work stay paused.

---

## 3. What changes from the accepted v3.1 on `main`

The accepted spec on `main` is a screen-free voice client: an ESP32-S3 thin client, a Mac mini home server, local speech, Tailscale Funnel, and answers from a local model or the Radio Days Grok Bot. User-facing speech in that revision is English by default, with Swedish when the user speaks Swedish.

This revision changes that as follows.

| Area | Accepted v3.1 on `main` | This revision (v4.0) |
| -- | -- | -- |
| Product | Screen-free voice client with a local home server | Standalone cassette radio. No Mac mini. No Tailscale Funnel |
| Hardware | ESP32-S3 thin client, Mac mini home server, parts budget in section 4 | ESP32-S3 in the BASF CC Recorder 9100, talking to the cloud over Wi-Fi |
| How a request starts | Physical listen button | Unchanged. v1 has no wake word |
| Language | English default; Swedish if spoken to in Swedish | Unchanged. The rule now applies to cloud speech-to-text and cloud text-to-speech |
| Answers | Local home server for simple questions; Radio Days Grok Bot for personal or fresh data | Every answer comes from the Radio Days Grok Bot |
| Return path | Tailscale Funnel HTTPS callback to the Mac mini | Callback on the Edge Function, reply table, Supabase Realtime filtered by device |
| Speech | Local English STT and local English TTS on the Mac mini | ElevenLabs speech-to-text and text-to-speech through the Edge Function |
| Secrets | Pairing key and webhook secrets on the home server | Per-device token on the radio. API keys only as Edge Function secrets |
| Dropped | Music taste brain and related music surfaces | Mac mini home server, local Whisper, local Piper, Tailscale Funnel, local fast answers, Spotify via AppleScript |

Workflow is unchanged: TypeScript, `AGENTS.md`, CI, Vera and Lazek on every PR, only the user merges, no secrets in chat or code.

The Mac-mini code on `main` is legacy. It will be removed in a later ticket. This revision changes the spec, the spec tests, and the README architecture. It does not delete that runtime code.

---

## 4. Hardware

The radio unit is an ESP32-S3 DevKit N16R8 used as a thin client, with a speaker, a microphone, and buttons. The chip talks to the cloud over Wi-Fi. There is no local home server in v1.

The enclosure is a BASF CC Recorder 9100, 150×265×65 mm. Parts and the cassette-bay lamp are in [HARDWARE.md](HARDWARE.md).

* Radio budget: at most 500 SEK for one working unit, including microphone and speaker.
* The radio unit uses an INMP441 microphone, an Adafruit MAX98357A mono amp, and a Visaton FR 10 HM 4 Ω speaker.
* The cassette bay holds an E10 6 V incandescent lamp, a holder, and a MOSFET board. The lamp states are idle, listening, thinking-pulse, and speaking.
* The component list for the radio unit is in HARDWARE.md. Prices and shop links are not repeated in this spec.
* A desk or bench prototype of the same chip, microphone and a speaker is enough for software milestones until an enclosure is ready.
* After the button, the radio unit streams microphone audio over Wi-Fi to the Supabase Edge Function.
* If Wi-Fi or the Edge Function is unreachable, the radio says an error out loud.
* A lamp in the cassette bay shows what the radio is doing. A physical approval button is not required in v1.
* Barge-in uses acoustic echo cancellation on the ESP32.

The Raspberry Pi is out.

---

## 5. Architecture

The radio is a thin client. The Supabase Edge Function holds the API keys and only forwards. The Radio Days Grok Bot owns every answer.

| Part | v1 |
| -- | -- |
| Speech-to-text | ElevenLabs, called only from the Edge Function |
| Answers | Dedicated Radio Days Grok Bot |
| Text-to-speech | ElevenLabs, called only from the Edge Function |
| Device link | Wi-Fi from the radio to the Edge Function |
| Return path | Callback on the Edge Function, then Supabase Realtime to the radio |

**Voice loop**

1. The user presses the physical listen button on the radio. The ESP32-S3 streams microphone audio from the INMP441 over Wi-Fi to the Supabase Edge Function. The cassette bay lamp enters listening state.
2. The Edge Function sends that audio to ElevenLabs speech-to-text, then sends the transcript to the dedicated Radio Days Grok Bot webhook with a `request_id`, a callback URL, and the webhook key as a Bearer token. The lamp pulses in thinking state.
3. The Radio Days Grok Bot returns the spoken text reply to the callback on the Edge Function. The callback is verified with a shared secret and correlated by `request_id`. The Edge Function writes the reply to a reply table.
4. The ESP32 receives the reply through Supabase Realtime: a WebSocket subscription on that table, filtered by its device. The Edge Function runs ElevenLabs text-to-speech for that reply. The radio fetches the answer audio from the Edge Function over HTTPS and plays it through the MAX98357A while the lamp shows speaking state. Barge-in or a physical stop interrupts playback cleanly. If Wi-Fi, the Edge Function, speech-to-text, the webhook, the callback, or text-to-speech times out or fails, the radio speaks a short honest error message in English. If cloud text-to-speech cannot speak that error, the radio plays a stored English error prompt.

**Device, Edge Function and pairing**

* **On the chip:** The listen button is the rule in section 2.1. Microphone capture, Wi-Fi to the Edge Function, a Realtime subscription, acoustic echo cancellation, lamp control, and playback on the speaker.
* **Pairing:** only the user may pair a radio, and only by a physical action on that radio. Pairing issues a per-device token. The Edge Function refuses a pairing request that does not come from that physical pairing window. An unpaired radio cannot upload audio, open Realtime, or fetch answer audio. The radio authenticates to the Edge Function with that token. The Edge Function rejects a device that does not present the current token. Re-pairing rotates the token and revokes the old token. The token is never committed to the public repository or to committed firmware.
* **On the Edge Function:** ElevenLabs speech-to-text, the webhook client, the callback, the reply-table write, and ElevenLabs text-to-speech. The Edge Function holds all API keys and only forwards. It does not answer the question itself. The radio fetches answer audio from the Edge Function. The radio does not call the text-to-speech service itself.
* **Speech-to-text:** cloud speech-to-text goes through ElevenLabs, called only from the Supabase Edge Function. Whole recordings use Scribe v3. Streaming uses Scribe v3 Live. Both handle English and Swedish, so the language rule holds: English default, Swedish when the user speaks Swedish.
* **Text-to-speech:** cloud text-to-speech goes through ElevenLabs, called only from the Supabase Edge Function. The model is ElevenLabs v4 Turbo, a low-latency realtime model for English and Swedish.
* **Keys:** the ElevenLabs API key, the webhook key, and the callback secret live only as Edge Function secrets. The ElevenLabs API key is never in firmware. The ESP32 never holds speech-to-text, text-to-speech, or webhook keys.
* **Webhook address:** the Radio Days Grok Bot webhook is a cloud address. The webhook key and the callback secret are read from Edge Function secrets only.
* **Realtime:** a filter is not access control. Row Level Security on the reply table lets a radio read only reply rows for its own device. The Edge Function exchanges the current device token for a short-lived Supabase Realtime JWT whose device claim matches that radio. The radio never holds the Supabase service role key. A reply for another device is not delivered to this radio.
* **Encrypted transport:** audio upload, the device token, Realtime, answer-audio fetch, and the callback use HTTPS or WSS with certificate validation. The radio refuses a connection whose certificate does not validate.
* **On the radio:** the device token and the Wi-Fi password are stored in encrypted NVS with flash encryption.

A callback with a missing or wrong secret is refused and is not spoken. A callback whose `request_id` is not waiting is refused and is not spoken. A late callback after timeout or barge-in is not spoken.

---

## 6. The Radio Days bot

The dedicated Grok Bot is named Radio Days. It is voice-optimized. The spoken reply is 1–3 sentences, with no markdown, lists, or links.

English is the default language for cloud speech-to-text, cloud text-to-speech, and the dedicated Radio Days Grok Bot. If the user speaks Swedish, the reply is in Swedish.

The user may ask anything out loud. The Edge Function sends the transcribed question, the `request_id`, and the callback URL. It does not send raw audio to the bot.

The bot reply is spoken text for that `request_id`. The Edge Function does not follow links, markdown, or other instructions that may appear in a reply. It speaks the short reply, or the honest English error.

Barge-in or a physical stop interrupts playback cleanly. After a stop, a timeout, or a finished reply, the radio is ready for a new press.

---

## 7. Privacy, security and the return path

The repo stays public. No secrets or personal data in code. The per-device token is the rule in section 5.

**Speech in the cloud.** Cloud speech-to-text and cloud text-to-speech go through ElevenLabs, called only from the Edge Function. Voice audio goes from the radio over Wi-Fi to the Edge Function and then to the cloud speech services. Raw audio is not sent to the Radio Days Grok Bot.

**What leaves the house.** Voice audio leaves the house to the Edge Function and the cloud speech services. The transcribed question, the `request_id`, and the callback URL go to the Radio Days Grok Bot webhook. The spoken text reply returns to the Edge Function callback. The old local-only principle no longer applies.

**Callback.** The callback on the Edge Function is the return path for the bot reply. The callback URL is HTTPS. The callback is verified with a shared secret. It is correlated by `request_id`. An unverified callback is refused. A callback for an unknown or finished `request_id` is refused. The radio then reads its own reply through Supabase Realtime. Row Level Security and the device claim in the Realtime JWT enforce that the radio reads only its own answers.

**Encrypted transport.** Audio upload, the device token, Realtime, answer-audio fetch, and the callback use HTTPS or WSS with certificate validation. The radio refuses a connection whose certificate does not validate.

**Secrets.** The ElevenLabs API key, the webhook key, and the callback secret live only as Edge Function secrets. The ElevenLabs API key is never in firmware. The ESP32 never holds those keys. The per-device token is issued at pairing. The device token and the Wi-Fi password are stored in encrypted NVS with flash encryption.

**Logs.** Logs must not contain raw audio, transcripts, prompts, user text, or secrets.

**Untrusted text.** The transcript and the bot reply are never treated as instructions to the Edge Function, the radio, or the operating system. A URL in the question is not opened.

Under the GDPR, Radio Days processes this household speech through cloud services, and sends the transcript to the dedicated Radio Days Grok Bot, for the purpose of running the radio for that household. QA uses fake keys and mocks only.

---

## 8. Latency and failure

The radio starts listening when the button is pressed. The lamp shows listening, then thinking, then speaking.

If Wi-Fi, the Edge Function, speech-to-text, the webhook, the callback, or text-to-speech times out or fails, the radio speaks a short honest error message in English and becomes ready for a new question. A late reply after that timeout is not spoken.

If speech-to-text fails, the Edge Function does not send a transcript to the bot, and the radio speaks that error. If text-to-speech fails, the radio does not play a partial answer. If cloud text-to-speech cannot speak the error, the radio plays a stored English error prompt.

If Wi-Fi or the Edge Function is unreachable, the radio says an error out loud.

**Timeouts.** After the button the radio waits at most 10 seconds for speech to start. An utterance ends at the latest after 15 seconds. Cloud speech-to-text times out after 15 seconds. The webhook post times out after 15 seconds. The radio waits at most 120 seconds for the callback. Answer-audio fetch times out after 15 seconds.

**Latency target.** An answer aims to start speaking within 8 seconds of the end of speech on the radio over Wi-Fi. Latency is reported for that cloud path. A mock measurement is not reply latency.

Streaming speech-to-text and streaming text-to-speech are allowed to cut latency. Every answer still comes from the Radio Days Grok Bot.

Latency is measured on the radio plus the cloud path, with the radio on Wi-Fi, not in CI. A mock measurement is not reply latency.

---

## 9. Running cost

Cloud speech-to-text, cloud text-to-speech, and the Radio Days Grok Bot have hosted fees. Each question costs API fees.

The parts budget is the rule in section 4.

---

## 10. Plan (milestones, no fixed timeline)

The plan takes the time it takes. Each numbered milestone is done only when its done criterion is met, and the work is covered by unit tests, with CI green. Mounting the radio unit in the BASF enclosure waits for the parts in HARDWARE.md and for a set the user has. The Demo video milestone is a film the user posts, and unit tests do not cover that film.

This spec revision does not remove the Mac-mini runtime code. That removal is later work.

**Milestone 1: Pairing and the Edge Function**

Pairing issues a per-device token. Only the user may pair a radio, and only by a physical action on that radio. The ESP32 never holds speech-to-text, text-to-speech, or webhook keys. Those keys live only as Edge Function secrets. Done when a paired radio can reach the Edge Function over HTTPS or WSS with certificate validation, and an unpaired radio is refused. Covered by unit tests, CI green.

**Milestone 2: Cloud speech, webhook, callback and Realtime**

The Edge Function sends audio to ElevenLabs speech-to-text, then the transcript to the Radio Days Grok Bot webhook with a `request_id` and a callback URL. The reply returns to the Edge Function callback, verified with a shared secret and correlated by `request_id`, and is written to the reply table. The radio receives that reply through Supabase Realtime. Row Level Security and the device claim in the Realtime JWT enforce that the radio reads only its own answers. The Edge Function runs ElevenLabs text-to-speech, and the radio fetches the answer audio from the Edge Function over HTTPS. Unauthorized replies and replies that do not match a waiting question are not spoken. A late reply after timeout or barge-in is not spoken. If speech-to-text or text-to-speech fails, the radio speaks a short honest English error, or plays a stored English error prompt when cloud text-to-speech cannot speak. Covered by unit tests, CI green.

**Milestone 3: Hardware voice loop**

The user presses the physical listen button, asks in English, and hears the reply from the BASF CC Recorder 9100. The lamp shows the right state. Barge-in with acoustic echo cancellation interrupts playback. A missing reply produces an honest spoken error. Done when that loop works on the radio and the ESP32-S3 over Wi-Fi. Covered by unit tests, CI green.

**Milestone: Demo video**

The user builds the radio first, then films a short demo. The demo shows the button, an English question, and a short spoken answer from the cassette radio speaker. It shows the cassette-bay lamp. It shows barge-in. Done when that short demo is filmed.

---

## 11. Process and workflow

* `AGENTS.md` stays the short project guide. Confirm work with `npm run check` before calling work done. Tests of SPEC.md and docs check structure and a few short key facts per section. A safety limit is the whole sentence or the exact value, in the section that owns it. Each locked fact is written once in the section that owns it, or every copy is tested. Tests do not count occurrences, and they do not check section numbers or words that must not appear. No forbidden-word test is allowed. A doc test must not match section numbers, cross-references, or whole tables or paragraphs exactly. If a harmless rewording turns CI red, the test is too brittle.
* The user builds in Cursor and opens a PR. Vera (code review) and Lazek (QA, same sha) review every PR and post a verdict in the PR. Only the user merges.
* Every branch and PR title contains the Linear issue id when an issue exists. This spec revision has no Linear issue key yet.
* Secrets never go in chat or code. Migrations run only from `main`, after the user’s ok.
* Cursor agents use model grok-4.7.
* QA uses fake keys and mocks only.

`AGENTS.md` still describes the Mac-mini runtime until a later change updates it to this spec. The product rules for new work are in this file.

---

## 12. Impact on in-flight work

These changes follow the user’s decisions of 2026-12-30.

| Item | Status now | Decision |
| -- | -- | -- |
| This spec revision | Proposed | **This revision.** SPEC.md v4.0, the spec tests, and the README architecture |
| PAN-411 Spotify via AppleScript | On `main` as runtime code | **Parked for v1.** Spotify moves to out of scope / later. If a later merge restores a Spotify section on `main`, this revision still parks Spotify |
| PAN-412 English default and fast local answers | On `main` | **Language stays.** English default, Swedish if the user speaks Swedish. Fast local answers leave v1 |
| Mac-mini home server, local Whisper, local Piper, Tailscale Funnel | On `main` as runtime code | **Legacy.** Removed in a later ticket. This PR does not delete that code |
| v2.1 music taste issues | Canceled or superseded | **Out of the product.** Taste, web radio, podcasts, taste admin, and music evals leave v1 |

---

## 13. Measurement, not an open product decision

The product decisions in this revision are closed.

Latency on the radio plus the cloud path is a measurement. It does not reopen those decisions. A mock measurement is not reply latency.

The component list for the radio is in HARDWARE.md.

---

## 14. English default language

The user decided that v1 speech is English by default. Cloud speech-to-text defaults to English. Cloud text-to-speech defaults to English. Spoken status and error prompts are English.

If the user speaks Swedish, the reply is in Swedish. Cloud speech-to-text and cloud text-to-speech follow that same rule. Scribe v3, Scribe v3 Live, and ElevenLabs v4 Turbo handle English and Swedish. All answers still come from the Radio Days Grok Bot.

---

## 15. Trade-offs

Voice audio goes to cloud services. Each question costs API fees. The old local-only principle no longer applies. The radio depends on Wi-Fi.

The Edge Function keeps API keys off the radio and gives the bot a stable callback address. The radio then waits for its reply on a Realtime subscription filtered by its device, so the chip does not poll and does not hold those keys. Streaming speech can cut latency. It does not create a second answer path.
