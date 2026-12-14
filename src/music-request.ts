import { commandFromTranscript } from "./turn.ts";

const PLAY_VERB = /\b(?:turn on|play|put on|start)\b/i;
const MUSIC_WORD = /\b(?:p1|p2|p3|radio|station|music|podcast|song|audio|stream)\b/i;
const NAMED_PLAY = /\b(?:play|put on|turn on)\b\s+\S/i;
const NOT_AUDIO = /\b(?:weather|news|voicemail|calendar|mail|email)\b/i;
const COURTESY = /^(?:please|can you|could you|would you|will you|ok|okay|now)\s+|\s+(?:please|now)$/i;
const STOP_TARGET = "(?:music|song|radio|playback|audio|stream|podcast)";
const STOP_COMMANDS: readonly RegExp[] = [
  new RegExp(`^(?:stop|pause|halt)(?:\\s+(?:it|this|that))?(?:\\s+(?:the\\s+)?(?:playing|${STOP_TARGET}))?$`),
  new RegExp(`^(?:stop|pause)\\s+playing(?:\\s+(?:the\\s+)?(?:it|this|${STOP_TARGET}))?$`),
  new RegExp(`^turn\\s+(?:it|this|that|(?:the\\s+)?${STOP_TARGET})\\s+off$`),
  new RegExp(`^turn\\s+off\\s+(?:the\\s+)?(?:it|this|${STOP_TARGET})$`),
  new RegExp(`^${STOP_TARGET}\\s+off$`),
  /^(?:be\s+quiet|silence)$/,
];

export function isMusicRequest(utterance: string): boolean {
  const text = utterance.trim();
  if (text.length === 0) return false;
  if (!PLAY_VERB.test(text)) return false;
  if (MUSIC_WORD.test(text)) return true;
  if (NOT_AUDIO.test(text)) return false;
  return NAMED_PLAY.test(text);
}

export function isStopRequest(utterance: string): boolean {
  const text = stripCourtesyPhrases(plainCommand(commandFromTranscript(utterance)));
  if (text.length === 0) return false;
  return STOP_COMMANDS.some((pattern) => pattern.test(text));
}

export function stripCourtesyPhrases(text: string): string {
  let current = text.trim();
  for (let guard = 0; guard < 4; guard += 1) {
    const next = current.replace(COURTESY, "").trim();
    if (next === current) return current;
    current = next;
  }
  return current;
}

function plainCommand(utterance: string): string {
  return utterance
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

