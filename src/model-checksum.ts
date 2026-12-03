import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const VOICE_SHA256 = {
  "en_US-amy-medium.onnx": "cf9ccdec59f05adee47173f6fb4d89e8b0c5f30c178748d2572fe4efd1d2724c",
  "en_US-amy-medium.onnx.json": "27490c2197e3e7b566b051fc0b1dae21200e72b44c209731419effdbbe0789e5",
} as const;

export const WHISPER_SHA256 = {
  "model.bin": "2a166925539a16005f14ff328359f9b9adb9dc4fb631bb3b227526862e93e2ef",
  "config.json": "f3bc3821e9fc76a27bae538e11ae5b677dcdd352b4600429ce7951d398569aeb",
  "tokenizer.json": "929c5252409436dce1b38a75d1abbcb5e132d170d8e324e4e04ed915fa2d22df", // gitleaks:allow published model sha256
  "vocabulary.txt": "ff77588746d3a2595d32ab5b69ffd7b95ce2441ac57533cb66fc3eb575a115cf",
} as const;

export const CHECKSUM_MISMATCH = "The model file checksum does not match.";

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function requireSha256(path: string, expected: string): void {
  try {
    if (sha256File(path) === expected) return;
  } catch {
    throw new Error(CHECKSUM_MISMATCH);
  }
  throw new Error(CHECKSUM_MISMATCH);
}

export function verifyDownloadedModels(root: string): void {
  for (const [name, expected] of Object.entries(VOICE_SHA256)) {
    requireSha256(join(root, "models", name), expected);
  }
  const snapshot = whisperSnapshot(root);
  for (const [name, expected] of Object.entries(WHISPER_SHA256)) {
    requireSha256(join(snapshot, name), expected);
  }
}

function whisperSnapshot(root: string): string {
  const base = join(root, "models", "whisper", "models--Systran--faster-whisper-base.en", "snapshots");
  let names: string[];
  try {
    names = readdirSync(base);
  } catch {
    throw new Error(CHECKSUM_MISMATCH);
  }
  const snapshot = names[0];
  if (names.length !== 1 || snapshot === undefined) throw new Error(CHECKSUM_MISMATCH);
  return join(base, snapshot);
}
