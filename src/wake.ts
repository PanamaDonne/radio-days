export const WAKE_WORD_ID = "hey_jarvis";
export const WAKE_PHRASE = "Hey Jarvis";
export const PROBABILITY_CUTOFF = 0.97;
export const SLIDING_WINDOW = 5;

export const HEY_JARVIS_TRACE = [0.1, 0.4, 0.98, 0.99] as const;

export type HearResult = {
  woke: boolean;
  ignoredBecausePlayback: boolean;
};

export function aboveCutoff(probability: number): boolean {
  return probability > PROBABILITY_CUTOFF;
}

export function hear(input: { probabilities: readonly number[]; playbackActive: boolean }): HearResult {
  const wouldWake = input.probabilities.some((probability) => aboveCutoff(probability));
  if (input.playbackActive) {
    return { woke: false, ignoredBecausePlayback: wouldWake };
  }
  return { woke: wouldWake, ignoredBecausePlayback: false };
}
