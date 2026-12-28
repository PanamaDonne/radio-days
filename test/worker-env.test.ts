import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { closeRadio } from "../src/radio-main.ts";
import { EN } from "../src/messages.ts";
import { discardStderr, pythonBin } from "../src/worker-process.ts";
import { envForCapture, envForLocalModels, envForSpeechWorker } from "../src/worker-env.ts";

test("the local voice process does not receive the API key", () => {
  const child = envForLocalModels({
    RADIO_DAYS_API_KEY: "fake-key",
    RADIO_DAYS_PAIRING_KEY: "pairing-key",
    RADIO_DAYS_PROVIDER_BASE_URL: "https://chat.example/v1",
    RADIO_DAYS_ADMIN_DATA_KEY: "admin-data-key",
    RADIO_DAYS_ADMIN_ALLOWLIST: "person@example.com",
    RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@127.0.0.1/radio_days",
    RADIO_DAYS_TTS_API_KEY: "tts-key",
    RADIO_DAYS_TTS_BASE_URL: "https://speech.example/v1",
    RADIO_DAYS_CALENDAR_TOKEN: "calendar-token",
    RADIO_DAYS_CALENDAR_URL: "http://127.0.0.1:8099/calendar",
    RADIO_DAYS_SEARCH_TOKEN: "search-token",
    RADIO_DAYS_MAIL_TOKEN: "mail-token",
    RADIO_DAYS_MAIL_URL: "http://127.0.0.1:8098/mail",
    RADIO_DAYS_WEBHOOK_URL: "https://webhook.example/hook",
    RADIO_DAYS_WEBHOOK_SECRET: "webhook-secret",
    RADIO_DAYS_CALLBACK_URL: "https://radio.example/callback",
    RADIO_DAYS_CALLBACK_SECRET: "callback-secret",
    RADIO_DAYS_TTS: "kokoro",
    PATH: "/usr/bin",
  });

  assert.equal(child.RADIO_DAYS_API_KEY, undefined);
  assert.equal(child.RADIO_DAYS_PAIRING_KEY, undefined);
  assert.equal(child.RADIO_DAYS_PROVIDER_BASE_URL, undefined);
  assert.equal(child.RADIO_DAYS_ADMIN_DATA_KEY, undefined);
  assert.equal(child.RADIO_DAYS_ADMIN_ALLOWLIST, undefined);
  assert.equal(child.RADIO_DAYS_DATABASE_URL, undefined);
  assert.equal(child.RADIO_DAYS_TTS_API_KEY, undefined);
  assert.equal(child.RADIO_DAYS_TTS_BASE_URL, undefined);
  assert.equal(child.RADIO_DAYS_CALENDAR_TOKEN, undefined);
  assert.equal(child.RADIO_DAYS_CALENDAR_URL, undefined);
  assert.equal(child.RADIO_DAYS_SEARCH_TOKEN, undefined);
  assert.equal(child.RADIO_DAYS_MAIL_TOKEN, undefined);
  assert.equal(child.RADIO_DAYS_MAIL_URL, undefined);
  assert.equal(child.RADIO_DAYS_WEBHOOK_URL, undefined);
  assert.equal(child.RADIO_DAYS_WEBHOOK_SECRET, undefined);
  assert.equal(child.RADIO_DAYS_CALLBACK_URL, undefined);
  assert.equal(child.RADIO_DAYS_CALLBACK_SECRET, undefined);
  assert.equal(child.RADIO_DAYS_TTS, "kokoro");
  assert.equal(child.PATH, "/usr/bin");
  assert.equal(JSON.stringify(child).includes("fake-key"), false);
  assert.equal(JSON.stringify(child).includes("pairing-key"), false);
  assert.equal(JSON.stringify(child).includes("admin-data-key"), false);
  assert.equal(JSON.stringify(child).includes("person@example.com"), false);
  assert.equal(JSON.stringify(child).includes("secret-db"), false);
  assert.equal(JSON.stringify(child).includes("tts-key"), false);
  assert.equal(JSON.stringify(child).includes("speech.example"), false);
  assert.equal(JSON.stringify(child).includes("calendar-token"), false);
  assert.equal(JSON.stringify(child).includes("8099"), false);
  assert.equal(JSON.stringify(child).includes("search-token"), false);
  assert.equal(JSON.stringify(child).includes("mail-token"), false);
  assert.equal(JSON.stringify(child).includes("8098"), false);
  assert.equal(JSON.stringify(child).includes("webhook-secret"), false);
  assert.equal(JSON.stringify(child).includes("callback-secret"), false);
  assert.equal(JSON.stringify(child).includes("webhook.example"), false);
  assert.equal(JSON.stringify(child).includes("radio.example"), false);
});

test("the microphone process does not receive SoX options or the API key", () => {
  const child = envForCapture({
    RADIO_DAYS_API_KEY: "fake-key",
    SOX_OPTS: "-t wav",
    PATH: "/usr/bin",
  });
  assert.equal(child.RADIO_DAYS_API_KEY, undefined);
  assert.equal(child.SOX_OPTS, undefined);
  assert.equal(child.PATH, "/usr/bin");
  assert.equal(JSON.stringify(child).includes("fake-key"), false);
  assert.equal(JSON.stringify(child).includes("-t wav"), false);
});

test("the speech worker receives the selected engine and voice and no speech key or address", () => {
  const child = envForSpeechWorker(
    {
      RADIO_DAYS_API_KEY: "fake-key",
      RADIO_DAYS_TTS_API_KEY: "tts-key",
      RADIO_DAYS_TTS_BASE_URL: "https://speech.example/v1",
      PATH: "/usr/bin",
    },
    {
      RADIO_DAYS_TTS: "piper",
      RADIO_DAYS_TTS_VOICE: "sv_SE-nst-medium",
      RADIO_DAYS_TTS_API_KEY: "overlay-key",
      RADIO_DAYS_TTS_BASE_URL: "https://overlay.example/v1",
    },
  );

  assert.equal(child.RADIO_DAYS_TTS, "piper");
  assert.equal(child.RADIO_DAYS_TTS_VOICE, "sv_SE-nst-medium");
  assert.equal(child.PATH, "/usr/bin");
  assert.equal(child.RADIO_DAYS_TTS_API_KEY, undefined);
  assert.equal(child.RADIO_DAYS_TTS_BASE_URL, undefined);
  assert.equal(JSON.stringify(child).includes("fake-key"), false);
  assert.equal(JSON.stringify(child).includes("tts-key"), false);
  assert.equal(JSON.stringify(child).includes("overlay-key"), false);
  assert.equal(JSON.stringify(child).includes("speech.example"), false);
  assert.equal(JSON.stringify(child).includes("overlay.example"), false);
});

function sourceFiles(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sourceFiles(full));
    else if (entry.name.endsWith(".ts")) found.push(full);
  }
  return found;
}

test("every spawned child gets an environment without secrets", () => {
  const spawned = sourceFiles("src").filter((file) => readFileSync(file, "utf8").includes("spawn("));
  assert.ok(spawned.length >= 2);
  for (const file of spawned) {
    const source = readFileSync(file, "utf8");
    const calls = source.split("spawn(").slice(1);
    for (const call of calls) {
      const body = call.slice(0, call.indexOf("});"));
      assert.equal(body.includes("env:"), true, file);
    }
  }
});

test("the voice worker prefers the local virtualenv", () => {
  assert.equal(pythonBin(() => false, "/work"), "python3");
  assert.equal(pythonBin(() => true, "/work"), "/work/.venv/bin/python3");
});

test("a child's error stream does not block its output", async () => {
  const child = spawn(process.execPath, ["-e", "process.stderr.write('x'.repeat(200000)); process.stdout.write('ok\\n');"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  discardStderr(child);
  const text = await new Promise<string>((resolveDone, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("blocked"));
    }, 2_000);
    let out = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      out += chunk;
      if (!out.includes("ok")) return;
      clearTimeout(timer);
      resolveDone(out);
    });
  });
  assert.match(text, /ok/);
});

test("a closed microphone stops the voice worker and exits", () => {
  let stopped = false;
  const closed = closeRadio(() => {
    stopped = true;
  });

  assert.equal(stopped, true);
  assert.equal(closed.line, EN.audioMissing);
  assert.equal(closed.exitCode, 1);
});
