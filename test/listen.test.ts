import assert from "node:assert/strict";
import test from "node:test";

import {
  armAfterHeard,
  BYTES_PER_SECOND,
  decideListen,
  LISTEN_TIMEOUT_MS,
  overlapTail,
  END_QUIET_BYTES,
  WAKE_PAUSE_MS,
} from "../src/listen.ts";

const WINDOW_BYTES = BYTES_PER_SECOND * 2;

function tone(bytes: number): Buffer {
  const pcm = Buffer.alloc(bytes);
  for (let index = 0; index < pcm.length; index += 2) pcm.writeInt16LE(8_000, index);
  return pcm;
}

test("one wake phrase sends at most one utterance to the model", () => {
  assert.equal(armAfterHeard({ heardArmed: true, spoke: false }), true);
  assert.equal(armAfterHeard({ heardArmed: false, spoke: true }), false);
  assert.equal(armAfterHeard({ heardArmed: true, spoke: true }), false);
});

test("ten seconds after the wake phrase the radio returns to idle", () => {
  const armedAt = 1_000;
  const decision = decideListen({
    armed: true,
    armedAt,
    now: armedAt + LISTEN_TIMEOUT_MS,
    pending: tone(WINDOW_BYTES),
    frame: tone(100),
  });

  assert.equal(decision, "disarm");
});

test("a two second pause after the wake word does not end listening", () => {
  const armedAt = 1_000;
  const decision = decideListen({
    armed: true,
    armedAt,
    now: armedAt + 2_000,
    pending: tone(WINDOW_BYTES),
    frame: Buffer.alloc(3_200),
    awaitingRequest: true,
  });

  assert.equal(decision, "wait");
});

test("silence after the wake pause sends the utterance", () => {
  const armedAt = 1_000;
  const decision = decideListen({
    armed: true,
    armedAt,
    now: armedAt + WAKE_PAUSE_MS,
    pending: tone(WINDOW_BYTES),
    frame: Buffer.alloc(3_200),
    awaitingRequest: true,
  });

  assert.equal(decision, "transcribe");
});

test("a short pause keeps the request and a quiet stretch ends it", () => {
  const armedAt = 1_000;
  const pending = tone(WINDOW_BYTES);
  const brief = decideListen({
    armed: true,
    armedAt,
    now: armedAt + 400,
    pending,
    frame: Buffer.alloc(3_200),
  });
  const ended = decideListen({
    armed: true,
    armedAt,
    now: armedAt + 1_200,
    pending,
    frame: Buffer.alloc(END_QUIET_BYTES),
  });

  assert.equal(brief, "wait");
  assert.equal(ended, "transcribe");
});

test("silence is not sent to speech recognition", () => {
  const silent = Buffer.alloc(WINDOW_BYTES);
  const decision = decideListen({
    armed: false,
    armedAt: null,
    now: 0,
    pending: silent,
    frame: silent.subarray(0, 100),
  });

  assert.equal(decision, "skip-silent");
});

test("a command longer than two seconds waits until the utterance ends", () => {
  const loud = tone(WINDOW_BYTES + 16_000 * 2);
  const stillTalking = decideListen({
    armed: false,
    armedAt: null,
    now: 0,
    pending: loud,
    frame: loud.subarray(0, 100),
  });
  assert.equal(stillTalking, "wait");

  const ended = decideListen({
    armed: false,
    armedAt: null,
    now: 0,
    pending: loud,
    frame: Buffer.alloc(END_QUIET_BYTES),
  });
  assert.equal(ended, "transcribe");
  assert.equal(overlapTail(loud).length, 16_000 * 2);
});
