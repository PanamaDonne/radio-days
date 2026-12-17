import assert from "node:assert/strict";
import test from "node:test";

import { WHISPER_BASE, WHISPER_TINY, whisperModelForMeasurement } from "../src/models.ts";

test("speech-to-text starts at multilingual faster-whisper small", () => {
  assert.equal(WHISPER_BASE, "Systran/faster-whisper-small");
  assert.equal(whisperModelForMeasurement(null), WHISPER_BASE);
});

test("only a home-server measurement over 3 seconds switches to the smaller English model", () => {
  assert.equal(
    whisperModelForMeasurement({ source: "precheck", latencyMs: 9_000 }),
    WHISPER_BASE,
  );
  assert.equal(
    whisperModelForMeasurement({ source: "home-server", latencyMs: 3_000 }),
    WHISPER_BASE,
  );
  assert.equal(
    whisperModelForMeasurement({ source: "home-server", latencyMs: 3_001 }),
    WHISPER_TINY,
  );
  assert.equal(WHISPER_TINY, "Systran/faster-whisper-tiny.en");
});
