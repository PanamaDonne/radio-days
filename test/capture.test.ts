import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import test from "node:test";
import { Readable } from "node:stream";

import {
  beginPlayback,
  benchPresses,
  captureFrames,
  closeEar,
  guardDevice,
  openEar,
  playPcm,
  playbackSpawnCount,
  playbackStopPending,
  stopPlayback,
  type CaptureGate,
  type SignalHooks,
} from "../src/radio-main.ts";

const CHILD_ENV = { PATH: "" };

function tick(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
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

function emptyGate(proc: ChildProcess | null): CaptureGate {
  return { held: false, ear: false, stopped: false, pauses: 0, proc, resume: null };
}

function liveMic(): ChildProcess {
  return spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], {
    stdio: "ignore",
    env: CHILD_ENV,
  });
}

function frameMic(): ChildProcess {
  return spawn(process.execPath, ["-e", "process.stdout.write(Buffer.alloc(320, 1)); setInterval(() => {}, 1000);"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: CHILD_ENV,
  });
}

function exited(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolveDone, reject) => {
    const timer = setTimeout(() => reject(new Error("capture child stayed up")), 2_000);
    child.once("close", () => {
      clearTimeout(timer);
      resolveDone();
    });
  });
}

function tty(startRaw: boolean): { input: NodeJS.ReadStream; rawAt: () => boolean } {
  let raw = startRaw;
  const input = new Readable({
    read() {
      return undefined;
    },
  }) as NodeJS.ReadStream;
  input.isTTY = true;
  input.setRawMode = (mode: boolean) => {
    raw = mode;
    return input;
  };
  return { input, rawAt: () => raw };
}

function hooks(): SignalHooks & { emit(signal: "SIGINT" | "SIGTERM"): void } {
  const map = new Map<string, Set<() => void>>();
  return {
    on(signal, listener) {
      const set = map.get(signal) ?? new Set();
      set.add(listener);
      map.set(signal, set);
    },
    removeListener(signal, listener) {
      map.get(signal)?.delete(listener);
    },
    emit(signal) {
      for (const listener of [...(map.get(signal) ?? [])]) listener();
    },
  };
}

test("a reopen before the old capture exits keeps listening", async () => {
  const gate = emptyGate(null);
  gate.ear = true;
  let starts = 0;
  const frames = captureFrames("default", {}, gate, () => {
    starts += 1;
    return frameMic();
  });
  const iter = frames[Symbol.asyncIterator]();
  try {
    const first = await withTimeout(iter.next());
    assert.equal(first.done, false);
    closeEar(gate);
    openEar(gate);
    const second = await withTimeout(iter.next());
    assert.equal(second.done, false);
    assert.equal(starts, 2);
  } finally {
    gate.stopped = true;
    const proc = gate.proc;
    if (proc !== null && proc.exitCode === null && proc.signalCode === null) proc.kill("SIGTERM");
    await iter.return(undefined);
  }
});

test("ctrl-c restores raw mode before the quit signal", async () => {
  const { input, rawAt } = tty(false);
  let rawAtSignal: boolean | null = null;
  const presses = benchPresses(input, () => {
    rawAtSignal = rawAt();
  })[Symbol.asyncIterator]();
  const pending = presses.next();
  await tick();
  input.push(Buffer.from([0x03]));
  input.push(null);
  const first = await pending;
  assert.equal(first.done, true);
  assert.equal(rawAtSignal, false);
  assert.equal(rawAt(), false);
});

test("a device error stops the capture child and restores raw mode", async () => {
  const child = liveMic();
  const gate = emptyGate(child);
  const { input, rawAt } = tty(true);
  let closed = false;
  let rawAtClose = true;
  let killedAtClose = false;
  try {
    await assert.rejects(
      () =>
        guardDevice({
          gate,
          raw: input,
          signals: hooks(),
          raise: () => undefined,
          closeSocket: () => {
            closed = true;
            rawAtClose = rawAt();
            killedAtClose = child.killed;
          },
          run: async () => {
            throw new Error("device failed");
          },
        }),
      { message: "device failed" },
    );
    assert.equal(closed, true);
    assert.equal(rawAtClose, false);
    assert.equal(killedAtClose, true);
    assert.equal(gate.stopped, true);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await exited(child);
  }
});

for (const name of ["SIGINT", "SIGTERM"] as const) {
  test(`${name} stops the capture child and restores raw mode before the signal`, async () => {
    const child = liveMic();
    const gate = emptyGate(child);
    const { input, rawAt } = tty(true);
    const signals = hooks();
    let release = (): void => undefined;
    const running = new Promise<void>((resolve) => {
      release = resolve;
    });
    let rawBeforeRaise = true;
    let killedBeforeRaise = false;
    try {
      const done = guardDevice({
        gate,
        raw: input,
        signals,
        closeSocket: () => undefined,
        raise: () => {
          rawBeforeRaise = rawAt();
          killedBeforeRaise = child.killed;
          release();
        },
        run: () => running,
      });
      signals.emit(name);
      await done;
      assert.equal(rawBeforeRaise, false);
      assert.equal(killedBeforeRaise, true);
      assert.equal(gate.stopped, true);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      await exited(child);
    }
  });
}

test("a barge-in before the player starts does not spawn playback", async () => {
  beginPlayback();
  stopPlayback();
  const spawned = playbackSpawnCount();
  await playPcm("default", { pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 });
  assert.equal(playbackStopPending(), true);
  assert.equal(playbackSpawnCount(), spawned);
});
