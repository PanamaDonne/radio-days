import { isSilence } from "./audio.ts";
import { BYTES_PER_SECOND, decideListen, LISTEN_TIMEOUT_MS, SILENCE_RMS } from "./listen.ts";
import { emptyWakeAudio, hear, PROBABILITY_CUTOFF, pushWakeAudio, type WakeAudio } from "./wake.ts";

const PREROLL_BYTES = BYTES_PER_SECOND;

export type DevicePhase = "idle" | "collecting" | "hold";

export type DeviceState = {
  phase: DevicePhase;
  armedAt: number | null;
  pending: Buffer;
  sent: number;
};

export type DeviceEffect =
  | { kind: "idle" }
  | { kind: "forward"; pcm: Buffer }
  | { kind: "end" }
  | { kind: "cancel" };

export function emptyDeviceState(): DeviceState {
  return { phase: "idle", armedAt: null, pending: Buffer.alloc(0), sent: 0 };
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
  let woke = false;
  if (phase === "idle" && hear({ probabilities: input.probabilities, playbackActive: false, cutoff }).woke) {
    phase = "collecting";
    armedAt = input.now;
    woke = true;
  }
  if (phase === "hold" && input.followUp && !isSilence(input.frame, SILENCE_RMS)) {
    phase = "collecting";
    pending = Buffer.alloc(0);
    sent = 0;
  }
  if (phase === "idle") {
    const next = Buffer.concat([pending, input.frame]);
    const start = Math.max(0, next.length - PREROLL_BYTES);
    return {
      state: { phase, armedAt, pending: Buffer.from(next.subarray(start)), sent: 0 },
      woke: false,
      effect: { kind: "idle" },
    };
  }
  if (phase === "hold") {
    return { state: { phase, armedAt, pending, sent }, woke: false, effect: { kind: "idle" } };
  }

  pending = Buffer.concat([pending, input.frame]);
  const decision = decideListen({
    armed: true,
    armedAt,
    now: input.now,
    pending,
    frame: input.frame,
  });
  if (decision === "disarm" || decision === "skip-silent") {
    return { state: emptyDeviceState(), woke, effect: { kind: "cancel" } };
  }
  if (decision === "transcribe") {
    return {
      state: { phase: "hold", armedAt, pending: Buffer.alloc(0), sent: 0 },
      woke,
      effect: { kind: "end" },
    };
  }
  if (decision === "wait") {
    const forward = Buffer.from(pending.subarray(sent));
    return {
      state: { phase: "collecting", armedAt, pending, sent: pending.length },
      woke,
      effect: forward.length > 0 ? { kind: "forward", pcm: forward } : { kind: "idle" },
    };
  }
  const unreachable: never = decision;
  return unreachable;
}

export type DeviceFrame =
  | { type: "audio"; pcmBase64: string; answerId?: string }
  | { type: "end"; answerId?: string }
  | { type: "cancel"; answerId?: string }
  | { type: "ready"; answerId: string };

export type ServerFrame =
  | { type: "speech"; pcmBase64: string; sampleRateHz: number }
  | { type: "station"; url: string }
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
  onScore?: (probabilities: readonly number[]) => void;
  now?: () => number;
  play: (audio: { pcm: Buffer; sampleRateHz: number }) => Promise<number>;
  onStation?: (url: string) => Promise<void> | void;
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
        await input.suspend();
        wakeAudio = emptyWakeAudio();
      }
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
          const firstByteAt = await input.play({
            pcm: Buffer.from(reply.pcmBase64, "base64"),
            sampleRateHz: reply.sampleRateHz,
          });
          if (speechEndedAt !== 0) input.onLatency?.(firstByteAt - speechEndedAt);
        } finally {
          playback.active = false;
        }
        continue;
      }
      if (reply.type === "station") {
        await input.onStation?.(reply.url);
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
          state = { phase: "hold", armedAt: now(), pending: Buffer.alloc(0), sent: 0 };
        }
        continue;
      }
      if (reply.type === "done" || reply.type === "error") {
        const tag = answerId;
        state = emptyDeviceState();
        follow.up = false;
        answerId = undefined;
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
