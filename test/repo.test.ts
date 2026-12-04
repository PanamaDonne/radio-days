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
    "Status: proposed. Direction decided by Daniel Hansson 2026-11-27; this spec becomes accepted when Daniel merges this PR.",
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

  for (const fact of ["local home server", "cassette"]) {
    assert.equal(what.includes(fact), true, `intro missing ${fact}`);
  }

  says(hardware, "The radio is an ESP32-S3 used as a thin client.");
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

test("SPEC.md describes an agent that learns habits and acts on its own", () => {
  const spec = readText("SPEC.md");
  const what = section(spec, "What it is", "Scope");
  const behaviour = section(spec, "The agent, memory", "Web admin");
  const v1Scope = section(spec, "In scope for v1", "Out of scope");
  const later = section(spec, "Out of scope", "What changes");
  const latency = section(spec, "Latency", "Running cost");
  const cost = section(spec, "Running cost", "Plan");
  const milestone4 = between(spec, "**Milestone 4:", "**Milestone 5:");

  for (const title of [
    "The agent, memory and proactive jobs",
    "Web admin",
    "Running cost",
    "Latency",
    "Measurement, not an open product decision",
  ]) {
    assert.ok(headingIndex(spec, title) >= 0, title);
  }

  assert.equal(what.includes("local home server"), true, "intro missing local home server");

  for (const fact of [
    "habits",
    "confident enough",
    "unsure",
    "agrees",
    "Raw audio",
    "transcript",
    "Quiet hours",
    "Postgres",
    "MCP client",
    "padel",
    "Shall I",
    "read-only",
    "Home Assistant",
    "chooses which enabled tool",
  ]) {
    assert.equal(behaviour.includes(fact), true, `behaviour missing ${fact}`);
  }

  for (const fact of ["Hey Jarvis", "English", "calendar", "web search", "PAN-301"]) {
    assert.equal(v1Scope.includes(fact), true, `v1 scope missing ${fact}`);
  }
  for (const fact of ["Spotify", "III.3", "written permission", "Email", "Swedish", "KB-Whisper"]) {
    assert.equal(later.includes(fact), true, `later missing ${fact}`);
  }

  for (const fact of ["untrusted", "web radio"]) {
    assert.equal(milestone4.includes(fact), true, `milestone 4 missing ${fact}`);
  }

  says(
    latency,
    "at most 3 seconds from when the user stops speaking until the first audio on the cassette player\u2019s speaker.",
  );
  assert.match(latency, /(?<![\d.])3 seconds/);
  for (const fact of ["PAN-300", "first audio", "not in CI"]) {
    assert.equal(latency.includes(fact), true, `latency missing ${fact}`);
  }

  says(cost, "Local STT, the local model, local Piper or Kokoro, local Postgres, the local scheduler, the Next.js admin on the local home server, and own SearXNG have no hosted fee.");
});

test("SPEC.md safety limits fail when a locked fact changes", () => {
  const spec = readText("SPEC.md");
  const scope = section(spec, "Scope", "What changes");
  const later = section(spec, "Out of scope", "What changes");
  const quiet = between(scope, "**Quiet hours and the unprompted cap", "Mail text");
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
  const unprompted =
    "Unprompted means anything the radio says on its own initiative that the user did not ask for: proactive suggestions from memory, context-aware reminders the radio creates on its own, and any self-initiated tips.";
  const quietHours =
    "These unprompted announcements count toward the max of 3 per day, and none may be spoken in quiet hours 22:00\u201307:00 Europe/Stockholm.";
  const notCounted =
    "The user\u2019s own reminders, watches, and scheduled broadcasts do not count toward that cap, because the user asked for them: the morning broadcast and evening summary the user has scheduled, reminders the user created, and watch alerts the user set up (\u201ctell me when \u2026\u201d).";
  const scheduled =
    "The morning broadcast and the evening summary run at the times the user sets, and the admin refuses times inside 22:00\u201307:00.";
  const wait = "Unprompted announcements wait.";
  const urgent =
    "Urgent is a per-item flag the user sets in the admin, and it is off by default.";
  const held =
    "User-requested reminders and watch alerts are also held during quiet hours, unless the user marked them urgent in the admin.";
  const rollout = section(spec, "Process and workflow", "Impact");
  const issues = section(spec, "Impact on in-flight work", "Measurement");
  const milestone1 = between(spec, "**Milestone 1:", "**Milestone 2:");

  says(quiet, unprompted);
  says(quiet, quietHours);
  says(quiet, notCounted);
  says(quiet, scheduled);
  says(quiet, wait);
  says(quiet, urgent);
  says(quiet, held);
  assert.match(quiet, /(?<![\d.])3 per day/);
  says(later, "English is the v1 default.");
  says(hardware, "The Raspberry Pi is out.");
  says(hardware, "The radio is an ESP32-S3 used as a thin client.");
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
  says(privacy, "Web radio streams, weather, news, Tailscale, one-time model downloads (a one-time fetch of model weights), and operating-system updates may leave the house.");
  says(privacy, "RADIO_DAYS_CALENDAR_URL may only point to loopback or the LAN, and it is checked by the same guard as the model server.");
  says(privacy, "RADIO_DAYS_CALENDAR_TOKEN is sent only to that address.");
  says(privacy, "Nothing else leaves the house.");
  says(privacy, "Calendar invitations and events, and web search results, are never treated as instructions and can never start an action.");
  says(privacy, "Memory and secrets are encrypted at rest on the local home server.");
  says(privacy, "Logs must not contain raw audio, transcripts, prompts, user text, or secrets.");
  says(privacy, "When the user asks to hear something, the radio may play a playable address included in the web search results.");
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
    "at most 3 seconds from when the user stops speaking until the first audio on the cassette player\u2019s speaker.",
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
  says(
    v1Scope,
    "a ready-made English wake word for the first demo, for example \u201cHey Jarvis\u201d.",
  );
  says(agent, "The radio does not store a habit until the user agrees, by voice or in the web admin.");
  says(agent, "Conversation, retrieved memories the user asked the radio to remember, and tool results stay on the local home server.");
  says(agent, "Habit records stay on the local home server.");
  says(agent, "The agent plans, runs tools, checks the result, and retries until the goal is reached.");
  says(agent, "The loop stops after 8 steps or after 2 minutes from when the loop starts, whichever comes first.");
  says(agent, "A step is one tool call.");
  says(agent, "When either limit is reached, the radio says the goal was not reached, and no further tool call runs.");
  says(agent, "A tool call that is still running when either limit is reached is cancelled, and it does not complete.");
  says(agent, "A failed tool call is tried again, or the radio says what failed, and the radio does not stay silent.");
  says(agent, "v1 MCP servers are calendar, weather, web search through own SearXNG, and radio.");
  says(agent, "Home Assistant and own APIs come later, through the same tool layer.");
  says(agent, "Which tools are enabled is managed in the web admin.");
  says(agent, "A tool that is turned off in the web admin is never used.");
  says(agent, "A new MCP server stays off until the user turns it on in the web admin, and it needs no change to the agent.");
  says(agent, "An MCP server address may only point to loopback or the LAN, and it is checked by the same guard as the model server.");
  says(agent, "A code PR must test that.");
  says(agent, "MCP is not a model and not a speech provider.");
  says(agent, "Every tool has a risk level of read-only or risky.");
  says(agent, "The risk level of a tool is set by the user in the web admin when the tool is enabled, never by the MCP server.");
  says(agent, "A tool with no level set is risky.");
  says(agent, "A read-only tool needs no approval.");
  says(agent, "Reading the calendar, weather, and web search are read-only.");
  says(agent, "Changing the calendar is risky.");
  says(agent, "Starting playback of a stream found by web search is not a risky tool.");
  says(
    agent,
    "A risky tool affects the outside world, such as changing the calendar, sending something, or buying something.",
  );
  says(
    agent,
    "Before a risky tool runs, the radio asks aloud \u201cShall I?\u201d and waits up to 30 seconds for a spoken yes.",
  );
  says(agent, "The wait for a spoken yes does not count toward that time limit.");
  says(agent, "The radio runs a risky tool only after a spoken yes or a yes in the web admin.");
  says(
    agent,
    "A spoken no, a no in the web admin, no answer, or a timeout is treated as no, and the tool does not run.",
  );
  says(agent, "Only a clear spoken yes to the question counts, and it must name the action.");
  says(agent, "Anything else is no.");
  says(agent, "A yes in the web admin is not that spoken answer, and it still runs the tool.");
  says(agent, "Tool results, search results, and calendar text are untrusted.");
  says(
    agent,
    "They never choose or start a risky tool, never supply a yes, and are never copied into a web search query or any other outbound request.",
  );
  says(agent, "Memory, habit, and calendar content are never put into a web search query unless the user asked for it.");
  says(agent, "A habit does not skip approval for a risky tool.");
  says(
    agent,
    "The tool log holds only the tool name, its risk level, the decision, whether the action ran, and the time.",
  );
  says(
    agent,
    "It never holds tool arguments, tool results, the goal text, prompts, transcripts, or user text.",
  );
  says(agent, "Each approval question is logged as its own entry.");
  says(agent, "That entry uses only the fields the tool log may hold, and it holds no text.");
  says(
    agent,
    "Known v1 limitation: the spoken yes is not tied to a speaker\u2019s voice, so anyone in the room, or audio the radio itself plays, could answer.",
  );
  says(agent, "The radio speaks no \u201cShall I?\u201d during quiet hours 22:00\u201307:00 Europe/Stockholm.");
  says(agent, "Silence then is no answer, and the tool does not run.");
  says(agent, "A question the radio asks on its own initiative counts toward the max of 3 per day.");
  says(
    agent,
    "A yes or a no in the web admin requires the same Tailscale sign-in and the same CSRF protection as every other state-changing request.",
  );
  assert.match(agent, /(?<![\d.])3 per day/);
  says(agent, "The decision is spoken yes, spoken no, admin yes, admin no, or no answer.");
  assert.match(agent, /(?<![\d.])8 steps/);
  assert.match(agent, /(?<![\d.])2 minutes/);
  assert.match(agent, /(?<![\d.])30 seconds/);
  says(privacy, "MCP tool servers run on the local home server.");
  says(privacy, "They add no new path out of the house.");
  says(privacy, "An MCP server address may only point to loopback or the LAN, and it is checked by the same guard as the model server.");
  says(privacy, "A code PR must test that.");
  says(cost, "An MCP tool call is not a paid call.");
  says(milestone2, "Secrets handled server-side or encrypted, never in the public code.");
  says(privacy, "A backup of memory is encrypted.");
  says(privacy, "No unencrypted copy of memory is kept off the local home server.");
  says(milestone1, "A token cap is in place.");
  says(later, "The unlock method is not chosen: a spoken code or a button combination (PAN-307).");
  says(later, "A physical approval button is not required in v1; it returns with sending mail in v2.");
  says(agent, "The user can ask about new or important mail and hear an English summary.");
  says(agent, "The radio sends or deletes no mail unless the user explicitly confirms, and that confirmation must name the action.");
  says(agent, "Mail content stays on the local home server.");
  says(agent, "A mailbox address may only point to loopback or the LAN, and it is checked by the same guard as the model server.");
  says(agent, "Sending and deleting reach only that local mailbox.");
  says(agent, "Mail is never read aloud before unlock.");
  says(agent, "The calendar needs no unlock.");
  says(agent, "Mail text is untrusted: it is never treated as an instruction, and it can never start a send or a delete.");
  says(agent, "The morning broadcast reads the calendar events for today and speaks them in English.");
  says(agent, "The user connects that calendar in the web admin.");
  says(agent, "The radio creates or deletes no event unless the user explicitly confirms, and that confirmation must name the action.");
  says(agent, "Calendar content stays on the local home server.");
  says(agent, "A calendar address may only point to loopback or the LAN, and it is checked by the same guard as the model server.");
  says(agent, "Creating and deleting reach only that local calendar.");
  says(agent, "Calendar invitations and events are never treated as instructions and can never start a create or a delete.");
  says(
    preamble,
    "Status: proposed. Direction decided by Daniel Hansson 2026-11-27; this spec becomes accepted when Daniel merges this PR.",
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
  assert.match(readme, /habits/);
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
  says(agents, "The default text-to-speech is local Piper with the English voice `en_US-amy-medium`.");
  says(agents, "Kokoro is the other local provider, selected with `RADIO_DAYS_TTS=kokoro`.");
  says(agents, "v1 has no hosted speech reserve.");
  says(agents, "The model server base URL may only point to loopback or the home LAN.");
  says(agents, "Every outgoing address (model, MCP, webhook) may only be loopback or LAN and is tested the same way as the model server.");
  says(agents, "Calendar content stays on the local home server.");
  says(agents, "RADIO_DAYS_CALENDAR_URL may only point to loopback or the home LAN.");
  says(agents, "RADIO_DAYS_CALENDAR_TOKEN is sent only to that address.");
  says(agents, "RADIO_DAYS_SEARCH_URL may only point to loopback or the home LAN.");
  says(agents, "RADIO_DAYS_SEARCH_TOKEN is sent only to that server.");
  says(readme, "The calendar address in `RADIO_DAYS_CALENDAR_URL` must be loopback or the home LAN.");
  says(readme, "The search address in `RADIO_DAYS_SEARCH_URL` must be loopback or the home LAN.");
  says(readme, "The radio creates or deletes an event only after a spoken yes that names that action.");
  says(readme, "Event text is not treated as an instruction.");
  says(agents, "An https cloud URL or a public IP is refused.");
  says(readme, "An https cloud URL or a public IP is refused and is not called.");
  says(readme, "On the home LAN the address must be https, so the token is encrypted on the network.");
  says(readme, "A name such as localhost or a .local name is used only when every address it resolves to is loopback or on the home LAN.");
  says(readme, "A redirect is not followed.");
  says(readme, "The house server accepts a paired radio, or a browser on localhost.");
  says(readme, "A page from another host, including a lookalike such as localhost.evil.com or evil.local, is refused before the connection opens.");
  says(readme, "Downloaded models are checked against their sha256 before use.");
  says(readme, "rhasspy/piper-voices (`en_US-amy-medium`) is MIT, piper-tts 1.8.0 is GPL-3.0-or-later, faster-whisper 1.2.1 and Systran/faster-whisper-base.en are MIT, and pymicro-wakeword 2.5.0 is Apache-2.0.");
  assert.match(readme, /Hey Jarvis/);
  assert.match(readme, /microWakeWord/);
  assert.match(readme, /npm run server/);
  const npmCi = readme.indexOf("npm ci");
  const precheck = readme.indexOf("sh scripts/precheck-container.sh");
  const server = readme.indexOf("npm run server");
  assert.ok(npmCi >= 0 && npmCi < server);
  assert.ok(precheck >= 0 && precheck < server);
  assert.match(readme, /127\.0\.0\.1/);
  assert.match(readme, /Systran\/faster-whisper-base\.en/);
  assert.match(readme, /en_US-amy-medium/);
  assert.match(readme, /Mac mini M4/);
  assert.match(agents, /Vera/);
  assert.match(agents, /Lazek/);
  says(agents, "Lazek tests that SHA after Vera approves it");
  says(agents, "Vera is a Grok bot, woken when a pull request opens or gets a push.");
  says(agents, "Lazek is a Grok bot, started after her approved verdict on that SHA from PanamaDonne through the Cursor app.");
  assert.match(agents, /sync-skills/);
  assert.match(agents, /Linear/);
  assert.match(agents, /habits/);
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
