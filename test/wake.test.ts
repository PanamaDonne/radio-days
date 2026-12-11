import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { Lamp } from "../src/lamp.ts";
import { EN } from "../src/messages.ts";
import {
  HEY_JARVIS_TRACE,
  PROBABILITY_CUTOFF,
  SLIDING_WINDOW,
  WAKE_PHRASE,
  WAKE_SCORE_MIN_BYTES,
  WAKE_WORD_ID,
  aboveCutoff,
  acknowledgeWake,
  emptyWakeAudio,
  formatWakeScore,
  hear,
  pushWakeAudio,
  wakeCutoff,
  wakeDebug,
  writeWakeDebug,
} from "../src/wake.ts";

test("Hey Jarvis turns the lamp to listening and writes that line", () => {
  const lamp = new Lamp();
  const lines: string[] = [];
  acknowledgeWake({ lamp, write: (line) => lines.push(line) });

  assert.equal(lamp.state, "listening");
  assert.deepEqual(lines, [EN.listening]);
  assert.deepEqual(lamp.history, ["idle", "listening"]);
});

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

test("the wake cutoff stays 0.97 until it is set", () => {
  assert.equal(wakeCutoff({}), PROBABILITY_CUTOFF);
  assert.equal(wakeCutoff({ RADIO_DAYS_WAKE_CUTOFF: "" }), PROBABILITY_CUTOFF);
  assert.equal(wakeCutoff({ RADIO_DAYS_WAKE_CUTOFF: "  " }), PROBABILITY_CUTOFF);
  assert.equal(wakeCutoff({ RADIO_DAYS_WAKE_CUTOFF: "0.50" }), 0.5);
  assert.equal(aboveCutoff(0.82), false);
  assert.equal(aboveCutoff(0.82, 0.5), true);
  assert.equal(hear({ probabilities: [0.82], playbackActive: false }).woke, false);
  assert.equal(hear({ probabilities: [0.82], playbackActive: false, cutoff: 0.5 }).woke, true);
  assert.throws(() => wakeCutoff({ RADIO_DAYS_WAKE_CUTOFF: "1.5" }), { message: EN.wakeCutoff });
  assert.throws(() => wakeCutoff({ RADIO_DAYS_WAKE_CUTOFF: "nope" }), { message: EN.wakeCutoff });
});

test("wake debug prints the live probability and not the audio", () => {
  assert.equal(wakeDebug({}), false);
  assert.equal(wakeDebug({ RADIO_DAYS_WAKE_DEBUG: "" }), false);
  assert.equal(wakeDebug({ RADIO_DAYS_WAKE_DEBUG: "1" }), true);
  assert.equal(formatWakeScore([]), null);
  assert.equal(formatWakeScore([0.1, 0.82, Number.NaN]), "wake 0.820");
  const lines: string[] = [];
  writeWakeDebug({ RADIO_DAYS_WAKE_DEBUG: "1" }, [0.82], (line) => lines.push(line));
  writeWakeDebug({}, [0.82], (line) => lines.push(line));
  assert.deepEqual(lines, ["wake 0.820"]);
  assert.equal(lines[0]?.includes("pcm"), false);
});

test("a short frame is scored inside the recent microphone audio", () => {
  let state = emptyWakeAudio();
  const lead = pushWakeAudio(state, Buffer.from([0x11]));
  assert.equal(lead.pcm, null);
  state = lead.state;
  const rest = Buffer.alloc(WAKE_SCORE_MIN_BYTES + 1);
  rest[0] = 0x22;
  const scored = pushWakeAudio(state, rest);
  assert.ok(scored.pcm !== null);
  assert.equal(scored.pcm?.length, WAKE_SCORE_MIN_BYTES + 2);
  assert.equal(scored.pcm?.[0], 0x11);
  assert.equal(scored.pcm?.[1], 0x22);
});

test("a second wake score does not keep samples from the first clip", () => {
  const firstClip = Buffer.alloc(WAKE_SCORE_MIN_BYTES, 0x11);
  const first = pushWakeAudio(emptyWakeAudio(), firstClip);
  assert.equal(first.pcm?.[0], 0x11);

  const model = freshWakeModel();
  assert.equal(model.score(first.pcm ?? Buffer.alloc(0))[0], 0x11);

  const secondClip = Buffer.alloc(WAKE_SCORE_MIN_BYTES, 0x22);
  const second = pushWakeAudio(emptyWakeAudio(), secondClip);
  assert.ok(second.pcm !== null);
  assert.equal(second.pcm.includes(0x11), false);
  assert.equal(model.score(second.pcm)[0], 0x22);
});

function freshWakeModel(): { score(pcm: Buffer): number[] } {
  let carried = Buffer.alloc(0);
  return {
    score(pcm: Buffer): number[] {
      carried = Buffer.alloc(0);
      carried = Buffer.concat([carried, pcm]);
      return [carried[0] ?? 0];
    },
  };
}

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
