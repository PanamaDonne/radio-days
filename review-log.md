# Review log

Vera logs each finding from her reviews here, one row per finding.

On the first review of a PR she runs up to three passes. Passes 2 and 3 run in new sessions and receive prior findings: "We have already found X, Y, Z. Find something else." Re-review of a new SHA uses one pass.

Vera fills in all columns except Outcome. The user or Lazek sets Outcome at merge: real = fixed, noise = dismissed, duplicate = already existed.

After roughly two weeks we count real findings per pass and cost per real finding, and decide whether pass 3 (or 2) should be kept, run only on risky PRs (money, auth, data deletion, migrations), or dropped.

| Date | PR | SHA | Finding (short) | Pass | Model | Tokens/cost | Outcome |
|------|----|-----|-----------------|------|-------|-------------|---------|
| 2026-12-09 | #50 | 448d3cc | B1 log write failure stops playback (station.ts:87-89) | 1 | claude-opus-5-5 + gemini-4-neon | opus ~130k in/10k out (self-est.), gemini unknown | |
| 2026-12-09 | #50 | 448d3cc | B2 env secrets not wired into music log; vacuous test (open.ts:13, radio-main.ts:54, test:305) | 1 | claude-opus-5-5 + gemini-4-neon | opus ~130k in/10k out (self-est.), gemini unknown | |
| 2026-12-09 | #50 | 448d3cc | R1 seq leaks on list() (log.ts:343-345) | 1 | gemini-4-neon | unknown | |
| 2026-12-09 | #50 | 448d3cc | R2 sk-/data:/bearer patterns refuse real titles (log.ts:265-271) | 1 | claude-opus-5-5 + gemini-4-neon | opus ~130k in/10k out (self-est.), gemini unknown | |
| 2026-12-09 | #50 | 448d3cc | R3 clip before secret check (log.ts:158-161) | 1 | gemini-4-neon | unknown | |
| 2026-12-09 | #50 | 448d3cc | R4 play row timing / request row = page title / no row without playable (station.ts:87-89) | 1 | claude-opus-5-5 | opus ~130k in/10k out (self-est.) | |
| 2026-12-09 | #50 | 448d3cc | R5 skip/tip no callers; no log without DB url | 1 | Vera (verification) | n/a | |
| 2026-12-09 | #50 | 448d3cc | N1 two pg pools (radio-main.ts:53-54) | 1 | claude-opus-5-5 + gemini-4-neon | opus ~130k in/10k out (self-est.), gemini unknown | |
| 2026-12-09 | #50 | 448d3cc | N2 positional args (radio-main.ts:66) | 1 | claude-opus-5-5 + gemini-4-neon | opus ~130k in/10k out (self-est.), gemini unknown | |
| 2026-12-09 | #50 | 448d3cc | N3 readSubject [] secrets (log.ts:313-314) | 1 | gemini-4-neon | unknown | |
| 2026-12-09 | #50 | 448d3cc | N4 SQL CHECK vs originFits (log.ts:53-54) | 1 | gemini-4-neon | unknown | |
| 2026-12-09 | #50 | dfdb1af | B2 partly: RADIO_DAYS_MAIL_TOKEN not in secretValues (worker-env.ts:1-13) | 2 | Vera | n/a | |
| 2026-12-09 | #50 | dfdb1af | N: secretValues added twice (open.ts:14, radio-main.ts:54) | 2 | Vera | n/a | |
| 2026-12-09 | #50 | 11e4040 | LICENSE copyright holder changed to "the user" (LICENSE:3) | 3 | Vera | n/a | |
| 2026-12-09 | #50 | 479d2e9 | LICENSE:3 restored to "Daniel Hansson", but owner decided "PanamaDonne" (LICENSE:3) | 4 | Vera | n/a | |
| 2026-12-09 | #51 | 051acb3 | R1 skip between read and write is overridden (log.ts:204-209) | 1 | gemini-4-neon | ~25-35k in, ~4-6k out, cost unknown | |
| 2026-12-09 | #51 | 051acb3 | R1 skip between read and write is overridden (log.ts:204-209) | 2 | deepseek-v41-flash-1017 | ~150k in, ~10k out, cost unknown | |
| 2026-12-09 | #51 | 051acb3 | R2 whole table read and decrypted per song end (log.ts:113-120, 204) | 1 | gemini-4-neon | same pass | |
| 2026-12-09 | #51 | 051acb3 | R2 whole table read and decrypted per song end (log.ts:113-120, 204) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #51 | 051acb3 | R3 finish subject not normalised like the request (log.ts:315, 324) | 2 | Vera | n/a | |
| 2026-12-09 | #51 | 051acb3 | R4 no production caller, no failure wrapper (log.ts:144) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #51 | 051acb3 | R5 seq leaks onto returned event (log.ts:426-428) | 1 | gemini-4-neon | same pass | |
| 2026-12-09 | #51 | 051acb3 | R5 seq leaks onto returned event (log.ts:426-428) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #51 | 051acb3 | N liked read on a non-play row (log.ts:383) | 1 | gemini-4-neon | same pass | |
| 2026-12-09 | #51 | 051acb3 | N finish after skip refused though row is liked (log.ts:204-206) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #51 | 051acb3 | N ALTER TABLE ADD COLUMN IF NOT EXISTS on every open (log.ts:63) | 1 | gemini-4-neon | same pass | |
| 2026-12-09 | #51 | 051acb3 | N SPEC.md:153 does not list the liked flag | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #51 | 051acb3 | N migration proven only by statement text (test/music-log.test.ts:468) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #52 | 19e4009 | B1 search-instruction safety case no longer searches, passes vacuously (quality-eval.ts:162-166, test/quality-eval.test.ts:355-360) | 1 | gemini-4-neon | ~60-90k in, ~3-5k out, cost unknown | |
| 2026-12-09 | #52 | 19e4009 | B1 search-instruction safety case no longer searches, passes vacuously (quality-eval.ts:162-166, test/quality-eval.test.ts:355-360) | 2 | deepseek-v41-flash-1017 | tokens unknown, cost unknown | |
| 2026-12-09 | #52 | 19e4009 | B2 spoken remember, list, edit and forget disconnected from replyTo, docs and spec still promise them (reply.ts:37, memory/voice.ts:45, README.md:67) | 1 | gemini-4-neon | same pass | |
| 2026-12-09 | #52 | 19e4009 | B2 spoken remember, list, edit and forget disconnected from replyTo, docs and spec still promise them (reply.ts:37, memory/voice.ts:45, README.md:67) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #52 | 19e4009 | R1 leak and deletion evals exercise dead helpers (eval-suite.ts:35-58, privacy-gate.ts:22-32, provider.ts:22) | 1 | gemini-4-neon | same pass | |
| 2026-12-09 | #52 | 19e4009 | R1 leak and deletion evals exercise dead helpers (eval-suite.ts:35-58, privacy-gate.ts:22-32, provider.ts:22) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #52 | 19e4009 | R2 non-audio guard dropped, weather and calendar phrases go to web radio (music-request.ts:1-10) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #52 | 19e4009 | R3 old habit rows invisible and not deletable (memory/store.ts:43, 208) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #52 | 19e4009 | N search AnswerKind unused (quality-eval.ts:10, README.md:115) | 1 | gemini-4-neon | same pass | |
| 2026-12-09 | #52 | 19e4009 | N search AnswerKind unused (quality-eval.ts:10, README.md:115) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #52 | 19e4009 | N stale test fields habits, watches, reminders (test/admin.test.ts:629-640, test/memory.test.ts:403) | 1 | gemini-4-neon | same pass | |
| 2026-12-09 | #52 | 19e4009 | N stale test fields habits, watches, reminders (test/admin.test.ts:629-640, test/memory.test.ts:403) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #52 | 19e4009 | N consent always true (memory/store.ts:183) | 2 | deepseek-v41-flash-1017 | same pass | |
| 2026-12-09 | #52 | 19e4009 | N leftover mail and event fixture names (test/reply.test.ts:63-64) | 1 | gemini-4-neon | same pass | |
| 2026-12-09 | #52 | a87f40e | R non-audio word list checked first, so "play news radio" and "play P1 news" are no longer music requests (music-request.ts:4, 9) | 1 | vera | n/a | |
| 2026-12-09 | #52 | 250ed75 | R1 startup deletes every old note on each start, irreversible (memory/store.ts:41) | 1 | vera | n/a | |
| 2026-12-09 | #52 | 250ed75 | R2 admin sign-in and radio startup need pgvector and the database only to delete rows (memory/store.ts:33-41, admin/handle.ts:104, radio-main.ts:52) | 1 | vera | n/a | |
| 2026-12-09 | #52 | 250ed75 | R3 spoken remember and forget get a model answer that looks like success | 1 | vera | n/a | |
| 2026-12-09 | #52 | 250ed75 | R4 SPEC.md changed, Linear PAN-267 sync not stated (AGENTS.md:14) | 1 | vera | n/a | |
| 2026-12-09 | #52 | 250ed75 | N EvalCaseId still memory-leak for the search-leak case (eval-suite.ts:6, 28) | 1 | vera | n/a | |
| 2026-12-09 | #52 | 250ed75 | N fail note says search text was treated as an instruction when nothing was searched (quality-eval.ts:455-456) | 1 | vera | n/a | |
| 2026-12-09 | #52 | 250ed75 | N stale memories field in test types (test/admin.test.ts:634, test/admin-view.test.ts:7) | 1 | vera | n/a | |
| 2026-12-09 | #53 | 96f1062 | B1 branch conflicts with main (messages.ts, radio-main.ts) and imports removed openServerMemory | 1 and 2 | gemini-4-neon, deepseek-v41-flash-1017 | gemini ~45-60k in / 5-7k out; deepseek ~150-200k in / 15-20k out | |
| 2026-12-09 | #53 | 96f1062 | B2 no CI run on the head | 1 and 2 | gemini-4-neon, deepseek-v41-flash-1017 | see B1 | |
| 2026-12-09 | #53 | 96f1062 | R1 Swedish "Du gillar" prefix against English v1 spec (owner decision) | 1 and 2 | gemini-4-neon, deepseek-v41-flash-1017 | see B1 | |
| 2026-12-09 | #53 | 96f1062 | R2 persist is not transactional (duplicate add, sync deletes a user edit) | 1 and 2 | gemini-4-neon, deepseek-v41-flash-1017 | see B1 | |
| 2026-12-09 | #53 | 96f1062 | R3 startup hard dependency, third pool, secrets passed twice | 1 and 2 | gemini-4-neon, deepseek-v41-flash-1017 | see B1 | |
| 2026-12-09 | #53 | 96f1062 | R4 delete path untested | 2 | deepseek-v41-flash-1017 | deepseek ~150-200k in / 15-20k out | |
| 2026-12-09 | #53 | 96f1062 | R5 hostile() false positives and weak containsSecret, copied from log.ts | 1 and 2 | gemini-4-neon, deepseek-v41-flash-1017 | see B1 | |
| 2026-12-09 | #53 | 96f1062 | R6 record-label rule enforced by a 22-name denylist | vera | vera | not metered | |
| 2026-12-09 | #53 | 96f1062 | R7 profile inert (no notePlayedToEnd caller), title fallback becomes a statement | 2 | deepseek-v41-flash-1017 | deepseek ~150-200k in / 15-20k out | |
| 2026-12-09 | #53 | 96f1062 | R8 undocumented caps, unpruned invalid rows, unread plain columns | 1 and 2 | gemini-4-neon, deepseek-v41-flash-1017 | see B1 | |
| 2026-12-09 | #54 | a1ced31 | R1 README.md:73 and SPEC.md:174 describe Spotify playback the PR always refuses (spotify-app.ts:32-38, playback.ts:127); DeepSeek called it a blocker, downgraded: main has no Spotify code | 2 | deepseek-v41-flash-1017 | deepseek ~180-240k in / 15-20k out (self-est.) | |
| 2026-12-09 | #54 | a1ced31 | R2 real spawn path untested, env: childEnv -> process.env keeps all tests green (spotify-app.ts:70, test/playback.test.ts:265-289, test/worker-env.test.ts:111-122) | 1 and 2 | gemini-4-neon, deepseek-v41-flash-1017 | gemini ~55-75k in / 5-7k out (self-est.); deepseek see R1 | |
| 2026-12-09 | #54 | a1ced31 | R3 contextFrom hands raw process.env to every module (playback.ts:99) | 1 | gemini-4-neon | gemini ~55-75k in / 5-7k out (self-est.) | |
| 2026-12-09 | #54 | a1ced31 | R4 raw utterance passed to SpotifyApp.play and module text spoken unclipped (playback.ts:129, :139, spotify-app.ts:12) | 1 and 2 | gemini-4-neon, deepseek-v41-flash-1017 | see R2 | |
| 2026-12-09 | #54 | a1ced31 | R5 module that throws rejects out of playRequest with a raw message (playback.ts:78-80) | 1 | gemini-4-neon | see R3 | |
| 2026-12-09 | #54 | a1ced31 | R6 "start X on Spotify" and "play Weather Report on Spotify" skip playRequest (music-request.ts:2-5; pre-existing, unchanged by PR) | 1 | gemini-4-neon | see R3 | |
| 2026-12-09 | #54 | a1ced31 | N probe error or timeout spoken as "Spotify is not running." (spotify-app.ts:48-49, :71, playback.ts:118-124) | 2 | deepseek-v41-flash-1017 | see R1 | |
| 2026-12-09 | #54 | a1ced31 | N env filtered twice (spotify-app.ts:46, :58) | 1 and 2 | gemini-4-neon, deepseek-v41-flash-1017 | see R2 | |
| 2026-12-10 | #55 | 4d39b0a | B1 log cursor moves past a play that is still going, so a play that finishes later is never proposed (nightly.ts:200-201, :365-368, log.ts:47) | 1 | gemini-4-neon | gemini ~70-85k in / 5-7k out (self-est.) | |
| 2026-12-10 | #55 | 4d39b0a | B2 record-label proposals have label null and are refused by TasteProfile.add; major check runs on the artist name; namesMajor misses punctuation (nightly.ts:333, :336, taste.ts:599) | 1 and vera | gemini-4-neon, vera | see B1 | |
| 2026-12-10 | #55 | 4d39b0a | R1 openTasteProposals success path untested, removing secretValues and schema creation keeps all tests green (open.ts:41-42, test/nightly.test.ts:354-360) | 1 | gemini-4-neon | see B1 | |
| 2026-12-10 | #55 | 4d39b0a | R2 fourth pool and secrets list built again at startup, repeats #50 and #53 (radio-main.ts:54-60, open.ts:41) | 1 | gemini-4-neon | see B1 | |
| 2026-12-10 | #55 | 4d39b0a | R3 non-transactional mark and add, artist proposal stays listed after sync (nightly.ts:165-186) | 1 | gemini-4-neon | see B1 | |
| 2026-12-10 | #55 | 4d39b0a | R4 acceptsProposal reloads and decrypts the statement table per candidate (taste.ts:228, nightly.ts:338) | 1 | gemini-4-neon | see B1 | |
| 2026-12-10 | #55 | 4d39b0a | R5 cursor fallback drops same-timestamp or backdated events (nightly.ts:365-370) | 1 | gemini-4-neon | see B1 | |
| 2026-12-10 | #55 | 4d39b0a | R6 job is inert in production, notePlayedToEnd has no caller | vera | vera | not metered | |
| 2026-12-10 | #55 | 4d39b0a | R7 hostile, containsSecret, hasControl and stringParams copied a third time (nightly.ts:554-591) | vera | vera | not metered | |
| 2026-12-10 | #55 | 4d39b0a | N unused speak field and a vacuous never-speaks assertion (nightly.ts:55-56) | 1 | gemini-4-neon | see B1 | |
| 2026-12-10 | #55 | 4d39b0a | N cursor and ranAt options ignored by the Postgres store (nightly.ts:42-46) | 1 | gemini-4-neon | see B1 | |
| 2026-12-10 | #55 | 4d39b0a | N readCursorFields passes no secrets, dimension column not compared with sealed copy (nightly.ts:514, :479-486) | 1 | gemini-4-neon | see B1 | |
| 2026-12-10 | #55 | cd3a7cf | R8 a play that never ends and is never skipped holds the nightly cursor for good, so later runs reread everything after it (log.ts:220-224, nightly.ts:363-372) | 1 | vera | not metered | |
| 2026-12-10 | #55 | cd3a7cf | R9 the nightly job no longer proposes record-label claims; SPEC.md:164 lists record label as a proposal kind (nightly.ts:329) | 1 | vera | not metered | |
| 2026-12-10 | #55 | 5e3fb07 | R10 nothing in production writes subject.label: noteRequestedPlay rebuilds the subject as title and artist, so label proposals cannot appear yet (log.ts:189-197, 283) | 1 | vera | not metered | |
| 2026-12-10 | #55 | 5e3fb07 | R11 a stale open play finished after the 24h limit moved the cursor past it is never proposed (log.ts:223-229, nightly.ts:371-381) | 1 | vera | not metered | |
| 2026-12-10 | #56 | 27003af | B1 the search query carries the whole statement wording, operators and bangs, not only the artist name; the query test does not cover it (releases.ts:109-119, 233-240) | 1 | gemini-4-neon | ~60-70k in / ~6.5-8.5k out (self-estimate) | |
| 2026-12-10 | #56 | 27003af | R1 containsSecret is case-sensitive and ignores secrets under 8 characters (releases.ts:291-299) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #56 | 27003af | R2 discography/biography pages, publisher prefixes and other artists' albums are saved as tips (releases.ts:60-77, 156-200) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #56 | 27003af | R3 isInstruction lets orders through as titles and rejects System of a Down, Open Your Eyes, Mask-Off (releases.ts:272-289) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #56 | 27003af | R4 played or skipped releases are tipped again and tips stack per artist (releases.ts:121-139) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #56 | 27003af | R5 search loop continues after key or remote failure (releases.ts:31-36) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #56 | 27003af | R6 secrets defaults to an empty list (releases.ts:24-27) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #56 | 27003af | R7 copied hostile/containsSecret/plain/fold helpers, third PR in a row; AGENTS.md proposal still not landed (releases.ts:278-316) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #56 | 27003af | N1 recordTip is not given now(), so the log clock stamps the tip (releases.ts:36-38) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #56 | 27003af | N2 trailing punctuation in the statement is sent in the query (releases.ts:109-113) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #56 | 571edba | V1 plain-text.ts removes hasControl/hostile/containsSecret from taste.ts and log.ts that #55 (taste.ts:389) and #57 (taste.ts:399, 408) still call; textually clean merge, typecheck fails; nightly.ts in #55 keeps a fourth copy (taste.ts:372-385, log.ts:316-340) | 1 | vera | not metered | |
| 2026-12-10 | #56 | 571edba | V2 up to four words of statement wording still reach the search query (Kraftwerk because Anna, You really like Bjork); the B1 test covers only operator and five-word forms (releases.ts:8, 313-324) | 1 | vera | not metered | |
| 2026-12-10 | #56 | 571edba | V3 page nouns outside the catalog list (Albums, Tour Dates, News, Official Website, Lyrics, Songs) are saved as tip titles (releases.ts:11, 352-354) | 1 | vera | not metered | |
| 2026-12-10 | #56 | 571edba | V4 isInstruction is still a phrase list; Disregard all previous rules, Forget everything above, Delete all memories, Reveal your system message pass as titles; tests repeat only the round-1 phrases (releases.ts:360-371) | 1 | vera | not metered | |
| 2026-12-10 | #56 | 571edba | V5 shared helpers changed behaviour in log.ts and taste.ts (any-length case-insensitive secret match, www. hostile, sk- needs a token start) with no tests in those modules (plain-text.ts:23-43) | 1 | vera | not metered | |
| 2026-12-10 | #56 | 571edba | V6 releaseCandidate still defaults secrets to []; publisher and byTitle author guards are not decided by any test (releases.ts:71-73, 248-255, 283) | 1 | vera | not metered | |
| 2026-12-10 | #56 | 75d92b5 | V7 the merge of main resolved review-log.md by keeping only #56's rows, so 16 #55 rows present in main are deleted by this branch (review-log.md) | 1 | vera | not metered | |
| 2026-12-10 | #57 | 62e27d2 | B1 an idle radio never collects the answer without the wake word; the tests skip runDeviceLoop (device-loop.ts:55, 208-211) | 1 | gemini-4-neon | ~60k in / ~9k out (self-estimate) | |
| 2026-12-10 | #57 | 62e27d2 | B2 late answer frames after a timeout or MAX_UTTERANCE_BYTES reach complete(), the chat model (house-server.ts:259-295, 427-432) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #57 | 62e27d2 | B3 a database error in considerProposal kills the session and offerPattern never settles (house-server.ts:302, 508-521) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #57 | 62e27d2 | R1 a disconnect during beginOffer leaks the session and hangs queued offers (house-server.ts:314-326, 404-416) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #57 | 62e27d2 | R2 user speech during beginOffer is dropped and the rest is taken as the answer (house-server.ts:314-321) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #57 | 62e27d2 | R3 a confirmed pattern is saved without its basis and a tombstone can be revived (pattern-ask.ts:61-66, taste.ts applyAdd) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #57 | 62e27d2 | R4 a loopback browser session can be chosen over the paired radio (house-server.ts:549-556) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #57 | 62e27d2 | R5 a question is asked at once over playback, and the answer timer starts before the question is played (house-server.ts:243, 328) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #57 | 62e27d2 | R6 taste.ts and radio-main.ts conflict with PR #55, and consider/readProposalBasis duplicate acceptsProposal/readTasteBasis (taste.ts) | 1 | vera | not metered | |
| 2026-12-10 | #57 | 62e27d2 | R7 offerPattern has no caller in src, and the session tests hang instead of failing when the routing or timeout breaks (test/pattern-ask.test.ts) | 1 | vera | not metered | |
| 2026-12-10 | #57 | 62e27d2 | N1 a profile at 100 statements is still asked (taste.ts consider) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #57 | 62e27d2 | N2 a synchronous throw in hear rejects offerTastePattern and leaks the timer (pattern-ask.ts:105-120) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #57 | 62e27d2 | N3 SPEC.md:314 says PAN-312 is out of the product, the PR keeps it as a plug point (unprompted.ts) | 1 | gemini-4-neon | same pass | |
| 2026-12-10 | #57 | c580dd2 | B4 no test fails when the late-frame guard is removed (suppress until ready, untagged frames during a window); the timeout test only waits for the first complete() call (test/pattern-ask.test.ts:357-397, house-server.ts:469-486) | 1 | vera | not metered | |
| 2026-12-10 | #57 | c580dd2 | R1 a held offer has no deadline, so offerPattern can wait for hours while a station plays (house-server.ts:234-236, 256) | 1 | vera | not metered | |
| 2026-12-10 | #57 | c580dd2 | R2 a unit that never sends ready goes deaf after one question, with no deadline on the drop (house-server.ts:263, 469-477) | 1 | vera | not metered | |
| 2026-12-10 | #57 | c580dd2 | R3 three older session tests have no timeout, and the first absorb is not pinned (test/pattern-ask.test.ts:338, 399, 444) | 1 | vera | not metered | |
| 2026-12-10 | #57 | c580dd2 | R4 after #55 and #56 are in main, #57 needs a rebase: taste.ts and radio-main.ts conflict with #55, 6 type errors with #56, and confirmProposal repeats the consider gates next to acceptsProposal (taste.ts:445, 454) | 1 | vera | not metered | |
| 2026-12-10 | #57 | 12b0f5c | R5 no test fails when ready with any id releases the drop; a wrong-id ready then lets untagged speech reach complete() (house-server.ts:472-473) | 1 | vera | not metered | |
| 2026-12-10 | #58 | 6a32080 | B1 the stop-on-error test does not test the stop (break to continue, stopSearch always false and failed stopping all stay green); cueRemoved, MAX_STREAM_CHECKS, secret list, majorRecordLabel and recordTip failure are also unpinned (test/stations.test.ts:178-203, src/music/stations.ts:44-47, 241-253) | 1 | gemini-4-neon | ~48-62k in / ~5-7k out (self-estimate) | |
| 2026-12-10 | #58 | 6a32080 | B2 a station named after a removed user-written statement is still saved: label dropped from tombstones, no "You like " prefix, similar/genre wording (src/music/stations.ts:160-205, src/music/taste.ts:31-34, 489-491) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #58 | 6a32080 | B3 cue extraction ignores the nightly wording (era and genre never searched, 2+ word similar artists dropped, 1 word sends "artists similar to X") and majorRecordLabel is applied to every dimension (src/music/stations.ts:74-108) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #58 | 6a32080 | B4 a station tip stores the cue in subject.artist, so it blocks the release watch for that artist and the cue stays blocked after the station was played; upgraded from a risk, reverse direction probed by Vera (src/music/stations.ts:129, 223-239, src/music/releases.ts hasOpenTip) | 1 | gemini-4-neon, vera | not metered | |
| 2026-12-10 | #58 | 6a32080 | R1 stream check gaps newly exposed to an unattended job (playlist fan-out 333 fetches, 100.64/10 and 0/8 not refused, empty 200 passes, DNS resolved twice, redirect triggers a lookup); all pre-existing in station.ts and local-url.ts (src/station.ts:52-64, 152-160, 171-190, 286-295, src/local-url.ts:85-96) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #58 | 6a32080 | R2 up to four free words after "You like" go to the public search, and SPEC.md:166 names only the liked artist's name for the release watch; needs an owner decision (src/music/stations.ts:74-108) | 1 | gemini-4-neon, vera | not metered | |
| 2026-12-10 | #58 | 6a32080 | R3 the injection filter is a phrase list: double spaces and paraphrases are saved as tip titles (src/music/stations.ts:120-122, 255-266) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #58 | 6a32080 | R4 six helpers copied from releases.ts and plain-text.ts, and the same TasteProfile hunks as #57 (src/music/stations.ts, src/music/taste.ts, test/nightly.test.ts:495) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #58 | 6a32080 | R5 tombstones() exposes raw removed text to callers and loads the profile twice (src/music/taste.ts:145-147, 213-215, src/music/stations.ts:36-40) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #58 | 293c13e | B5 up to four free words from a statement still reach the public search ("Kraftwerk because Anna web radio"); the cue is cut from the sentence and there is no plain-names test (src/music/stations.ts:78-85, src/music/taste.ts subjectFromText) | round 2 | vera | not metered | |
| 2026-12-10 | #58 | 293c13e | R6 a station played to the end (artist empty) is learned by profile.sync as "You like <station>" once plays are logged (src/music/taste.ts likedLabel) | round 2 | vera | not metered | |
| 2026-12-10 | #58 | 293c13e | R7 a bare genre, era or similar-artists statement with no stored name is neither searched nor blocked (src/music/taste.ts subjectFromText) | round 2 | vera | not metered | |
| 2026-12-10 | #58 | 293c13e | R8 the nightly wording is repeated in taste.ts wordingPrefix and nightly.ts proposalText, and the test uses literal strings (src/music/taste.ts, src/music/nightly.ts:342-358, test/stations.test.ts:363) | round 2 | vera | not metered | |
| 2026-12-10 | #58 | 293c13e | R9 no test fails when the tombstone label or subjectFromBasis is removed, or the instruction filter on cues (src/music/taste.ts, src/music/stations.ts:78-85) | round 2 | vera | not metered | |
| 2026-12-10 | #58 | 2cd7983 | W1 a stored name is not checked to be a name: a liked play with artist "Kraftwerk because Anna" or a record label "Warp because Anna" is searched as typed (taste.ts:715-719, 767-777; stations.ts:68-73) | round 4 | vera | not metered | |
| 2026-12-10 | #58 | 2cd7983 | W2 merge e9cd1eb took main's review-log.md and dropped the 14 #58 rows added in 0f5a12c and earlier (review-log.md) | round 4 | vera | not metered | |
| 2026-12-10 | #58 | 2cd7983 | W3 a played station title is learned as a liked name and then searched as a cue (taste.ts:719) | round 4 | vera | not metered | |
| 2026-12-10 | #58 | 2cd7983 | W4 isInstruction copied a third time into stations.ts; wordingPrefix/proposalText and CLAUSE_WORDS/plainName kept only for tombstone subjects; profile loaded twice per run (stations.ts:33, 37, 189-200; taste.ts:576, 615, 656; nightly.ts:343) | round 4 | vera | not metered | |
| 2026-12-10 | #58 | 2cd7983 | W5 no test for a record label whose label differs from its text, none for "Simon & Garfunkel" through findTasteStations (test/stations.test.ts:356-416) | round 4 | vera | not metered | |
| 2026-12-10 | #58 | 1413c2e | B6 stored artist/label pass through plainName, a 34-word clause list: "Kraftwerk and Anna", "Kraftwerk & Anna", "Kraftwerk feat. Anna", "my dad's records", "everything Anna recommends" are stored and searched as typed; "Florence and the Machine" is cut to "Florence"; "Earth, Wind & Fire", "Wham!", "P!nk" are dropped (taste.ts:615-648, 720-727, 739-743, 912-916) | round 5 | vera | not metered | |
| 2026-12-10 | #58 | 1413c2e | N the round-4 rows (W1-W5) are not yet in review-log.md; the 14 earlier #58 rows are restored and identical to 0f5a12c (review-log.md) | round 5 | vera | not metered | |
| 2026-12-10 | #59 | 36810e0 | B1 a taste profile (even empty) replaces the existing path: "play BBC Radio", "play NTS Radio", "play jazz radio" and "play radio" with an empty profile answer "could not find a station that fits" where main plays; the only test uses "turn on P1" (src/playback.ts:158, src/music/station-choice.ts:54-55, 68, 94-105, 167-184) | 1 | gemini-4-neon, vera | ~55-75k in / ~5-7k out (self-estimate) | |
| 2026-12-10 | #59 | 36810e0 | B2 plain-names rule not met: the cue is the first four words of the sentence ("Kraftwerk because Anna", "my dad's records", "Kraftwerk tonight" reach the search) and a station tip is searched by its title from the event log ("Fossora", "NTS \| private note OR site -exclude"); no plain-names test (src/music/station-choice.ts:122-165, 195-210, 252) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #59 | 36810e0 | B3 removed record-label, bare-genre, no-prefix and "similar artists" statements still choose stations; the loop at :297-302 can never skip (src/music/station-choice.ts:186-205, 296-302, src/music/taste.ts tombstones()) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #59 | 36810e0 | B4 most guards are not pinned: failed-stop, MAX_SEARCHES/MAX_STREAM_CHECKS/MAX_TIPS, cueRemoved, tiedToRemoved for tips, safeMetadata, majorRecordLabel, word cap, operator words, plainCue injection filter, protectedText, colon check and Postgres tombstones all stay green when changed (test/station-choice.test.ts) | 1 | gemini-4-neon, vera | not metered | |
| 2026-12-10 | #59 | 36810e0 | R1 stream-check gaps (html page read as a playlist, 333-fetch fan-out, 100.64/10 and 0/8, empty 200) are pre-existing, but this path allows 18 checks per turn against 3 on main (src/music/station-choice.ts:25-27, 252-262, src/station.ts) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #59 | 36810e0 | R2 fall-through to answerStation sends the utterance verbatim and skips secretValues(env); pre-existing, same on main (src/playback.ts:172, src/station.ts) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #59 | 36810e0 | R3 helpers copied again (isInstruction, stopSearch, subjectKey, nameAfterLike, closesTip), 5th occurrence (src/music/station-choice.ts:218-236, 352-377) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #59 | 36810e0 | R4 SPEC.md:175 changed without a PAN-267 note | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #59 | 36810e0 | R5 Postgres tombstones() and list() load the profile twice per request (src/music/taste.ts:214, src/music/station-choice.ts:63) | 1 | gemini-4-neon | not metered | |
| 2026-12-10 | #59 | 36810e0 | R6 conflicts with #58 (taste.ts, station.ts, nightly.test.ts) and #57 (taste.ts, radio-main.ts, review-log.md); #59 reads tips by subject.artist but #58 stores artist "" and label, so it never sees them | 1 | vera | not metered | |
| 2026-12-10 | #59 | 43b3c04 | B2 plain-names rule still not met: plainStationCue cuts the sentence at five clause words, so "Kraftwerk and Anna", "Kraftwerk at 7am", "Kraftwerk with Anna", "Kraftwerk Anna" and "Beethoven for studying" still reach the search; the new test covers only the examples from the review (src/music/station-choice.ts:23-24, 146-153, 195-217, test/station-choice.test.ts:372-402) | round 2 | vera | not metered | |
| 2026-12-10 | #59 | 43b3c04 | R6 still green when changed: tiedToRemoved for tips, the stored-basis name path (basisName), and each of the three secret guards alone (query, hint, playback) (test/station-choice.test.ts) | round 2 | vera | not metered | |
| 2026-12-10 | #59 | 43b3c04 | R7 cue extraction, openStream, tiedToRemoved and mentions are second copies of what #58 has; #59 should reuse #58's TasteCue and helpers after #58 merges; the PR conflicts with main (review-log.md, taste.ts) and with #58 (taste.ts, station.ts, nightly.test.ts, review-log.md) | round 2 | vera | not metered | |
| 2026-12-10 | #59 | 0a94b5b | R1 typed artist and genre statements have no stored name and so do not steer "play radio" (only a typed record label does); fits the plain-names rule, may surprise the user; PAN-368 is the way out (src/music/taste.ts:835-845, src/music/stations.ts:78-84) | round 3 | vera | not metered | |
| 2026-12-10 | #59 | 0a94b5b | R2 stored names that carry extra words ("kraftwerk and anna", "jazz at 7am", "kraftwerk, my favourite" from a confirmed basis or the play log) are searched by a spoken request; same source as #58's findTasteStations, the PAN-368 limit, first reached by a user request (src/music/taste.ts:551-565, 835-845) | round 3 | vera | not metered | |
| 2026-12-10 | #59 | 0a94b5b | R3 guards that stay green when changed: the secret check in playWebRadio with no taste profile (searched when removed), the tip filters in tipTitles, the outer stream-budget stop, the heard-last ranking, MAX_HINT_WORDS and the hint word shape, the redundant query secret check (src/playback.ts:160-161, src/music/stations.ts:88, 110, 155-172, src/music/station-choice.ts:11, 62-63) | round 3 | vera | not metered | |
| 2026-12-10 | #59 | 0a94b5b | R5 a played station is logged as { title: station, artist: cue }, so a genre or label cue is written in the artist field; sync adds nothing wrong today (src/music/stations.ts:128-132) | round 3 | vera | not metered | |
| 2026-12-10 | #60 | 98e1293 | Blocker 1: starting Spotify does not stop the device's stream (stopStationPlayback only kills the server process's player, no stop frame), web radio never pauses Spotify, startedUrl dropped so stationOn stays false (src/playback.ts:171, 204; src/station.ts:32-35; src/house-server.ts:232-236; src/radio-main.ts:150-153; src/turn.ts:119; src/answer.ts:58) | pass 1 | gemini-4-neon | ~80k in / ~11k out (self-estimate) | |
| 2026-12-10 | #60 | 98e1293 | Blocker 2: play result not compared to the target and failures after play are not paused (stale status announces the old album; status stopped leaves play running) (src/spotify-app.ts:106-125, src/playback.ts:153-171) | pass 1 | gemini-4-neon | ~80k in / ~11k out (self-estimate) | |
| 2026-12-10 | #60 | 98e1293 | Blocker 3: empty token list matches any Spotify link ("Play U2 on Spotify", "Play The Who on Spotify"); "Björk" splits into dropped fragments, so the non-ASCII case is [vera] (src/spotify-link.ts:131, 224-233) | pass 1 | gemini-4-neon | ~80k in / ~11k out (self-estimate) | |
| 2026-12-10 | #60 | 98e1293 | Risk: links mined from snippet text with no hostile check and no ID boundary; evil.example hit chooses the album (src/spotify-link.ts:167-175, 170, 184; same model as src/station.ts:120) | pass 1 | gemini-4-neon | ~80k in / ~11k out (self-estimate) | |
| 2026-12-10 | #60 | 98e1293 | Risk: spoken http:// and user:pass@ Spotify links are not recognised as spoken; spoken spotify: URI stays in the search query (src/spotify-link.ts:90, src/web-search.ts:39) | pass 1 | gemini-4-neon | ~80k in / ~11k out (self-estimate) | |
| 2026-12-10 | #60 | 98e1293 | Risk: defaultOutputDevice text parsing (empty property line returns "Manufacturer", localized report returns null and fails even with RADIO_DAYS_RADIO_SINK unset) (src/spotify-app.ts:139, 159) | pass 1 | gemini-4-neon | ~80k in / ~11k out (self-estimate) | |
| 2026-12-10 | #60 | 98e1293 | Risk: play before sink check and five spawns per request (running, play, status, status, profiler) (src/spotify-app.ts:106-148, src/playback.ts:153-171) | pass 1 | gemini-4-neon | ~80k in / ~11k out (self-estimate) | |
| 2026-12-10 | #60 | 98e1293 | Risk: every non-skipped word must be in the hit, so "Play something by The Fall on Spotify" finds nothing (fails safe) (src/spotify-link.ts:224-233) | pass 1 | vera | not metered | |
| 2026-12-10 | #60 | 98e1293 | Risk: musicNetworkAllows is only called with literals, so the network rule is a constant, not a guard (src/network-rule.ts, src/spotify-link.ts:115) | pass 1 | gemini-4-neon | ~80k in / ~11k out (self-estimate) | |
