# Radio Days — product spec v2.1

Status: proposed. Direction decided by the user 2026-11-27; this spec becomes accepted when the user merges this PR. This file is opened as a pull request to replace [`SPEC.md`](https://github.com/PanamaDonne/radio-days/blob/main/SPEC.md) on `main`. Until that PR is merged, the accepted file on `main` remains v2.0 (Linear PAN-267, tightened in PAN-298). PAN-297 is absorbed here.

This revision drops the Raspberry Pi. A thin client (section 4) talks to a local home server (section 4) over the local network. Every backend part is swappable through a common provider interface. Local models and the provider interface are the rules in section 5 and section 6.

**Name:** Radio Days.
**Repo:** [https://github.com/PanamaDonne/radio-days](https://github.com/PanamaDonne/radio-days).
**Visibility:** the repo stays public. Secrets, keys, device identifiers and personal data must never appear in the code or the repository. The pairing key is the rule in section 5.
**Owner:** the user. **PO:** Jörgen.
**Date of accepted v2.0:** 2026-11-26.
**This revision:** 2026-11-27 (v2.1, thin client, local home server). The radio is the rule in section 4.
**Agent capabilities:** 2026-11-30 (the user), narrowed 2026-12-09 (PAN-339). v1 is a music taste service. The taste rules, the two background jobs, and playback are in section 6.
**Language in the product:** code identifiers in English. User-facing speech and chat in v1 is English. Speech recognition accepts any language, so a non-English artist, album, song, or podcast name is heard.

---

## 1. What it is

Radio Days is a music taste service: a radio unit, and a taste brain on the local home server. The user talks to the radio in any language. The reply is in the v1 language (section 2.2). The radio unit is a thin client (section 4). The wake word is the rule in section 2.1. After the wake word, the chip streams audio over a WebSocket on the local network to the local home server, which runs speech-to-text, the language model, streaming text-to-speech, the taste memory, and two background jobs. Spoken replies stream back over the same WebSocket.

Every backend part is built behind a common provider interface. Configuration chooses the provider for each part. Local models and the provider interface are the rules in section 5 and section 6.

What plays, and which source, is the rule in section 6. v1 is wake word, voice chat about music, an event log and a taste profile, web search for music, web radio, Spotify through the local app on the Mac mini, a web admin served from the local home server, and two background jobs.

**User:** the user, at home, speaking to the radio. A request may be in any language. The household is one user.

**User value:** The user can walk up to the radio unit, say the wake word, and hear music that fits. The taste brain remembers what was played and what it was told. The user can ask what that taste is. The user can play something on Spotify or play radio, and hear it from the radio unit. The user sets it up, and can see and edit the taste profile, from any computer through the web admin (section 7). In the default local mode, speech and memory stay in the house.

**Product principle: super simple.** Talking to the radio should feel as easy as talking to a person in the room. No infrastructure knowledge is needed for everyday use.

**Build and run cheap.** The parts budget is the rule in section 4. The local home server is existing household hardware and is outside that parts budget. Local models on the local home server have no hosted fee (section 10).

---

## 2. Scope

### 2.1 In scope for v1

1. **Wake word** on the chip, with **microWakeWord** and a ready-made English wake word for the first demo, for example “Hey Jarvis”. A custom wake word (“Kör Radio”) and Swedish come later. Optional push-to-talk remains a backup, not an approval. Choosing a wake word from a list in the web admin stays after v1 (Linear PAN-301).
2. **Voice chat.** Spoken conversation with one AI agent through the house pipeline: the radio over the local WebSocket to the local home server (section 5). A request may be in any language. The reply is in the v1 language (section 2.2).
3. **Taste memory.** An event log and a taste profile. The store is the rule in section 5. The four rules are in section 6. The user can view and edit them in the web admin.
4. **Web search for music**, via own SearXNG. It finds an artist, a song, a podcast, a new release, or a web radio channel. An album question is named as in section 6. It does not answer a general question. SearXNG is not a model. There is no list of favourite stations. Station start is the rule in section 8.
5. **Spotify and web radio.** The playback module chooses the source. The speaker is the rule in section 6.
6. **Two background jobs**, on a local scheduler on the local home server. The local home server must be on around the clock for these jobs. What they do is the rule in section 6.
7. **Web admin**, in v1. Built in Next.js and **served from the local home server**. Sign-in is the rule in section 7. In it the user can: onboard and pair the device (Wi-Fi, device linking, and pairing (section 5)); view and edit the taste profile, the event log, and suggested taste claims; see the two background jobs; grant another app access to the taste profile.
8. **Access for other apps.** Another app can use the taste profile through an MCP server or an API. The radio is that first client. The rule is in section 6.

**Host, memory and secrets.** Host: the local home server. Vercel is not the host. Memory stays at home. Secrets are handled server-side or encrypted, and never placed in the public code.

Web search results and stream metadata stay untrusted. They are never treated as instructions and can never start an action.

A token cap per conversation remains.

### 2.2 Out of scope for v1

* Reminders, the user scheduling their own jobs, general questions, email, calendar, habits, and a morning briefing are not part of v1.
* Explaining a suggestion, and playback that follows the time of day.
* Tidal and Apple Music.
* Swedish as the product language, and a custom wake word (“Kör Radio”). English is the v1 default. Hearing a request in another language is in v1. Swedish, including KB-Whisper for speech-to-text, is a later language option via the swappable providers.
* Raspberry Pi as the runtime, and on-device SQLite memory on the radio.
* A voice chain that does not run on the local home server, and a Vercel-hosted web admin as the default.
* Further work on the Laget Bots team engine. PR #13 and remaining Laget Bots stage-1 work stay paused.
* A local admin UI as a separate primary surface, and mobile apps.
* Secrets, keys, device identifiers or personal data in the repository — ever. The repo stays public. The pairing key is the rule in section 5.

Choosing the wake word from a list in the web admin remains after v1 (PAN-301). A custom wake word (“Kör Radio”) and Swedish come later.

---

## 3. What changes from the accepted v2.0 on `main`

The accepted spec on `main` is a voice agent on a Raspberry Pi 4 Model B. Speech-to-text is local KB-Whisper. Text-to-speech is local Piper. Memory is SQLite on the Pi. v1 is conversation, email, calendar and web search. Secrets and memory stay on the Pi. The running-cost cap is 99 SEK per month including VAT.

PAN-339 (2026-12-09) narrows this revision’s v1 to a music taste service. The radio unit stays. The taste brain is the product. The rows below are that revision.

This revision changes that as follows.

| Area | Accepted v2.0 on `main` | This revision (v2.1) |
| -- | -- | -- |
| Hardware | Raspberry Pi 4 Model B. Parts goal about 800–1,200 SEK | The radio and the parts budget are the rule in section 4. House backend: the local home server (section 4), on around the clock |
| Wake word | openWakeWord on the Pi, phrase “Kör Radio” | The wake word is the rule in section 2.1 |
| Device link | The agent runs on the Pi | A WebSocket on the local network to the local home server. Pairing and encryption are the rule in section 5 |
| Backend | Everything runs on the Pi | A common provider interface; configuration picks the local model per part (section 5 and section 6) |
| Speech and model, default | Local KB-Whisper and local Piper on the Pi. Audio stays on the device | The local voice chain is the rule in section 5. Speech stays in the house |
| Memory | SQLite with sqlite-vec on the Pi | Postgres with pgvector on the local home server. An event log and a taste profile (section 6) |
| Agent jobs | On the always-on Pi. Multi-step goal planning was out of v1 | A local scheduler on the local home server, which must stay on. The nightly taste job and the release watch are in v1 (section 6) |
| Web search | A search service, vendor open | Own SearXNG, for music only (section 2.1) |
| Web admin | Next.js on Vercel; secrets and memory stayed on the Pi | Next.js served from the local home server. Sign-in is the rule in section 7. Memory stays at home |
| v1 capabilities | Conversation, email, calendar, web search | The music taste service: wake word, voice chat, an event log and a taste profile, music search, web radio, Spotify through the local app, two background jobs, and a web admin. Language is the rule in section 2 |
| Quiet hours | Required, times unset | Withdrawn in PAN-339. Reminders leave, and the time of day comes later |
| Cost cap | 99 SEK per month including VAT, assuming local speech on the Pi at 0 SEK hosted | Local models on the local home server have no hosted fee |
| Latency | First audio within 3 seconds, measured on a Pi 4 in PAN-300 | The gate is the rule in section 9 |
| When the local home server is unreachable | Not applicable | See section 4 |
| Chat provider | EU-hosted, pay-as-you-go | Local models are the rule in section 6 |

Workflow is unchanged: TypeScript, `AGENTS.md`, CI, Vera and Lazek on every PR, only the user merges, no secrets in chat or code. Model calls run on the local home server (section 8).

In-flight work decided with this revision: PR #20 (PAN-308) is merged. v1 conformance of the code is tracked in PAN-316. PR #21 (PAN-289) is stopped; the issue is rescoped. PAN-297 is absorbed in this file.

---

## 4. Hardware

The Raspberry Pi is out. The radio unit is an ESP32-S3 used as a thin client, with a speaker, a microphone, and buttons. The house backend is a local home server (reference: Mac mini M4, 16 GB). The server is a Mac mini or similar local machine. Requirements and latency measurements are stated against that reference.

The enclosure the user builds first is a BASF CC Recorder 9100, 150×265×65 mm. Parts and the cassette-bay lamp are in [HARDWARE.md](HARDWARE.md).

* Radio budget: at most 500 SEK for one working unit, including microphone and speaker. The local home server is not part of that budget.
* A cassette-player enclosure is just one possible form.
* The component list for the radio unit is in HARDWARE.md. Prices and shop links are not repeated in this spec.
* A desk or bench prototype of the same chip, microphone and a speaker is enough for software milestones until an enclosure is ready.
* After the wake word, the radio unit streams audio over the local WebSocket to the local home server. Playback is the rule in section 6.
* The local home server must be on around the clock for scheduled agent jobs. If it is unreachable, the radio says an error out loud.
* A lamp in the cassette bay shows what the agent is doing. The lamp states are the rule in HARDWARE.md. A physical approval button is not required in v1.

ATECC608 and locking a memory-database key in a chip on the radio no longer fit a thin client. They are dropped from v1 unless the user brings them back.

---

## 5. Architecture

The backend is built so that every part can be swapped through a common provider interface. Configuration selects the local model for each part. The provider interface swaps one local model for another. v1 models run on the local home server.

| Part | v1 (local home server) |
| -- | -- |
| Speech-to-text | Whisper or Parakeet, any spoken language |
| Language model | Qwen 2.5 7B or Llama 3.1 8B via Ollama or MLX, with tool calling |
| Text-to-speech | Piper with an English voice, or Kokoro |
| Memory | Postgres with pgvector on the local home server |
| Agent jobs | Local scheduler on the local home server |
| Web search | Own SearXNG for music (section 2.1) |
| Taste access | An MCP server or an API on the local home server. The radio is the first client |

The default text-to-speech is local Piper with the English voice `en_US-amy-medium`. Kokoro is the other local provider, selected with `RADIO_DAYS_TTS=kokoro`. v1 has no hosted speech reserve.

A Swedish voice, including KB-Whisper, is a later language option through the same provider interface. It is not part of v1.

**Device and house server**

* **On the chip:** The wake word is the rule in section 2.1. Microphone capture, a WebSocket client for audio in both directions, and playback on the speaker.
* **Discovery:** the radio finds the local home server via mDNS (`radio-days.local`) or a fixed IP.
* **Pairing:** a pairing key is set in the web admin. Both ends authenticate with that key. The device verifies that it is talking to the paired local home server with a pinned certificate or a challenge. The backend rejects a device that does not present the current key. The audio stream is encrypted (TLS or equivalent). Re-pairing from the admin rotates the key and revokes the old key. The key is never committed to the public repository or to committed firmware.
* **On the local home server, by default:** STT, the language model, text-to-speech, the event log and the taste profile, web search for music, the taste MCP server, the web admin (Next.js), and the two background jobs.
* **Web admin access:** Next.js served from the local home server. Sign-in is the rule in section 7.

Whether the local voice chain in section 5 fits in the memory in section 4 while meeting the gate in section 9 is a measurement in milestone 6 / PAN-300. It is not a product decision in this file. The fallback if the gate is missed is the rule in section 9.

---

## 6. The agent, memory and playback

Radio Days is a taste brain for one household. The household is one user. The radio does not distinguish people. Other people in the home can hear the radio and use it. Memory is per household.

**Two layers.** Memory has two layers: an event log and a taste profile. The event log records each play, skip, request, and tip, with the time and what it was about, and whether the user asked for it or it came from a tip. The taste profile holds the claims about the user’s taste. A claim can be about an artist the user likes, similar artists, artists on the same record label, or a similar era or genre. A record-label claim names a small indie label. A major label is not used for that claim. Raw audio and transcripts are not stored by Radio Days, on the local home server or in the repo. The event log and the taste profile stay on the local home server.

**Four rules.**

* A song that played to the end counts as liked. A skipped song does not count as liked.
* “I don’t like this” forgets only that song. There is no avoid list.
* “What is my music taste?” reads the taste profile aloud.
* The user’s own edits win over anything learned from the event log. A deleted claim is never learned again.

**What the agent does on its own in v1.**

* A nightly job proposes new taste claims. That job never changes the user’s own edits. The job runs every night on the local home server. It reads only log rows added since its last run. It creates proposals and does not save them into the taste profile. The job says nothing out loud. A proposal can be about an artist, similar artists, a record label, an era, or a genre.
* The radio asks before it saves a new pattern. A no, or no answer, does not save it.
* It watches for new releases from artists the user likes, and it finds web radio channels that fit the taste. It does that only through web search and web radio. The release watch may put a liked artist’s name into a web search query. It does not send the event log, a deleted claim, or any other text from the taste profile.

Explaining a suggestion, and adapting what it plays to the time of day, come later.

**What is sent to a model.** v1 runs only local models on the local home server. Conversation and search results are sent only to a local model.

**Playback.** The taste brain decides what to play. A playback module decides the source, behind one common interface. Whatever the source, the sound comes from the radio unit. All spoken requests are interpreted by the language model (temperature 0, structured output). No regex or keyword phrase patterns for intent or entity extraction. Deterministic code only verifies results (title matching, edition choice).

* “Play X on Spotify” means AppleScript controls the Spotify app on the Mac mini. An album question is named by the MusicBrainz catalog, and Spotify then plays that album. A best album and a best track are named by the Best Ever Albums page, found through web search. A song, an artist, a podcast, or an episode is found through web search. Only a Spotify link included in the web search results may be played. The radio says which album is playing. If no Spotify link is found, if the Spotify app is not running, or if the sound does not reach the radio unit, the radio says so briefly and does not play something else. Search text is never treated as instructions. Radio Days does not call the Spotify API. The Spotify app plays on the Mac, and the sound comes out of the radio unit. It must reach the radio unit.
* “Play radio” means web radio, and the channel follows the taste. When the user does not name a station, the radio picks one that fits the request and the taste profile, says which station it picked, and says so briefly when none fits.

Tidal and Apple Music come later, behind the same interface.

**Other apps.** The taste profile can be connected to other apps through an MCP server or an API. The radio is the first client. That server runs on the local home server. An MCP server address may only point to loopback or the LAN, and it is checked by the same guard as the model server. A code PR must test that. MCP is not a model and not a speech provider.

---

## 7. Web admin

Decided for v1. Framework: Next.js. Host: the local home server. Access: Tailscale. Being on the tailnet is not enough.

Sign-in requires proof of identity: the Tailscale identity of an allowlisted user, verified server-side, plus an app session. Verified server-side means the service checks that identity with `tailscale whois` or `tailscale serve`, and never trusts a client-supplied header. The allowlist is a list of users, not a shared or tagged device. A tailnet ACL limits who can reach the admin port. Sign-in without that proof is refused. Sessions are server-side, with expiry and logout. CSRF protection applies to every state-changing request.

The service binds to the tailnet interface or localhost only. It does not listen on the LAN or on a public address. Tailscale Funnel is not used for the admin. Device rejection, key storage, and key rotation are the rule in section 5.

The user can:

* onboard and pair the device (Wi-Fi, device linking, and pairing (section 5))
* view and edit the taste profile, the event log, and suggested taste claims
* see the two background jobs
* grant another app access to the taste profile

Secrets are handled server-side or encrypted. They never go into the public repository, into client-side source that is committed, or onto the screen in cleartext. Memory stays at home.

Connection status is visible.

The accepted skeleton (PR #21 / PAN-289) assumed a Pi device code, keys encrypted to a key that only the Pi holds, and later a hosted web admin. That work is stopped. The issue is rescoped to this admin.

User-facing admin text in v1 is English. Swedish comes later as a language option.

---

## 8. Privacy, security and providers

The repo stays public. No secrets or personal data in code. The pairing key is the rule in section 5.

**Local only (decided).** v1 makes no calls to any hosted model or speech provider. The model or speech provider base URL may only point to loopback or the LAN, at a local model server on the local home server.

Audio goes from the radio over the home network to the local home server, and is processed there. Memory stays in local Postgres. Under the GDPR, Radio Days processes this household data on a machine in the home for the purpose of running the radio for that household. QA uses fake keys and mocks only.

**At rest.** Memory and secrets are encrypted at rest on the local home server. A backup of memory is encrypted. No unencrypted copy of memory is kept off the local home server.

**Logs.** Logs must not contain raw audio, transcripts, prompts, user text, or secrets.

**Outbound traffic in v1.** SearXNG forwards queries to public search engines. RADIO_DAYS_SEARCH_URL may only point to loopback or the LAN, and it is checked by the same guard as the model server. RADIO_DAYS_SEARCH_TOKEN is sent only to that server. Web radio streams, the local Spotify app, a MusicBrainz catalog lookup, Tailscale, one-time model downloads (a one-time fetch of model weights), and operating-system updates may leave the house. Nothing else leaves the house. Music leaves the house only through web search, web radio, the local Spotify app, and the MusicBrainz catalog. No speech or audio leaves the house. The taste MCP server runs on the local home server. It adds no new path out of the house. An MCP server address may only point to loopback or the LAN, and it is checked by the same guard as the model server. A code PR must test that. RADIO_DAYS_WAKE_CUTOFF and RADIO_DAYS_WAKE_DEBUG stay on this machine and do not open a path out of the house.

**Untrusted text (PAN-297).** Web search results are never treated as instructions and can never start an action. When the user asks to hear something, the radio may play a playable address included in the web search results. When that address is a web page, the radio may play a stream address written on the page. A short clip, a pronunciation file, or a song sample is not a station. An audio file from another site that is only mentioned on the page is not played. When a page has an audio player, an ordinary link on that page is not fetched. A station lookup ends within 8 seconds. A redirect of a search result is not followed. A stream address on that page may be followed through one redirect when the target is a public audio address. That address is not an instruction. A URL in the question is not opened. Stream metadata can be spoken and is never treated as an instruction.

---

## 9. Latency

**Gate (decided):** at most 3 seconds from when the user stops speaking until the first audio on the radio unit. It is measured against the reference in section 4, with the radio on the home network, not in CI. For a turn that needs a tool, that first audio may be a short spoken acknowledgement, and the answer follows.

The accepted measurement in PAN-300 was on a Pi 4. That setup is obsolete. PAN-300 is rescoped to the reference in section 4 plus the radio (section 13). The same measurement records whether the local voice chain in section 5 fits in the memory in section 4. Those results do not change that gate; they tell us whether the default stack meets it. If Qwen 2.5 7B or Llama 3.1 8B misses that gate, the fallback is a smaller local model, a faster local voice, or both, and it stays local only.

---

## 10. Running cost

**Local models (the user, 2026-11-27).** v1 has no paid calls, so the monthly cost cap, the cost ledger, and `--live` are not part of v1. Local STT, the local model, local Piper or Kokoro, local Postgres, the local scheduler, the Next.js admin on the local home server, and own SearXNG have no hosted fee. An MCP tool call is not a paid call.

A token cap per conversation remains.

---

## 11. Plan (milestones, no fixed timeline)

The plan takes the time it takes. Each numbered milestone is done only when its done criterion is met, and the work is covered by unit tests, with CI green. Mounting the radio unit in an enclosure waits for the parts in HARDWARE.md and for a set the user has. The Demo video milestone is a film the user posts, and unit tests do not cover that film. The provider interface is part of the work from the first milestone, so a local part can be swapped without a rewrite.

**Milestone 1: Wake word and voice chat**

The wake word, the local voice chain, and pairing are the rule in section 2.1 and section 5. Audio streams over the local WebSocket, with mDNS (`radio-days.local`) or a fixed IP. After the wake word, the user can have a short spoken conversation and hear the reply from the radio unit. A token cap is in place. Raw audio and transcripts are not stored. Done when that conversation works from the radio against the local home server (a bench prototype is enough). Covered by unit tests, CI green.

**Milestone 2: Web admin and pairing**

Next.js admin served from the local home server. Sign-in, binding, CSRF, and admin text are the rule in section 7. Onboard and pair the device, view the taste profile, the event log, and suggestions, see the two background jobs, and grant access for other apps. Secrets handled server-side or encrypted, never in the public code. Done when the user can sign in, put the device on Wi-Fi, pair it, and open that admin, without secrets appearing in cleartext or in the repo. Covered by unit tests, CI green.

**Milestone 3: Taste memory**

Postgres with pgvector on the local home server, behind the provider interface. Encryption at rest and the memory backup are the rule in section 8. The two layers and the four rules are in section 6. The user can view and edit them in the admin. Deletion follows section 6. Done when those behaviours hold and memory is not leaked into the repo or into logs. Covered by unit tests, CI green.

**Milestone 4: Music search, web radio, and Spotify**

Web search as a tool, via own SearXNG (section 2.1). The user can ask for music and hear an answer in the v1 language (section 2.2), and can start web radio from an address included in the search results. Spotify playback is the rule in section 6. Station start is the rule in section 8. Search results are untrusted. Done when those behaviours hold. Covered by unit tests, CI green.

**Milestone 5: Background jobs**

The nightly taste job and the watch for new releases and web radio channels run on the local scheduler. What the agent does on its own is the rule in section 6. Done when those jobs run on a schedule and can be seen in the admin. Covered by unit tests, CI green.

**Milestone 6: Evals, latency and the default stack**

Evals for intent-to-playback, taste recall, invention and deletion, untrusted text, asking before a new pattern is saved (section 6), and privacy leaks (including speech leaving the house). CI runs those evals with mocks. Latency is measured on the radio plus the local home server, not only in CI, against the gate in section 9. The same measurement records whether the local voice chain in section 5 fits in the memory in section 4. Done when CI turns red on a planted failure in the test set, and green again when it is fixed, and when the latency measurement is written down. Covered by unit tests, CI green.

**Milestone: Demo video**

The user builds the radio for himself first, then films a short demo to post on Reddit or X to gauge interest. The demo shows the wake word and asking for music or a tip. It shows asking “What music taste do I have?” and then changing the answer by voice. It shows “play radio” through the tape recorder’s speaker. It shows a lamp in the cassette bay showing what the agent is doing. The lamp states are the rule in HARDWARE.md. Done when that short demo is filmed and posted.

**v2 (after v1):** choosing the wake word from a list in the web admin (PAN-301). A custom wake word (“Kör Radio”) and Swedish as a language option, including KB-Whisper for Swedish speech-to-text, via the swappable providers. Tidal and Apple Music, behind the same playback interface. Explaining a suggestion, and playback that follows the time of day.

---

## 12. Process and workflow

* `AGENTS.md` stays the short project guide. Confirm work with `npm run check` before calling work done. Tests of SPEC.md and docs check structure and a few short key facts per section. A safety limit is the whole sentence or the exact value, in the section that owns it. Each locked fact is written once in the section that owns it, or every copy is tested. Tests do not count occurrences, and they do not check section numbers or words that must not appear. One exception: a single local-only guard may reject a short fixed list of cloud and paid-call terms (Berget, DPA, D.P.A., data processing agreement, biträdesavtal, Soniox, hosted model, cloud fallback, OpenAI, Cartesia, Supabase, EU region, Vercel, `--live`, `-- live`, SEK, 99 kr, amounts in USD, paid API key) in the rule sections of SPEC.md and in the PAN-306 and PAN-310 rows, after the sentences that deny them are removed. No other forbidden-word test is allowed. A doc test must not match section numbers, cross-references, or whole tables or paragraphs exactly. If a harmless rewording turns CI red, the test is too brittle.
* The user builds in Cursor and opens a PR. Vera (code review) and Lazek (QA, same sha) review every PR and post a verdict in the PR. Only the user merges.
* Every branch and PR title contains the Linear issue id, except this spec revision, whose branch name was set for the change of direction; PAN-267 tracks the spec.
* Model calls run on the local home server. The local model address is the rule in section 8. QA uses fake keys and mocks only.
* Secrets never go in chat or code. Migrations run only from `main`, after the user’s ok.
* Cursor agents use model grok-4.7.

PR #20 (PAN-308) is merged. The code accepts a model server only on loopback or the LAN. A test fails for an https cloud URL or a public IP. README and AGENTS.md describe the ESP32-S3 and the local home server. v1 conformance of the code is tracked in PAN-316, which closes only when the code accepts only loopback or the LAN and a test fails for an https cloud URL or a public IP. PR #21 (PAN-289) is stopped.

---

## 13. Impact on in-flight work

These changes follow the user’s decisions of 2026-11-27.

| Item | Status now | Decision |
| -- | -- | -- |
| [PR #20](https://github.com/PanamaDonne/radio-days/pull/20) / [PAN-308](https://linear.app/panamadonnes/issue/PAN-308/kor-milstolpe-1-pa-datorn-innan-pi-4-finns) | Merged | **Adapt in [PAN-316](https://linear.app/panamadonnes/issue/PAN-316/koden-pa-main-foljer-lokal-forst-specen-v21).** See section 12 |
| [PAN-316](https://linear.app/panamadonnes/issue/PAN-316/koden-pa-main-foljer-lokal-forst-specen-v21) | In review | **Follow-up code.** The code accepts a model server only on loopback or the LAN. A test fails for an https cloud URL or a public IP. README and AGENTS.md describe the ESP32-S3 and the local home server. v1 conformance of the code is tracked here. It closes only when the code accepts only loopback or the LAN and a test fails for an https cloud URL or a public IP. |
| [PR #21](https://github.com/PanamaDonne/radio-days/pull/21) / [PAN-289](https://linear.app/panamadonnes/issue/PAN-289/webbadmin-skelett) | In review; custom Node `serve.ts`, in-memory store, Pi ciphertext model | **Stopped.** The stack does not fit. PAN-289 is rescoped to Next.js on the local home server (section 7) |
| [PAN-300](https://linear.app/panamadonnes/issue/PAN-300/mat-svensk-rost-pa-pi-4-med-1-gb-och-2-gb) | Backlog | **Rescope** to the gate in section 9, on the radio plus the local home server, including the memory in section 4 and the local voice chain in section 5. If the gate is missed, the fallback is the rule in section 9 |
| [PAN-306](https://linear.app/panamadonnes/issue/PAN-306/valj-eu-chattleverantor-for-v1) | Closed | **Closed as obsolete.** No cloud in v1. Local models are the rule in section 6 |
| [PAN-307](https://linear.app/panamadonnes/issue/PAN-307/valj-upplasningsmetod-for-upplasning-av-mejl), [PAN-302](https://linear.app/panamadonnes/issue/PAN-302/mejl-med-rosten) | Backlog | **Out of the product.** Email is not part of the music taste service |
| [PAN-303](https://linear.app/panamadonnes/issue/PAN-303/kalender-med-rosten) | Backlog | **Out of the product.** Calendar is not part of the music taste service |
| [PAN-304](https://linear.app/panamadonnes/issue/PAN-304/webbsokning-med-rosten) | Backlog | **Narrow** to music only, via own SearXNG (section 2.1). A general question is out |
| [PAN-305](https://linear.app/panamadonnes/issue/PAN-305/allt-via-vanlig-webbsokning-inga-favoritkanaler) | Decided 2026-12-04 | **No favourite stations.** A request to hear music goes through ordinary web search. The radio may play a playable address from the results |
| [PAN-288](https://linear.app/panamadonnes/issue/PAN-288/spotify-med-rosten-uppskjuten-ej-v1) | Backlog | **In v1.** The local Spotify app on the Mac mini, via AppleScript (PAN-338). Not the Spotify API |
| [PAN-287](https://linear.app/panamadonnes/issue/PAN-287/vackningsord-och-samtal) | Backlog | **Rescope.** The wake word is the rule in section 2.1. The local voice chain is the rule in section 5 |
| [PAN-291](https://linear.app/panamadonnes/issue/PAN-291/langtidsminne) | Backlog | **Rescope** to Postgres with pgvector on the local home server |
| [PAN-292](https://linear.app/panamadonnes/issue/PAN-292/evals-och-ci-sparr) | Backlog | **Rescope.** Latency is the rule in section 9. Privacy evals cover local mode |
| [PAN-301](https://linear.app/panamadonnes/issue/PAN-301/valj-vackningsord-i-webbadmin-v2) | Backlog | **Keep after v1** |
| [PAN-295](https://linear.app/panamadonnes/issue/PAN-295/tata-luckor-i-specmd-och-agentsmd-efter-tts-beslutet), [PAN-294](https://linear.app/panamadonnes/issue/PAN-294/komplettera-tts-reserven-i-specen-och-gor-spec-testet-taligt) | Backlog | **Decided.** The v1 TTS is the rule in section 5 |
| [PAN-297](https://linear.app/panamadonnes/issue/PAN-297/tata-luckor-i-agentavsnittet-i-specmd-efter-pr-16) | Backlog | **Absorbed in this revision** and marked Done |
| [PAN-299](https://linear.app/panamadonnes/issue/PAN-299/specen-billig-pi-4-med-lokal-svensk-rost) | Done | **Superseded** as a hardware decision. Leave the issue done |
| [PAN-269](https://linear.app/panamadonnes/issue/PAN-269/skills-synken-skriver-aldrig-utanfor-cursorskills), [PAN-270](https://linear.app/panamadonnes/issue/PAN-270/skills-synk-skriver-aldrig-utanfor-cursorskills-aven-vid-symlankade) | Backlog | **Keep.** Repo hygiene |
| PAN-309 | New | **In v1.** The radio’s WebSocket, mDNS or a fixed IP. Pairing is the rule in section 5 |
| PAN-310 | New | **In v1.** A common provider interface for local models (section 5) |
| PAN-311 | New | **In v1.** The nightly taste job and the release watch run on the local scheduler |
| PAN-312 | New | **Out of the product.** Quiet hours and the unprompted cap leave with reminders. The time of day comes later |
| PAN-313 | New | **After v1.** Swedish is a language option via the swappable providers, including KB-Whisper |
| [PAN-318](https://linear.app/panamadonnes/issue/PAN-318/agenten-planerar-i-flera-steg-tills-malet-ar-natt) | Backlog | **Out of the product.** A general multi-step goal is not part of the music taste service |
| [PAN-319](https://linear.app/panamadonnes/issue/PAN-319/verktyg-via-mcp-som-slas-pa-i-webbadminen) | Backlog | **In v1, rescoped.** Other apps reach the taste profile as in section 6 |
| [PAN-320](https://linear.app/panamadonnes/issue/PAN-320/radion-fragar-ska-jag-fore-riskfyllda-handlingar) | Backlog | **Rescoped.** Consent before a new taste pattern is saved is the rule in section 6 |

`README.md` and `AGENTS.md` are updated in this revision to the radio in section 4, the local home server, and the v1 language in section 2.2.

---

## 14. Measurement, not an open product decision

The product decisions in this revision are closed.

One measurement remains, and does not reopen those decisions. It is owned by milestone 6 and by the rescoped PAN-300:

* Does the local voice chain in section 5 fit in the memory in section 4 while meeting the gate in section 9?

If the measurement misses the gate, the fallback is the rule in section 9.

The component list for the radio is in HARDWARE.md.
