import { Lamp } from "./lamp.ts";
import { BYTES_PER_SECOND } from "./listen.ts";
import { EN } from "./messages.ts";

export const WAKE_WORD_ID = "hey_jarvis";
export const WAKE_PHRASE = "Hey Jarvis";
export const PROBABILITY_CUTOFF = 0.97;
export const SLIDING_WINDOW = 5;
export const WAKE_SCORE_WINDOW_BYTES = BYTES_PER_SECOND * 3;
export const WAKE_SCORE_STRIDE_BYTES = 3_200;
export const WAKE_SCORE_MIN_BYTES = BYTES_PER_SECOND;

export const HEY_JARVIS_TRACE = [0.1, 0.4, 0.98, 0.99] as const;

export type HearResult = {
  woke: boolean;
  ignoredBecausePlayback: boolean;
};

export function aboveCutoff(probability: number, cutoff = PROBABILITY_CUTOFF): boolean {
  return probability > cutoff;
}

export function wakeCutoff(env: NodeJS.ProcessEnv): number {
  const raw = env.RADIO_DAYS_WAKE_CUTOFF;
  if (raw === undefined || raw.trim().length === 0) return PROBABILITY_CUTOFF;
  const value = Number(raw.trim());
  if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error(EN.wakeCutoff);
  return value;
}

export function wakeDebug(env: NodeJS.ProcessEnv): boolean {
  const raw = env.RADIO_DAYS_WAKE_DEBUG;
  if (raw === undefined) return false;
  const text = raw.trim().toLowerCase();
  return text === "1" || text === "true" || text === "yes" || text === "on";
}

export function formatWakeScore(probabilities: readonly number[]): string | null {
  let max = 0;
  let seen = false;
  for (const probability of probabilities) {
    if (!Number.isFinite(probability)) continue;
    if (!seen || probability > max) max = probability;
    seen = true;
  }
  if (!seen) return null;
  return `wake ${max.toFixed(3)}`;
}

export function acknowledgeWake(input: { lamp?: Lamp; write?: (line: string) => void }): void {
  input.lamp?.set("listening");
  input.write?.(EN.listening);
}

export function writeWakeDebug(
  env: NodeJS.ProcessEnv,
  probabilities: readonly number[],
  write: (line: string) => void,
): void {
  if (!wakeDebug(env)) return;
  const line = formatWakeScore(probabilities);
  if (line === null) return;
  write(line);
}

export type WakeAudio = {
  pending: Buffer;
  fresh: number;
};

export function emptyWakeAudio(): WakeAudio {
  return { pending: Buffer.alloc(0), fresh: 0 };
}

export function pushWakeAudio(state: WakeAudio, frame: Buffer): { state: WakeAudio; pcm: Buffer | null } {
  const combined = state.pending.length === 0 ? frame : Buffer.concat([state.pending, frame]);
  const even = combined.length - (combined.length % 2);
  const pendingEven = state.pending.length - (state.pending.length % 2);
  const fresh = state.fresh + Math.max(0, even - pendingEven);
  let pcm: Buffer | null = null;
  let nextFresh = fresh;
  if (even >= WAKE_SCORE_MIN_BYTES && fresh >= WAKE_SCORE_STRIDE_BYTES) {
    const start = Math.max(0, even - WAKE_SCORE_WINDOW_BYTES);
    pcm = Buffer.from(combined.subarray(start, even));
    nextFresh = 0;
  }
  const keepOdd = combined.length % 2;
  const keep = Math.min(combined.length, WAKE_SCORE_WINDOW_BYTES + keepOdd);
  const pending = Buffer.from(combined.subarray(combined.length - keep));
  return { state: { pending, fresh: nextFresh }, pcm };
}

export function hear(input: {
  probabilities: readonly number[];
  playbackActive: boolean;
  cutoff?: number;
}): HearResult {
  const cutoff = input.cutoff ?? PROBABILITY_CUTOFF;
  const wouldWake = input.probabilities.some((probability) => aboveCutoff(probability, cutoff));
  if (input.playbackActive) {
    return { woke: false, ignoredBecausePlayback: wouldWake };
  }
  return { woke: wouldWake, ignoredBecausePlayback: false };
}
