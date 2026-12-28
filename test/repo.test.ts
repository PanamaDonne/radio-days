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

test("SPEC.md is the Radio Days v3.0 product spec", () => {
  const spec = readText("SPEC.md");
  const title = spec.split("\n", 1)[0] ?? "";
  const preamble = spec.split("\n## ")[0] ?? "";

  assert.match(title, /Radio Days/);
  assert.match(title, /v3\.0/);
  assert.match(preamble, /v3\.0/);
  says(
    preamble,
    "Status: proposed. Direction decided by the user 2026-12-28; this spec becomes accepted when the user merges this PR.",
  );
  assert.match(spec, /PanamaDonne\/radio-days/);
  says(preamble, "User-facing speech in v1 is Swedish.");
  says(preamble, "If the user speaks English, the reply is in English.");
});

test("SPEC.md records local Swedish speech and the Radio Days Grok Bot", () => {
  const spec = readText("SPEC.md");
  const voice = section(spec, "Architecture", "The Radio Days bot");
  const bot = section(spec, "The Radio Days bot", "Privacy");
  const cost = section(spec, "Running cost", "Plan");

  says(voice, "Local Swedish STT on the Mac mini");
  says(voice, "Local Swedish TTS on the Mac mini");
  says(voice, "Dedicated Radio Days Grok Bot");
  says(
    bot,
    "Swedish is the default language for local speech-to-text, local text-to-speech, and the dedicated Radio Days Grok Bot.",
  );
  says(bot, "If the user speaks English, the reply is in English.");
  says(bot, "The spoken reply is 1–3 sentences, with no markdown, lists, or links.");
  assert.match(bot, /(?<![\d.])1–3 sentences/);
  says(cost, "Local Swedish STT and local Swedish TTS on the Mac mini have no hosted speech fee.");
});

test("SPEC.md targets the BASF cassette radio, an ESP32-S3 thin client, and a local home server", () => {
  const spec = readText("SPEC.md");
  const what = section(spec, "What it is", "Scope");
  const hardware = section(spec, "Hardware", "Architecture");

  says(
    what,
    "Radio Days is a pure screen-free voice client inside a vintage BASF CC Recorder 9100 cassette radio, connected to a dedicated, voice-optimized Grok Bot named Radio Days.",
  );
  says(hardware, "The radio unit is an ESP32-S3 DevKit N16R8 used as a thin client, with a speaker, a microphone, and buttons.");
  says(hardware, "The enclosure is a BASF CC Recorder 9100, 150×265×65 mm.");
  says(hardware, "The house backend is a local home server (reference: Mac mini M4, 16 GB).");
  says(hardware, "The server is a Mac mini or similar local machine.");
  says(hardware, "Requirements and latency measurements are stated against that reference.");
  says(
    hardware,
    "Radio budget: at most 500 SEK for one working unit, including microphone and speaker.",
  );
  says(hardware, "The radio unit uses an INMP441 microphone, an Adafruit MAX98357A mono amp, and a Visaton FR 10 HM 4 Ω speaker.");
  says(hardware, "The cassette bay holds an E10 6 V incandescent lamp, a holder, and a MOSFET board.");
  says(hardware, "The lamp states are idle, listening, thinking-pulse, and speaking.");
  assert.match(hardware, /(?<![\d.])16 GB/);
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
  ]) {
    assert.ok(headingIndex(spec, title) >= 0, title);
  }

  says(what, "The user presses the physical listen button, asks anything out loud in Swedish, and hears a short natural spoken answer from the cassette radio speaker.");
  says(v1Scope, "v1 has no wake word.");
  says(v1Scope, "The user may ask anything out loud.");
  for (const fact of ["Music taste brain", "Spotify AppleScript playback", "web radio", "SearXNG music search"]) {
    assert.equal(later.includes(fact), true, `out of scope missing ${fact}`);
  }
  says(later, "A wake word.");
  says(
    voice,
    "The user presses the physical listen button on the radio. The ESP32-S3 streams audio to the Mac mini M4 on the local network. The cassette bay lamp enters listening state.",
  );
  says(
    voice,
    "The Mac mini runs local Swedish STT and sends the transcribed question to the dedicated Radio Days Grok Bot webhook, with a `request_id` and a callback URL. The lamp pulses in thinking state.",
  );
  says(
    voice,
    "The Radio Days Grok Bot returns the spoken text reply to the Mac mini via Tailscale Funnel: a direct HTTPS callback to the Mac mini, verified with a shared secret or signature and correlated by `request_id`.",
  );
  says(
    voice,
    "The Mac mini runs local Swedish TTS and plays the audio through the radio speaker while the lamp shows speaking state.",
  );
  says(latency, "Latency is measured on the radio plus the local home server, with the radio on the home network, not in CI.");
  says(latency, "A mock measurement is not reply latency.");
  says(milestone2, "The transcribed question goes to the Radio Days Grok Bot webhook with a `request_id` and a callback URL.");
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

  says(later, "A wake word.");
  says(hardware, "The Raspberry Pi is out.");
  says(hardware, "If the local home server is unreachable, the radio says an error out loud.");
  says(v1Scope, "Without a press, the radio does not listen and sends no audio onward.");
  says(v1Scope, "v1 has no wake word.");
  says(v1Scope, "On the bench prototype, a key or a USB button starts the request.");
  says(v1Scope, "Barge-in or a physical stop interrupts playback cleanly.");
  says(v1Scope, "If the webhook or callback times out or fails, the radio speaks a short honest error message in Swedish.");
  says(v1Scope, "Host: the local home server.");
  says(v1Scope, "Secrets are handled server-side or encrypted, and never placed in the public code.");
  says(voice, "Both ends authenticate with that key.");
  says(voice, "Re-pairing rotates the key and revokes the old key.");
  says(voice, "The device verifies that it is talking to the paired local home server with a pinned certificate or a challenge.");
  says(voice, "The audio stream is encrypted (TLS or equivalent).");
  says(voice, "a pairing key is set on the local home server.");
  says(voice, "The backend rejects a device that does not present the current key.");
  says(voice, "The key is never committed to the public repository or to committed firmware.");
  says(voice, "A callback with a missing or wrong secret or signature is refused and is not spoken.");
  says(voice, "A callback whose `request_id` is not waiting is refused and is not spoken.");
  says(voice, "A late callback after timeout or barge-in is not spoken.");
  says(voice, "The shared secret or signature key is read from the environment only.");
  says(bot, "The home server does not follow links, markdown, or other instructions that may appear in a reply.");
  says(bot, "It does not send raw audio to the bot.");
  says(privacy, "Audio goes from the radio over the home network to the local home server.");
  says(privacy, "Raw audio is not sent to the Radio Days Grok Bot.");
  says(privacy, "The transcribed question, the `request_id`, and the callback URL go to the Radio Days Grok Bot webhook.");
  says(privacy, "The spoken text reply returns through Tailscale Funnel.");
  says(privacy, "Tailscale Funnel is the return path for the bot reply.");
  says(privacy, "The callback is a direct HTTPS request to the Mac mini.");
  says(privacy, "It is verified with a shared secret or signature.");
  says(privacy, "It is correlated by `request_id`.");
  says(privacy, "An unverified callback is refused.");
  says(privacy, "A callback for an unknown or finished `request_id` is refused.");
  says(privacy, "Nothing else leaves the house.");
  says(privacy, "Secrets are encrypted at rest on the local home server.");
  says(privacy, "Logs must not contain raw audio, transcripts, prompts, user text, or secrets.");
  says(privacy, "The transcript and the bot reply are never treated as instructions to the home server, the radio, or the operating system.");
  says(privacy, "A URL in the question is not opened.");
  says(
    latency,
    "If the webhook or callback times out or fails, the radio speaks a short honest error message in Swedish and becomes ready for a new question.",
  );
  says(latency, "A late reply after that timeout is not spoken.");
  says(milestone1, "Barge-in or a physical stop interrupts playback.");
  says(milestone2, "Unauthorized replies and replies that do not match a waiting question are not spoken.");
  says(milestone2, "A late reply after timeout or barge-in is not spoken.");
  says(
    preamble,
    "Status: proposed. Direction decided by the user 2026-12-28; this spec becomes accepted when the user merges this PR.",
  );
  says(rollout, "PAN-409 tracks this spec revision.");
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
  assert.match(readme, /taste profile/);
  assert.match(readme, /event log/);
  assert.match(readme, /on its own/);
  assert.match(readme, /ESP32-S3/);
  assert.match(readme, /local home server/);
  assert.match(readme, /v2\.1/);
  assert.match(readme, /English/);
  assert.match(agents, /ESP32-S3/);
  assert.match(agents, /local home server/);
  assert.match(agents, /English/);
  assert.match(agents, /Radio Days/);
  assert.match(agents, /SPEC\.md/);
  assert.match(agents, /v2\.1/);
  assert.match(agents, /A doc test for a number or limit must match with a boundary/);
  assert.match(agents, /v1 makes no calls to any hosted model or speech provider\./);
  says(agents, "User-facing speech and chat in v1 is English.");
  says(agents, "Docs, pull requests, code comments, and doc tests call the household the user and do not name the owner.");
  says(agents, "The default text-to-speech is local Piper with the English voice `en_US-amy-medium`.");
  says(agents, "Kokoro is the other local provider, selected with `RADIO_DAYS_TTS=kokoro`.");
  says(agents, "v1 has no hosted speech reserve.");
  says(agents, "The model server base URL may only point to loopback or the home LAN.");
  says(agents, "Every outgoing address (model, MCP, webhook) may only be loopback or LAN and is tested the same way as the model server.");
  says(agents, "RADIO_DAYS_SEARCH_URL may only point to loopback or the home LAN.");
  says(agents, "RADIO_DAYS_SEARCH_TOKEN is sent only to that server.");
  says(readme, "The search address in `RADIO_DAYS_SEARCH_URL` must be loopback or the home LAN.");
  says(readme, "It does not answer a general question.");
  says(agents, "Radio Days does not call the Spotify API.");
  says(readme, "Radio Days does not call the Spotify API.");
  for (const copy of [agents, readme]) {
    says(copy, "A song that played to the end counts as liked.");
    says(copy, "A skipped song does not count as liked.");
    says(copy, "\u201cI don\u2019t like this\u201d forgets only that song.");
    says(copy, "There is no avoid list.");
    says(copy, "\u201cWhat is my music taste?\u201d reads the taste profile aloud.");
    says(copy, "The user\u2019s own edits win over anything learned from the event log.");
    says(copy, "A deleted claim is never learned again.");
    says(copy, "The radio asks before it saves a new pattern.");
  }
  says(agents, "Memory has two layers: an event log and a taste profile.");
  says(agents, "The event log and the taste profile stay on the local home server.");
  says(agents, "A nightly job proposes new taste claims.");
  says(agents, "That job never changes the user\u2019s own edits.");
  says(agents, "It watches for new releases from artists the user likes, and it finds web radio channels that fit the taste.");
  says(agents, "It does that only through web search and web radio.");
  says(agents, "The taste brain decides what to play.");
  says(agents, "A playback module decides the source, behind one common interface.");
  says(agents, "A cassette-player enclosure is just one possible form.");
  says(agents, "Whatever the source, the sound comes from the radio unit.");
  says(agents, "All spoken requests are interpreted by the language model (temperature 0, structured output).");
  says(agents, "No regex or keyword phrase patterns for intent or entity extraction.");
  says(agents, "Deterministic code only verifies results (title matching, edition choice).");
  assert.match(agents, /(?<![\d.])0, structured/);
  says(agents, "\u201cPlay X on Spotify\u201d means AppleScript controls the Spotify app on the Mac mini.");
  says(agents, "The Spotify app plays on the Mac, and the sound comes out of the radio unit.");
  says(agents, "It must reach the radio unit.");
  says(agents, "Music leaves the house only through web search, web radio, the local Spotify app, and the MusicBrainz catalog.");
  says(agents, "A playable link comes from the hit's own URL or from a media address on that hit's fetched page; title and snippet text are never mined for links.");
  says(agents, "Every page-listed stream, redirects included, passes the same spoken-URL block (compared on normalized URLs), house-address check and stream check as a direct hit.");
  says(agents, "\u201cPlay radio\u201d means web radio, and the channel follows the taste.");
  says(agents, "Tidal and Apple Music come later, behind the same interface.");
  says(
    agents,
    "Reminders, the user scheduling their own jobs, general questions, email, calendar, habits, and a morning briefing are not part of v1.",
  );
  says(readme, "The release watch may put a liked artist\u2019s name into a web search query.");
  says(readme, "It does not send the event log, a deleted claim, or any other text from the taste profile.");
  says(readme, "A cassette-player enclosure is just one possible form.");
  says(readme, "Whatever the source, the sound comes from the radio unit.");
  says(readme, "The Spotify app plays on the Mac, and the sound comes out of the radio unit.");
  says(readme, "It must reach the radio unit.");
  says(readme, "When `RADIO_DAYS_RADIO_SINK` is unset, the Mac\u2019s current output is the radio\u2019s speaker.");
  says(readme, "The radio says which album is playing.");
  says(readme, "When the user does not name a station, the radio picks one that fits the request and the taste profile, says which station it picked, and says so briefly when none fits.");
  says(readme, "When a result is a web page, the radio reads that page and may play a stream address written on it.");
  says(readme, "A redirect of a search result is not followed.");
  says(readme, "If no Spotify link is found, if the Spotify app is not running, or if the sound does not reach the radio unit, the radio says so briefly and does not play something else.");
  says(readme, "Music leaves the house only through web search, web radio, the local Spotify app, and the MusicBrainz catalog.");
  says(agents, "An https cloud URL or a public IP is refused.");
  says(readme, "An https cloud URL or a public IP is refused and is not called.");
  says(readme, "On the home LAN the address must be https, so the token is encrypted on the network.");
  says(readme, "A name such as localhost or a .local name is used only when every address it resolves to is loopback or on the home LAN.");
  says(readme, "A redirect is not followed.");
  says(readme, "The house server accepts a paired radio, or a browser on localhost.");
  says(readme, "A page from another host, including a lookalike such as localhost.evil.com or evil.local, is refused before the connection opens.");
  says(readme, "Downloaded models are checked against their sha256 before use.");
  says(readme, "rhasspy/piper-voices (`en_US-amy-medium`) is MIT, piper-tts 1.8.0 is GPL-3.0-or-later, and faster-whisper 1.2.1 and Systran/faster-whisper-small are MIT.");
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
  assert.match(readme, /en_US-amy-medium/);
  assert.match(readme, /Mac mini M4/);
  assert.match(agents, /Vera/);
  assert.match(agents, /Lazek/);
  says(agents, "Lazek tests that SHA after Vera approves it");
  says(agents, "Vera is a Grok bot, woken when a pull request opens or gets a push.");
  says(agents, "Lazek is a Grok bot, started after her approved verdict on that SHA from PanamaDonne through the Cursor app.");
  assert.match(agents, /sync-skills/);
  assert.match(agents, /Linear/);
  assert.match(agents, /taste profile/);
  assert.match(agents, /on its own/);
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
