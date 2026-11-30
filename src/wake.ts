export const WAKE_WORD_ID = "hey_jarvis";
export const WAKE_PHRASE = "Hey Jarvis";
export const PROBABILITY_CUTOFF = 0.97;
export const SLIDING_WINDOW = 5;

export const HEY_JARVIS_TRACE = [0.1, 0.4, 0.98, 0.99] as const;

export const ORDINARY_ROOM_SPEECH = [
  { label: "can you pass the salt", probabilities: [0.01, 0.02, 0.0, 0.01] },
  { label: "what time is it", probabilities: [0.04, 0.03, 0.05, 0.02] },
  { label: "hey there", probabilities: [0.2, 0.4, 0.15, 0.05] },
  { label: "jarvis is a character", probabilities: [0.1, 0.3, 0.2, 0.05] },
  { label: "play the radio", probabilities: [0.0, 0.05, 0.02, 0.01] },
  { label: "they said hey", probabilities: [0.5, 0.2, 0.1, 0.0] },
  { label: "high jarvis", probabilities: [0.9, 0.4, 0.2, 0.1] },
  { label: "close the window", probabilities: [0.0, 0.0, 0.02, 0.0] },
  { label: "what is for dinner", probabilities: [0.03, 0.04, 0.01, 0.02] },
  { label: "turn that down", probabilities: [0.08, 0.12, 0.04, 0.01] },
  { label: "a warm score under the cutoff", probabilities: [0.5, 0.6, 0.4, 0.2] },
  { label: "the cutoff on the nose", probabilities: [0.97, 0.97, 0.97, 0.97, 0.97] },
] as const;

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

export function measureFalseAlarms(clips: readonly (readonly number[])[]): { checked: number; falseAlarms: number } {
  let falseAlarms = 0;
  for (const clip of clips) {
    if (hear({ probabilities: clip, playbackActive: false }).woke) falseAlarms += 1;
  }
  return { checked: clips.length, falseAlarms };
}

export function measureOrdinarySpeech(): { checked: number; falseAlarms: number } {
  return measureFalseAlarms(ORDINARY_ROOM_SPEECH.map((clip) => clip.probabilities));
}

export function formatFalseAlarmReport(report: { checked: number; falseAlarms: number }): string {
  return `False alarms on ordinary speech: ${report.falseAlarms} of ${report.checked}.`;
}
