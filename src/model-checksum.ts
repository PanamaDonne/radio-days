import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { WHISPER_BASE } from "./models.ts";

export const VOICE_SHA256 = {
  "en_US-lessac-medium.onnx": "5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f",
  "en_US-lessac-medium.onnx.json": "efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0",
  "sv_SE-nst-medium.onnx": "df011f56825a59dd1efc080c38a65a1ef70407e60f63050e9246f43a3d7e471e",
  "sv_SE-nst-medium.onnx.json": "d45dd74cbb4eca58694bf04a97e243044092476f28a55ae26424f0653086980a",
} as const;

export const WHISPER_SHA256 = {
  "model.bin": "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671",
  "config.json": "b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828",
  "tokenizer.json": "fb7b63191e9bb045082c79fd742a3106a12c99513ab30df4a0d47fa6cb6fd0ab", // gitleaks:allow published model sha256
  "vocabulary.txt": "34ce3fe1c5041027b3f8d42912270993f986dbc4bb34cf27f951e34a1e453913",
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
  const base = join(root, "models", "whisper", `models--${WHISPER_BASE.replaceAll("/", "--")}`, "snapshots");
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
