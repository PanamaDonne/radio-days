import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { closeRadio } from "../src/radio-main.ts";
import { EN } from "../src/messages.ts";
import { pythonBin } from "../src/worker-process.ts";
import { envForLocalModels } from "../src/worker-env.ts";

test("the local voice process does not receive the API key", () => {
  const child = envForLocalModels({
    RADIO_DAYS_API_KEY: "fake-key",
    RADIO_DAYS_PAIRING_KEY: "pairing-key",
    RADIO_DAYS_PROVIDER_BASE_URL: "https://chat.example/v1",
    RADIO_DAYS_ADMIN_DATA_KEY: "admin-data-key",
    RADIO_DAYS_ADMIN_ALLOWLIST: "person@example.com",
    RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@127.0.0.1/radio_days",
    PATH: "/usr/bin",
  });

  assert.equal(child.RADIO_DAYS_API_KEY, undefined);
  assert.equal(child.RADIO_DAYS_PAIRING_KEY, undefined);
  assert.equal(child.RADIO_DAYS_PROVIDER_BASE_URL, undefined);
  assert.equal(child.RADIO_DAYS_ADMIN_DATA_KEY, undefined);
  assert.equal(child.RADIO_DAYS_ADMIN_ALLOWLIST, undefined);
  assert.equal(child.RADIO_DAYS_DATABASE_URL, undefined);
  assert.equal(child.PATH, "/usr/bin");
  assert.equal(JSON.stringify(child).includes("fake-key"), false);
  assert.equal(JSON.stringify(child).includes("pairing-key"), false);
  assert.equal(JSON.stringify(child).includes("admin-data-key"), false);
  assert.equal(JSON.stringify(child).includes("person@example.com"), false);
  assert.equal(JSON.stringify(child).includes("secret-db"), false);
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

test("the voice and wake workers prefer the local virtualenv", () => {
  assert.equal(pythonBin(() => false, "/work"), "python3");
  assert.equal(pythonBin(() => true, "/work"), "/work/.venv/bin/python3");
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
