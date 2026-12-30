import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);

function readText(path: string): string {
  return readFileSync(new URL(path, root), "utf8");
}

function readJson(path: string): unknown {
  return JSON.parse(readText(path)) as unknown;
}

function between(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `missing ${start}`);
  const to = text.indexOf(end, from + start.length);
  assert.ok(to >= from, `missing ${end}`);
  return text.slice(from, to);
}

function headingIndex(text: string, title: string): number {
  const line = text.split("\n").find((entry) => /^#{1,3} /.test(entry) && entry.includes(title));
  assert.ok(line, `missing heading ${title}`);
  return text.indexOf(line);
}

function section(text: string, title: string, nextTitle: string): string {
  const from = headingIndex(text, title);
  const to = headingIndex(text, nextTitle);
  assert.ok(to > from, `${title} before ${nextTitle}`);
  return text.slice(from, to);
}

function says(text: string, sentence: string): void {
  assert.equal(text.includes(sentence), true, sentence);
}

function repoFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      found.push(...repoFiles(full));
    } else if (entry.isFile()) {
      found.push(full);
    }
  }
  return found;
}

test("package scripts expose typecheck, lint, test, and check", () => {
  const pkg = readJson("package.json") as {
    scripts?: Record<string, string>;
  };

  assert.equal(pkg.scripts?.typecheck, "tsc --noEmit");
  assert.equal(pkg.scripts?.lint, "eslint .");
  assert.equal(
    pkg.scripts?.test,
    'node --experimental-strip-types --test "test/**/*.test.ts"',
  );
  assert.equal(pkg.scripts?.check, "npm run typecheck && npm run lint && npm run test");
});

test("TypeScript is strict and includes src and tests", () => {
  const tsconfig = readJson("tsconfig.json") as {
    compilerOptions?: { strict?: boolean; noEmit?: boolean };
    include?: string[];
  };

  assert.equal(tsconfig.compilerOptions?.strict, true);
  assert.equal(tsconfig.compilerOptions?.noEmit, true);
  assert.ok(tsconfig.include?.includes("src/**/*.ts"));
  assert.ok(tsconfig.include?.includes("test/**/*.ts"));
  assert.ok(tsconfig.include?.includes("scripts/**/*.ts"));
});

test("AGENTS.md fixes a Vera or Lazek change on the same branch", () => {
  const agents = readText("AGENTS.md");
  says(
    agents,
    "When Vera or Lazek posts a comment that asks for a change, fix that change on the same branch before calling the work done.",
  );
  says(agents, "An approved verdict, or a risk note with no requested change, is not a fix.");
});

test("AGENTS.md names the check commands and stays short", () => {
  const agents = readText("AGENTS.md");
  const lineCount = agents.split("\n").length;

  assert.match(agents, /npm run typecheck/);
  assert.match(agents, /npm run lint/);
  assert.match(agents, /npm run test/);
  assert.match(agents, /node --experimental-strip-types --test test\/repo\.test\.ts/);
  assert.ok(lineCount < 200, `AGENTS.md is ${lineCount} lines`);
});

test("CI runs typecheck, lint, and tests on pull requests", () => {
  const ci = readText(".github/workflows/ci.yml");

  assert.match(ci, /pull_request:/);
  assert.match(ci, /npm run typecheck/);
  assert.match(ci, /npm run lint/);
  assert.match(ci, /npm run test/);
  assert.match(ci, /src\/readme-install\.ts/);
});

test("CI scans for secrets and vulnerable dependencies", () => {
  const ci = readText(".github/workflows/ci.yml");

  assert.match(ci, /gitleaks detect --source \. --redact --exit-code 1/);
  assert.match(ci, /npm audit/);
});

test("SPEC.md is the Radio Days v4.0 product spec", () => {
  const spec = readText("SPEC.md");
  const title = spec.split("\n", 1)[0] ?? "";
  const preamble = spec.split("\n## ")[0] ?? "";

  assert.match(title, /Radio Days/);
  assert.match(title, /v4\.0/);
  assert.match(preamble, /v4\.0/);
  says(
    preamble,
    "Status: proposed. Direction decided by the user 2026-12-30; this spec becomes accepted when the user merges this PR.",
  );
  assert.match(spec, /PanamaDonne\/radio-days/);
  says(preamble, "User-facing speech in v1 is English.");
  says(preamble, "If the user speaks Swedish, the reply is in Swedish.");
});

test("SPEC.md records cloud speech and the Radio Days Grok Bot", () => {
  const spec = readText("SPEC.md");
  const voice = section(spec, "Architecture", "The Radio Days bot");
  const bot = section(spec, "The Radio Days bot", "Privacy");
  const cost = section(spec, "Running cost", "Plan");

  says(voice, "ElevenLabs, called only from the Edge Function");
  says(voice, "Dedicated Radio Days Grok Bot");
  says(voice, "Whole recordings use Scribe v3.");
  says(voice, "Streaming uses Scribe v3 Live.");
  says(voice, "Both handle English and Swedish, so the language rule holds: English default, Swedish when the user speaks Swedish.");
  says(voice, "The model is ElevenLabs v4 Turbo, a low-latency realtime model for English and Swedish.");
  says(voice, "The ElevenLabs API key is never in firmware.");
  says(voice, "The Edge Function runs ElevenLabs text-to-speech for that reply.");
  says(
    bot,
    "English is the default language for cloud speech-to-text, cloud text-to-speech, and the dedicated Radio Days Grok Bot.",
  );
  says(bot, "If the user speaks Swedish, the reply is in Swedish.");
  says(bot, "The spoken reply is 1–3 sentences, with no markdown, lists, or links.");
  assert.match(bot, /(?<![\d.])1–3 sentences/);
  says(cost, "Each question costs API fees.");
});

test("SPEC.md targets the BASF cassette radio and a standalone ESP32-S3 thin client", () => {
  const spec = readText("SPEC.md");
  const what = section(spec, "What it is", "Scope");
  const hardware = section(spec, "Hardware", "Architecture");

  says(
    what,
    "Radio Days is a pure screen-free voice client inside a vintage BASF CC Recorder 9100 cassette radio, connected to a dedicated, voice-optimized Grok Bot named Radio Days.",
  );
  says(hardware, "The radio unit is an ESP32-S3 DevKit N16R8 used as a thin client, with a speaker, a microphone, and buttons.");
  says(hardware, "The enclosure is a BASF CC Recorder 9100, 150×265×65 mm.");
  says(hardware, "The chip talks to the cloud over Wi-Fi.");
  says(hardware, "There is no local home server in v1.");
  says(
    hardware,
    "Radio budget: at most 500 SEK for one working unit, including microphone and speaker.",
  );
  says(hardware, "The radio unit uses an INMP441 microphone, an Adafruit MAX98357A mono amp, and a Visaton FR 10 HM 4 Ω speaker.");
  says(hardware, "The cassette bay holds an E10 6 V incandescent lamp, a holder, and a MOSFET board.");
  says(hardware, "The lamp states are idle, listening, thinking-pulse, and speaking.");
  assert.match(hardware, /(?<![\d.])500 SEK/);
  assert.match(hardware, /150×265×65 mm/);
});

test("SPEC.md describes a screen-free voice client", () => {
  const spec = readText("SPEC.md");
  const what = section(spec, "What it is", "Scope");
  const v1Scope = section(spec, "In scope for v1", "Out of scope");
  const later = section(spec, "Out of scope", "What changes");
  const voice = section(spec, "Architecture", "The Radio Days bot");
  const latency = section(spec, "Latency and failure", "Running cost");
  const milestone2 = between(spec, "**Milestone 2:", "**Milestone 3:");

  for (const title of [
    "The Radio Days bot",
    "Privacy, security and the return path",
    "Running cost",
    "Latency and failure",
    "Measurement, not an open product decision",
    "Trade-offs",
  ]) {
    assert.ok(headingIndex(spec, title) >= 0, title);
  }

  says(what, "The user presses the physical listen button, asks anything out loud, and hears a short natural spoken answer from the cassette radio speaker.");
  says(what, "The default language is English.");
  says(what, "If the user speaks Swedish, the reply is in Swedish.");
  says(v1Scope, "v1 has no wake word.");
  says(v1Scope, "The user may ask anything out loud.");
  for (const fact of ["Music taste brain", "Spotify via AppleScript", "web radio", "SearXNG music search"]) {
    assert.equal(later.includes(fact), true, `out of scope missing ${fact}`);
  }
  says(later, "A wake word.");
  says(later, "Spotify is parked for later.");
  says(voice, "The ESP32-S3 streams microphone audio from the INMP441 over Wi-Fi to the Supabase Edge Function.");
  says(voice, "the webhook key as a Bearer token");
  says(voice, "The Edge Function writes the reply to a reply table.");
  says(voice, "a WebSocket subscription on that table, filtered by its device");
  says(voice, "The Edge Function runs ElevenLabs text-to-speech for that reply.");
  says(voice, "The radio fetches the answer audio from the Edge Function over HTTPS and plays it through the MAX98357A while the lamp shows speaking state.");
  says(latency, "Latency is measured on the radio plus the cloud path, with the radio on Wi-Fi, not in CI.");
  says(latency, "A mock measurement is not reply latency.");
  says(latency, "An answer aims to start speaking within 8 seconds of the end of speech on the radio over Wi-Fi.");
  assert.match(latency, /(?<![\d.])8 seconds/);
  assert.match(latency, /(?<![\d.])10 seconds/);
  assert.match(latency, /(?<![\d.])15 seconds/);
  assert.match(latency, /(?<![\d.])120 seconds/);
  says(milestone2, "The Edge Function sends audio to ElevenLabs speech-to-text, then the transcript to the Radio Days Grok Bot webhook with a `request_id` and a callback URL.");
});

test("SPEC.md safety limits fail when a locked fact changes", () => {
  const spec = readText("SPEC.md");
  const later = section(spec, "Out of scope", "What changes");
  const v1Scope = section(spec, "In scope for v1", "Out of scope");
  const preamble = spec.slice(0, headingIndex(spec, "What it is"));
  const hardware = section(spec, "Hardware", "Architecture");
  const voice = section(spec, "Architecture", "The Radio Days bot");
  const bot = section(spec, "The Radio Days bot", "Privacy");
  const privacy = section(spec, "Privacy, security and the return path", "Latency");
  const latency = section(spec, "Latency and failure", "Running cost");
  const rollout = section(spec, "Process and workflow", "Impact");
  const milestone1 = between(spec, "**Milestone 1:", "**Milestone 2:");
  const milestone2 = between(spec, "**Milestone 2:", "**Milestone 3:");
  const milestone3 = between(spec, "**Milestone 3:", "**Milestone: Demo video");

  says(later, "A wake word.");
  says(hardware, "The Raspberry Pi is out.");
  says(hardware, "If Wi-Fi or the Edge Function is unreachable, the radio says an error out loud.");
  says(v1Scope, "Without a press, the radio does not listen and sends no audio onward.");
  says(v1Scope, "v1 has no wake word.");
  says(v1Scope, "On the bench prototype, a key or a USB button starts the request.");
  says(v1Scope, "Barge-in with acoustic echo cancellation on the ESP32, or a physical stop, interrupts playback cleanly.");
  says(v1Scope, "If Wi-Fi, the Edge Function, speech-to-text, the webhook, the callback, or text-to-speech times out or fails, the radio speaks a short honest error message in English.");
  says(v1Scope, "If cloud text-to-speech cannot speak that error, the radio plays a stored English error prompt.");
  says(v1Scope, "Host: the Supabase Edge Function.");
  says(v1Scope, "The ElevenLabs API key lives only as an Edge Function secret.");
  says(v1Scope, "The ESP32 never holds speech-to-text, text-to-speech, or webhook keys.");
  says(voice, "only the user may pair a radio, and only by a physical action on that radio.");
  says(voice, "The Edge Function refuses a pairing request that does not come from that physical pairing window.");
  says(voice, "An unpaired radio cannot upload audio, open Realtime, or fetch answer audio.");
  says(voice, "Re-pairing rotates the token and revokes the old token.");
  says(voice, "The Edge Function rejects a device that does not present the current token.");
  says(voice, "The token is never committed to the public repository or to committed firmware.");
  says(voice, "The ESP32 never holds speech-to-text, text-to-speech, or webhook keys.");
  says(voice, "The radio does not call the text-to-speech service itself.");
  says(voice, "A callback with a missing or wrong secret is refused and is not spoken.");
  says(voice, "A callback whose `request_id` is not waiting is refused and is not spoken.");
  says(voice, "A late callback after timeout or barge-in is not spoken.");
  says(voice, "The webhook key and the callback secret are read from Edge Function secrets only.");
  says(voice, "a filter is not access control.");
  says(voice, "Row Level Security on the reply table lets a radio read only reply rows for its own device.");
  says(voice, "The Edge Function exchanges the current device token for a short-lived Supabase Realtime JWT whose device claim matches that radio.");
  says(voice, "The radio never holds the Supabase service role key.");
  says(voice, "audio upload, the device token, Realtime, answer-audio fetch, and the callback use HTTPS or WSS with certificate validation.");
  says(voice, "The radio refuses a connection whose certificate does not validate.");
  says(voice, "the device token and the Wi-Fi password are stored in encrypted NVS with flash encryption.");
  says(bot, "The Edge Function does not follow links, markdown, or other instructions that may appear in a reply.");
  says(bot, "It does not send raw audio to the bot.");
  says(privacy, "Voice audio goes from the radio over Wi-Fi to the Edge Function and then to the cloud speech services.");
  says(privacy, "Raw audio is not sent to the Radio Days Grok Bot.");
  says(privacy, "The transcribed question, the `request_id`, and the callback URL go to the Radio Days Grok Bot webhook.");
  says(privacy, "The spoken text reply returns to the Edge Function callback.");
  says(privacy, "The callback on the Edge Function is the return path for the bot reply.");
  says(privacy, "The callback URL is HTTPS.");
  says(privacy, "The callback is verified with a shared secret.");
  says(privacy, "It is correlated by `request_id`.");
  says(privacy, "An unverified callback is refused.");
  says(privacy, "A callback for an unknown or finished `request_id` is refused.");
  says(privacy, "Row Level Security and the device claim in the Realtime JWT enforce that the radio reads only its own answers.");
  says(privacy, "Audio upload, the device token, Realtime, answer-audio fetch, and the callback use HTTPS or WSS with certificate validation.");
  says(privacy, "The radio refuses a connection whose certificate does not validate.");
  says(privacy, "The old local-only principle no longer applies.");
  says(privacy, "The ElevenLabs API key is never in firmware.");
  says(privacy, "The ESP32 never holds those keys.");
  says(privacy, "The device token and the Wi-Fi password are stored in encrypted NVS with flash encryption.");
  says(privacy, "Logs must not contain raw audio, transcripts, prompts, user text, or secrets.");
  says(privacy, "The transcript and the bot reply are never treated as instructions to the Edge Function, the radio, or the operating system.");
  says(privacy, "A URL in the question is not opened.");
  says(
    latency,
    "If Wi-Fi, the Edge Function, speech-to-text, the webhook, the callback, or text-to-speech times out or fails, the radio speaks a short honest error message in English and becomes ready for a new question.",
  );
  says(latency, "If speech-to-text fails, the Edge Function does not send a transcript to the bot, and the radio speaks that error.");
  says(latency, "If text-to-speech fails, the radio does not play a partial answer.");
  says(latency, "If cloud text-to-speech cannot speak the error, the radio plays a stored English error prompt.");
  says(latency, "A late reply after that timeout is not spoken.");
  says(latency, "After the button the radio waits at most 10 seconds for speech to start.");
  says(latency, "An utterance ends at the latest after 15 seconds.");
  says(latency, "Cloud speech-to-text times out after 15 seconds.");
  says(latency, "The webhook post times out after 15 seconds.");
  says(latency, "The radio waits at most 120 seconds for the callback.");
  says(latency, "Answer-audio fetch times out after 15 seconds.");
  says(milestone1, "The ESP32 never holds speech-to-text, text-to-speech, or webhook keys.");
  says(milestone1, "Only the user may pair a radio, and only by a physical action on that radio.");
  says(milestone2, "Row Level Security and the device claim in the Realtime JWT enforce that the radio reads only its own answers.");
  says(milestone2, "The Edge Function runs ElevenLabs text-to-speech, and the radio fetches the answer audio from the Edge Function over HTTPS.");
  says(milestone2, "Unauthorized replies and replies that do not match a waiting question are not spoken.");
  says(milestone2, "A late reply after timeout or barge-in is not spoken.");
  says(milestone2, "If speech-to-text or text-to-speech fails, the radio speaks a short honest English error, or plays a stored English error prompt when cloud text-to-speech cannot speak.");
  says(milestone3, "Barge-in with acoustic echo cancellation interrupts playback.");
  says(
    preamble,
    "Status: proposed. Direction decided by the user 2026-12-30; this spec becomes accepted when the user merges this PR.",
  );
  says(rollout, "This spec revision has no Linear issue key yet.");
});

test("SPEC.md records English as the default spoken language", () => {
  const spec = readText("SPEC.md");
  const heading = headingIndex(spec, "English default language");
  const body = spec.slice(heading);

  says(body, "Cloud speech-to-text defaults to English.");
  says(body, "Cloud text-to-speech defaults to English.");
  says(body, "Spoken status and error prompts are English.");
  says(body, "If the user speaks Swedish, the reply is in Swedish.");
  says(body, "Cloud speech-to-text and cloud text-to-speech follow that same rule.");
  says(body, "Scribe v3, Scribe v3 Live, and ElevenLabs v4 Turbo handle English and Swedish.");
  says(body, "All answers still come from the Radio Days Grok Bot.");
});

test("SPEC.md names the standalone trade-offs", () => {
  const spec = readText("SPEC.md");
  const heading = headingIndex(spec, "Trade-offs");
  const body = spec.slice(heading);

  says(body, "Voice audio goes to cloud services.");
  says(body, "Each question costs API fees.");
  says(body, "The old local-only principle no longer applies.");
  says(body, "The radio depends on Wi-Fi.");
  says(body, "Streaming speech can cut latency.");
  says(body, "It does not create a second answer path.");
});

test("SPEC.md and AGENTS.md keep doc tests on short key facts", () => {
  const spec = readText("SPEC.md");
  const agents = readText("AGENTS.md");
  const noForbidden = "No forbidden-word test is allowed.";
  const notExact =
    "A doc test must not match section numbers, cross-references, or whole tables or paragraphs exactly.";
  const notBrittle = "If a harmless rewording turns CI red, the test is too brittle.";
  const keyFacts =
    "Tests of SPEC.md and docs check structure and a few short key facts per section.";
  says(agents, keyFacts);
  says(agents, noForbidden);
  says(agents, notExact);
  says(agents, notBrittle);
  const rollout = section(spec, "Process and workflow", "Impact");
  says(rollout, keyFacts);
  says(rollout, noForbidden);
  says(rollout, notExact);
  says(rollout, notBrittle);
});

test("README and AGENTS.md describe Radio Days and point at SPEC.md", () => {
  const readme = readText("README.md");
  const agents = readText("AGENTS.md");

  assert.match(readme, /Radio Days/);
  assert.match(readme, /\[SPEC\.md\]\(SPEC\.md\)/);
  assert.match(readme, /ESP32-S3/);
  assert.match(readme, /Wi-Fi/);
  assert.match(readme, /v4\.0/);
  assert.match(readme, /Swedish/);
  says(readme, "The ESP32-S3 talks directly to the cloud over Wi-Fi.");
  says(readme, "ElevenLabs speech-to-text, then the transcript to the Radio Days Grok Bot webhook.");
  says(readme, "plays ElevenLabs text-to-speech through the speaker.");
  says(readme, "Every answer comes from the Radio Days Grok Bot.");
  says(readme, "The Mac-mini home server, local Whisper, local Piper, Tailscale Funnel, local fast answers, and Spotify via AppleScript on `main` are legacy.");
  assert.match(agents, /ESP32-S3/);
  assert.match(agents, /local home server/);
  assert.match(agents, /Swedish/);
  assert.match(agents, /Radio Days/);
  assert.match(agents, /SPEC\.md/);
  assert.match(agents, /v3\.1/);
  assert.match(agents, /A doc test for a number or limit must match with a boundary/);
  says(agents, "User-facing speech in v1 is English.");
  says(agents, "If the user speaks Swedish, the reply is in Swedish.");
  says(agents, "Docs, pull requests, code comments, and doc tests call the household the user and do not name the owner.");
  says(agents, "The default speech-to-text language is English (`en`), with Swedish when the user speaks Swedish.");
  says(agents, "The default text-to-speech is local Piper with the English voice `en_US-lessac-medium`.");
  says(agents, "Kokoro is the other local provider, selected with `RADIO_DAYS_TTS=kokoro`.");
  says(agents, "Barge-in or a physical stop interrupts playback.");
  says(agents, "The model server base URL may only point to loopback or the home LAN.");
  says(agents, "Speech provider addresses stay on loopback or the home LAN and are tested the same way as the model server.");
  says(agents, "Without a press, the radio does not listen and sends no audio onward.");
  says(agents, "v1 has no wake word.");
  says(agents, "The transcript and any later bot reply are never treated as instructions.");
  says(agents, "A URL in the question is not opened.");
  says(
    agents,
    "Reminders, the user scheduling their own jobs, email, calendar, habits, and a morning briefing are not part of v1.",
  );
  says(agents, "An https cloud URL or a public IP is refused.");
  says(readme, "Radio Days is a pure screen-free voice client.");
  says(readme, "This section describes the legacy Mac-mini runtime on `main`.");
  says(readme, "The enclosure is a BASF CC Recorder 9100, 150×265×65 mm.");
  says(readme, "An https cloud URL or a public IP is refused and is not called.");
  says(readme, "On the home LAN the address must be https, so the token is encrypted on the network.");
  says(readme, "A name such as localhost or a .local name is used only when every address it resolves to is loopback or on the home LAN.");
  says(readme, "A redirect is not followed.");
  says(readme, "The house server accepts a paired radio, or a browser on localhost.");
  says(readme, "A page from another host, including a lookalike such as localhost.evil.com or evil.local, is refused before the connection opens.");
  says(readme, "Downloaded models are checked against their sha256 before use.");
  says(readme, "rhasspy/piper-voices (`en_US-lessac-medium` and `sv_SE-nst-medium`) is MIT, piper-tts 1.8.0 is GPL-3.0-or-later, and faster-whisper 1.2.1 and Systran/faster-whisper-small are MIT.");
  says(readme, "On this bench, `npm run radio` in the foreground treats a key, or a USB button that types a key, as that button.");
  says(readme, "Without a press, it sends no audio.");
  assert.match(readme, /npm run server/);
  const npmCi = readme.indexOf("npm ci");
  const precheck = readme.indexOf("sh scripts/precheck-container.sh");
  const server = readme.indexOf("npm run server");
  assert.ok(npmCi >= 0 && npmCi < server);
  assert.ok(precheck >= 0 && precheck < server);
  assert.match(readme, /127\.0\.0\.1/);
  assert.match(readme, /Systran\/faster-whisper-small/);
  assert.match(readme, /en_US-lessac-medium/);
  says(readme, "The voice worker transcribes English by default, and Swedish when the user speaks Swedish.");
  says(readme, "If the house server is not reachable, the radio writes `The home server cannot be reached.`");
  assert.match(readme, /Mac mini M4/);
  assert.match(agents, /Vera/);
  assert.match(agents, /Lazek/);
  says(agents, "Lazek tests that SHA after Vera approves it");
  says(agents, "Vera is a Grok bot, woken when a pull request opens or gets a push.");
  says(agents, "Lazek is a Grok bot, started after her approved verdict on that SHA from PanamaDonne through the Cursor app.");
  assert.match(agents, /sync-skills/);
  assert.match(agents, /Linear/);
  assert.match(agents, /token cap/);
  assert.match(agents, /key facts/);
});

test("repo files do not use the retired team-engine name prefix", () => {
  const retiredPrefix = ["laget", "-"].join("");
  const hits = repoFiles(fileURLToPath(root)).filter((file) =>
    readFileSync(file, "utf8").includes(retiredPrefix),
  );
  assert.deepEqual(hits, []);
});

test("the team engine command, config, and sources are gone", () => {
  const pkg = readJson("package.json") as {
    name?: string;
    description?: string;
    scripts?: Record<string, string>;
  };

  assert.equal(pkg.name, "radio-days");
  assert.equal(pkg.scripts?.team, undefined);
  assert.equal(pkg.description?.includes("team of agents"), false);
  for (const path of [
    "example-team.json",
    "src/team-cli.ts",
    "src/team-run.ts",
    "src/team.ts",
    "src/providers.ts",
    "src/runner.ts",
    "src/handoff.ts",
    "src/roles.ts",
    "src/client.ts",
    "src/budget.ts",
    "src/context.ts",
    "src/index.ts",
  ]) {
    assert.equal(existsSync(new URL(`../${path}`, import.meta.url)), false, path);
  }
});
