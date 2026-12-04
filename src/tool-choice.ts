export const V1_TOOLS = ["calendar", "weather", "web-search", "radio"] as const;

export type ToolName = (typeof V1_TOOLS)[number];

const RADIO_VERB = /\b(?:turn on|play|put on|start)\b/i;
const RADIO_WORD = /\b(?:p1|p2|p3|radio|station|music)\b/i;

export function nameMatches(text: string, name: string): boolean {
  const trimmed = name.trim();
  if (trimmed.length < 2 || trimmed.length > 200) return false;
  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`, "i").test(text);
}

export function mentionsRadio(text: string, stationNames: readonly string[] = []): boolean {
  if (!RADIO_VERB.test(text)) return false;
  if (RADIO_WORD.test(text)) return true;
  return stationNames.some((name) => nameMatches(text, name));
}

export function chooseTool(
  utterance: string,
  enabledTools: readonly string[],
  stationNames: readonly string[] = [],
): ToolName | null {
  const text = utterance.trim();
  if (text.length === 0) return null;
  const wanted = intent(text, stationNames);
  if (wanted === null) return null;
  return enabledTools.includes(wanted) ? wanted : null;
}

function intent(text: string, stationNames: readonly string[]): ToolName | null {
  if (mentionsRadio(text, stationNames)) return "radio";
  if (/\bweather\b/i.test(text)) return "weather";
  if (/\bcalendar\b/i.test(text) || /\bon my schedule\b/i.test(text)) return "calendar";
  if (/\bsearch\b/i.test(text) || /\blook up\b/i.test(text)) return "web-search";
  return null;
}
