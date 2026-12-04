export const V1_TOOLS = ["calendar", "weather", "web-search", "radio"] as const;

export type ToolName = (typeof V1_TOOLS)[number];

const RADIO_VERB = /\b(?:turn on|play|put on|start)\b/i;
const RADIO_WORD = /\b(?:p1|p2|p3|radio|station|music|podcast|song|audio|stream)\b/i;
const NAMED_PLAY = /\b(?:play|put on|turn on)\b\s+\S/i;
const NOT_AUDIO = /\b(?:calendar|schedule|mail|email|e-mail|weather)\b/i;
const FACT_START = /^(?:what|who|when|where|why|how|which|did|does|do|is|are|was|were)\b/i;
const PERSONAL = /\b(?:i|me|my|mine|myself|remember)\b/i;

function mentionsRadio(text: string): boolean {
  if (!RADIO_VERB.test(text)) return false;
  if (RADIO_WORD.test(text)) return true;
  if (NOT_AUDIO.test(text)) return false;
  return NAMED_PLAY.test(text);
}

function mentionsFact(text: string): boolean {
  const bare = text.trim().replace(/[.!?]+$/g, "").trim();
  if (bare.length < 3 || PERSONAL.test(bare)) return false;
  if (FACT_START.test(bare)) return true;
  const words = bare.split(/\s+/);
  return text.trim().endsWith("?") && words.length >= 3;
}

export function chooseTool(utterance: string, enabledTools: readonly string[]): ToolName | null {
  const text = utterance.trim();
  if (text.length === 0) return null;
  const wanted = intent(text);
  if (wanted === null) return null;
  return enabledTools.includes(wanted) ? wanted : null;
}

function intent(text: string): ToolName | null {
  if (mentionsRadio(text)) return "radio";
  if (/\bweather\b/i.test(text)) return "weather";
  if (/\bcalendar\b/i.test(text) || /\bon my schedule\b/i.test(text)) return "calendar";
  if (/\bsearch\b/i.test(text) || /\blook up\b/i.test(text)) return "web-search";
  if (mentionsFact(text)) return "web-search";
  return null;
}
