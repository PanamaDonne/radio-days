import { isSilence } from "./audio.ts";
import { pressButton, type Lamp } from "./lamp.ts";
import { decideListen, LISTEN_TIMEOUT_MS, SILENCE_RMS, WAKE_TAIL_BYTES } from "./listen.ts";
import { EN } from "./messages.ts";

export type DevicePhase = "idle" | "collecting" | "hold";

export type DeviceState = {
  phase: DevicePhase;
  armedAt: number | null;
  pending: Buffer;
  sent: number;
  voicedAfterWake: number;
  quietBytes: number;
};

export type DeviceEffect =
  | { kind: "idle" }
  | { kind: "forward"; pcm: Buffer }
  | { kind: "end" }
  | { kind: "cancel" };

export function emptyDeviceState(): DeviceState {
  return { phase: "idle", armedAt: null, pending: Buffer.alloc(0), sent: 0, voicedAfterWake: 0, quietBytes: 0 };
}

export function armFromButton(state: DeviceState, now: number): { state: DeviceState; started: boolean } {
  if (state.phase !== "idle") return { state, started: false };
  return {
    state: { phase: "collecting", armedAt: now, pending: Buffer.alloc(0), sent: 0, voicedAfterWake: 0, quietBytes: 0 },
    started: true,
  };
}

export function stepDevice(
  state: DeviceState,
  input: {
    frame: Buffer;
    now: number;
    playbackActive: boolean;
    followUp: boolean;
  },
): { state: DeviceState; effect: DeviceEffect } {
  if (input.playbackActive) {
    return { state, effect: { kind: "idle" } };
  }
  if (state.phase !== "idle" && state.armedAt !== null && input.now - state.armedAt >= LISTEN_TIMEOUT_MS) {
    return { state: emptyDeviceState(), effect: { kind: "cancel" } };
  }

  let phase = state.phase;
  const armedAt = state.armedAt;
  let pending = state.pending;
  let sent = state.sent;
  let voicedAfterWake = state.voicedAfterWake;
  if (phase === "hold" && input.followUp && !isSilence(input.frame, SILENCE_RMS)) {
    phase = "collecting";
    pending = Buffer.alloc(0);
    sent = 0;
    voicedAfterWake = WAKE_TAIL_BYTES;
  }
  if (phase === "idle") {
    return { state: emptyDeviceState(), effect: { kind: "idle" } };
  }
  if (phase === "hold") {
    return { state: { phase, armedAt, pending, sent, voicedAfterWake, quietBytes: 0 }, effect: { kind: "idle" } };
  }

  if (!isSilence(input.frame, SILENCE_RMS)) voicedAfterWake += input.frame.length;
  pending = Buffer.concat([pending, input.frame]);
  const quietBytes = isSilence(input.frame, SILENCE_RMS) ? state.quietBytes + input.frame.length : 0;
  const decision = decideListen({
    armed: true,
    armedAt,
    now: input.now,
    pending,
    frame: input.frame,
    awaitingRequest: voicedAfterWake < WAKE_TAIL_BYTES,
    quietBytes,
  });
  if (decision === "disarm" || decision === "skip-silent") {
    return { state: emptyDeviceState(), effect: { kind: "cancel" } };
  }
  if (decision === "transcribe") {
    return {
      state: { phase: "hold", armedAt, pending: Buffer.alloc(0), sent: 0, voicedAfterWake: 0, quietBytes: 0 },
      effect: { kind: "end" },
    };
  }
  if (decision === "wait") {
    const forward = Buffer.from(pending.subarray(sent));
    return {
      state: { phase: "collecting", armedAt, pending, sent: pending.length, voicedAfterWake, quietBytes },
      effect: forward.length > 0 ? { kind: "forward", pcm: forward } : { kind: "idle" },
    };
  }
  const unreachable: never = decision;
  return unreachable;
}

function releaseLamp(lamp: Lamp | undefined): void {
  if (lamp === undefined || lamp.state === "idle") return;
  lamp.set("idle");
}

export type DeviceFrame =
  | { type: "audio"; pcmBase64: string; answerId?: string }
  | { type: "end"; answerId?: string }
  | { type: "cancel"; answerId?: string }
  | { type: "ready"; answerId: string };

export type ServerFrame =
  | { type: "speech"; pcmBase64: string; sampleRateHz: number; volume?: number }
  | { type: "done"; latencyMs: number | null }
  | { type: "listening"; answerId?: string }
  | { type: "error"; code: "failed" };

async function* emptyPresses(): AsyncGenerator<void> {}

export async function runDeviceLoop(input: {
  frames: AsyncIterable<Buffer>;
  replies: AsyncIterable<ServerFrame>;
  presses?: AsyncIterable<void>;
  lamp?: Lamp;
  onListen?: (line: string) => void;
  setEar?: (open: boolean) => Promise<void> | void;
  now?: () => number;
  play: (audio: { pcm: Buffer; sampleRateHz: number }) => Promise<number>;
  beginPlay?: () => void;
  stopPlay?: () => Promise<void> | void;
  holdInput?: () => Promise<void> | void;
  releaseInput?: () => Promise<void> | void;
  onVolume?: (level: number) => Promise<void> | void;
  send: (frame: DeviceFrame) => void;
  close: () => void;
  onLatency?: (latencyMs: number) => void;
}): Promise<void> {
  const now = input.now ?? Date.now;
  const playback = { active: false };
  const barge = { pending: false, skipDone: false };
  const follow = { up: false };
  const stopped = { mic: false };
  let answerId: string | undefined;
  let state = emptyDeviceState();
  let speechEndedAt = 0;
  const presses = input.presses ?? emptyPresses();
  const pressIterator = presses[Symbol.asyncIterator]();

  const finish = (): void => {
    if (stopped.mic && state.phase === "idle" && !playback.active) input.close();
  };

  const buttons = (async (): Promise<void> => {
    for (;;) {
      const next = await pressIterator.next();
      if (next.done === true) return;
      if (playback.active) {
        barge.pending = true;
        try {
          await input.stopPlay?.();
        } catch {
          // Playback still ends in the speaker loop.
        }
        continue;
      }
      const lampState = input.lamp?.state ?? "idle";
      const effect = pressButton(lampState).effect;
      if (effect === "barge-in") {
        const tag = answerId;
        input.send(tag === undefined ? { type: "cancel" } : { type: "cancel", answerId: tag });
        state = emptyDeviceState();
        follow.up = false;
        answerId = undefined;
        const armed = armFromButton(state, now());
        if (!armed.started) continue;
        state = armed.state;
        input.lamp?.set("listening");
        input.onListen?.(EN.listening);
        await input.setEar?.(true);
        continue;
      }
      if (effect !== "push-to-talk") continue;
      const armed = armFromButton(state, now());
      if (!armed.started) continue;
      state = armed.state;
      input.lamp?.set("listening");
      input.onListen?.(EN.listening);
      await input.setEar?.(true);
    }
  })();

  const mic = (async (): Promise<void> => {
    for await (const frame of input.frames) {
      if (playback.active) continue;
      const stepped = stepDevice(state, {
        frame,
        now: now(),
        playbackActive: false,
        followUp: follow.up,
      });
      state = stepped.state;
      if (stepped.effect.kind === "cancel") releaseLamp(input.lamp);
      const tag = answerId;
      if (stepped.effect.kind === "forward") {
        input.send(tag === undefined ? { type: "audio", pcmBase64: stepped.effect.pcm.toString("base64") } : { type: "audio", pcmBase64: stepped.effect.pcm.toString("base64"), answerId: tag });
      } else if (stepped.effect.kind === "end") {
        speechEndedAt = now();
        follow.up = false;
        input.send(tag === undefined ? { type: "end" } : { type: "end", answerId: tag });
        input.lamp?.set("thinking");
        await input.setEar?.(false);
      } else if (stepped.effect.kind === "cancel") {
        follow.up = false;
        input.send(tag === undefined ? { type: "cancel" } : { type: "cancel", answerId: tag });
        await input.setEar?.(false);
      } else if (stepped.effect.kind === "idle") {
        continue;
      } else {
        const unreachable: never = stepped.effect;
        return unreachable;
      }
    }
  })();

  const speaker = (async (): Promise<void> => {
    for await (const reply of input.replies) {
      if (reply.type === "speech") {
        playback.active = true;
        input.beginPlay?.();
        try {
          if (reply.volume !== undefined) {
            try {
              await input.onVolume?.(reply.volume);
            } catch {
              // A missing stream player does not skip the spoken reply.
            }
          }
          // The microphone is stopped first, so speech can use the speaker for the whole sentence.
          try {
            await input.holdInput?.();
          } catch {
            // Speech still plays if the microphone cannot be paused.
          }
          if (!barge.pending) {
            const firstByteAt = await input.play({
              pcm: Buffer.from(reply.pcmBase64, "base64"),
              sampleRateHz: reply.sampleRateHz,
            });
            if (speechEndedAt !== 0) input.onLatency?.(firstByteAt - speechEndedAt);
          }
        } catch {
          // A failed speaker does not end the session. The next press still listens.
        } finally {
          playback.active = false;
          try {
            await input.releaseInput?.();
          } catch {
            // Listening resumes on the next frame.
          }
          if (barge.pending) {
            barge.pending = false;
            barge.skipDone = true;
            const armed = armFromButton(emptyDeviceState(), now());
            state = armed.state;
            follow.up = false;
            answerId = undefined;
            input.lamp?.set("listening");
            input.onListen?.(EN.listening);
            await input.setEar?.(true);
          }
        }
        continue;
      }
      if (reply.type === "listening") {
        follow.up = true;
        if (reply.answerId !== undefined) {
          answerId = reply.answerId;
          state = { phase: "hold", armedAt: now(), pending: Buffer.alloc(0), sent: 0, voicedAfterWake: 0, quietBytes: 0 };
        }
        await input.setEar?.(true);
        continue;
      }
      if (reply.type === "done" || reply.type === "error") {
        if (barge.skipDone) {
          barge.skipDone = false;
          continue;
        }
        const tag = answerId;
        state = emptyDeviceState();
        follow.up = false;
        answerId = undefined;
        releaseLamp(input.lamp);
        await input.setEar?.(false);
        if (tag !== undefined) input.send({ type: "ready", answerId: tag });
        finish();
        continue;
      }
      const unreachable: never = reply;
      return unreachable;
    }
  })();

  try {
    await mic;
    stopped.mic = true;
    finish();
    await speaker;
  } finally {
    try {
      await pressIterator.return?.();
    } catch {
      // Closing the button stream is shutdown.
    }
    try {
      await buttons;
    } catch {
      // The button stream ended with the microphone.
    }
  }
}
