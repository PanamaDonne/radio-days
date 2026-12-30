import assert from "node:assert/strict";
import test from "node:test";

import { STT_DEFAULT_LANGUAGE, STT_SWEDISH_LANGUAGE, WHISPER_BASE } from "../src/models.ts";

test("speech-to-text uses multilingual faster-whisper small", () => {
  assert.equal(WHISPER_BASE, "Systran/faster-whisper-small");
});

test("speech-to-text defaults to English and keeps Swedish as the fallback language", () => {
  assert.equal(STT_DEFAULT_LANGUAGE, "en");
  assert.equal(STT_SWEDISH_LANGUAGE, "sv");
});
