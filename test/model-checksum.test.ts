import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { CHECKSUM_MISMATCH, requireSha256, sha256File, verifyDownloadedModels } from "../src/model-checksum.ts";
import { readmeInstallCommands } from "../src/readme-install.ts";

test("a changed model file is refused and a matching file is kept", () => {
  const dir = mkdtempSync(join(tmpdir(), "radio-days-checksum-"));
  try {
    const path = join(dir, "voice.bin");
    writeFileSync(path, "hello");
    const hash = sha256File(path);
    requireSha256(path, hash);
    writeFileSync(path, "hello!");
    assert.throws(() => requireSha256(path, hash), new Error(CHECKSUM_MISMATCH));
    assert.throws(() => requireSha256(join(dir, "missing.bin"), hash), new Error(CHECKSUM_MISMATCH));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("downloaded voice and whisper files are checked together", () => {
  const dir = mkdtempSync(join(tmpdir(), "radio-days-models-"));
  try {
    assert.throws(() => verifyDownloadedModels(dir), new Error(CHECKSUM_MISMATCH));
    mkdirSync(join(dir, "models", "whisper", "models--Systran--faster-whisper-base.en", "snapshots", "rev"), {
      recursive: true,
    });
    assert.throws(() => verifyDownloadedModels(dir), new Error(CHECKSUM_MISMATCH));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the README install block is what a clean checkout runs", () => {
  const commands = readmeInstallCommands(readFileSync("README.md", "utf8"));
  assert.deepEqual(commands, [
    "python3 -m venv .venv",
    ".venv/bin/pip install -r requirements.txt",
    "npm ci",
    "sh scripts/precheck-container.sh",
  ]);
});
