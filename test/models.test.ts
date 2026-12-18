import assert from "node:assert/strict";
import test from "node:test";

import { WHISPER_BASE } from "../src/models.ts";

test("speech-to-text uses multilingual faster-whisper small", () => {
  assert.equal(WHISPER_BASE, "Systran/faster-whisper-small");
});
