import { isSilence } from "./audio.ts";

export const SAMPLE_RATE_HZ = 16_000;
export const BYTES_PER_SECOND = SAMPLE_RATE_HZ * 2;
export const LISTEN_TIMEOUT_MS = 10_000;
export const WAKE_PAUSE_MS = 3_000;
export const WAKE_TAIL_MS = 400;
export const WAKE_TAIL_BYTES = (BYTES_PER_SECOND * WAKE_TAIL_MS) / 1_000;
export const SILENCE_RMS = 500;
// A breath is shorter than this. The request ends once the quiet has lasted this long.
export const END_QUIET_MS = 800;
export const END_QUIET_BYTES = (BYTES_PER_SECOND * END_QUIET_MS) / 1_000;
export const MAX_UTTERANCE_BYTES = BYTES_PER_SECOND * 15;
export const MIN_SPEECH_BYTES = BYTES_PER_SECOND;
export const OVERLAP_BYTES = BYTES_PER_SECOND;

export type ListenDecision = "wait" | "disarm" | "skip-silent" | "transcribe";

export function decideListen(input: {
  armed: boolean;
  armedAt: number | null;
  now: number;
  pending: Buffer;
  frame: Buffer;
  awaitingRequest?: boolean;
  quietBytes?: number;
}): ListenDecision {
  if (
    input.armed &&
    input.armedAt !== null &&
    input.now - input.armedAt >= LISTEN_TIMEOUT_MS
  ) {
    return "disarm";
  }
  const awaiting = input.awaitingRequest === true;
  const pauseOpen = awaiting && input.armedAt !== null && input.now - input.armedAt < WAKE_PAUSE_MS;
  const wakeWaitOver = awaiting && input.armedAt !== null && input.now - input.armedAt >= WAKE_PAUSE_MS;
  const quietBytes = input.quietBytes ?? (isSilence(input.frame, SILENCE_RMS) ? input.frame.length : 0);
  if (
    !pauseOpen &&
    isSilence(input.frame, SILENCE_RMS) &&
    input.pending.length > MIN_SPEECH_BYTES &&
    isSilence(input.pending, SILENCE_RMS)
  ) {
    return "skip-silent";
  }
  const requestEnded = !awaiting && quietBytes >= END_QUIET_BYTES;
  const ready =
    input.pending.length >= MAX_UTTERANCE_BYTES ||
    (!pauseOpen &&
      isSilence(input.frame, SILENCE_RMS) &&
      input.pending.length > MIN_SPEECH_BYTES &&
      (wakeWaitOver || requestEnded));
  if (!ready) return "wait";
  if (isSilence(input.pending, SILENCE_RMS)) return "skip-silent";
  return "transcribe";
}

export function armAfterHeard(input: { heardArmed: boolean; spoke: boolean }): boolean {
  if (input.spoke) return false;
  return input.heardArmed;
}

export function overlapTail(pcm: Buffer) {
  const start = Math.max(0, pcm.length - OVERLAP_BYTES);
  const tail = Buffer.alloc(pcm.length - start);
  pcm.copy(tail, 0, start);
  return tail;
}
