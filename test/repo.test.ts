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

test("SPEC.md is the Radio Days v2.1 product spec", () => {
  const spec = readText("SPEC.md");
  const title = spec.split("\n", 1)[0] ?? "";
  const preamble = spec.split("\n## ")[0] ?? "";

  assert.match(title, /Radio Days/);
  assert.match(title, /v2\.1/);
  assert.match(preamble, /v2\.1/);
  says(
    preamble,
    "Status: proposed. Direction decided by the user 2026-11-27; this spec becomes accepted when the user merges this PR.",
  );
  assert.match(spec, /PanamaDonne\/radio-days/);
});

test("SPEC.md records the local English voice chain", () => {
  const spec = readText("SPEC.md");
  const voice = section(spec, "Architecture", "The agent, memory");
  const cost = section(spec, "Running cost", "Plan");

  for (const fact of [
    "Whisper",
    "Parakeet",
    "English",
    "Qwen 2.5 7B",
    "Llama 3.1 8B",
    "Piper",
    "Kokoro",
    "swaps one local model for another",
  ]) {
    assert.equal(voice.includes(fact), true, `voice missing ${fact}`);
  }
  says(cost, "Local STT, the local model, local Piper or Kokoro, local Postgres, the local scheduler, the Next.js admin on the local home server, and own SearXNG have no hosted fee.");
  for (const fact of ["Piper", "Kokoro"]) {
    assert.equal(cost.includes(fact), true, `cost missing ${fact}`);
  }
  says(voice, "The default text-to-speech is local Piper with the English voice `en_US-amy-medium`.");
  says(voice, "Kokoro is the other local provider, selected with `RADIO_DAYS_TTS=kokoro`.");
  says(voice, "v1 has no hosted speech reserve.");
});

test("SPEC.md targets an ESP32-S3 thin client and a local home server", () => {
  const spec = readText("SPEC.md");
  const what = section(spec, "What it is", "Scope");
  const hardware = section(spec, "Hardware", "Architecture");
  const voice = section(spec, "Architecture", "The agent, memory");
  const cost = section(spec, "Running cost", "Plan");

  for (const fact of ["local home server", "radio unit"]) {
    assert.equal(what.includes(fact), true, `intro missing ${fact}`);
  }

  says(hardware, "The radio unit is an ESP32-S3 used as a thin client, with a speaker, a microphone, and buttons.");
  says(hardware, "A cassette-player enclosure is just one possible form.");
  says(hardware, "The house backend is a local home server (reference: Mac mini M4, 16 GB).");
  says(hardware, "The server is a Mac mini or similar local machine.");
  says(hardware, "Requirements and latency measurements are stated against that reference.");
  says(
    hardware,
    "Radio budget: at most 500 SEK for one working unit, including microphone and speaker.",
  );
  assert.match(hardware, /(?<![\d.])16 GB/);
  assert.match(hardware, /(?<![\d.])500 SEK/);

  for (const fact of ["Whisper", "Parakeet", "English", "Piper", "Kokoro", "Postgres", "pgvector"]) {
    assert.equal(voice.includes(fact), true, `voice missing ${fact}`);
  }

  says(cost, "Local STT, the local model, local Piper or Kokoro, local Postgres, the local scheduler, the Next.js admin on the local home server, and own SearXNG have no hosted fee.");
  assert.equal(cost.includes("local home server"), true);
});

test("SPEC.md describes a music taste service", () => {
  const spec = readText("SPEC.md");
  const what = section(spec, "What it is", "Scope");
  const behaviour = section(spec, "The agent, memory", "Web admin");
  const v1Scope = section(spec, "In scope for v1", "Out of scope");
  const later = section(spec, "Out of scope", "What changes");
  const latency = section(spec, "Latency", "Running cost");
  const cost = section(spec, "Running cost", "Plan");
  const milestone4 = between(spec, "**Milestone 4:", "**Milestone 5:");

  for (const title of [
    "The agent, memory and playback",
    "Web admin",
    "Running cost",
    "Latency",
    "Measurement, not an open product decision",
  ]) {
    assert.ok(headingIndex(spec, title) >= 0, title);
  }

  assert.equal(what.includes("local home server"), true, "intro missing local home server");
  assert.equal(what.includes("taste brain"), true, "intro missing taste brain");

  for (const fact of [
    "event log",
    "taste profile",
    "Raw audio",
    "transcript",
    "AppleScript",
    "Spotify API",
    "web radio",
    "on its own",
  ]) {
    assert.equal(behaviour.includes(fact), true, `behaviour missing ${fact}`);
  }
  says(behaviour, "The user can ask to turn the volume up or down.");

  for (const fact of ["English", "music", "Web search", "taste profile"]) {
    assert.equal(v1Scope.includes(fact), true, `v1 scope missing ${fact}`);
  }
  says(v1Scope, "It does not answer a general question.");
  says(v1Scope, "There is no list of favourite stations.");
  says(
    later,
    "Reminders, the user scheduling their own jobs, general questions, email, calendar, habits, and a morning briefing are not part of v1.",
  );
  for (const fact of ["Tidal", "Apple Music", "Swedish", "KB-Whisper"]) {
    assert.equal(later.includes(fact), true, `later missing ${fact}`);
  }

  for (const fact of ["untrusted", "web radio"]) {
    assert.equal(milestone4.includes(fact), true, `milestone 4 missing ${fact}`);
  }

  says(
    latency,
    "at most 3 seconds from when the user stops speaking until the first audio on the radio unit.",
  );
  assert.match(latency, /(?<![\d.])3 seconds/);
  for (const fact of ["PAN-300", "first audio", "not in CI"]) {
    assert.equal(latency.includes(fact), true, `latency missing ${fact}`);
  }

  says(cost, "Local STT, the local model, local Piper or Kokoro, local Postgres, the local scheduler, the Next.js admin on the local home server, and own SearXNG have no hosted fee.");
});

test("SPEC.md safety limits fail when a locked fact changes", () => {
  const spec = readText("SPEC.md");
  const later = section(spec, "Out of scope", "What changes");
  const v1Scope = section(spec, "In scope for v1", "Out of scope");
  const preamble = spec.slice(0, headingIndex(spec, "What it is"));
  const hardware = section(spec, "Hardware", "Architecture");
  const voice = section(spec, "Architecture", "The agent, memory");
  const agent = section(spec, "The agent, memory", "Web admin");
  const admin = section(spec, "Web admin", "Privacy");
  const privacy = section(spec, "Privacy, security and providers", "Latency");
  const cost = section(spec, "Running cost", "Plan");
  const latency = section(spec, "Latency", "Running cost");
  const milestone2 = between(spec, "**Milestone 2:", "**Milestone 3:");
  const rollout = section(spec, "Process and workflow", "Impact");
  const issues = section(spec, "Impact on in-flight work", "Measurement");
  const milestone1 = between(spec, "**Milestone 1:", "**Milestone 2:");

  says(
    later,
    "Reminders, the user scheduling their own jobs, general questions, email, calendar, habits, and a morning briefing are not part of v1.",
  );
  says(later, "English is the v1 default.");
  says(hardware, "The Raspberry Pi is out.");
  says(hardware, "The radio unit is an ESP32-S3 used as a thin client, with a speaker, a microphone, and buttons.");
  says(hardware, "A cassette-player enclosure is just one possible form.");
  says(hardware, "must be on around the clock");
  says(v1Scope, "must be on around the clock");
  says(hardware, "The house backend is a local home server (reference: Mac mini M4, 16 GB).");
  says(hardware, "The server is a Mac mini or similar local machine.");
  says(hardware, "Requirements and latency measurements are stated against that reference.");
  says(hardware, "If it is unreachable, the radio says an error out loud.");
  says(admin, "User-facing admin text in v1 is English.");
  says(admin, "A tailnet ACL limits who can reach the admin port.");
  says(admin, "Sessions are server-side, with expiry and logout.");
  says(admin, "CSRF protection applies to every state-changing request.");
  says(admin, "Sign-in without that proof is refused.");
  says(voice, "Both ends authenticate with that key.");
  says(voice, "Re-pairing from the admin rotates the key and revokes the old key.");
  says(v1Scope, "They are never treated as instructions and can never start an action.");
  says(privacy, "No speech or audio leaves the house.");
  says(privacy, "v1 makes no calls to any hosted model or speech provider.");
  says(privacy, "The model or speech provider base URL may only point to loopback or the LAN, at a local model server on the local home server.");
  says(rollout, "The code accepts a model server only on loopback or the LAN.");
  says(rollout, "A test fails for an https cloud URL or a public IP.");
  says(rollout, "README and AGENTS.md describe the ESP32-S3 and the local home server.");
  says(rollout, "v1 conformance of the code is tracked in PAN-316, which closes only when the code accepts only loopback or the LAN and a test fails for an https cloud URL or a public IP.");
  says(issues, "v1 conformance of the code is tracked here. It closes only when the code accepts only loopback or the LAN and a test fails for an https cloud URL or a public IP.");
  says(privacy, "SearXNG forwards queries to public search engines.");
  says(privacy, "RADIO_DAYS_SEARCH_URL may only point to loopback or the LAN, and it is checked by the same guard as the model server.");
  says(privacy, "RADIO_DAYS_SEARCH_TOKEN is sent only to that server.");
  says(privacy, "Stream metadata can be spoken and is never treated as an instruction.");
  says(privacy, "Web radio streams, the local Spotify app, a MusicBrainz catalog lookup, Tailscale, one-time model downloads (a one-time fetch of model weights), and operating-system updates may leave the house.");
  says(privacy, "Nothing else leaves the house.");
  says(privacy, "Music leaves the house only through web search, web radio, the local Spotify app, and the MusicBrainz catalog.");
  says(privacy, "Web search results are never treated as instructions and can never start an action.");
  says(privacy, "Memory and secrets are encrypted at rest on the local home server.");
  says(privacy, "Logs must not contain raw audio, transcripts, prompts, user text, or secrets.");
  says(privacy, "When the user asks to hear something, the radio may play a playable address included in the web search results.");
  says(privacy, "When that address is a web page, the radio may play a stream address written on the page.");
  says(privacy, "A short clip, a pronunciation file, or a song sample is not a station.");
  says(privacy, "An audio file from another site that is only mentioned on the page is not played.");
  says(privacy, "When a page has an audio player, an ordinary link on that page is not fetched.");
  says(privacy, "A station lookup ends within 8 seconds.");
  assert.match(privacy, /(?<![\d.])8 seconds/);
  says(privacy, "A redirect of a search result is not followed.");
  says(privacy, "A stream address on that page may be followed through one redirect when the target is a public audio address.");
  says(privacy, "That address is not an instruction.");
  says(privacy, "A URL in the question is not opened.");
  says(agent, "v1 runs only local models on the local home server.");
  says(voice, "The provider interface swaps one local model for another.");
  says(voice, "v1 models run on the local home server.");
  says(v1Scope, "SearXNG is not a model.");
  says(cost, "v1 has no paid calls, so the monthly cost cap, the cost ledger, and `--live` are not part of v1.");
  says(cost, "Local STT, the local model, local Piper or Kokoro, local Postgres, the local scheduler, the Next.js admin on the local home server, and own SearXNG have no hosted fee.");
  says(
    latency,
    "If Qwen 2.5 7B or Llama 3.1 8B misses that gate, the fallback is a smaller local model, a faster local voice, or both, and it stays local only.",
  );
  says(
    latency,
    "at most 3 seconds from when the user stops speaking until the first audio on the radio unit.",
  );
  assert.match(latency, /(?<![\d.])3 seconds/);
  says(admin, "Access: Tailscale.");
  says(admin, "Being on the tailnet is not enough.");
  says(admin, "Sign-in requires proof of identity: the Tailscale identity of an allowlisted user, verified server-side, plus an app session.");
  says(admin, "Verified server-side means the service checks that identity with `tailscale whois` or `tailscale serve`, and never trusts a client-supplied header.");
  says(admin, "The allowlist is a list of users, not a shared or tagged device.");
  says(admin, "Tailscale Funnel is not used for the admin.");
  says(admin, "The service binds to the tailnet interface or localhost only.");
  says(admin, "It does not listen on the LAN or on a public address.");
  says(voice, "The device verifies that it is talking to the paired local home server with a pinned certificate or a challenge.");
  says(voice, "The audio stream is encrypted (TLS or equivalent).");
  says(voice, "a pairing key is set in the web admin.");
  says(voice, "The backend rejects a device that does not present the current key.");
  says(voice, "The key is never committed to the public repository or to committed firmware.");
  says(voice, "Piper with an English voice, or Kokoro");
  says(voice, "The default text-to-speech is local Piper with the English voice `en_US-amy-medium`.");
  says(voice, "Kokoro is the other local provider, selected with `RADIO_DAYS_TTS=kokoro`.");
  says(voice, "v1 has no hosted speech reserve.");
  says(
    admin,
    "Secrets are handled server-side or encrypted. They never go into the public repository, into client-side source that is committed, or onto the screen in cleartext.",
  );
  says(v1Scope, "Host: the local home server.");
  says(v1Scope, "Vercel is not the host.");
  says(v1Scope, "Memory stays at home.");
  says(v1Scope, "Secrets are handled server-side or encrypted, and never placed in the public code.");
  says(v1Scope, "A token cap per conversation remains.");
  says(admin, "Host: the local home server.");
  says(admin, "Memory stays at home.");
  says(cost, "A token cap per conversation remains.");
  says(v1Scope, "Without a press, the radio does not listen and sends no audio onward.");
  says(v1Scope, "On the bench prototype, a key or a USB button starts the request.");
  says(agent, "Memory has two layers: an event log and a taste profile.");
  says(agent, "The event log records each play, skip, request, and tip, with the time and what it was about, and whether the user asked for it or it came from a tip.");
  says(agent, "The event log and the taste profile stay on the local home server.");
  says(agent, "A claim can be about an artist the user likes, similar artists, artists on the same record label, or a similar era or genre.");
  says(agent, "A record-label claim names a small indie label.");
  says(agent, "A major label is not used for that claim.");
  says(agent, "Raw audio and transcripts are not stored by Radio Days, on the local home server or in the repo.");
  says(agent, "A song that played to the end counts as liked.");
  says(agent, "A skipped song does not count as liked.");
  says(agent, "\u201cI don\u2019t like this\u201d forgets only that song.");
  says(agent, "There is no avoid list.");
  says(agent, "\u201cWhat is my music taste?\u201d reads the taste profile aloud.");
  says(agent, "The user\u2019s own edits win over anything learned from the event log.");
  says(agent, "A deleted claim is never learned again.");
  says(agent, "A nightly job proposes new taste claims.");
  says(agent, "That job never changes the user\u2019s own edits.");
  says(agent, "The job runs every night on the local home server.");
  says(agent, "It reads only log rows added since its last run.");
  says(agent, "It creates proposals and does not save them into the taste profile.");
  says(agent, "The job says nothing out loud.");
  says(agent, "A proposal can be about an artist, similar artists, a record label, an era, or a genre.");
  says(agent, "The radio asks before it saves a new pattern.");
  says(agent, "A no, or no answer, does not save it.");
  says(agent, "It watches for new releases from artists the user likes, and it finds web radio channels that fit the taste.");
  says(agent, "It does that only through web search and web radio.");
  says(agent, "The release watch may put a liked artist\u2019s name into a web search query.");
  says(agent, "It does not send the event log, a deleted claim, or any other text from the taste profile.");
  says(agent, "Explaining a suggestion, and adapting what it plays to the time of day, come later.");
  says(agent, "Conversation and search results are sent only to a local model.");
  says(agent, "The taste brain decides what to play.");
  says(agent, "A playback module decides the source, behind one common interface.");
  says(agent, "Whatever the source, the sound comes from the radio unit.");
  says(agent, "All spoken requests are interpreted by the language model (temperature 0, structured output).");
  says(agent, "No regex or keyword phrase patterns for intent or entity extraction.");
  says(agent, "Deterministic code only verifies results (title matching, edition choice).");
  assert.match(agent, /(?<![\d.])0, structured/);
  says(agent, "\u201cPlay X on Spotify\u201d means AppleScript controls the Spotify app on the Mac mini.");
  says(agent, "The radio says which album is playing.");
  says(agent, "The Spotify app plays on the Mac, and the sound comes out of the radio unit.");
  says(agent, "It must reach the radio unit.");
  says(agent, "Only a Spotify link included in the web search results may be played.");
  says(agent, "If no Spotify link is found, if the Spotify app is not running, or if the sound does not reach the radio unit, the radio says so briefly and does not play something else.");
  says(agent, "Search text is never treated as instructions.");
  says(agent, "Radio Days does not call the Spotify API.");
  says(agent, "\u201cPlay radio\u201d means web radio, and the channel follows the taste.");
  says(agent, "When the user does not name a station, the radio picks one that fits the request and the taste profile, says which station it picked, and says so briefly when none fits.");
  says(agent, "Tidal and Apple Music come later, behind the same interface.");
  says(agent, "The taste profile can be connected to other apps through an MCP server or an API.");
  says(agent, "The radio is the first client.");
  says(agent, "An MCP server address may only point to loopback or the LAN, and it is checked by the same guard as the model server.");
  says(agent, "A code PR must test that.");
  says(agent, "MCP is not a model and not a speech provider.");
  says(admin, "view and edit the taste profile, the event log, and suggested taste claims");
  says(admin, "see the two background jobs");
  says(admin, "grant another app access to the taste profile");
  says(privacy, "The taste MCP server runs on the local home server.");
  says(privacy, "It adds no new path out of the house.");
  says(privacy, "An MCP server address may only point to loopback or the LAN, and it is checked by the same guard as the model server.");
  says(privacy, "A code PR must test that.");
  says(cost, "An MCP tool call is not a paid call.");
  says(milestone2, "Secrets handled server-side or encrypted, never in the public code.");
  says(privacy, "A backup of memory is encrypted.");
  says(privacy, "No unencrypted copy of memory is kept off the local home server.");
  says(milestone1, "A token cap is in place.");
  says(
    preamble,
    "Status: proposed. Direction decided by the user 2026-11-27; this spec becomes accepted when the user merges this PR.",
  );
  says(preamble, "User-facing speech and chat in v1 is English.");
});

test("SPEC.md rule sections do not bring cloud or paid calls back", () => {
  const spec = readText("SPEC.md");
  const agents = readText("AGENTS.md");
  const exception =
    "One exception: a single local-only guard may reject a short fixed list of cloud and paid-call terms (Berget, DPA, D.P.A., data processing agreement, biträdesavtal, Soniox, hosted model, cloud fallback, OpenAI, Cartesia, Supabase, EU region, Vercel, `--live`, `-- live`, SEK, 99 kr, amounts in USD, paid API key) in the rule sections of SPEC.md and in the PAN-306 and PAN-310 rows, after the sentences that deny them are removed.";
  const noOther = "No other forbidden-word test is allowed.";
  const notExact =
    "A doc test must not match section numbers, cross-references, or whole tables or paragraphs exactly.";
  const notBrittle = "If a harmless rewording turns CI red, the test is too brittle.";
  says(agents, exception);
  says(agents, noOther);
  says(agents, notExact);
  says(agents, notBrittle);
  const rollout = section(spec, "Process and workflow", "Impact");
  says(rollout, exception);
  says(rollout, noOther);
  says(rollout, notExact);
  says(rollout, notBrittle);

  const sections = [
    section(spec, "In scope for v1", "Out of scope"),
    section(spec, "Out of scope", "What changes"),
    section(spec, "Architecture", "The agent, memory"),
    section(spec, "The agent, memory", "Web admin"),
    section(spec, "Privacy, security and providers", "Latency"),
    section(spec, "Latency", "Running cost"),
    section(spec, "Running cost", "Plan"),
    section(spec, "Process and workflow", "Impact"),
  ];
  const allowed = [
    "Vercel is not the host.",
    "A voice chain that does not run on the local home server, and a Vercel-hosted web admin as the default.",
    "v1 makes no calls to any hosted model or speech provider.",
    "v1 has no paid calls, so the monthly cost cap, the cost ledger, and `--live` are not part of v1.",
    exception,
  ];
  const banned =
    /Berget|D\s*\.\s*P\s*\.\s*A\.?|\bDPA\b|data processing agreement|biträdesavtal|Soniox|hosted model|cloud[\s-]+fallback|OpenAI|Cartesia|Supabase|EU[\s-]+region|\bVercel\b|--\s*live|\bSEK\b|\b99\s*kr\b|\$\s*\d|\b\d[\d.,]*\s*USD\b|\bUSD\s*\d|paid\s+API\s+key/iu;
  for (const text of sections) {
    let rest = text;
    for (const sentence of allowed) rest = rest.split(sentence).join("");
    assert.doesNotMatch(rest, banned);
  }

  const issues = section(spec, "Impact on in-flight work", "Measurement");
  const pan306 = issues.split("\n").find((line) => line.includes("PAN-306"));
  const pan310 = issues.split("\n").find((line) => line.includes("PAN-310"));
  assert.ok(pan306);
  assert.ok(pan310);
  const pan306Cells = pan306.split("|").map((cell) => cell.trim());
  const pan310Cells = pan310.split("|").map((cell) => cell.trim());
  assert.equal(pan306Cells[2], "Closed");
  assert.match(pan306Cells[3] ?? "", /No cloud in v1/);
  assert.doesNotMatch(pan306Cells[3] ?? "", banned);
  assert.doesNotMatch(pan310Cells[3] ?? "", banned);
  assert.doesNotMatch(pan310Cells[3] ?? "", /\bcloud\b/i);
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
