import { isSilence } from "./audio.ts";
import { Lamp } from "./lamp.ts";
import { BYTES_PER_SECOND, decideListen, LISTEN_TIMEOUT_MS, SILENCE_RMS, WAKE_TAIL_BYTES } from "./listen.ts";
import { acknowledgeWake, emptyWakeAudio, hear, PROBABILITY_CUTOFF, pushWakeAudio, type WakeAudio } from "./wake.ts";

const PREROLL_BYTES = BYTES_PER_SECOND;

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

export function stepDevice(
  state: DeviceState,
  input: {
    frame: Buffer;
    probabilities: readonly number[];
    now: number;
    playbackActive: boolean;
    followUp: boolean;
    cutoff?: number;
  },
): { state: DeviceState; woke: boolean; effect: DeviceEffect } {
  if (input.playbackActive) {
    return { state, woke: false, effect: { kind: "idle" } };
  }
  const cutoff = input.cutoff ?? PROBABILITY_CUTOFF;
  if (state.phase !== "idle" && state.armedAt !== null && input.now - state.armedAt >= LISTEN_TIMEOUT_MS) {
    return { state: emptyDeviceState(), woke: false, effect: { kind: "cancel" } };
  }

  let phase = state.phase;
  let armedAt = state.armedAt;
  let pending = state.pending;
  let sent = state.sent;
  let voicedAfterWake = state.voicedAfterWake;
  let woke = false;
  if (phase === "idle" && hear({ probabilities: input.probabilities, playbackActive: false, cutoff }).woke) {
    phase = "collecting";
    armedAt = input.now;
    woke = true;
    voicedAfterWake = 0;
  }
  if (phase === "hold" && input.followUp && !isSilence(input.frame, SILENCE_RMS)) {
    phase = "collecting";
    pending = Buffer.alloc(0);
    sent = 0;
    voicedAfterWake = WAKE_TAIL_BYTES;
  }
  if (phase === "idle") {
    const next = Buffer.concat([pending, input.frame]);
    const start = Math.max(0, next.length - PREROLL_BYTES);
    return {
      state: { phase, armedAt, pending: Buffer.from(next.subarray(start)), sent: 0, voicedAfterWake: 0, quietBytes: 0 },
      woke: false,
      effect: { kind: "idle" },
    };
  }
  if (phase === "hold") {
    return { state: { phase, armedAt, pending, sent, voicedAfterWake, quietBytes: 0 }, woke: false, effect: { kind: "idle" } };
  }

  if (!woke && !isSilence(input.frame, SILENCE_RMS)) voicedAfterWake += input.frame.length;
  pending = Buffer.concat([pending, input.frame]);
  const quietBytes = isSilence(input.frame, SILENCE_RMS) ? (woke ? input.frame.length : state.quietBytes + input.frame.length) : 0;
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
    return { state: emptyDeviceState(), woke, effect: { kind: "cancel" } };
  }
  if (decision === "transcribe") {
    return {
      state: { phase: "hold", armedAt, pending: Buffer.alloc(0), sent: 0, voicedAfterWake: 0, quietBytes: 0 },
      woke,
      effect: { kind: "end" },
    };
  }
  if (decision === "wait") {
    const forward = Buffer.from(pending.subarray(sent));
    return {
      state: { phase: "collecting", armedAt, pending, sent: pending.length, voicedAfterWake, quietBytes },
      woke,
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
  | { type: "station"; url: string; volume?: number }
  | { type: "stop" }
  | { type: "done"; latencyMs: number | null }
  | { type: "listening"; answerId?: string }
  | { type: "error"; code: "failed" };

export async function runDeviceLoop(input: {
  frames: AsyncIterable<Buffer>;
  replies: AsyncIterable<ServerFrame>;
  score: (pcm: Buffer) => readonly number[] | Promise<readonly number[]>;
  suspend: () => Promise<void> | void;
  cutoff?: number;
  lamp?: Lamp;
  onWake?: (line: string) => void;
  onScore?: (probabilities: readonly number[]) => void;
  now?: () => number;
  play: (audio: { pcm: Buffer; sampleRateHz: number }) => Promise<number>;
  holdInput?: () => Promise<void> | void;
  releaseInput?: () => Promise<void> | void;
  onVolume?: (level: number) => Promise<void> | void;
  onStation?: (url: string, volume?: number) => Promise<void> | void;
  onStop?: () => Promise<void> | void;
  send: (frame: DeviceFrame) => void;
  close: () => void;
  onLatency?: (latencyMs: number) => void;
}): Promise<void> {
  const now = input.now ?? Date.now;
  const cutoff = input.cutoff ?? PROBABILITY_CUTOFF;
  const playback = { active: false };
  const follow = { up: false };
  const stopped = { mic: false };
  let answerId: string | undefined;
  let state = emptyDeviceState();
  let wakeAudio: WakeAudio = emptyWakeAudio();
  let speechEndedAt = 0;

  const finish = (): void => {
    if (stopped.mic && state.phase === "idle" && !playback.active) input.close();
  };

  const mic = (async (): Promise<void> => {
    for await (const frame of input.frames) {
      if (playback.active) {
        wakeAudio = emptyWakeAudio();
        continue;
      }
      const pushed = pushWakeAudio(wakeAudio, frame);
      wakeAudio = pushed.state;
      const probabilities = pushed.pcm === null ? [] : await input.score(pushed.pcm);
      if (pushed.pcm !== null) input.onScore?.(probabilities);
      if (playback.active) {
        wakeAudio = emptyWakeAudio();
        continue;
      }
      const stepped = stepDevice(state, {
        frame,
        probabilities,
        now: now(),
        playbackActive: false,
        followUp: follow.up,
        cutoff,
      });
      state = stepped.state;
      if (stepped.woke) {
        acknowledgeWake({ lamp: input.lamp, write: input.onWake });
        await input.suspend();
        wakeAudio = emptyWakeAudio();
      }
      if (stepped.effect.kind === "cancel") releaseLamp(input.lamp);
      const tag = answerId;
      if (stepped.effect.kind === "forward") {
        input.send(tag === undefined ? { type: "audio", pcmBase64: stepped.effect.pcm.toString("base64") } : { type: "audio", pcmBase64: stepped.effect.pcm.toString("base64"), answerId: tag });
      } else if (stepped.effect.kind === "end") {
        speechEndedAt = now();
        follow.up = false;
        input.send(tag === undefined ? { type: "end" } : { type: "end", answerId: tag });
      } else if (stepped.effect.kind === "cancel") {
        follow.up = false;
        input.send(tag === undefined ? { type: "cancel" } : { type: "cancel", answerId: tag });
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
        wakeAudio = emptyWakeAudio();
        await input.suspend();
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
          const firstByteAt = await input.play({
            pcm: Buffer.from(reply.pcmBase64, "base64"),
            sampleRateHz: reply.sampleRateHz,
          });
          if (speechEndedAt !== 0) input.onLatency?.(firstByteAt - speechEndedAt);
        } catch {
          // A failed speaker does not end the session. The next wake still listens.
        } finally {
          playback.active = false;
          try {
            await input.releaseInput?.();
          } catch {
            // Listening resumes on the next frame.
          }
        }
        continue;
      }
      if (reply.type === "station") {
        await input.onStation?.(reply.url, reply.volume);
        continue;
      }
      if (reply.type === "stop") {
        await input.onStop?.();
        continue;
      }
      if (reply.type === "listening") {
        follow.up = true;
        if (reply.answerId !== undefined) {
          answerId = reply.answerId;
          state = { phase: "hold", armedAt: now(), pending: Buffer.alloc(0), sent: 0, voicedAfterWake: 0, quietBytes: 0 };
        }
        continue;
      }
      if (reply.type === "done" || reply.type === "error") {
        const tag = answerId;
        state = emptyDeviceState();
        follow.up = false;
        answerId = undefined;
        releaseLamp(input.lamp);
        if (tag !== undefined) input.send({ type: "ready", answerId: tag });
        finish();
        continue;
      }
      const unreachable: never = reply;
      return unreachable;
    }
  })();

  await mic;
  stopped.mic = true;
  finish();
  await speaker;
}
