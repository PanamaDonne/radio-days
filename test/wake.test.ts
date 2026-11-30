import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  HEY_JARVIS_TRACE,
  ORDINARY_ROOM_SPEECH,
  PROBABILITY_CUTOFF,
  SLIDING_WINDOW,
  WAKE_PHRASE,
  WAKE_WORD_ID,
  aboveCutoff,
  formatFalseAlarmReport,
  hear,
  measureOrdinarySpeech,
} from "../src/wake.ts";

test("Hey Jarvis probability above the cutoff wakes", () => {
  assert.equal(WAKE_WORD_ID, "hey_jarvis");
  assert.equal(WAKE_PHRASE, "Hey Jarvis");
  assert.equal(PROBABILITY_CUTOFF, 0.97);
  assert.equal(SLIDING_WINDOW, 5);
  assert.equal(aboveCutoff(0.97), false);
  assert.equal(aboveCutoff(0.98), true);
  assert.equal(hear({ probabilities: [0.2, 1, 0.1], playbackActive: false }).woke, true);
  const heard = hear({ probabilities: HEY_JARVIS_TRACE, playbackActive: false });
  assert.equal(heard.woke, true);
  assert.equal(heard.ignoredBecausePlayback, false);
});

test("a score at the cutoff and ordinary speech do not wake", () => {
  assert.equal(hear({ probabilities: [0.97, 0.97, 0.97, 0.97, 0.97], playbackActive: false }).woke, false);
  for (const clip of ORDINARY_ROOM_SPEECH) {
    const heard = hear({ probabilities: clip.probabilities, playbackActive: false });
    assert.equal(heard.woke, false, clip.label);
    assert.equal(heard.ignoredBecausePlayback, false, clip.label);
  }
});

test("Hey Jarvis in the radio's own playback does not wake", () => {
  const heard = hear({ probabilities: HEY_JARVIS_TRACE, playbackActive: true });
  assert.equal(heard.woke, false);
  assert.equal(heard.ignoredBecausePlayback, true);
  const quiet = hear({ probabilities: [0.1, 0.2], playbackActive: true });
  assert.equal(quiet.woke, false);
  assert.equal(quiet.ignoredBecausePlayback, false);
});

test("ordinary room speech has no false wake and the report is printed in the README", () => {
  const report = measureOrdinarySpeech();
  const line = formatFalseAlarmReport(report);

  assert.equal(report.falseAlarms, 0);
  assert.equal(report.checked, ORDINARY_ROOM_SPEECH.length);
  assert.ok(report.checked >= 8);
  assert.equal(line, "False alarms on ordinary speech: 0 of 12.");
  assert.equal(readFileSync(new URL("../README.md", import.meta.url), "utf8").includes(line), true);
});
