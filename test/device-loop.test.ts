import assert from "node:assert/strict";
import test from "node:test";

import { AsyncQueue } from "../src/async-queue.ts";
import { emptyDeviceState, runDeviceLoop, stepDevice, type ServerFrame } from "../src/device-loop.ts";
import { BYTES_PER_SECOND } from "../src/listen.ts";
import { WAKE_SCORE_STRIDE_BYTES } from "../src/wake.ts";

function tone(bytes: number): Buffer {
  const pcm = Buffer.alloc(bytes);
  for (let index = 0; index < pcm.length; index += 2) pcm.writeInt16LE(8_000, index);
  return pcm;
}

function wakeScore(pcm: Buffer): number[] {
  return pcm.length >= BYTES_PER_SECOND ? [0.99] : [0.01];
}

test("ordinary speech is not streamed and Hey Jarvis audio is", () => {
  let state = emptyDeviceState();
  const room = stepDevice(state, {
    frame: tone(BYTES_PER_SECOND),
    probabilities: [0.2, 0.4, 0.97],
    now: 1_000,
    playbackActive: false,
    followUp: false,
  });
  assert.equal(room.effect.kind, "idle");
  assert.equal(room.woke, false);
  state = room.state;

  const loud = tone(BYTES_PER_SECOND);
  const woke = stepDevice(state, {
    frame: loud,
    probabilities: [0.99],
    now: 2_000,
    playbackActive: false,
    followUp: false,
  });
  assert.equal(woke.woke, true);
  assert.equal(woke.effect.kind, "forward");
  if (woke.effect.kind === "forward") assert.ok(woke.effect.pcm.length >= loud.length);

  const ended = stepDevice(woke.state, {
    frame: Buffer.alloc(3_200),
    probabilities: [0.01],
    now: 3_000,
    playbackActive: false,
    followUp: false,
  });
  assert.equal(ended.effect.kind, "end");
  assert.equal(ended.state.phase, "hold");

  const duringReply = stepDevice(ended.state, {
    frame: tone(BYTES_PER_SECOND),
    probabilities: [0.99],
    now: 3_100,
    playbackActive: true,
    followUp: false,
  });
  assert.equal(duringReply.effect.kind, "idle");
  assert.equal(duringReply.woke, false);
  assert.equal(duringReply.state.phase, "hold");
});

test("eleven seconds after the wake word the radio returns to idle", () => {
  let state = emptyDeviceState();
  const woke = stepDevice(state, {
    frame: tone(BYTES_PER_SECOND * 2),
    probabilities: [0.99],
    now: 1_000,
    playbackActive: false,
    followUp: false,
  });
  state = woke.state;
  const ended = stepDevice(state, {
    frame: Buffer.alloc(3_200),
    probabilities: [0],
    now: 1_100,
    playbackActive: false,
    followUp: false,
  });
  const cancelled = stepDevice(ended.state, {
    frame: Buffer.alloc(320),
    probabilities: [0.99],
    now: 1_000 + 11_000,
    playbackActive: false,
    followUp: true,
  });
  assert.equal(cancelled.effect.kind, "cancel");
  assert.equal(cancelled.state.phase, "idle");
});

test("playback audio is not scored and does not wake the radio", async () => {
  const replies = new AsyncQueue<ServerFrame>();
  const scored: number[] = [];
  let playing = false;
  let release = (): void => undefined;
  const started = new Promise<void>((resolveStarted) => {
    release = resolveStarted;
  });
  const sent: string[] = [];
  await withTimeout(
    runDeviceLoop({
      frames: (async function* generate() {
        yield tone(BYTES_PER_SECOND * 2);
        yield Buffer.alloc(3_200);
        await started;
        yield tone(BYTES_PER_SECOND * 2);
      })(),
      replies,
      score: (pcm) => {
        if (playing) throw new Error("scored during playback");
        scored.push(pcm.length);
        return wakeScore(pcm);
      },
      suspend: () => undefined,
      play: async () => {
        playing = true;
        release();
        await new Promise((resolveWait) => {
          setImmediate(resolveWait);
        });
        playing = false;
        return 20;
      },
      send: (frame) => {
        sent.push(frame.type);
        if (frame.type === "end") {
          replies.push({ type: "speech", pcmBase64: Buffer.from([1, 0]).toString("base64"), sampleRateHz: 16_000 });
          replies.push({ type: "done", latencyMs: 20 });
        }
      },
      close: () => {
        replies.close();
      },
    }),
  );

  assert.equal(sent.includes("audio"), true);
  assert.equal(sent.includes("end"), true);
  assert.equal(sent.filter((type) => type === "end").length, 1);
  assert.ok(scored.length >= 1);
});

test("a wake phrase split across short frames is scored as one clip", async () => {
  const replies = new AsyncQueue<ServerFrame>();
  const scored: number[] = [];
  const frames: Buffer[] = [];
  for (let index = 0; index < 21; index += 1) {
    const frame = Buffer.alloc(WAKE_SCORE_STRIDE_BYTES);
    if (index === 0) {
      frame[0] = 0x7e;
      frame[1] = 0x01;
    }
    if (index === 20) {
      frame[0] = 0x7e;
      frame[1] = 0x02;
    }
    frames.push(frame);
  }
  await withTimeout(
    runDeviceLoop({
      frames: (async function* generate() {
        for (const frame of frames) yield frame;
      })(),
      replies,
      score: (pcm) => {
        scored.push(pcm.length);
        return hasPair(pcm, 0x7e, 0x01) && hasPair(pcm, 0x7e, 0x02) ? [0.82] : [0.01];
      },
      suspend: () => undefined,
      cutoff: 0.5,
      play: async () => 0,
      send: (frame) => {
        if (frame.type === "audio") replies.close();
      },
      close: () => {
        replies.close();
      },
    }),
  );
  assert.ok(scored.length >= 1);
  assert.ok(scored.every((length) => length > WAKE_SCORE_STRIDE_BYTES));
  assert.ok(scored.some((length) => length >= BYTES_PER_SECOND));
});

test("0.82 wakes only when the cutoff is lowered", async () => {
  const quiet = await runScore([0.82]);
  assert.equal(quiet.includes("audio"), false);
  const heard = await runScore([0.82], 0.5);
  assert.equal(heard.includes("audio"), true);
});

test("the wake frame keeps the previous second and later frames are not sent twice", () => {
  const first = tone(BYTES_PER_SECOND);
  const idle = stepDevice(emptyDeviceState(), {
    frame: first,
    probabilities: [0.1],
    now: 1_000,
    playbackActive: false,
    followUp: false,
  });
  assert.equal(idle.state.pending.length, first.length);
  const second = tone(BYTES_PER_SECOND);
  const woke = stepDevice(idle.state, {
    frame: second,
    probabilities: [0.99],
    now: 2_000,
    playbackActive: false,
    followUp: false,
  });
  assert.equal(woke.effect.kind, "forward");
  if (woke.effect.kind === "forward") assert.equal(woke.effect.pcm.length, first.length + second.length);
  const extra = tone(3_200);
  const more = stepDevice(woke.state, {
    frame: extra,
    probabilities: [0.1],
    now: 2_100,
    playbackActive: false,
    followUp: false,
  });
  assert.equal(more.effect.kind, "forward");
  if (more.effect.kind === "forward") assert.equal(more.effect.pcm.length, extra.length);
});

test("a follow-up does not start on silence", () => {
  const ended = stepDevice(
    {
      phase: "hold",
      armedAt: 1_000,
      pending: Buffer.alloc(0),
      sent: 0,
    },
    {
      frame: Buffer.alloc(3_200),
      probabilities: [0.99],
      now: 2_000,
      playbackActive: false,
      followUp: true,
    },
  );
  assert.equal(ended.effect.kind, "idle");
  assert.equal(ended.state.phase, "hold");
});

function hasPair(pcm: Buffer, first: number, second: number): boolean {
  for (let index = 0; index < pcm.length - 1; index += 1) {
    if (pcm[index] === first && pcm[index + 1] === second) return true;
  }
  return false;
}

async function runScore(probabilities: number[], cutoff?: number): Promise<string[]> {
  const replies = new AsyncQueue<ServerFrame>();
  const sent: string[] = [];
  await withTimeout(
    runDeviceLoop({
      frames: (async function* generate() {
        yield tone(BYTES_PER_SECOND * 2);
      })(),
      replies,
      score: () => probabilities,
      suspend: () => undefined,
      cutoff,
      play: async () => 0,
      send: (frame) => {
        sent.push(frame.type);
        if (frame.type === "audio") replies.close();
      },
      close: () => {
        replies.close();
      },
    }),
  );
  return sent;
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
  return new Promise((resolveDone, reject) => {
    const timer = setTimeout(() => reject(new Error("hung")), 2_000);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolveDone(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
