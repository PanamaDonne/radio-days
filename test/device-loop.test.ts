import assert from "node:assert/strict";
import test from "node:test";
import { Readable } from "node:stream";

import { AsyncQueue } from "../src/async-queue.ts";
import { armFromButton, emptyDeviceState, runDeviceLoop, stepDevice, type DeviceState, type ServerFrame } from "../src/device-loop.ts";
import { benchPress, Lamp } from "../src/lamp.ts";
import { BYTES_PER_SECOND, END_QUIET_BYTES, WAKE_PAUSE_MS, WAKE_TAIL_BYTES } from "../src/listen.ts";
import { EN } from "../src/messages.ts";
import { benchPresses, captureWanted } from "../src/radio-main.ts";

function tone(bytes: number): Buffer {
  const pcm = Buffer.alloc(bytes);
  for (let index = 0; index < pcm.length; index += 2) pcm.writeInt16LE(8_000, index);
  return pcm;
}

function step(state: DeviceState, frame: Buffer, now: number, followUp = false, playbackActive = false) {
  return stepDevice(state, { frame, now, followUp, playbackActive });
}

function tick(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

async function* onePress(): AsyncGenerator<void> {
  yield;
}

test("speech without a button is not streamed", () => {
  const ignored = step(emptyDeviceState(), tone(BYTES_PER_SECOND), 1_000);
  assert.equal(ignored.effect.kind, "idle");
  assert.equal(ignored.state.phase, "idle");
  assert.equal(ignored.state.pending.length, 0);

  const duringReply = step(
    { phase: "hold", armedAt: 1_000, pending: Buffer.alloc(0), sent: 0, voicedAfterWake: 0, quietBytes: 0 },
    tone(BYTES_PER_SECOND),
    3_100,
    false,
    true,
  );
  assert.equal(duringReply.effect.kind, "idle");
  assert.equal(duringReply.state.phase, "hold");
});

test("a button press streams the request and leaves out audio from before the press", () => {
  const before = step(emptyDeviceState(), tone(BYTES_PER_SECOND), 1_000);
  const armed = armFromButton(before.state, 2_000);
  assert.equal(armed.started, true);
  const heard = step(armed.state, tone(BYTES_PER_SECOND), 2_100);
  assert.equal(heard.effect.kind, "forward");
  if (heard.effect.kind === "forward") assert.equal(heard.effect.pcm.length, BYTES_PER_SECOND);

  const extra = step(heard.state, tone(3_200), 2_200);
  assert.equal(extra.effect.kind, "forward");
  if (extra.effect.kind === "forward") assert.equal(extra.effect.pcm.length, 3_200);

  const again = armFromButton(extra.state, 2_300);
  assert.equal(again.started, false);
});

test("eleven seconds after the button the radio returns to idle", () => {
  const talking = armFromButton(emptyDeviceState(), 1_000);
  const request = step(talking.state, tone(BYTES_PER_SECOND * 2), 1_200);
  const finished = step(request.state, Buffer.alloc(END_QUIET_BYTES), 2_200);
  assert.equal(finished.effect.kind, "end");
  assert.equal(finished.state.phase, "hold");
  const cancelled = step(finished.state, Buffer.alloc(320), 1_000 + 11_000, true);
  assert.equal(cancelled.effect.kind, "cancel");
  assert.equal(cancelled.state.phase, "idle");
});

test("a button press then speech is sent, and later speech is not", async () => {
  const replies = new AsyncQueue<ServerFrame>();
  const sent: string[] = [];
  const ear: boolean[] = [];
  await withTimeout(
    runDeviceLoop({
      frames: (async function* generate() {
        yield tone(BYTES_PER_SECOND);
        await tick();
        yield tone(BYTES_PER_SECOND);
        yield Buffer.alloc(END_QUIET_BYTES);
        await tick();
        yield tone(BYTES_PER_SECOND * 2);
      })(),
      presses: onePress(),
      replies,
      setEar: (open) => {
        ear.push(open);
      },
      play: async () => 20,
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
  assert.equal(sent.filter((type) => type === "end").length, 1);
  assert.deepEqual(ear, [true, false, false]);
});

test("without a button the loop sends no audio", async () => {
  const replies = new AsyncQueue<ServerFrame>();
  const sent: string[] = [];
  await withTimeout(
    runDeviceLoop({
      frames: (async function* generate() {
        yield tone(BYTES_PER_SECOND * 2);
        yield tone(WAKE_TAIL_BYTES);
        yield Buffer.alloc(END_QUIET_BYTES);
      })(),
      replies,
      play: async () => 0,
      send: (frame) => {
        sent.push(frame.type);
      },
      close: () => {
        replies.close();
      },
    }),
  );
  assert.deepEqual(sent, []);
});

test("a press while waiting for a reply cancels it and starts a new request", async () => {
  const replies = new AsyncQueue<ServerFrame>();
  const sent: string[] = [];
  const lamp = new Lamp();
  let listens = 0;
  let resumeListen = (): void => undefined;
  const listeningAgain = new Promise<void>((resolveListen) => {
    resumeListen = resolveListen;
  });
  await withTimeout(
    runDeviceLoop({
      frames: (async function* generate() {
        await tick();
        yield tone(BYTES_PER_SECOND);
        yield Buffer.alloc(END_QUIET_BYTES);
        await listeningAgain;
        yield tone(BYTES_PER_SECOND);
        yield Buffer.alloc(END_QUIET_BYTES);
      })(),
      presses: (async function* generate() {
        yield;
        while (lamp.state !== "thinking") await tick();
        yield;
      })(),
      replies,
      lamp,
      onListen: () => {
        listens += 1;
        if (listens === 2) resumeListen();
      },
      play: async () => 20,
      send: (frame) => {
        sent.push(frame.type);
        if (frame.type === "end" && sent.filter((type) => type === "end").length === 2) {
          replies.push({ type: "speech", pcmBase64: Buffer.from([1, 0]).toString("base64"), sampleRateHz: 16_000 });
          replies.push({ type: "done", latencyMs: 20 });
          replies.close();
        }
      },
      close: () => {
        replies.close();
      },
    }),
  );
  assert.equal(sent.includes("cancel"), true);
  assert.equal(sent.filter((type) => type === "end").length, 2);
  assert.equal(lamp.history.includes("thinking"), true);
});

test("a press during playback stops the reply and starts a new request", async () => {
  const replies = new AsyncQueue<ServerFrame>();
  const sent: string[] = [];
  let releasePlay = (): void => undefined;
  const playing = new Promise<void>((resolvePlay) => {
    releasePlay = resolvePlay;
  });
  let startedPlay = (): void => undefined;
  const playStarted = new Promise<void>((resolveStarted) => {
    startedPlay = resolveStarted;
  });
  let ends = 0;
  let listens = 0;
  let resumeListen = (): void => undefined;
  const listeningAgain = new Promise<void>((resolveListen) => {
    resumeListen = resolveListen;
  });
  await withTimeout(
    runDeviceLoop({
      frames: (async function* generate() {
        await tick();
        yield tone(BYTES_PER_SECOND);
        yield Buffer.alloc(END_QUIET_BYTES);
        await listeningAgain;
        yield tone(BYTES_PER_SECOND);
        yield Buffer.alloc(END_QUIET_BYTES);
      })(),
      presses: (async function* generate() {
        yield;
        await playStarted;
        yield;
      })(),
      replies,
      onListen: () => {
        listens += 1;
        if (listens === 2) resumeListen();
      },
      play: async () => {
        startedPlay();
        await playing;
        return 20;
      },
      stopPlay: () => {
        releasePlay();
      },
      send: (frame) => {
        sent.push(frame.type);
        if (frame.type === "end") {
          ends += 1;
          replies.push({ type: "speech", pcmBase64: Buffer.from([1, 0]).toString("base64"), sampleRateHz: 16_000 });
          replies.push({ type: "done", latencyMs: 20 });
          if (ends === 2) replies.close();
        }
      },
      close: () => {
        replies.close();
      },
    }),
  );
  assert.equal(ends, 2);
  assert.equal(sent.includes("audio"), true);
});

test("a press during holdInput cancels playback before the player starts", async () => {
  const replies = new AsyncQueue<ServerFrame>();
  let releaseHold = (): void => undefined;
  const holding = new Promise<void>((resolveHold) => {
    releaseHold = resolveHold;
  });
  let holdStarted = (): void => undefined;
  const holdBegan = new Promise<void>((resolveBegan) => {
    holdStarted = resolveBegan;
  });
  let plays = 0;
  let listens = 0;
  let resumeListen = (): void => undefined;
  const listeningAgain = new Promise<void>((resolveListen) => {
    resumeListen = resolveListen;
  });
  await withTimeout(
    runDeviceLoop({
      frames: (async function* generate() {
        await tick();
        yield tone(BYTES_PER_SECOND);
        yield Buffer.alloc(END_QUIET_BYTES);
        await listeningAgain;
        yield tone(BYTES_PER_SECOND);
        yield Buffer.alloc(END_QUIET_BYTES);
      })(),
      presses: (async function* generate() {
        yield;
        await holdBegan;
        yield;
      })(),
      replies,
      onListen: () => {
        listens += 1;
        if (listens === 2) resumeListen();
      },
      holdInput: async () => {
        holdStarted();
        await holding;
      },
      play: async () => {
        plays += 1;
        return 20;
      },
      stopPlay: () => {
        releaseHold();
      },
      send: (frame) => {
        if (frame.type === "end") {
          replies.push({ type: "speech", pcmBase64: Buffer.from([1, 0]).toString("base64"), sampleRateHz: 16_000 });
          replies.push({ type: "done", latencyMs: 20 });
          if (listens >= 2) replies.close();
        }
      },
      close: () => {
        replies.close();
      },
    }),
  );
  assert.equal(plays, 1);
  assert.equal(listens, 2);
});

test("the radio listens for an answer after it asks, without another press", async () => {
  const replies = new AsyncQueue<ServerFrame>();
  const sent: string[] = [];
  const ear: boolean[] = [];
  let played = false;
  const loop = runDeviceLoop({
    frames: (async function* generate() {
      yield Buffer.alloc(3_200);
      while (!played) await tick();
      await tick();
      yield tone(BYTES_PER_SECOND);
      yield Buffer.alloc(END_QUIET_BYTES);
    })(),
    replies,
    setEar: (open) => {
      ear.push(open);
    },
    play: async () => {
      played = true;
      return 0;
    },
    send: (frame) => {
      sent.push(frame.type);
      if (frame.type === "end") replies.close();
    },
    close: () => {
      replies.close();
    },
  });
  replies.push({ type: "speech", pcmBase64: Buffer.from([1, 0]).toString("base64"), sampleRateHz: 16_000 });
  replies.push({ type: "listening", answerId: "pattern-1" });
  await withTimeout(loop);
  assert.equal(sent.includes("audio"), true);
  assert.equal(sent.includes("end"), true);
  assert.equal(ear.includes(true), true);
});

test("a failed speech playback does not stop the session", async () => {
  const replies = new AsyncQueue<ServerFrame>();
  const order: string[] = [];
  await withTimeout(
    runDeviceLoop({
      frames: (async function* generate() {
        await tick();
        yield tone(BYTES_PER_SECOND);
        yield Buffer.alloc(END_QUIET_BYTES);
      })(),
      presses: onePress(),
      replies,
      holdInput: async () => {
        order.push("hold");
      },
      releaseInput: async () => {
        order.push("release");
      },
      onVolume: (level) => {
        order.push(`volume ${level}`);
      },
      play: () => {
        order.push("play");
        replies.push({ type: "done", latencyMs: null });
        replies.close();
        return Promise.reject(new Error(EN.audioMissing));
      },
      send: (frame) => {
        if (frame.type === "end") {
          replies.push({ type: "speech", pcmBase64: Buffer.from([1, 0]).toString("base64"), sampleRateHz: 16_000, volume: 80 });
        }
      },
      close: () => {
        replies.close();
      },
    }),
  );
  assert.deepEqual(order, ["volume 80", "hold", "play", "release"]);
});

test("a two second pause after the button keeps the request", () => {
  const armed = armFromButton(emptyDeviceState(), 2_000);
  const paused = step(armed.state, Buffer.alloc(BYTES_PER_SECOND), 4_000);
  assert.equal(paused.state.phase, "collecting");
  assert.equal(paused.effect.kind, "forward");

  const request = step(paused.state, tone(BYTES_PER_SECOND), 4_200);
  assert.equal(request.effect.kind, "forward");
  assert.equal(request.state.phase, "collecting");

  const ended = step(request.state, Buffer.alloc(END_QUIET_BYTES), 4_400);
  assert.equal(ended.effect.kind, "end");
});

test("silence after the pause sends nothing when no request started", () => {
  const armed = armFromButton(emptyDeviceState(), 1_000);
  const quiet = step(armed.state, Buffer.alloc(BYTES_PER_SECOND), 2_000);
  const ended = step(quiet.state, Buffer.alloc(3_200), 1_000 + WAKE_PAUSE_MS);
  assert.equal(ended.effect.kind, "cancel");
  assert.equal(ended.state.phase, "idle");
});

test("a short pause keeps a request that already started", () => {
  const armed = armFromButton(emptyDeviceState(), 2_000);
  const request = step(armed.state, tone(WAKE_TAIL_BYTES), 2_100);
  const brief = step(request.state, Buffer.alloc(3_200), 2_400);
  const ended = step(brief.state, Buffer.alloc(END_QUIET_BYTES - 3_200), 3_200);
  assert.equal(request.state.phase, "collecting");
  assert.equal(brief.effect.kind, "forward");
  assert.equal(brief.state.phase, "collecting");
  assert.equal(ended.effect.kind, "end");
});

test("a short tail after the button does not turn the pause into the end", () => {
  const armed = armFromButton(emptyDeviceState(), 2_000);
  const tail = step(armed.state, tone(3_200), 2_100);
  const paused = step(tail.state, Buffer.alloc(BYTES_PER_SECOND), 4_000);
  assert.equal(paused.state.phase, "collecting");
  assert.equal(paused.effect.kind, "forward");
});

test("the button lights the lamp and silence until the timeout turns it off", async () => {
  const lamp = new Lamp();
  const lines: string[] = [];
  const replies = new AsyncQueue<ServerFrame>();
  let clock = 1_000;
  await withTimeout(
    runDeviceLoop({
      frames: (async function* generate() {
        await tick();
        clock = 1_000;
        yield tone(BYTES_PER_SECOND);
        clock = 1_000 + 11_000;
        yield Buffer.alloc(3_200);
      })(),
      presses: onePress(),
      replies,
      now: () => clock,
      lamp,
      onListen: (line) => {
        lines.push(line);
      },
      play: async () => 0,
      send: (frame) => {
        if (frame.type === "cancel") replies.close();
      },
      close: () => {
        replies.close();
      },
    }),
  );

  assert.deepEqual(lines, [EN.listening]);
  assert.equal(lamp.state, "idle");
  assert.deepEqual(lamp.history, ["idle", "listening", "idle"]);
});

test("a follow-up does not start on silence", () => {
  const ended = step(
    { phase: "hold", armedAt: 1_000, pending: Buffer.alloc(0), sent: 0, voicedAfterWake: 0, quietBytes: 0 },
    Buffer.alloc(3_200),
    2_000,
    true,
  );
  assert.equal(ended.effect.kind, "idle");
  assert.equal(ended.state.phase, "hold");
});

test("the microphone stays closed until the button or a question", () => {
  assert.equal(captureWanted({ ear: false, held: false, stopped: false }), "wait");
  assert.equal(captureWanted({ ear: true, held: false, stopped: false }), "listen");
  assert.equal(captureWanted({ ear: true, held: true, stopped: false }), "wait");
  assert.equal(captureWanted({ ear: true, held: false, stopped: true }), "stop");
});

test("a key or a USB button byte is a press, and ctrl-c is not", () => {
  assert.equal(benchPress(Buffer.from("b")), "press");
  assert.equal(benchPress(Buffer.from("\r")), "press");
  assert.equal(benchPress(Buffer.from(" ")), "press");
  assert.equal(benchPress(Buffer.alloc(0)), "ignore");
  assert.equal(benchPress(Buffer.from([0x03])), "stop");
  assert.equal(benchPress(Buffer.from([0x04])), "stop");
});

test("a foreground key is delivered as one press", async () => {
  const input = new Readable({
    read() {
      return undefined;
    },
  }) as NodeJS.ReadStream;
  let raw = false;
  input.isTTY = true;
  input.setRawMode = (mode: boolean) => {
    raw = mode;
    return input;
  };
  const presses = benchPresses(input)[Symbol.asyncIterator]();
  const pending = presses.next();
  await tick();
  input.push(Buffer.from("\r"));
  input.push(null);
  const first = await pending;
  const rest = await presses.next();
  assert.equal(first.done, false);
  assert.equal(rest.done, true);
  assert.equal(raw, false);
});

test("the loop stops waiting for a button when the microphone ends", async () => {
  const replies = new AsyncQueue<ServerFrame>();
  let returned = false;
  let release = (): void => undefined;
  const hung = new Promise<void>((resolve) => {
    release = resolve;
  });
  const presses = {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          await hung;
          return { done: true as const, value: undefined };
        },
        async return() {
          returned = true;
          release();
          return { done: true as const, value: undefined };
        },
      };
    },
  };
  await withTimeout(
    runDeviceLoop({
      frames: (async function* generate() {
        yield tone(320);
      })(),
      presses,
      replies,
      play: async () => 0,
      send: () => undefined,
      close: () => {
        replies.close();
      },
    }),
  );
  assert.equal(returned, true);
});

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
