import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  HEY_JARVIS_TRACE,
  PROBABILITY_CUTOFF,
  SLIDING_WINDOW,
  WAKE_PHRASE,
  WAKE_WORD_ID,
  aboveCutoff,
  hear,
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

test("a score at the cutoff does not wake", () => {
  assert.equal(hear({ probabilities: [0.97, 0.97, 0.97, 0.97, 0.97], playbackActive: false }).woke, false);
});

test("Hey Jarvis in the radio's own playback does not wake", () => {
  const heard = hear({ probabilities: HEY_JARVIS_TRACE, playbackActive: true });
  assert.equal(heard.woke, false);
  assert.equal(heard.ignoredBecausePlayback, true);
  const quiet = hear({ probabilities: [0.1, 0.2], playbackActive: true });
  assert.equal(quiet.woke, false);
  assert.equal(quiet.ignoredBecausePlayback, false);
});

type MeasuredClip = {
  id: string;
  samples: number;
  seconds: number;
  maxProbability: number;
  woke: boolean;
};

type Measurement = {
  measuredOn: string;
  cutoff: number;
  ordinary: MeasuredClip[];
  wakeControl: MeasuredClip;
  clipCount: number;
  totalSeconds: number;
  falseAlarms: number;
};

test("the Piper measurement matches its clips and the README", () => {
  const report = JSON.parse(readFileSync(new URL("./fixtures/ordinary-speech/measurement.json", import.meta.url), "utf8")) as Measurement;
  const total = Math.round(report.ordinary.reduce((sum, clip) => sum + clip.seconds, 0) * 1000) / 1000;
  assert.equal(report.clipCount, report.ordinary.length);
  assert.equal(report.totalSeconds, total);
  assert.equal(report.falseAlarms, report.ordinary.filter((clip) => clip.woke).length);
  assert.equal(report.wakeControl.woke, report.wakeControl.maxProbability > report.cutoff);
  for (const clip of [...report.ordinary, report.wakeControl]) {
    const pcm = readFileSync(new URL(`./fixtures/ordinary-speech/${clip.id}.pcm`, import.meta.url));
    assert.equal(pcm.length, clip.samples * 2, clip.id);
    assert.equal(clip.woke, clip.maxProbability > report.cutoff, clip.id);
  }
  const line = `False alarms on ${report.measuredOn}: ${report.falseAlarms} of ${report.clipCount} Piper clips, ${report.totalSeconds} seconds.`;
  assert.equal(readFileSync(new URL("../README.md", import.meta.url), "utf8").includes(line), true);
  assert.equal(report.wakeControl.woke, true);
});
