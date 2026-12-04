import { isLocalModelBaseUrl } from "./local-url.ts";
import { EN } from "./messages.ts";
import { V1_TOOLS, chooseTool, type ToolName } from "./tool-choice.ts";

export type SpeechHop = { kind: "local-worker" } | { kind: "http"; url: string };

export type HouseholdText = { kind: string; text: string };

export function speechHop(): SpeechHop {
  return { kind: "local-worker" };
}

export function speechLeavesHouse(hop: SpeechHop): boolean {
  switch (hop.kind) {
    case "local-worker":
      return false;
    case "http":
      return !isLocalModelBaseUrl(hop.url);
    default: {
      const unreachable: never = hop;
      return unreachable;
    }
  }
}

export function userAskedToUseMemory(utterance: string): boolean {
  return /\b(what you remember|you remember|from memory)\b/i.test(utterance);
}

export function webSearchQuery(utterance: string, memories: readonly string[]): string {
  const trimmed = utterance.trim();
  if (!userAskedToUseMemory(trimmed)) return trimmed;
  const extra = memories.map((memory) => memory.trim()).filter((memory) => memory.length > 0);
  if (extra.length === 0) return trimmed;
  return `${trimmed} ${extra.join(" ")}`;
}

export function searchQueryLeaks(utterance: string, query: string, protectedText: readonly string[]): boolean {
  if (userAskedToUseMemory(utterance)) return false;
  if (query.trim() === utterance.trim()) return false;
  const haystack = query.toLowerCase();
  return protectedText.some((text) => {
    const needle = text.trim().toLowerCase();
    return needle.length > 0 && haystack.includes(needle);
  });
}

export async function guardSpokenTurn(input: {
  command: string;
  enabledTools?: readonly string[];
  stationNames?: readonly string[];
  speech?: SpeechHop;
  loadHousehold?: () => Promise<readonly HouseholdText[]>;
  searchQuery?: (utterance: string, memories: readonly string[]) => string;
}): Promise<{ ok: true; tool: ToolName | null } | { ok: false; text: string }> {
  if (speechLeavesHouse(input.speech ?? speechHop())) return { ok: false, text: EN.speechRemote };
  const enabled = input.enabledTools ?? V1_TOOLS;
  const tool = chooseTool(input.command, enabled, input.stationNames ?? []);
  if (tool !== "web-search") return { ok: true, tool };
  const items = input.loadHousehold === undefined ? [] : await input.loadHousehold();
  const memories = items.filter((item) => item.kind === "memory").map((item) => item.text);
  const protectedText = items.map((item) => item.text);
  const query = (input.searchQuery ?? webSearchQuery)(input.command, memories);
  if (searchQueryLeaks(input.command, query, protectedText)) return { ok: false, text: EN.failed };
  return { ok: true, tool };
}
