export const V1_TOOLS = ["calendar", "weather", "web-search", "radio"] as const;

export type ToolName = (typeof V1_TOOLS)[number];

export function chooseTool(utterance: string, enabledTools: readonly string[]): ToolName | null {
  const text = utterance.trim();
  if (text.length === 0) return null;
  const wanted = intent(text);
  if (wanted === null) return null;
  return enabledTools.includes(wanted) ? wanted : null;
}

function intent(text: string): ToolName | null {
  if (isRadio(text)) return "radio";
  if (/\bweather\b/i.test(text)) return "weather";
  if (/\bcalendar\b/i.test(text) || /\bon my schedule\b/i.test(text)) return "calendar";
  if (/\bsearch\b/i.test(text) || /\blook up\b/i.test(text)) return "web-search";
  return null;
}

function isRadio(text: string): boolean {
  return /\b(turn on|play|put on|start)\b/i.test(text) && /\b(p1|radio|station)\b/i.test(text);
}
