const PLAY_VERB = /\b(?:turn on|play|put on|start)\b/i;
const MUSIC_WORD = /\b(?:p1|p2|p3|radio|station|music|podcast|song|audio|stream)\b/i;
const NAMED_PLAY = /\b(?:play|put on|turn on)\b\s+\S/i;
const NOT_AUDIO = /\b(?:weather|news|voicemail|calendar|mail|email)\b/i;

export function isMusicRequest(utterance: string): boolean {
  const text = utterance.trim();
  if (text.length === 0) return false;
  if (NOT_AUDIO.test(text)) return false;
  if (!PLAY_VERB.test(text)) return false;
  if (MUSIC_WORD.test(text)) return true;
  return NAMED_PLAY.test(text);
}
