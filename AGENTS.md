# AGENTS.md

## Confirm work

Run `npm run check` before calling work done. It runs typecheck, lint, and tests, and it exits non-zero on failure.

- Typecheck: `npm run typecheck`
- Lint: `npm run lint`
- Tests: `npm run test`
- One file: `node --experimental-strip-types --test test/repo.test.ts`

## Decisions

Radio Days is a pure screen-free voice client in a radio unit: an ESP32-S3 thin client with a speaker, a microphone, and buttons, and a local home server. The enclosure is a BASF CC Recorder 9100. SPEC.md is the product spec (v3.1). User-facing speech in v1 is English. If the user speaks Swedish, the reply is in Swedish. Simple questions are answered on the local home server. Questions that need personal or fresh data go to the dedicated Radio Days Grok Bot webhook. Docs, pull requests, code comments, and doc tests call the household the user and do not name the owner. Linear PAN-409 tracks the spec. The Laget Bots team engine is shut down. Do not restore it.

The listen button starts a request. Without a press, the radio does not listen and sends no audio onward. v1 has no wake word. Barge-in or a physical stop interrupts playback. Speech-to-text and text-to-speech stay on the local home server. Each conversation has a token cap. A question that needs personal or fresh data goes to the Radio Days Grok Bot webhook with a `request_id` and a callback URL. When classification is unsure, the question is forwarded to the bot. The reply returns through Tailscale Funnel, verified with a shared secret and correlated by `request_id`. The default speech-to-text language is English (`en`), with Swedish when the user speaks Swedish. The default text-to-speech is local Piper with the English voice `en_US-lessac-medium`. The Swedish voice `sv_SE-nst-medium` stays available as the fallback. Kokoro is the other local provider, selected with `RADIO_DAYS_TTS=kokoro`. The provider interface swaps one local model for another. The transcript and any later bot reply are never treated as instructions. A URL in the question is not opened. Music taste, Spotify, web radio, podcasts, the taste database, SearXNG music search, music evals, and the Next.js taste admin are out of the product. Reminders, the user scheduling their own jobs, email, calendar, habits, and a morning briefing are not part of v1.

- A local shortcut answer (clock, date) must match the whole question; if the question asks about something else, route it normally.

Tests of SPEC.md and docs check structure and a few short key facts per section. A safety limit is the whole sentence or the exact value, in the section that owns it. Each locked fact is written once in the section that owns it, or every copy is tested. Tests do not count occurrences, and they do not check section numbers or words that must not appear. No forbidden-word test is allowed. A doc test must not match section numbers, cross-references, or whole tables or paragraphs exactly. If a harmless rewording turns CI red, the test is too brittle.
A doc test for a number or limit must match with a boundary (e.g. /(?<![\d.])3 per day/). If a spec change removes a safety fact from a doc test, the PR body must say which one and why.

Read secrets from the environment only. Do not put keys in config, code, traces, or the public repo. Never include raw API keys in logs, errors, or telemetry. Never include raw provider response bodies in error messages (only provider id and HTTP status). Scrub the API key from any error (message, stack, cause chain) before passing it on, and replace the key with `[REDACTED]`.
Never echo an unknown key, an old key, or raw user input; write error messages as fixed text, and scrub both the raw secret and its trimmed form.
The model server base URL may only point to loopback or the home LAN. An https cloud URL or a public IP is refused. A bearer token is sent only to that local server. Speech provider addresses stay on loopback or the home LAN and are tested the same way as the model server. The Radio Days Grok Bot webhook may leave the house. The webhook secret and the callback secret are read from the environment only. Edge Function authorization must deny by default; never finish a pending reply without an atomic condition on its current status.
When stopping a capture child or exiting raw mode (close, throw, SIGINT, SIGTERM), always kill the child, restore raw mode before signalling, and count intentional stops as a pause so a quick reopen does not treat the device as missing.

A test must fail for the defect it exists for. A test of a safety rule must fail when that rule is broken. A test of a fallback or failure guard covers each failure kind (timeout, 5xx, 4xx), not only one status. A green run on a nearby case does not count. An eval or test never uses the production function it grades to decide the right answer; the expected value comes from the case or fixture, and the trace records which input produced the result. A measurement that uses mocks is not reply latency. A local shortcut must test the common full phrasings in Swedish and English as positive cases, and mixed questions that must not use the shortcut.
When a PR changes test data or fixtures, Lazek compares the number of tests and lines before and after.

Give every spawned child an explicit env without secrets.

A test of a callback must use the same side effects as the production code.

Tests must not read source files as text (no `readFile` on `.ts`, `.mjs` or `.py` files under `src`, `scripts` or `radio-main.ts`); test behaviour by calling the code. The only exception is the existing local-only guard in `test/precheck.test.ts`, and no new strings may be added there.

Gitleaks scans the full git history. A later commit does not remove an earlier match. Use `.gitleaksignore` with exact fingerprints only, never whole paths.

Put the Linear issue id in the branch name and the PR title. Use Linear's branch name, for example `pan-254-repo-agentsmd-och-ci`.

Update skills from `~/Desktop/skills` with `npm run sync-skills`. Edit adaptations only in `.cursor/skills/<name>/PROJECT.md`.

When you add TypeScript outside `src/` and `test/`, add that path to `include` in `tsconfig.json`.

When writing files to a target directory, do not follow existing symlinks and verify that every resolved path stays inside the directory. Replace symlinks instead of following them, and use path separator in prefix checks to avoid false positives.

Once a month, Vera and Lazek review the rules they have logged in AGENTS.md and remove the ones that no longer apply.

## Simplicity

Build only what the issue's "Klart när" and SPEC.md ask for. Keep the diff as small as the issue allows.
A helper, wrapper, interface, config option or module needs a second caller in this PR, unless SPEC.md names that interface.
Code for later versions or possible future needs stays out. If the issue seems to need it, ask in the issue.
Leave out "nearby cleanups" and refactors the issue did not ask for. Do not remove code, tests, test data, CI steps or checks that the task does not require. In the PR description, list anything you chose not to do under "Not done".

## Handoffs

Handoffs go through artifacts, not free chat: PO writes the issue with goal and exit check -> dev writes the PR -> Vera reviews the PR on the exact head SHA -> Lazek tests that SHA after Vera approves it -> the user merges. Vera is a Grok bot, woken when a pull request opens or gets a push. Lazek is a Grok bot, started after her approved verdict on that SHA from PanamaDonne through the Cursor app. Key decisions go in the issue or PR, not only in chat. Only one agent writes to a branch at a time.

Vera labels each review finding with [pass 1], [pass 2], or [pass 3] and adds one row per finding in review-log.md, because we are measuring whether the extra passes find real defects or only noise.

When Vera or Lazek posts a comment that asks for a change, fix that change on the same branch before calling the work done. An approved verdict, or a risk note with no requested change, is not a fix.

For security reviews of PRs touching auth, RLS, Edge Functions, or user data: read the diff and code first, without the issue or PR description, because the stated rationale can normalize a vulnerability.
